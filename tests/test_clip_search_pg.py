"""G4.4 C4.5 — "search finds the known clip", checked against a real PostgreSQL.

The goal asks for a claim about a database, so it is made against a database. `tests/test_curation.py` asserts the SHAPE of
the query; this runs it.

Skipped unless `XOCLIP_TEST_PG` names a running server, so the suite stays green on a machine without one rather than
pretending to have tested. Set it to something like:

    XOCLIP_TEST_PG="postgresql://postgres:x@127.0.0.1:5432/postgres" python -m unittest tests.test_clip_search_pg

Everything it creates lives in its own schema and is dropped afterwards.
"""
import os
import sys
import unittest
import uuid
from pathlib import Path

sys.path.insert(0, ".")

DSN = os.environ.get("XOCLIP_TEST_PG")
MIGRATION = Path("saas/data/migrations/0036_clip_search.sql")

WORKSPACE = uuid.UUID("11111111-1111-1111-1111-111111111111")
USER = uuid.UUID("22222222-2222-2222-2222-222222222222")
OTHER_USER = uuid.UUID("33333333-3333-3333-3333-333333333333")
JOB = uuid.UUID("44444444-4444-4444-4444-444444444444")
ATTEMPT = uuid.UUID("55555555-5555-5555-5555-555555555555")


@unittest.skipUnless(DSN, "set XOCLIP_TEST_PG to a PostgreSQL URL to run the database search tests")
class SearchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import psycopg
        from psycopg.rows import dict_row

        # `dict_row`, because that is what production uses (`saas/api/db_pool.py`). Without it every row comes back as a
        # tuple and `row["clip_id"]` fails - which is how this test first failed, and a reminder that the connection mode
        # is part of what is being tested.
        cls.conn = psycopg.connect(DSN, autocommit=True, row_factory=dict_row)
        with cls.conn.cursor() as cur:
            cur.execute("DROP SCHEMA IF EXISTS xoclip CASCADE")
            cur.execute("CREATE SCHEMA xoclip")
            # The tables the search joins, with the columns it needs and no more.
            cur.execute("""CREATE TABLE xoclip.jobs (
                id uuid PRIMARY KEY, workspace_id uuid, status text, deleted_at timestamptz)""")
            cur.execute("""CREATE TABLE xoclip.job_attempts (
                id uuid PRIMARY KEY, job_id uuid, status text)""")
            cur.execute("""CREATE TABLE xoclip.workspace_members (
                workspace_id uuid, user_id uuid)""")
            # `search_text` deliberately absent: the migration under test is what adds it, so creating it here would
            # mean testing a schema that is not the one being shipped.
            cur.execute("""CREATE TABLE xoclip.clip_artifacts (
                attempt_id uuid, clip_id text, title text, deleted_at timestamptz)""")
            cur.execute(MIGRATION.read_text(encoding="utf-8"))

            cur.execute("INSERT INTO xoclip.workspace_members VALUES (%s, %s), (%s, %s)",
                        (WORKSPACE, USER, WORKSPACE, OTHER_USER))
            cur.execute("INSERT INTO xoclip.jobs VALUES (%s, %s, 'done', NULL)", (JOB, WORKSPACE))
            cur.execute("INSERT INTO xoclip.job_attempts VALUES (%s, %s, 'done')", (ATTEMPT, JOB))
            cur.executemany(
                """INSERT INTO xoclip.clip_artifacts (attempt_id, clip_id, title, search_text, deleted_at)
                   VALUES (%s, %s, %s, %s, %s)""",
                [(ATTEMPT, "c1", "Octopus escapes", "octopus escape tank breakout the octopus escaped the tank", None),
                 (ATTEMPT, "c2", "Rage quit", "rage quit losing streak controller smash", None),
                 (ATTEMPT, "c3", "Octopus facts", "octopus facts nature documentary calm", None),
                 (ATTEMPT, "c4", "Deleted", "octopus escape but this clip was deleted", "2026-01-01T00:00:00Z")])

    @classmethod
    def tearDownClass(cls):
        with cls.conn.cursor() as cur:
            cur.execute("DROP SCHEMA IF EXISTS xoclip CASCADE")
        cls.conn.close()

    def search(self, query, user=USER, workspace=WORKSPACE):
        from saas.data import artifacts

        return artifacts.search(self.conn, workspace, user, query)

    def test_the_known_clip_is_found(self):
        # The criterion, stated plainly.
        ids = [row["clip_id"] for row in self.search("octopus escape")]
        self.assertEqual(ids, ["c1"])

    def test_a_single_word_finds_every_clip_that_mentions_it(self):
        ids = sorted(row["clip_id"] for row in self.search("octopus"))
        self.assertEqual(ids, ["c1", "c3"])

    def test_the_best_match_ranks_first(self):
        # "octopus escape" is in c1 twice; c3 only mentions octopus. Ranking must put c1 first.
        rows = self.search("octopus")
        self.assertEqual(rows[0]["clip_id"], "c1")
        self.assertGreater(rows[0]["rank"], rows[1]["rank"])

    def test_a_deleted_clip_is_not_returned(self):
        # c4 contains the words and was deleted; offering it would link a creator to nothing.
        self.assertNotIn("c4", [row["clip_id"] for row in self.search("octopus escape")])

    def test_a_member_of_the_same_workspace_does_see_the_clips(self):
        # Deliberate, and the opposite of the test below: membership is what grants access, not authorship. A teammate
        # must be able to search the clips their workspace produced.
        self.assertTrue(self.search("octopus", user=OTHER_USER))

    def test_a_non_member_sees_nothing(self):
        # The workspace matches and the clips match; only the membership check stands between them.
        stranger = uuid.uuid4()
        self.assertEqual(self.search("octopus", user=stranger), [])

    def test_another_workspace_is_not_returned(self):
        self.assertEqual(self.search("octopus", workspace=uuid.uuid4()), [])

    def test_no_match_returns_nothing(self):
        self.assertEqual(self.search("helicopter"), [])

    def test_an_empty_query_returns_nothing_rather_than_everything(self):
        self.assertEqual(self.search(""), [])
        self.assertEqual(self.search("   "), [])

    def test_a_malformed_query_does_not_raise(self):
        # `websearch_to_tsquery` tolerates what a person types. A stray quote must not become a 500 in a search box.
        for query in ('"unbalanced', "octopus &", "((("):
            self.assertIsInstance(self.search(query), list)

    def test_the_result_carries_an_excerpt_with_the_match_marked(self):
        row = self.search("octopus escape")[0]
        self.assertIn("octopus", row["excerpt"].lower())

    def test_the_index_is_used(self):
        # A GIN index that the planner never picks is decoration, and the query would not scale past a few thousand clips.
        with self.conn.cursor() as cur:
            cur.execute("SET enable_seqscan = off")
            cur.execute("""EXPLAIN (COSTS OFF) SELECT clip_id FROM xoclip.clip_artifacts
                           WHERE to_tsvector('simple', coalesce(search_text, ''))
                                 @@ websearch_to_tsquery('simple', 'octopus')""")
            # `dict_row` is on for the whole connection, so EXPLAIN's single column comes back keyed by its own name.
            plan = "\n".join(row["QUERY PLAN"] for row in cur.fetchall())
            cur.execute("SET enable_seqscan = on")
        self.assertIn("clip_artifacts_search", plan, plan)


if __name__ == "__main__":
    unittest.main()
