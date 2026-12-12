"""The clips grid must show the SAVED EDIT, not the stale artifact row.

The owner: "when I save changes in quick edit and edit view it does not apply here in the video clips page. but it does
apply and sync in edit and quick edit."

Measured on the live workspace, clip01 at document revision 29:

    clip_artifacts.style  = "bounce"    clip_artifacts.layout = "blur"
    document caption_style = "onecalm"  document layout        = "zoom"

The grid rendered from `clip_artifacts`, which is only rewritten when an EXPORT finishes (`remakes.finish` updates
`object_key, start_seconds, end_seconds, title, style, layout, ...`). Editing and saving never touches it - the document
lives in `clip_edits`. So the card showed values from the last render, or from the original generation if it had never
been exported. `edit_status` was hardcoded `"original"`, so the card could not even say an edit existed.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.jobs import clip_card_extras


DOCUMENT = {
    "schema_version": 1,
    "segments": [{"source_start_us": 17_780_000, "source_end_us": 36_510_000, "output_start_us": 0}],
    "captions": {"hidden": ["w38"], "text": {}},
    "geometry": {"caption_style": "onecalm", "layout": "zoom", "aspect": "9:16"},
    "audio": {"gain_db": -13},
    "overlay": None, "source": {}, "marks": [],
}

# What the artifact row still says: the values from the last export (or the original generation).
ARTIFACT = {"start": 17.78, "end": 36.51, "size": 1024, "style": "bounce", "layout": "blur", "dimensions": {}}


class ClipCardShowsTheDocumentTests(unittest.TestCase):
    def test_the_card_reports_the_saved_caption_style(self):
        extras = clip_card_extras(dict(ARTIFACT), DOCUMENT)
        self.assertEqual(extras["style"], "onecalm",
                         "the card must show the saved document, or the grid disagrees with the editor")

    def test_the_card_reports_the_saved_layout(self):
        extras = clip_card_extras(dict(ARTIFACT), DOCUMENT)
        self.assertEqual(extras["layout"], "zoom")

    def test_the_card_reports_the_saved_hook(self):
        # The grid's first line IS the hook, so a card built from the artifact showed the heading from the last RENDER and
        # an edited heading was invisible exactly where a creator scans for it.
        doc = {**DOCUMENT, "hook": {"kind": "text", "text": "EDITED HEADING"}}
        self.assertEqual(clip_card_extras({"start": 0, "end": 1, "hook": "OLD HEADING"}, doc)["hook"], "EDITED HEADING")

    def test_a_document_without_a_hook_keeps_the_artifact_one(self):
        # A clip whose document predates the field must not LOSE its heading on the card.
        self.assertEqual(clip_card_extras({"start": 0, "end": 1, "hook": "ARTIFACT HEADING"}, DOCUMENT)["hook"],
                         "ARTIFACT HEADING")

    def test_the_card_says_an_edit_exists(self):
        self.assertEqual(clip_card_extras(dict(ARTIFACT), DOCUMENT)["edit_status"], "edited")

    def test_the_card_duration_reflects_a_removed_gap(self):
        # Two segments joined: 2 s + 2 s of source become 4 s of output. The artifact still says 20 s.
        doc = {
            "schema_version": 1,
            "segments": [{"source_start_us": 0, "source_end_us": 2_000_000, "output_start_us": 0},
                         {"source_start_us": 10_000_000, "source_end_us": 12_000_000, "output_start_us": 2_000_000}],
            "captions": {"hidden": [], "text": {}}, "geometry": {}, "audio": {},
            "overlay": None, "source": {}, "marks": [],
        }
        artifact = {"start": 0.0, "end": 12.0, "size": 99, "style": "bounce", "layout": "blur"}
        self.assertAlmostEqual(clip_card_extras(artifact, doc)["duration"], 4.0, places=2)

    def test_a_trimmed_clip_reports_its_new_length(self):
        doc = {"schema_version": 1,
               "segments": [{"source_start_us": 20_000_000, "source_end_us": 30_000_000, "output_start_us": 0}],
               "captions": {"hidden": [], "text": {}}, "geometry": {}, "audio": {},
               "overlay": None, "source": {}, "marks": []}
        artifact = {"start": 17.78, "end": 36.51, "size": 1, "style": "bounce", "layout": "blur"}
        self.assertAlmostEqual(clip_card_extras(artifact, doc)["duration"], 10.0, places=2)


class NoDocumentKeepsTheOldBehaviourTests(unittest.TestCase):
    """A clip nobody has edited must be exactly as before, byte for byte.

    Most clips have no document. Changing their cards would be a regression in a path that already works.
    """

    def test_no_document_means_original_and_artifact_values(self):
        extras = clip_card_extras(dict(ARTIFACT), None)
        self.assertEqual(extras["style"], "bounce")
        self.assertEqual(extras["layout"], "blur")
        self.assertEqual(extras["edit_status"], "original")
        self.assertAlmostEqual(extras["duration"], 18.73, places=2)

    def test_a_document_without_geometry_falls_back_to_the_artifact(self):
        doc = {"schema_version": 1,
               "segments": [{"source_start_us": 0, "source_end_us": 5_000_000, "output_start_us": 0}],
               "captions": {"hidden": [], "text": {}}, "geometry": {}, "audio": {},
               "overlay": None, "source": {}, "marks": []}
        extras = clip_card_extras(dict(ARTIFACT), doc)
        self.assertEqual(extras["style"], "bounce", "an empty document geometry must not blank the card")
        self.assertEqual(extras["layout"], "blur")
        self.assertEqual(extras["edit_status"], "edited", "but it IS edited, so say so")


if __name__ == "__main__":
    unittest.main(verbosity=2)
