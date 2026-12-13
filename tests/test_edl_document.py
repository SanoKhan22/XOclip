"""G2.3.2: the edit document is validated, immutable in shape, and refuses what it cannot render.

Times are integer microseconds on a half-open [start, end) interval, because floating seconds accumulate rounding and a
boundary frame counted twice is a visible glitch. v1 rejects overlap outright rather than guessing what the creator meant.
"""
import re
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.edl import EdlDocument, EdlError, SCHEMA_VERSION, from_clip, hash_document


def doc(segments, **kw):
    return {"schema_version": SCHEMA_VERSION, "segments": segments, **kw}


SEG = {"source_start_us": 2_000_000, "source_end_us": 5_000_000, "output_start_us": 0}


class SegmentTests(unittest.TestCase):
    def test_a_simple_document_is_valid(self):
        d = EdlDocument.validate(doc([SEG]))
        self.assertEqual(len(d["segments"]), 1)

    def test_microseconds_are_integers(self):
        # Float microseconds are a contradiction; the field is an integer count, not a duration.
        with self.assertRaises(EdlError):
            EdlDocument.validate(doc([{**SEG, "source_start_us": 2.5}]))

    def test_negative_times_are_refused(self):
        with self.assertRaises(EdlError):
            EdlDocument.validate(doc([{**SEG, "source_start_us": -1}]))

    def test_a_zero_length_segment_is_refused(self):
        with self.assertRaises(EdlError):
            EdlDocument.validate(doc([{**SEG, "source_end_us": 2_000_000}]))

    def test_a_reversed_segment_is_refused(self):
        with self.assertRaises(EdlError):
            EdlDocument.validate(doc([{**SEG, "source_end_us": 1_000_000}]))

    def test_overlap_is_refused_in_v1(self):
        # Two segments drawing from the same source interval cannot be ordered deterministically.
        with self.assertRaises(EdlError):
            EdlDocument.validate(doc([SEG,
                {"source_start_us": 4_000_000, "source_end_us": 6_000_000, "output_start_us": 3_000_000}]))

    def test_adjacent_segments_are_fine(self):
        EdlDocument.validate(doc([SEG,
            {"source_start_us": 8_000_000, "source_end_us": 10_000_000, "output_start_us": 3_000_000}]))

    def test_segments_must_be_contiguous_in_output(self):
        # A gap in the output timeline would be an unexplained hole; v1 requires them to butt up.
        with self.assertRaises(EdlError):
            EdlDocument.validate(doc([SEG,
                {"source_start_us": 8_000_000, "source_end_us": 10_000_000, "output_start_us": 5_000_000}]))

    def test_an_empty_segment_list_is_refused(self):
        with self.assertRaises(EdlError):
            EdlDocument.validate(doc([]))


class CaptionTests(unittest.TestCase):
    def test_a_hidden_word_is_kept_with_its_id(self):
        # Hide leaves the audio alone (G2.2), so the word must remain addressable rather than be removed.
        d = EdlDocument.validate(doc([SEG], captions={"hidden": ["w3"], "text": {}}))
        self.assertEqual(d["captions"]["hidden"], ["w3"])

    def test_a_correction_is_stored_against_a_word_id(self):
        d = EdlDocument.validate(doc([SEG], captions={"hidden": [], "text": {"w3": "the"}}))
        self.assertEqual(d["captions"]["text"]["w3"], "the")

    def test_a_null_character_in_a_correction_is_refused(self):
        with self.assertRaises(EdlError):
            EdlDocument.validate(doc([SEG], captions={"hidden": [], "text": {"w3": "a\x00b"}}))

    def test_an_absurdly_long_correction_is_refused(self):
        with self.assertRaises(EdlError):
            EdlDocument.validate(doc([SEG], captions={"hidden": [], "text": {"w3": "x" * 500}}))

    def test_unknown_keys_are_refused(self):
        # Silently dropping an unknown field would make a client's edit vanish without a word.
        with self.assertRaises(EdlError):
            EdlDocument.validate({**doc([SEG]), "nonsense": 1})


class HashTests(unittest.TestCase):
    def test_the_same_document_hashes_the_same_regardless_of_key_order(self):
        a = EdlDocument.validate(doc([SEG], captions={"hidden": ["w1"], "text": {}}))
        b = EdlDocument.validate({"segments": [SEG], "schema_version": SCHEMA_VERSION,
                                  "captions": {"text": {}, "hidden": ["w1"]}})
        self.assertEqual(hash_document(a), hash_document(b))

    def test_a_different_document_hashes_differently(self):
        a = EdlDocument.validate(doc([SEG]))
        b = EdlDocument.validate(doc([{**SEG, "source_end_us": 4_000_000, "output_start_us": 0}]) )
        self.assertNotEqual(hash_document(a), hash_document(b))


