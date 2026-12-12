"""The hook backfill must be idempotent and must never rewrite a stored revision.

Its job: clips whose stored document predates `document.hook` still have their heading only on `clip_artifacts.hook`, so
they read as "no hook" in both editors and in the export. The repair APPENDS a revision rather than editing one in place,
because a revision is an immutable record of what a creator saved and `content_hash` is derived from its document.

These tests cover the decision, not the SQL: `needs()` is where "should this clip be touched" lives, and getting it wrong
either leaves headings invisible or appends duplicate revisions on every run.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.maintenance.hook_backfill import MIGRATION_LABEL, needs


class NeedsTests(unittest.TestCase):
    def test_a_document_without_the_field_needs_it(self):
        # The whole population being repaired: documents saved before the field existed.
        self.assertTrue(needs("EXPECT THE RESISTANCE", {"schema_version": 1, "geometry": {}}))

    def test_a_document_with_null_hook_needs_it(self):
        self.assertTrue(needs("EXPECT THE RESISTANCE", {"hook": None}))

    def test_a_document_that_already_has_it_is_skipped(self):
        # Idempotency: a second run must not append a second revision.
        self.assertFalse(needs("SUCCESS IS NOT SMART", {"hook": {"kind": "text", "text": "SUCCESS IS NOT SMART"}}))

    def test_whitespace_around_the_heading_does_not_create_a_duplicate(self):
        # The artifact column may hold padding; the document stores it trimmed. Comparing raw would append on every run.
        self.assertFalse(needs("  THE 90-91 RULE ", {"hook": {"kind": "text", "text": "THE 90-91 RULE"}}))

    def test_a_different_heading_needs_the_new_one(self):
        # The artifact is what the last RENDER used; the document is what the creator last saved. When they disagree the
        # document is the newer truth, but here the document has none at all, so the artifact's is the only heading there is.
        self.assertTrue(needs("NEW HEADING", {"hook": {"kind": "text", "text": ""}}))

    def test_an_empty_artifact_heading_needs_nothing(self):
        # A clip with no heading must not gain an empty white box.
        self.assertFalse(needs("", {}))
        self.assertFalse(needs("   ", {}))

    def test_the_label_identifies_the_migration(self):
        # So a later reader can tell an automated repair from something a creator did.
        self.assertEqual(MIGRATION_LABEL, "hook migration")


class DocumentShapeTests(unittest.TestCase):
    """What the repair writes must be a document the API accepts, or the clip becomes unopenable."""

    def test_the_appended_document_carries_the_heading_and_still_validates(self):
        from saas.api.edl import EdlDocument

        document = {
            "schema_version": 1,
            "segments": [{"source_start_us": 0, "source_end_us": 5_000_000, "output_start_us": 0}],
            "captions": {"hidden": [], "text": {}},
            "geometry": {"layout": "crop", "caption_style": "hype"},
            "audio": {},
            "overlay": None,
            "source": {},
            "hook": {"kind": "text", "text": "EXPECT THE RESISTENCE"},
        }
        validated = EdlDocument.validate(document)
        self.assertEqual(validated["hook"]["text"], "EXPECT THE RESISTENCE")
        # The heading must not disturb the settings around it.
        self.assertEqual(validated["geometry"]["layout"], "crop")
        self.assertEqual(validated["geometry"]["caption_style"], "hype")
        self.assertEqual(len(validated["segments"]), 1)

    def test_an_over_long_artifact_heading_is_refused_rather_than_truncated(self):
        # Truncating would silently change what the creator's heading says. A refusal is reported and skipped.
        from saas.api.edl import EdlDocument, EdlError

        document = {
            "schema_version": 1,
            "segments": [{"source_start_us": 0, "source_end_us": 5_000_000, "output_start_us": 0}],
            "captions": {"hidden": [], "text": {}},
            "geometry": {}, "audio": {}, "overlay": None, "source": {},
            "hook": {"kind": "text", "text": "x" * 61},
        }
        with self.assertRaises(EdlError):
            EdlDocument.validate(document)


if __name__ == "__main__":
    unittest.main(verbosity=2)
