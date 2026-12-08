"""G2.3.2: the edit document is validated, immutable in shape, and refuses what it cannot render.

Times are integer microseconds on a half-open [start, end) interval, because floating seconds accumulate rounding and a
boundary frame counted twice is a visible glitch. v1 rejects overlap outright rather than guessing what the creator meant.
"""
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
