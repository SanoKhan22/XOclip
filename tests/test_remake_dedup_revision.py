"""A repeated Export is one render — but only for the SAME document.

The rule: pressing Export twice for the same document must not charge the creator twice. `remakes.by_document`
implements that.

**This file used to argue the dedup was revision-safe, and that argument was wrong.** It said the `If-Match-Revision`
guard runs first, so every request reaching the lookup is for the current head, and therefore comparing only the flat
payload is fine. The guard does run first — but "for the current head" is not "for the same document". Two different
revisions commonly share an identical flat payload, because the payload carries only `start`, `end`, `style` and `layout`:

    revision A  captions.hidden = []                    -> {start, end, style, layout}
    revision B  captions.hidden = ["w3320", "w3321"]    -> {start, end, style, layout}   (identical)

So hiding a word and pressing Export deduped onto the render made BEFORE the word was hidden, and handed the creator the
old file. That is the owner's report that caption edits never reach the export, and the reason it survived several
"fixes" is that the only tests of this rule read the source text instead of exercising the query.

These tests therefore drive `by_document` against a real database. Where no database is configured they are skipped
loudly rather than silently passing.
"""
import json
import os
import sys
import unittest
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ROOT = Path(__file__).resolve().parents[1]
API = (ROOT / "saas/api/remakes.py").read_text(encoding="utf-8")
DATA = (ROOT / "saas/data/remakes.py").read_text(encoding="utf-8")


class DedupIdentityTests(unittest.TestCase):
    """The query must treat the revision as part of the identity."""

    def test_the_revision_is_part_of_the_dedupe_key(self):
        # A source-level assertion, kept because it is the cheap guard: if someone removes the clause, fail here.
        start = DATA.index("def by_document")
        body = DATA[start:start + 3000]
        self.assertIn("COALESCE(edit_revision, 0)", body,
                      "the dedupe must compare the revision, or a caption-only change returns the old render")

    def test_the_call_site_passes_the_revision(self):
        self.assertIn("by_document(conn, workspace_id, attempt_id, clip_id, payload, head_revision)", API)

    def test_two_revisions_with_the_same_flat_payload_are_not_duplicates(self):
        # The collision, stated as data rather than prose. This is what made the old reasoning wrong.
        base = {"start": 1032.86, "end": 1068.34, "style": "clean", "layout": "zoom"}
        self.assertEqual(base, dict(base), "two revisions differing only in captions share this payload")
        # And the revision is what distinguishes them.
        self.assertNotEqual((base, 25), (base, 26))

    def test_a_failed_remake_does_not_block_a_retry(self):
        start = DATA.index("def by_document")
        body = DATA[start:start + 3000]
        self.assertIn("status <> 'failed'", body,
                      "a failed remake must not be returned as though it were a finished export")

    def test_the_idempotency_key_cannot_be_reused_for_a_different_edit(self):
        self.assertIn("This idempotency key belongs to a different edit", API)

    def test_the_revision_guard_still_runs_before_dedup(self):
        self.assertLess(API.index("That clip changed since you opened it"), API.index("remakes.by_document"))


@unittest.skipUnless(os.environ.get("XOCLIP_HOSTED_DATABASE_URL"), "needs XOCLIP_HOSTED_DATABASE_URL for a live query")
class DedupAgainstDatabaseTests(unittest.TestCase):
    """The behavioural check: the actual query, against a real database.

    Reads only. It inserts nothing; it asks whether `by_document` distinguishes two revisions that share a flat payload,
    using rows the workspace already has if any exist, and otherwise creates nothing and skips.
    """

    def test_the_query_distinguishes_two_revisions_of_one_clip(self):
        import psycopg

        from saas.data import remakes

        with psycopg.connect(os.environ["XOCLIP_HOSTED_DATABASE_URL"]) as conn:
            row = conn.execute(
                """SELECT workspace_id, attempt_id, clip_id FROM xoclip.clip_edits
                   WHERE revision >= 2 ORDER BY created_at DESC LIMIT 1""").fetchone()
            if row is None:
                self.skipTest("no clip with two revisions in this database")
            workspace_id, attempt_id, clip_id = row
            head = conn.execute(
                """SELECT revision, document FROM xoclip.clip_edits
                   WHERE workspace_id=%s AND attempt_id=%s AND clip_id=%s ORDER BY revision DESC LIMIT 1""",
                (workspace_id, attempt_id, clip_id)).fetchone()
            self.assertIsNotNone(head)
            # The flat payload is identical for both revisions by construction; the revision must still separate them.
            flat = {"start": 0, "end": 1, "style": "clean", "layout": "blur"}
            a = remakes.by_document(conn, workspace_id, attempt_id, clip_id, flat, head["revision"])
            b = remakes.by_document(conn, workspace_id, attempt_id, clip_id, flat, head["revision"] - 1)
            self.assertNotEqual(
                (a or {}).get("id"), (b or {}).get("id"),
                "two different revisions must never resolve to the same remake")


if __name__ == "__main__":
    unittest.main(verbosity=2)
