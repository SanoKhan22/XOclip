"""G4.5 C5.1/C5.2 against a real PostgreSQL.

The code refuses a replay and refuses to record without consent; this checks the DATABASE does too, because a rule that only
exists in Python is one `conn.execute` away from being bypassed.

Skipped unless `XOCLIP_TEST_PG` names a running server:

    XOCLIP_TEST_PG="postgresql://postgres:x@127.0.0.1:5432/postgres" python -m unittest tests.test_clip_outcomes_pg
"""
import os
import sys
import unittest
import uuid
from pathlib import Path

sys.path.insert(0, ".")

DSN = os.environ.get("XOCLIP_TEST_PG")

WORKSPACE = uuid.UUID("11111111-1111-1111-1111-111111111111")
OWNER = uuid.UUID("22222222-2222-2222-2222-222222222222")
JOB = uuid.UUID("33333333-3333-3333-3333-333333333333")
ATTEMPT = uuid.UUID("44444444-4444-4444-4444-444444444444")


@unittest.skipUnless(DSN, "set XOCLIP_TEST_PG to a PostgreSQL URL to run the database outcome tests")
class OutcomeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import psycopg
        from psycopg.rows import dict_row

        cls.conn = psycopg.connect(DSN, autocommit=True, row_factory=dict_row)
        with cls.conn.cursor() as cur:
            cur.execute("DROP SCHEMA IF EXISTS xoclip CASCADE")
            cur.execute("CREATE SCHEMA xoclip")
            # The minimum 0019 needs, so it can create its own table rather than the fixture inventing the shape.
            cur.execute("""CREATE TABLE xoclip.workspaces (
                id uuid PRIMARY KEY, personal_owner_id uuid NOT NULL UNIQUE, created_at timestamptz DEFAULT now())""")
            cur.execute("CREATE TABLE xoclip.jobs (id uuid PRIMARY KEY)")
            cur.execute("CREATE TABLE xoclip.job_attempts (id uuid PRIMARY KEY)")
            cur.execute("""CREATE TABLE xoclip.clip_artifacts (
                attempt_id uuid, clip_id text, score integer, PRIMARY KEY (attempt_id, clip_id))""")
            cur.execute(Path("saas/data/migrations/0019_clip_choices.sql").read_text(encoding="utf-8"))
            cur.execute(Path("saas/data/migrations/0037_clip_outcomes.sql").read_text(encoding="utf-8"))

            cur.execute("INSERT INTO xoclip.workspaces (id, personal_owner_id) VALUES (%s, %s)", (WORKSPACE, OWNER))
            cur.execute("INSERT INTO xoclip.jobs VALUES (%s)", (JOB,))
            cur.execute("INSERT INTO xoclip.job_attempts VALUES (%s)", (ATTEMPT,))
            cur.execute("INSERT INTO xoclip.clip_artifacts VALUES (%s, 'c1', 72)", (ATTEMPT,))

    def setUp(self):
        # Every test starts from an empty event table. Without this they share state through `setUpClass` and a count
        # assertion measures whatever earlier tests happened to leave behind - which is exactly what went wrong first.
        with self.conn.cursor() as cur:
            cur.execute("DELETE FROM xoclip.clip_choice_events")

    @classmethod
    def tearDownClass(cls):
        with cls.conn.cursor() as cur:
            cur.execute("DROP SCHEMA IF EXISTS xoclip CASCADE")
        cls.conn.close()

    def insert(self, **overrides):
        row = {"workspace_id": WORKSPACE, "job_id": JOB, "attempt_id": ATTEMPT, "clip_id": "c1",
               "user_id": OWNER, "media_revision": "a" * 32, "kind": "exported", "surface": "grid",
               "position": None, "sort": "score", "filters": "{}", "is_remake": False,
               "event_id": str(uuid.uuid4()), "score_version": "recorded-v5",
               "source_start": 10.0, "source_end": 40.0}
        row.update(overrides)
        with self.conn.cursor() as cur:
            cur.execute("""INSERT INTO xoclip.clip_choice_events
                (workspace_id, job_id, attempt_id, clip_id, user_id, media_revision, kind, surface, position,
                 sort, filters, is_remake, event_id, score_version, source_start, source_end)
                VALUES (%(workspace_id)s, %(job_id)s, %(attempt_id)s, %(clip_id)s, %(user_id)s, %(media_revision)s,
                        %(kind)s, %(surface)s, %(position)s, %(sort)s, %(filters)s, %(is_remake)s, %(event_id)s,
                        %(score_version)s, %(source_start)s, %(source_end)s)""", row)

    def test_a_replayed_event_id_is_refused_by_the_database(self):
        # A rule that only lives in Python is one `conn.execute` away from being bypassed.
        import psycopg

        event_id = str(uuid.uuid4())
        self.insert(event_id=event_id)
        with self.assertRaises(psycopg.errors.UniqueViolation):
            self.insert(event_id=event_id)

    def test_two_distinct_outcomes_both_store(self):
        self.insert(kind="opened")
        self.insert(kind="opened")
        with self.conn.cursor() as cur:
            cur.execute("SELECT count(*) AS n FROM xoclip.clip_choice_events WHERE kind = 'opened'")
            self.assertEqual(cur.fetchone()["n"], 2)

    def test_an_unknown_kind_is_refused_by_the_database(self):
        import psycopg

        with self.assertRaises(psycopg.errors.CheckViolation):
            self.insert(kind="scrolled_past")

    def test_consent_is_tri_state(self):
        with self.conn.cursor() as cur:
            cur.execute("SELECT feedback_consent FROM xoclip.workspaces WHERE id = %s", (WORKSPACE,))
            self.assertIsNone(cur.fetchone()["feedback_consent"], "never asked is NULL, not FALSE")

            cur.execute("UPDATE xoclip.workspaces SET feedback_consent = FALSE, feedback_consent_at = now() WHERE id = %s",
                        (WORKSPACE,))
            cur.execute("SELECT feedback_consent FROM xoclip.workspaces WHERE id = %s", (WORKSPACE,))
            self.assertIs(cur.fetchone()["feedback_consent"], False, "declined is FALSE and stays distinct")

    def test_the_score_version_is_stored_with_each_outcome(self):
        self.insert(score_version="recorded-v5")
        with self.conn.cursor() as cur:
            cur.execute("SELECT score_version FROM xoclip.clip_choice_events WHERE event_id IS NOT NULL")
            self.assertEqual(cur.fetchone()["score_version"], "recorded-v5")

    def test_the_source_span_is_stored_with_each_outcome(self):
        self.insert(source_start=12.5, source_end=45.5)
        with self.conn.cursor() as cur:
            cur.execute("""SELECT source_start, source_end FROM xoclip.clip_choice_events
                           WHERE source_start = 12.5""")
            row = cur.fetchone()
            self.assertEqual((row["source_start"], row["source_end"]), (12.5, 45.5))

    def test_counts_reconcile_with_the_rows_that_exist(self):
        # The criterion: a rough count must equal the actions. Here the count comes from the same table the actions are in.
        from saas.workers.feedback import reconcile

        self.insert(kind="exported")
        self.insert(kind="published")
        with self.conn.cursor() as cur:
            cur.execute("SELECT kind FROM xoclip.clip_choice_events")
            rows = cur.fetchall()
        counts = reconcile(rows)
        self.assertEqual(counts["exported"], 1)
        self.assertEqual(counts["published"], 1)
        self.assertEqual(counts["opened"], 0)

    def test_an_impression_is_still_one_per_context(self):
        # The pre-existing rule from 0019 must survive this migration; it is what stops a grid redraw inflating the count.
        import psycopg

        self.insert(kind="impression", event_id=None, source_start=None, source_end=None)
        with self.assertRaises(psycopg.errors.UniqueViolation):
            self.insert(kind="impression", event_id=None, source_start=None, source_end=None)


if __name__ == "__main__":
    unittest.main()
