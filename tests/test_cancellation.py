"""Cancelling stops the work, and finishing twice changes nothing.

Goals.md G1.4 acceptance names "cancellation during a later stage" and "terminal replay".

Both matter commercially: a cancel that arrives mid-render but is ignored charges the creator for work they
tried to stop, and a replayed terminal report that republishes artifacts could double-count a job.

Checked against a real PostgreSQL because the rules live in SQL and in lease-guarded updates, which a fake
would not exercise.
"""

import os
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

import psycopg
from psycopg.rows import dict_row

from saas.data import attempts, jobs, workspaces
from saas.data.attempts import CancellationRequested

DATABASE_URL = os.environ.get(
    "XOCLIP_HOSTED_DATABASE_URL",
    "postgresql://postgres:local_ci_only@127.0.0.1:55432/xoclip_g13",
)


def connect():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=5)


def clear_stale(conn):
    """Release anything an earlier run left expired, so recovery's window is not consumed by litter."""
    conn.execute("""UPDATE xoclip.job_attempts SET status = 'failed', lease_token = NULL, lease_expires_at = NULL
                    WHERE status = 'running'
                      AND (lease_expires_at IS NULL OR lease_expires_at <= clock_timestamp())""")
    conn.commit()


def running_job(conn):
    clear_stale(conn)
    user = uuid4()
    workspace = workspaces.ensure_personal(conn, user)["id"]
    source = uuid4()
    conn.execute(
        """INSERT INTO xoclip.upload_sessions
           (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status,
            object_etag, source_seconds)
           VALUES (%s, %s, %s, 'a.mp4', 100, %s, 'm', 'ready', 'e', 120)""",
        (source, workspace, user, str(source)),
    )
    row = jobs.create(conn, workspace, source, user, uuid4(), 120)
    conn.commit()
    claim = attempts.claim(conn, row["id"], row["attempt_id"], lease_seconds=300)
    assert claim is not None
    conn.commit()
    return row["id"], row["attempt_id"], claim


class MidStageCancellationTests(unittest.TestCase):
    def test_a_checkpoint_refuses_after_cancel(self):
        # A long render checks in repeatedly; any check after the cancel must stop the worker.
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            conn.execute("UPDATE xoclip.jobs SET cancel_requested_at = now() WHERE id = %s", (job,))
            conn.commit()
            with self.assertRaises(CancellationRequested):
                attempts.checkpoint(conn, claim, "Curating moments", 0.6, {})
            conn.rollback()

    def test_a_heartbeat_refuses_after_cancel(self):
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            conn.execute("UPDATE xoclip.jobs SET cancel_requested_at = now() WHERE id = %s", (job,))
            conn.commit()
            with self.assertRaises(CancellationRequested):
                attempts.heartbeat(conn, claim, lease_seconds=300)
            conn.rollback()

    def test_cancelling_after_the_work_finished_is_recorded_as_cancelled(self):
        # The worker reached the end but the creator pressed cancel first; the creator's intent wins.
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            conn.execute("UPDATE xoclip.jobs SET cancel_requested_at = now() WHERE id = %s", (job,))
            conn.commit()
            outcome = attempts.finish(conn, claim, "done", "Rendering complete")
            status = conn.execute("SELECT status FROM xoclip.jobs WHERE id = %s", (job,)).fetchone()["status"]
            conn.rollback()
        self.assertEqual(outcome, "cancelled")
        self.assertEqual(status, "cancelled")

    def test_an_uncancelled_checkpoint_still_works(self):
        # The refusal must be caused by the cancel, not by the checkpoint being broken.
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.checkpoint(conn, claim, "Curating moments", 0.6, {})
            stage = conn.execute("SELECT stage FROM xoclip.jobs WHERE id = %s", (job,)).fetchone()["stage"]
            conn.rollback()
        self.assertEqual(stage, "Curating moments")


class TerminalReplayTests(unittest.TestCase):
    def test_finishing_twice_does_not_publish_twice(self):
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.finish(conn, claim, "done", "Rendering complete")
            conn.commit()
            before = conn.execute("SELECT count(*) AS n FROM xoclip.clip_artifacts WHERE attempt_id = %s",
                                  (attempt,)).fetchone()["n"]
            # A replay arrives after the attempt is no longer live; the lease guard must refuse it.
            with self.assertRaises(Exception):
                attempts.finish(conn, claim, "done", "Rendering complete")
            after = conn.execute("SELECT count(*) AS n FROM xoclip.clip_artifacts WHERE attempt_id = %s",
                                 (attempt,)).fetchone()["n"]
            conn.rollback()
        self.assertEqual(before, after)

    def test_a_finished_job_reports_its_terminal_status(self):
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.finish(conn, claim, "failed", "Render failed")
            status = conn.execute("SELECT status FROM xoclip.jobs WHERE id = %s", (job,)).fetchone()["status"]
            conn.rollback()
        self.assertEqual(status, "failed")

    def test_a_finished_attempt_releases_its_lease(self):
        # A leaked lease keeps the attempt looking alive to recovery.
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.finish(conn, claim, "done", "Rendering complete")
            row = conn.execute("SELECT status, lease_token, lease_expires_at FROM xoclip.job_attempts WHERE id = %s",
                               (attempt,)).fetchone()
            conn.rollback()
        self.assertEqual(row["status"], "done")
        self.assertIsNone(row["lease_token"])
        self.assertIsNone(row["lease_expires_at"])

    def test_completing_marks_progress_finished(self):
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.finish(conn, claim, "done", "Rendering complete")
            progress = conn.execute("SELECT progress FROM xoclip.jobs WHERE id = %s", (job,)).fetchone()["progress"]
            conn.rollback()
        self.assertEqual(progress, 1)

    def test_a_failure_does_not_reset_progress_to_finished(self):
        # A failed job did not complete; showing 100% would contradict the status.
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.checkpoint(conn, claim, "Curating moments", 0.4, {})
            attempts.finish(conn, claim, "failed", "Render failed")
            progress = conn.execute("SELECT progress FROM xoclip.jobs WHERE id = %s", (job,)).fetchone()["progress"]
            conn.rollback()
        self.assertLess(progress, 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
