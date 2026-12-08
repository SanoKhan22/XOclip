"""G2.3.4-G2.3.7: head, save, idempotent replay, checkpoints and restore.

These are database behaviours, so the tests are live against Supabase rather than mocked. They are skipped when no
database is configured so the suite still runs offline.
"""
import os
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

DSN = os.environ.get("XOCLIP_HOSTED_DATABASE_URL")
sys.path.insert(0, "tests")


@unittest.skipUnless(DSN, "needs XOCLIP_HOSTED_DATABASE_URL")
class EditRevisionTests(unittest.TestCase):
    """Exercises the real storage rules against a real database."""

    def setUp(self):
        import psycopg
        from psycopg.rows import dict_row
        self.conn = psycopg.connect(DSN, row_factory=dict_row)
        self.workspace = self.conn.execute(
            """SELECT j.workspace_id, a.id AS attempt_id, c.clip_id
               FROM xoclip.clip_artifacts c
               JOIN xoclip.job_attempts a ON a.id = c.attempt_id
               JOIN xoclip.jobs j ON j.id = a.job_id
               WHERE j.deleted_at IS NULL LIMIT 1""").fetchone()
        if self.workspace is None:
            self.skipTest("no clip artifact available")

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def _save(self, revision, parent=None, label=None, document=None):
        from saas.api.edl import from_clip, hash_document
        from saas.data import edits
        doc = document or from_clip(1.0, 5.0)
        w, a, c = self.workspace["workspace_id"], self.workspace["attempt_id"], self.workspace["clip_id"]
        return edits.insert(self.conn, w, a, c, revision=revision, parent_revision=parent, document=doc,
                            content_hash=hash_document(doc), mutation_id=uuid4(), label=label,
                            created_by=uuid4())

    def test_the_head_is_the_highest_revision(self):
        from saas.data import edits
        first = self._save(1)
        second = self._save(2, parent=1)
        w, a, c = self.workspace["workspace_id"], self.workspace["attempt_id"], self.workspace["clip_id"]
        head = edits.head(self.conn, w, a, c)
        self.assertEqual(head["revision"], 2)
        self.assertEqual(head["document"], second["document"])
        self.assertNotEqual(head["revision"], first["revision"])

    def test_a_duplicate_revision_number_is_refused_by_the_database(self):
        # Two writers computing the same next revision must not both win; the race is the thing being prevented.
        import psycopg
        self._save(1)
        with self.assertRaises(psycopg.errors.UniqueViolation):
            self._save(1)

    def test_a_revision_cannot_be_updated(self):
        # Append-only is enforced by the grant, not by convention.
        import psycopg
        from saas.data import edits
        self._save(1)
        w, a, c = self.workspace["workspace_id"], self.workspace["attempt_id"], self.workspace["clip_id"]
        with self.assertRaises(psycopg.errors.InsufficientPrivilege):
            self.conn.execute("UPDATE xoclip.clip_edits SET label = 'x' WHERE workspace_id = %s", (w,))
        self.assertIsNotNone(edits.head(self.conn, w, a, c))

    def test_a_revision_cannot_be_deleted(self):
        import psycopg
        self._save(1)
        with self.assertRaises(psycopg.errors.InsufficientPrivilege):
            self.conn.execute("DELETE FROM xoclip.clip_edits")

    def test_a_mutation_id_resolves_to_the_revision_it_created(self):
        # This is what makes a timed-out save safe to retry.
        from saas.api.edl import from_clip, hash_document
        from saas.data import edits
        doc = from_clip(2.0, 6.0)
        mutation = uuid4()
        w, a, c = self.workspace["workspace_id"], self.workspace["attempt_id"], self.workspace["clip_id"]
        made = edits.insert(self.conn, w, a, c, revision=1, parent_revision=0, document=doc,
                            content_hash=hash_document(doc), mutation_id=mutation, label=None, created_by=uuid4())
        found = edits.by_mutation(self.conn, w, mutation)
        self.assertEqual(found["revision"], made["revision"])
        self.assertEqual(found["content_hash"], made["content_hash"])

    def test_the_same_mutation_id_cannot_be_reused_for_a_following_revision(self):
        import psycopg
        from saas.api.edl import from_clip, hash_document
        from saas.data import edits
        w, a, c = self.workspace["workspace_id"], self.workspace["attempt_id"], self.workspace["clip_id"]
        mutation = uuid4()
        doc = from_clip(3.0, 7.0)
        edits.insert(self.conn, w, a, c, revision=1, parent_revision=0, document=doc,
                     content_hash=hash_document(doc), mutation_id=mutation, label=None, created_by=uuid4())
        with self.assertRaises(psycopg.errors.UniqueViolation):
            edits.insert(self.conn, w, a, c, revision=2, parent_revision=1, document=doc,
                         content_hash=hash_document(doc), mutation_id=mutation, label=None, created_by=uuid4())

    def test_revisions_list_newest_first(self):
        from saas.data import edits
        self._save(1)
        self._save(2, parent=1)
        w, a, c = self.workspace["workspace_id"], self.workspace["attempt_id"], self.workspace["clip_id"]
        listed = edits.revisions(self.conn, w, a, c)
        self.assertEqual([r["revision"] for r in listed][:2], [2, 1])

    def test_a_labelled_revision_is_findable(self):
        from saas.data import edits
        self._save(1, label="before captions")
        w, a, c = self.workspace["workspace_id"], self.workspace["attempt_id"], self.workspace["clip_id"]
        found = [r for r in edits.revisions(self.conn, w, a, c) if r["label"]]
        self.assertEqual(found[0]["label"], "before captions")

    def test_restoring_creates_a_new_revision_rather_than_rewriting_history(self):
        # Restore is an append: the document of revision 3 equals revision 1, and revision 2 still exists.
        from saas.data import edits
        first = self._save(1)
        self._save(2, parent=1)
        restored = self._save(3, parent=2, document=first["document"])
        w, a, c = self.workspace["workspace_id"], self.workspace["attempt_id"], self.workspace["clip_id"]
        allthree = edits.revisions(self.conn, w, a, c)
        self.assertEqual([r["revision"] for r in allthree][:3], [3, 2, 1])
        self.assertEqual(restored["content_hash"], first["content_hash"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
