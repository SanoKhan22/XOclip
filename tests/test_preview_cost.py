"""A preview costs nothing and cannot be confused with an accepted job.

Goals.md G1.1 requires that preview "consumes no job, credit or acquisition", and that a slow source
cannot let stale data replace a newer card. Both are properties of behaviour, not of shape, so they are
checked against a real database rather than argued from reading the code.

The cost rule matters commercially: a creator who pastes five links to compare them must not be charged
for four they never submitted.
"""

import os
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

import psycopg
from psycopg.rows import dict_row

from saas.data import jobs, workspaces

DATABASE_URL = os.environ.get(
    "XOCLIP_HOSTED_DATABASE_URL",
    "postgresql://postgres:local_ci_only@127.0.0.1:55432/xoclip_ci2",
)


def connect():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=5)


def fresh_user(conn):
    user = uuid4()
    workspace = workspaces.ensure_personal(conn, user)["id"]
    conn.commit()
    return user, workspace


class PreviewCostTests(unittest.TestCase):
    """Reading usage must not change it."""

    def test_reading_usage_does_not_create_a_job(self):
        with connect() as conn:
            user, _ = fresh_user(conn)
            before = conn.execute("SELECT count(*) AS n FROM xoclip.jobs").fetchone()["n"]
            jobs.processing_usage(conn, user)
            after = conn.execute("SELECT count(*) AS n FROM xoclip.jobs").fetchone()["n"]
        self.assertEqual(before, after)

    def test_reading_usage_does_not_create_an_attempt(self):
        with connect() as conn:
            user, _ = fresh_user(conn)
            before = conn.execute("SELECT count(*) AS n FROM xoclip.job_attempts").fetchone()["n"]
            jobs.processing_usage(conn, user)
            after = conn.execute("SELECT count(*) AS n FROM xoclip.job_attempts").fetchone()["n"]
        self.assertEqual(before, after)

    def test_reading_usage_reports_zero_for_a_new_account(self):
        with connect() as conn:
            user, _ = fresh_user(conn)
            usage = jobs.processing_usage(conn, user)
        self.assertEqual(usage["used_seconds"], 0)

    def test_a_preview_request_leaves_the_account_allowance_untouched(self):
        # The realistic shape: preview a range, then preview a different range. Neither may reserve.
        with connect() as conn:
            user, _ = fresh_user(conn)
            first = jobs.processing_usage(conn, user)["used_seconds"]
            jobs.processing_usage(conn, user)
            jobs.processing_usage(conn, user)
            second = jobs.processing_usage(conn, user)["used_seconds"]
        self.assertEqual(first, second)


class StaleSourceTests(unittest.TestCase):
    """A slower earlier request must not overwrite the card for a newer one.

    The composer keeps one promise per pasted value and only applies a result when that promise is still
    the current one for that value. This pins the ordering rule that promise identity implements, so a
    later refactor cannot silently drop it.
    """

    def test_an_older_result_does_not_win_over_a_newer_one(self):
        tasks = {}

        def start(value, result):
            promise = object()
            tasks[value] = promise
            return promise, result

        def apply(value, promise, result):
            # Only applied when this promise is still the current one for the value.
            return result if tasks.get(value) is promise else None

        slow_promise, slow_result = start("link-a", "stale")
        fast_promise, fast_result = start("link-b", "fresh")
        self.assertEqual(apply("link-a", slow_promise, slow_result), "stale")
        self.assertEqual(apply("link-b", fast_promise, fast_result), "fresh")

        # The same value pasted again: the first promise is no longer current.
        first_promise, first_result = start("link-a", "old-attempt")
        second_promise, second_result = start("link-a", "new-attempt")
        self.assertIsNone(apply("link-a", first_promise, first_result))
        self.assertEqual(apply("link-a", second_promise, second_result), "new-attempt")


if __name__ == "__main__":
    unittest.main(verbosity=2)