class RevisionZeroTests(unittest.TestCase):
    def test_a_clip_with_no_saved_edit_derives_revision_zero(self):
        # Revision 0 is never stored; it is built from the artifact so a clip is editable before anything is saved.
        d = from_clip(start=22.73, end=34.41)
        self.assertEqual(d["schema_version"], SCHEMA_VERSION)
        self.assertEqual(d["segments"][0]["source_start_us"], 22_730_000)
        self.assertEqual(d["segments"][0]["source_end_us"], 34_410_000)
        self.assertEqual(d["segments"][0]["output_start_us"], 0)

    def test_revision_zero_is_valid_by_the_same_rules(self):
        EdlDocument.validate(from_clip(start=0.0, end=10.0))


if __name__ == "__main__":
    unittest.main(verbosity=2)


class TextLayerPlacementTests(unittest.TestCase):
    """Captions and the hook are placeable on the frame (DG4.1).

    Until this existed neither layer had a stored position: `render.py::geometry` returned a per-layout constant and
    `_text_positions` adjusted it for the gameplay webcam, so "where the captions are" was computed, not data. Dragging them
    in the editor therefore had nowhere to write. These fields are OPTIONAL so every document written before today keeps its
    appearance exactly.
    """

    def _doc(self, geometry):
        return EdlDocument.validate(doc([SEG], geometry=geometry))

    def test_a_document_without_placement_is_unchanged(self):
        # The whole point of optional: an existing clip must export identically.
        out = self._doc({})
        self.assertNotIn("caption", out["geometry"])
        self.assertNotIn("hook", out["geometry"])

    def test_caption_position_is_stored_as_frame_fractions(self):
        out = self._doc({"caption": {"x": 0.5, "y": 0.71}})
        self.assertEqual(out["geometry"]["caption"], {"x": 0.5, "y": 0.71})

    def test_caption_size_is_optional_and_bounded(self):
        # No size means "whatever the active style says", so an existing clip keeps its look.
        self.assertNotIn("size", self._doc({"caption": {"x": 0.5, "y": 0.7}})["geometry"]["caption"])
        self.assertEqual(self._doc({"caption": {"x": 0.5, "y": 0.7, "size": 0.12}})["geometry"]["caption"]["size"], 0.12)
        for bad in (0.0, -1, 9):
            with self.assertRaises(EdlError):
                self._doc({"caption": {"x": 0.5, "y": 0.7, "size": bad}})

    def test_hook_scale_is_a_multiplier_not_an_absolute_size(self):
        # The hook auto-fits (max 900 px wide, floor 40 px). A stored absolute size could overflow that rule; a multiplier
        # scales the auto-fitted result, so the non-overflow guarantee survives whatever the creator drags.
        out = self._doc({"hook": {"x": 0.5, "y": 0.15, "scale": 1.4}})
        self.assertEqual(out["geometry"]["hook"], {"x": 0.5, "y": 0.15, "scale": 1.4})
        for bad in (0.0, -0.5, 5):
            with self.assertRaises(EdlError):
                self._doc({"hook": {"x": 0.5, "y": 0.15, "scale": bad}})

    def test_positions_outside_the_frame_are_refused(self):
        for bad in (-0.1, 1.1):
            with self.assertRaises(EdlError):
                self._doc({"caption": {"x": bad, "y": 0.5}})
            with self.assertRaises(EdlError):
                self._doc({"hook": {"x": 0.5, "y": bad}})

    def test_unknown_fields_inside_a_layer_are_refused(self):
        with self.assertRaises(EdlError):
            self._doc({"caption": {"x": 0.5, "y": 0.5, "colour": "#fff"}})
        with self.assertRaises(EdlError):
            self._doc({"hook": {"x": 0.5, "y": 0.5, "size": 0.2}})


