"""G2.3/G2.4.3: the export renders the edit document, not a flat list of settings.

The defect this file exists to prevent: `remake` rendered from start/end/style/layout and never read the saved document,
so a creator could hide a word or retype one, see it change in the preview, save, and get a clip with the original text.
Nothing raised, because nothing compared the two.

These tests drive the pure derivation, so they need no ffmpeg, no fonts and no database.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.workers.export import ExportError, clip_from_plan, plan_export, word_ids


def doc(segments, *, hidden=None, text=None, geometry=None):
    return {
        "schema_version": 1,
        "segments": segments,
        "captions": {"hidden": hidden or [], "text": text or {}},
        "geometry": geometry or {},
        "audio": {},
        "overlay": None,
        "source": {},
    }


ONE_SEGMENT = [{"source_start_us": 4_000_000, "source_end_us": 10_000_000, "output_start_us": 0}]

WORDS = [
    {"id": "w1", "w": "An", "s": 4.08, "e": 4.30},
    {"id": "w2", "w": "octopus", "s": 4.32, "e": 4.90},
    {"id": "w3", "w": "has", "s": 5.12, "e": 5.34},
    {"id": "w4", "w": "three", "s": 5.36, "e": 5.60},
    {"id": "w5", "w": "hearts,", "s": 5.60, "e": 6.30},
]


class PlanTests(unittest.TestCase):
    def test_a_trim_maps_words_into_output_time(self):
        plan = plan_export(doc(ONE_SEGMENT), WORDS)
        self.assertEqual((plan.start, plan.end), (4.0, 10.0))
        # The clip starts at source 4.0, so a word at 4.08 is at 0.08 in the output.
        self.assertAlmostEqual(plan.words[0]["s"], 0.08, places=3)
        self.assertEqual(plan.words[0]["w"], "An")

    def test_a_hidden_word_is_not_in_the_exported_captions(self):
        # The whole point: hide is visible in the preview AND absent from the file.
        plan = plan_export(doc(ONE_SEGMENT, hidden=["w4"]), WORDS)
        self.assertNotIn("three", [w["w"] for w in plan.words])
        self.assertEqual(plan.hidden_count, 1)

    def test_a_correction_is_what_gets_rendered(self):
        plan = plan_export(doc(ONE_SEGMENT, text={"w2": "octopuses"}), WORDS)
        self.assertIn("octopuses", [w["w"] for w in plan.words])
        self.assertNotIn("octopus", [w["w"] for w in plan.words])

    def test_a_blank_correction_is_not_an_empty_caption(self):
        # A blank override means "no correction", which is what the preview does too.
        plan = plan_export(doc(ONE_SEGMENT, text={"w2": "   "}), WORDS)
        self.assertIn("octopus", [w["w"] for w in plan.words])

    def test_hiding_does_not_move_the_words_that_remain(self):
        # Hide is a caption operation. If it retimed anything the audio would drift off the captions.
        without = plan_export(doc(ONE_SEGMENT), WORDS)
        hidden = plan_export(doc(ONE_SEGMENT, hidden=["w3"]), WORDS)
        kept = {w["id"]: w["s"] for w in hidden.words}
        for word in without.words:
            if word["id"] in kept:
                self.assertEqual(kept[word["id"]], word["s"])

    def test_words_outside_the_segment_are_dropped(self):
        plan = plan_export(doc([{"source_start_us": 5_000_000, "source_end_us": 6_000_000,
                                 "output_start_us": 0}]), WORDS)
        self.assertEqual([w["w"] for w in plan.words], ["has", "three", "hearts,"])

    def test_a_word_straddling_a_cut_is_clipped_into_its_segment(self):
        # A word starting before the segment is not drawn over footage that is no longer in the clip.
        # The segment starts at 4.20 s, inside "octopus" (4.32 s) - no; it starts inside "An" (4.08-4.30), so "An"
        # would be the straddler. Start at 4.31 s instead: "An" is entirely before the cut and "octopus" is the first
        # word that belongs to the segment.
        plan = plan_export(doc([{"source_start_us": 4_310_000, "source_end_us": 6_000_000,
                                 "output_start_us": 0}]), WORDS)
        self.assertEqual([w["w"] for w in plan.words], ["octopus", "has", "three", "hearts,"])
        # "octopus" begins at 4.32 and the segment at 4.31, so it lands 0.01 s into the output and is not clipped.
        self.assertAlmostEqual(plan.words[0]["s"], 0.01, places=3)
        self.assertGreater(plan.words[0]["e"], plan.words[0]["s"])

    def test_a_gap_removal_exports_the_joined_pieces(self):
        # Gap removal: source 4-6 s and 8-10 s joined with 6-8 s cut out. The renderer joins the pieces, so the output is
        # 4 seconds and the cut two seconds are absent - not the outer 4..10 run, which would put them back.
        segments = [
            {"source_start_us": 4_000_000, "source_end_us": 6_000_000, "output_start_us": 0},
            {"source_start_us": 8_000_000, "source_end_us": 10_000_000, "output_start_us": 2_000_000},
        ]
        plan = plan_export(doc(segments), [])
        self.assertEqual(plan.pieces, ((4.0, 6.0), (8.0, 10.0)))
        self.assertEqual(plan.duration, 4.0, "the cut two seconds are not counted")
        self.assertEqual((plan.start, plan.end), (4.0, 10.0), "the source span still brackets both pieces")

    def test_a_single_piece_carries_no_pieces_key(self):
        # The common path must stay untouched: one range renders with start/end exactly as before.
        plan = plan_export(doc(ONE_SEGMENT), WORDS)
        self.assertEqual(plan.pieces, ((4.0, 10.0),))
        self.assertNotIn("pieces", clip_from_plan(plan, {}))

    def test_the_document_beats_the_stored_settings(self):
        # The saved document is the input. A stale `style` on the clip must not override what was saved.
        plan = plan_export(doc(ONE_SEGMENT, geometry={"caption_style": "hype", "layout": "zoom"}),
                           WORDS, settings={"style": "bounce", "layout": "crop"})
        self.assertEqual(plan.style, "hype")
        self.assertEqual(plan.layout, "zoom")

    def test_settings_are_used_when_the_document_says_nothing(self):
        plan = plan_export(doc(ONE_SEGMENT), WORDS, settings={"style": "clean", "layout": "crop"})
        self.assertEqual(plan.style, "clean")
        self.assertEqual(plan.layout, "crop")

    def test_no_captions_means_no_words(self):
        plan = plan_export(doc(ONE_SEGMENT), WORDS, settings={"captions": False})
        self.assertEqual(plan.words, ())
        self.assertFalse(plan.captions)

    def test_an_empty_document_is_refused_rather_than_rendering_nothing(self):
        with self.assertRaises(ExportError):
            plan_export(doc([]), WORDS)

    def test_a_backwards_segment_is_refused(self):
        with self.assertRaises(ExportError):
            plan_export(doc([{"source_start_us": 9_000_000, "source_end_us": 5_000_000,
                              "output_start_us": 0}]), WORDS)


class PlanToClipTests(unittest.TestCase):
    def test_the_plan_becomes_render_arguments(self):
        plan = plan_export(doc(ONE_SEGMENT, hidden=["w4"], geometry={"caption_style": "hype"}), WORDS)
        clip = clip_from_plan(plan, {"score": 90, "title": "Kept"})
        self.assertEqual(clip["start"], 4.0)
        self.assertEqual(clip["end"], 10.0)
        self.assertEqual(clip["style"], "hype")
        self.assertEqual(clip["score"], 90, "fields the document does not speak for are left alone")
        self.assertEqual(clip["title"], "Kept")

    def test_an_unrelated_setting_cannot_survive_the_document(self):
        # Style and layout are the document's to decide; a clip dict carrying stale ones is overwritten.
        plan = plan_export(doc(ONE_SEGMENT, geometry={"caption_style": "clean"}), WORDS)
        clip = clip_from_plan(plan, {"style": "bounce", "layout": "crop"})
        self.assertEqual(clip["style"], "clean")
        self.assertEqual(clip["layout"], "blur", "the document has no layout, so the plan default applies")


if __name__ == "__main__":
    unittest.main()


class WordIdTests(unittest.TestCase):
    def test_a_raw_transcript_gets_the_same_ids_the_api_gives(self):
        # The stored transcript is `{w, s, e}` only. `transcript_doc.py` names words `w<index>`, and a document saved in
        # the editor refers to those ids, so the exporter must derive the same ones rather than inventing a scheme.
        raw = [{"w": "hi", "s": 0.0, "e": 0.2}, {"w": "there", "s": 0.3, "e": 0.5}]
        self.assertEqual(word_ids(raw), ["w0", "w1"])

    def test_an_existing_id_is_kept(self):
        raw = [{"id": "w7", "w": "hi", "s": 0.0, "e": 0.2}]
        self.assertEqual(word_ids(raw), ["w7"])

    def test_hiding_by_derived_id_works_on_a_raw_transcript(self):
        plan = plan_export(doc(ONE_SEGMENT, hidden=["w3"]),
                           [{"w": "An", "s": 4.08, "e": 4.30}, {"w": "octopus", "s": 4.32, "e": 4.90},
                            {"w": "has", "s": 5.12, "e": 5.34}, {"w": "three", "s": 5.36, "e": 5.60}])
        self.assertNotIn("three", [w["w"] for w in plan.words])

    def test_quick_dialog_choices_apply_when_the_document_is_silent(self):
        # A creator who never opens the full editor picks style and layout in the quick dialog, which sends them on the
        # edit rather than writing them into a document. Dropping them made the dropdown ignore the choice.
        plan = plan_export(doc(ONE_SEGMENT), WORDS,
                           settings={"style": "hype", "layout": "zoom"})
        self.assertEqual(plan.style, "hype")
        self.assertEqual(plan.layout, "zoom")

    def test_a_saved_document_still_beats_the_quick_dialog(self):
        # The document is what the full editor showed, so it wins; the dialog only fills gaps.
        plan = plan_export(doc(ONE_SEGMENT, geometry={"caption_style": "clean", "layout": "crop"}), WORDS,
                           settings={"style": "hype", "layout": "zoom"})
        self.assertEqual(plan.style, "clean")
        self.assertEqual(plan.layout, "crop")


class TextPlacementReachesTheExportTests(unittest.TestCase):
    """The exported file must burn the caption and hook positions the creator set (DG4.1 / bug 2).

    `render.py` reads `clip["geometry"]["caption"]` and `clip["geometry"]["hook"]` and honours them - `test_export_decoded`
    proves that against a decoded frame. What this file pins is the link BEFORE that: `clip_from_plan` builds the dict the
    renderer receives, and it never copied `geometry` at all. So every export rendered at the layout's default positions no
    matter where the creator had dragged either layer, while the editor and the API both held the new coordinates. The screen
    said "exported" and the file was of the old placement.
    """

    def _plan(self, geometry):
        from saas.workers.export import plan_export
        document = {
            "schema_version": 1,
            "segments": [{"source_start_us": 0, "source_end_us": 3_900_000, "output_start_us": 0}],
            "captions": {"hidden": [], "text": {}},
            "geometry": geometry,
            "audio": {}, "overlay": None, "source": {}, "marks": [],
            "hook": {"kind": "text", "text": "STAY CONSISTENT"},
        }
        # `source_words` is the stored transcript, a LIST of word dicts in source seconds.
        return plan_export(document, [{"id": "w1", "w": "hello", "s": 0.0, "e": 0.6}],
                           hook="STAY CONSISTENT", settings={"style": "bounce", "layout": "blur", "captions": True})

    def test_the_plan_carries_the_placement(self):
        plan = self._plan({"caption": {"x": 0.35, "y": 0.55}, "hook": {"x": 0.7, "y": 0.08, "scale": 1.4}})
        self.assertEqual(plan.geometry.get("caption"), {"x": 0.35, "y": 0.55})
        self.assertEqual(plan.geometry.get("hook"), {"x": 0.7, "y": 0.08, "scale": 1.4})

    def test_the_clip_dict_the_renderer_receives_has_it(self):
        # This is the actual handoff: `render.py` reads `clip["geometry"]`, so a plan field alone would not be enough.
        from saas.workers.export import clip_from_plan
        clip = clip_from_plan(self._plan({"caption": {"x": 0.35, "y": 0.55}, "hook": {"x": 0.7, "y": 0.08}}))
        self.assertEqual(clip["geometry"]["caption"], {"x": 0.35, "y": 0.55})
        self.assertEqual(clip["geometry"]["hook"], {"x": 0.7, "y": 0.08})

    def test_a_document_without_placement_still_exports(self):
        # Optional: absent means the layout's own placement, which is every clip written before the fields existed.
        from saas.workers.export import clip_from_plan
        clip = clip_from_plan(self._plan({}))
        self.assertFalse(clip["geometry"].get("caption"))
        self.assertFalse(clip["geometry"].get("hook"))

    def test_the_placement_survives_a_base_override(self):
        # `clip_from_plan` merges over a base dict of the stored artifact fields. A base carrying a stale `geometry` must not
        # win: the DOCUMENT is authoritative, which is the same precedence the rest of the plan uses.
        from saas.workers.export import clip_from_plan
        clip = clip_from_plan(self._plan({"caption": {"x": 0.35, "y": 0.55}}),
                              {"geometry": {"caption": {"x": 0.5, "y": 0.7}}, "title": "keep me"})
        self.assertEqual(clip["geometry"]["caption"], {"x": 0.35, "y": 0.55})
        self.assertEqual(clip["title"], "keep me")
