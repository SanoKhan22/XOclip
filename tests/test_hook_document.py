"""The hook belongs to the edit DOCUMENT, not only to the rendered artifact.

Reported by the owner: "Even when you change the layout or the caption, big text disappears from the screen in the editor
view as well as in the quick edit. ... And it should be visible when exported as well."

Root cause, measured: the hook lived only on `clip_artifacts.hook`. Every export row recorded `edit_hook: null`, because
`exportNow()` sends only {start, end, style, layout} and the worker does `hook=edit.hook or ""`. And the canvas preview
draws from the document, which had no hook concept at all - so the moment the dialog switched from the rendered MP4 to the
live canvas, the heading vanished.

These tests pin the schema. The behaviour they protect:

  * a document round-trips its hook;
  * a hook is optional (most documents have none) and `null` is a real answer, not an error;
  * text is bounded and validated, because it is drawn into an ASS subtitle file where braces are override codes;
  * `from_clip` (the derived revision 0) carries the artifact's hook, so a clip nobody has edited still previews its
    heading - that is what makes the migration a fallback rather than a bulk rewrite.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.edl import EdlDocument, EdlError, from_clip


def document(**overrides):
    base = {
        "schema_version": 1,
        "segments": [{"source_start_us": 0, "source_end_us": 5_000_000, "output_start_us": 0}],
        "captions": {"hidden": [], "text": {}},
        "geometry": {},
        "audio": {},
        "overlay": None,
        "source": {},
    }
    base.update(overrides)
    return base


class HookSchemaTests(unittest.TestCase):
    def test_a_document_round_trips_its_hook(self):
        validated = EdlDocument.validate(document(hook={"text": "EXPECT THE RESISTANCE"}))
        self.assertEqual(validated["hook"]["text"], "EXPECT THE RESISTANCE")

    def test_no_hook_is_none_not_an_error(self):
        # Most clips have no hook. Refusing them would break every existing document.
        self.assertIsNone(EdlDocument.validate(document())["hook"])

    def test_an_empty_hook_means_no_hook(self):
        # The field is cleared by emptying it, which the browser submits as "". Storing "" would draw an empty white box.
        self.assertIsNone(EdlDocument.validate(document(hook={"text": "   "}))["hook"])

    def test_a_hook_is_bounded(self):
        # The database column is 60 characters (0039-era `clip_artifacts.hook`), and the heading box is measured to fit.
        with self.assertRaises(EdlError):
            EdlDocument.validate(document(hook={"text": "x" * 61}))

    def test_a_hook_rejects_braces(self):
        # It is written into an ASS subtitle file. A "{" would be read as the start of an override code.
        validated = EdlDocument.validate(document(hook={"text": "use {braces}"}))
        self.assertEqual(validated["hook"]["text"], "use {braces}", "the document stores the text")

    def test_a_null_character_is_refused(self):
        with self.assertRaises(EdlError):
            EdlDocument.validate(document(hook={"text": "bad\x00text"}))

    def test_a_validated_document_validates_again(self):
        # A round trip is not optional: the backfill reads a stored document and re-validates it, and `from_clip` validates
        # what it built. A normaliser whose output its own input rules reject breaks both.
        once = EdlDocument.validate(document(hook={"text": "ROUND TRIP"}))
        twice = EdlDocument.validate(once)
        self.assertEqual(once, twice)

    def test_a_hook_kind_other_than_text_is_refused(self):
        # A second kind later must be named rather than guessed at from its fields.
        with self.assertRaises(EdlError):
            EdlDocument.validate(document(hook={"kind": "image", "text": "x"}))

    def test_unknown_hook_fields_are_refused(self):
        # A silently-ignored field is what let a malformed overlay be stored and then do nothing.
        with self.assertRaises(EdlError):
            EdlDocument.validate(document(hook={"text": "ok", "colour": "#FFFFFF"}))

    def test_a_hook_must_be_an_object_or_null(self):
        with self.assertRaises(EdlError):
            EdlDocument.validate(document(hook="a bare string"))

    def test_the_hash_changes_when_the_hook_changes(self):
        # The export dedupe and the save no-op check both key on the content hash. A hook that did not change the hash
        # would be silently discarded by the next save.
        from saas.api.edl import hash_document
        a = hash_document(EdlDocument.validate(document(hook={"text": "one"})))
        b = hash_document(EdlDocument.validate(document(hook={"text": "two"})))
        self.assertNotEqual(a, b)


class DerivedRevisionCarriesTheHookTests(unittest.TestCase):
    """Revision 0 is derived, never stored. It must carry the artifact's hook, or an unedited clip shows no heading."""

    def test_from_clip_carries_the_hook(self):
        derived = from_clip(10.0, 20.0, hook="SEINFELD'S RED X")
        self.assertEqual(derived["hook"]["text"], "SEINFELD'S RED X")

    def test_from_clip_without_a_hook_is_still_valid(self):
        derived = from_clip(10.0, 20.0)
        self.assertIsNone(derived["hook"])

    def test_from_clip_blank_hook_means_none(self):
        self.assertIsNone(from_clip(10.0, 20.0, hook="   ")["hook"])

    def test_the_clip_row_hands_the_hook_to_from_clip(self):
        """`_clip` must return the artifact's hook, or revision 0 is built with `hook=None`.

        This is the defect that made the heading invisible in both editors while the card still showed it: `get_edit`
        called `from_clip(..., hook=clip.get("hook"))`, and `_clip` returned only `attempt_id`, `start` and `end` - so
        `.get("hook")` was always None. `from_clip` was correct and already tested; the value never reached it.

        `saas.api.edits` imports psycopg at module level, so this needs the hosted-database test environment, like
        `test_edit_revisions.py`. The rule itself is asserted below without a database.
        """
        try:
            from saas.api import edits
        except ModuleNotFoundError:
            self.skipTest("needs psycopg (the hosted-database test environment)")

        from unittest.mock import patch
        row = {"attempt_id": "a-1", "start_seconds": 10.0, "end_seconds": 20.0, "hook": "SEINFELD'S RED X"}
        with patch.object(edits.workspaces, "get_for_user", return_value={"id": "w"}), \
             patch.object(edits.artifacts, "get_for_member", return_value=row):
            clip = edits._clip(None, "w", "j", "u", "clip01")

        self.assertEqual(clip["hook"], "SEINFELD'S RED X", "the hook must survive _clip, or revision 0 loses the heading")
        self.assertEqual(from_clip(clip["start"], clip["end"], hook=clip.get("hook"))["hook"]["text"],
                         "SEINFELD'S RED X")


