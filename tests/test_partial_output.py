"""A job that rendered some clips before failing keeps them.

Goals.md G1.4 acceptance: "partial output", and the goal states "Projects support partial success when at
least one clip is playable."

This was broken despite the `outcome()` rule from an earlier slice reporting `partial` correctly. The rule
was right and the data never arrived: `finish()` publishes artifacts only when `status == "done"`, and the
worker calls `finish()` **without artifacts** on any failure, so clips already rendered were discarded. A
job that produced two usable clips out of five delivered nothing, and the creator was charged for the work.

Checked against a real PostgreSQL because the rule is enforced in SQL.
"""

import os
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

import psycopg
from psycopg.rows import dict_row

from saas.data import attempts, jobs, workspaces

DATABASE_URL = os.environ.get(
    "XOCLIP_HOSTED_DATABASE_URL",
    "postgresql://postgres:local_ci_only@127.0.0.1:55432/xoclip_ci3",
)


def connect():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=5)


def clear_stale(conn):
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


def clips(count, prefix):
    return [
        {"id": str(uuid4()), "key": f"{prefix}-{index}", "etag": "e", "size": 100,
         "title": f"clip {index}", "start": index * 30, "end": index * 30 + 30}
        for index in range(count)
    ]


def publish_count(conn, attempt_id):
    return conn.execute("SELECT count(*) AS n FROM xoclip.clip_artifacts WHERE attempt_id = %s",
                        (attempt_id,)).fetchone()["n"]


class PartialOutputTests(unittest.TestCase):
    def test_clips_rendered_before_a_failure_are_kept(self):
        # The defect this pins: finish() dropped them, so a nearly-successful job delivered nothing.
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.finish(conn, claim, "failed", "Could not save clips", artifacts=clips(2, "partial"))
            kept = publish_count(conn, attempt)
            conn.rollback()
        self.assertEqual(kept, 2)

    def test_the_job_still_reports_failed(self):
        # Keeping the clips must not make the job look successful; the outcome is "partial", not "complete".
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.finish(conn, claim, "failed", "Could not save clips", artifacts=clips(2, "p"))
            status = conn.execute("SELECT status FROM xoclip.jobs WHERE id = %s", (job,)).fetchone()["status"]
            conn.rollback()
        self.assertEqual(status, "failed")

    def test_a_failure_with_no_clips_keeps_nothing(self):
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.finish(conn, claim, "failed", "Render failed")
            kept = publish_count(conn, attempt)
            conn.rollback()
        self.assertEqual(kept, 0)

    def test_a_cancelled_job_keeps_what_it_had_already_rendered(self):
        # The creator pressed cancel; clips already finished are still theirs.
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            conn.execute("UPDATE xoclip.jobs SET cancel_requested_at = now() WHERE id = %s", (job,))
            conn.commit()
            attempts.finish(conn, claim, "cancelled", "Cancelled", artifacts=clips(1, "cancelled"))
            kept = publish_count(conn, attempt)
            conn.rollback()
        self.assertEqual(kept, 1)

    def test_successful_publish_is_unchanged(self):
        with connect() as conn:
            job, attempt, claim = running_job(conn)
            attempts.finish(conn, claim, "done", "Rendering complete", artifacts=clips(3, "done"))
            kept = publish_count(conn, attempt)
            conn.rollback()
        self.assertEqual(kept, 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