class TextLayerExportParityTests(unittest.TestCase):
    """The export must put the text where the stored document says (DG4.1).

    `build_ass` is the single place that turns a document into the ASS the renderer burns in, so these assert on its output
    rather than on a picture: a moved caption appears at its stored x, a resized caption at its stored size, and a scaled
    hook at its stored multiplier - while a document that states no placement stays exactly as it was.
    """

    # Both patterns escape the backslash: in a regex, \f is a form feed, not a literal backslash-f.
    FS = r"\\fs(\d+)"
    POS = re.compile(r"\\pos\((\d+)")

    def _ass(self, hook="A HEADING", **placement):
        from studio import render

        return render.build_ass(
            [{"w": "one", "s": 0.0, "e": 0.3}, {"w": "two", "s": 0.3, "e": 0.6}, {"w": "three", "s": 0.6, "e": 0.9}],
            0.0, 1.0, hook, "bounce", [],
            placement.get("hook_y", 300), placement.get("cap_y", 1380),
            hook_x=placement.get("hook_x"), hook_scale=placement.get("hook_scale", 1.0),
            caption_x=placement.get("caption_x"), caption_size=placement.get("caption_size"))

    def _line(self, ass, prefix):
        return [line for line in ass.splitlines() if line.startswith(prefix)][0]

    def _x(self, ass, prefix):
        """The leftmost drawn word centre on the first matching line, which is where the line starts."""
        return min(int(v) for v in self.POS.findall(self._line(ass, prefix)))

    def test_an_unplaced_document_is_unchanged(self):
        # The regression guard: nothing optional may shift an existing clip by a pixel.
        ass = self._ass()
        # A caption line is laid out around the frame centre, so its LEFT edge sits left of 540.
        self.assertLess(self._x(ass, "Dialogue: 2"), 540)
        # The hook is centred by default.
        self.assertEqual(self._x(ass, "Dialogue: 4"), 540)

    def test_a_moved_caption_centres_on_its_stored_x(self):
        # A quarter across the frame is 270: the line is laid out around that point instead of 540.
        moved = self._x(self._ass(caption_x=0.25), "Dialogue: 2")
        default = self._x(self._ass(), "Dialogue: 2")
        self.assertLess(moved, 270, "the line's left edge sits left of the centre it is now laid out around")
        self.assertNotEqual(moved, default, "the stored x must actually move the line")

    def test_a_moved_hook_sits_at_its_stored_x(self):
        self.assertEqual(self._x(self._ass(hook_x=0.25), "Dialogue: 4"), 270)

    def test_a_resized_caption_uses_the_stored_size(self):
        # The style's own size comes from STYLES["bounce"]; the override replaces it. Asserted on a SINGLE word, because a
        # multi-word line is wider than CAP_MAX_W at this size and the fit rule legitimately shrinks it - which would hide
        # whether the override applied at all.
        from studio import render

        def fs(caption_size):
            ass = render.build_ass([{"w": "hello", "s": 0.0, "e": 0.5}], 0.0, 1.0, "", "bounce", [],
                                   300, 1380, caption_size=caption_size)
            cap = [line for line in ass.splitlines() if ",Cap," in line][0]
            return int(re.search(self.FS, cap).group(1))

        # 0.20 of the 1920 frame is 384 px, and one short word fits at that size.
        self.assertEqual(fs(0.20), 384)
        self.assertNotEqual(fs(0.20), render.STYLES["bounce"]["size"], "the override must replace the style's size")
        self.assertLess(fs(0.05), fs(0.20), "a smaller stored size draws smaller")

    def test_a_scaled_hook_multiplies_the_fitted_size(self):
        def hook_fs(ass):
            return int(re.search(self.FS, self._line(ass, "Dialogue: 4")).group(1))

        self.assertGreater(hook_fs(self._ass(hook_scale=1.5)), hook_fs(self._ass()),
                           "a 1.5x hook must be drawn larger than an unscaled one")

    def test_a_scaled_hook_still_cannot_overflow_the_frame(self):
        # The multiplier is applied AFTER the auto-fit and the width rule then runs again, so a large scale cannot push the
        # heading wider than the frame. Asserted on the drawn box's own width, which is what would run off the edge.
        from studio import render

        def box_width(ass):
            # Dialogue 3 is the heading's white box: a drawing command whose points bound it.
            line = self._line(ass, "Dialogue: 3")
            xs = [float(v) for v in re.findall(r"[mlb] ([\d.]+) ", line)]
            return max(xs) - min(xs)

        self.assertLessEqual(box_width(self._ass(hook_scale=2.5)), render.HOOK["max_w"] + 2 * render.HOOK["pad_x"] + 1,
                             "the scaled heading must still fit the frame")