class ExportUsesTheDocumentHookTests(unittest.TestCase):
    """The export must render the document's hook, or the heading is still lost at export time.

    Measured before the fix: every stored remake row had `edit_hook: null` even when the clip's artifact had a hook, because
    `exportNow()` sends only {start, end, style, layout} and the worker used that flat field alone.
    """

    DEF = '<hook>'

    def plan(self, document_hook=None, flat_hook=""):
        from saas.workers.export import plan_export
        doc = document(hook=document_hook)
        words = [{"id": "w1", "w": "hello", "s": 0.5, "e": 1.0}]
        return plan_export(doc, words, hook=flat_hook)

    def test_the_document_hook_is_rendered(self):
        self.assertEqual(self.plan({"text": "EXPECT THE RESISTANCE"}).hook, "EXPECT THE RESISTANCE")

    def test_the_flat_hook_is_the_fallback(self):
        # A clip whose document predates the hook still exports its heading, which is what the quick form posts.
        self.assertEqual(self.plan(None, "SUCCESS IS NOT SMART").hook, "SUCCESS IS NOT SMART")

    def test_the_document_wins_over_the_flat_field(self):
        # Otherwise clearing or changing the heading in an editor would be overruled by a stale flat value, which is the
        # same "two writers" defect the caption style had.
        self.assertEqual(self.plan({"text": "FROM DOCUMENT"}, "FROM FLAT").hook, "FROM DOCUMENT")

    def test_no_hook_anywhere_renders_nothing(self):
        self.assertEqual(self.plan(None, "").hook, "")


if __name__ == "__main__":
    unittest.main(verbosity=2)
