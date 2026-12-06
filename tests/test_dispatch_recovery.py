"""A job survives a worker that dies, and a dispatch that never arrives.

Goals.md G1.4 acceptance names lost dispatch, delayed retry, stale worker and cancellation mid-stage. The
mechanisms exist — a dispatch reservation with a timeout, and `recover_expired` with an attempt cap — but
none of them had a test, so a change to the lease arithmetic would have been invisible until production.

These are the failures that cost money and look like a hang to the creator: a job stuck at 40% forever, or
an attempt loop that never stops retrying.

Checked against a real PostgreSQL because the behaviour is in SQL: leases, `SKIP LOCKED` and conditional
updates cannot be proved against a fake.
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
    "postgresql://postgres:local_ci_only@127.0.0.1:55432/xoclip_g13",
)


def connect():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=5)


def clear_stale(conn):
    """Release anything an earlier run left expired.

    `recover_expired` is global by design and bounded by `limit`, so rows left behind by previous tests can
    consume the window and starve the row a test is actually checking.
    """
    conn.execute("""UPDATE xoclip.job_attempts SET status = 'failed', lease_token = NULL, lease_expires_at = NULL
                    WHERE status = 'running'
                      AND (lease_expires_at IS NULL OR lease_expires_at <= clock_timestamp())""")
    conn.execute("""UPDATE xoclip.jobs SET status = 'failed'
                    WHERE status = 'running'
                      AND NOT EXISTS (SELECT 1 FROM xoclip.job_attempts a
                                      WHERE a.job_id = jobs.id AND a.status = 'running')""")
    conn.commit()


def seed(conn):
    clear_stale(conn)
    user = uuid4()
    workspace = workspaces.ensure_personal(conn, user)["id"]
    conn.commit()
    return user, workspace


def queued_job(conn, workspace, user):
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
    return row["id"], row["attempt_id"]


def expire_lease(conn, attempt_id):
    """Push a lease into the past, which is what a dead worker leaves behind."""
    conn.execute(
        "UPDATE xoclip.job_attempts SET lease_expires_at = now() - interval '1 hour' WHERE id = %s",
        (attempt_id,),
    )
    conn.commit()


def running_job(conn, workspace, user):
    job, attempt = queued_job(conn, workspace, user)
    # claim() refuses a job that is not queued and moves it to running itself.
    claimed = attempts.claim(conn, job, attempt, lease_seconds=300)
    assert claimed is not None, "the fixture failed to claim the attempt"
    conn.commit()
    return job, attempt, claimed


class StaleWorkerTests(unittest.TestCase):
    def test_a_dead_worker_is_noticed_once_its_lease_expires(self):
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt, _ = running_job(conn, workspace, user)
            expire_lease(conn, attempt)
            attempts.recover_expired(conn, limit=10)
            status = conn.execute("SELECT status FROM xoclip.job_attempts WHERE id = %s",
                                  (attempt,)).fetchone()["status"]
            conn.rollback()
        self.assertNotEqual(status, "running", "the dead attempt was released")

    def test_a_live_lease_is_left_alone(self):
        # Recovering a healthy attempt would kill work that is still running.
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt, _ = running_job(conn, workspace, user)
            attempts.recover_expired(conn, limit=10)
            status = conn.execute("SELECT status FROM xoclip.job_attempts WHERE id = %s",
                                  (attempt,)).fetchone()["status"]
            conn.rollback()
        self.assertEqual(status, "running", "a live lease must not be released")

    def test_a_dead_worker_gets_a_retry_rather_than_failing_the_job(self):
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt, _ = running_job(conn, workspace, user)
            expire_lease(conn, attempt)
            attempts.recover_expired(conn, limit=10)
            status = conn.execute("SELECT status, stage FROM xoclip.jobs WHERE id = %s", (job,)).fetchone()
            count = conn.execute("SELECT count(*) AS n FROM xoclip.job_attempts WHERE job_id = %s",
                                 (job,)).fetchone()["n"]
            conn.rollback()
        self.assertEqual(status["status"], "queued")
        self.assertEqual(count, 2, "a second attempt was created")

    def test_the_attempt_count_is_capped(self):
        # An endless retry loop would drain the budget on a source that can never succeed.
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt, _ = running_job(conn, workspace, user)
            conn.execute("UPDATE xoclip.job_attempts SET attempt_no = 3 WHERE id = %s", (attempt,))
            conn.commit()
            expire_lease(conn, attempt)
            attempts.recover_expired(conn, limit=10)
            status = conn.execute("SELECT status FROM xoclip.jobs WHERE id = %s", (job,)).fetchone()["status"]
            conn.rollback()
        self.assertEqual(status, "failed")

    def test_a_cancelled_job_is_recovered_as_cancelled_not_retried(self):
        # Retrying a job the creator cancelled would charge them for work they stopped.
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt, _ = running_job(conn, workspace, user)
            conn.execute("UPDATE xoclip.jobs SET cancel_requested_at = now() WHERE id = %s", (job,))
            conn.commit()
            expire_lease(conn, attempt)
            attempts.recover_expired(conn, limit=10)
            status = conn.execute("SELECT status FROM xoclip.jobs WHERE id = %s", (job,)).fetchone()["status"]
            conn.rollback()
        self.assertEqual(status, "cancelled")


class LostDispatchTests(unittest.TestCase):
    def test_a_queued_attempt_is_reserved_for_sending(self):
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt = queued_job(conn, workspace, user)
            reserved = attempts.reserve_dispatch(conn, limit=10, attempt_id=attempt)
            conn.rollback()
        self.assertEqual([str(r["attempt_id"]) for r in reserved], [str(attempt)])

    def test_a_reservation_holds_the_attempt_off_for_a_window(self):
        # If the dispatcher never reports back, the reservation must expire rather than park the job forever.
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt = queued_job(conn, workspace, user)
            attempts.reserve_dispatch(conn, limit=10, attempt_id=attempt)
            again = attempts.reserve_dispatch(conn, limit=10, attempt_id=attempt)
            conn.rollback()
        self.assertEqual(again, [], "a second pass must not re-send it while reserved")

    def test_an_expired_reservation_makes_the_attempt_eligible_again(self):
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt = queued_job(conn, workspace, user)
            conn.execute("UPDATE xoclip.job_attempts SET dispatch_after = now() - interval '1 minute' WHERE id = %s",
                         (attempt,))
            conn.commit()
            again = attempts.reserve_dispatch(conn, limit=10, attempt_id=attempt)
            conn.rollback()
        self.assertEqual(len(again), 1, "a lost dispatch is retried after its window")

    def test_a_cancelled_job_is_never_dispatched(self):
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt = queued_job(conn, workspace, user)
            conn.execute("UPDATE xoclip.jobs SET cancel_requested_at = now() WHERE id = %s", (job,))
            conn.commit()
            reserved = attempts.reserve_dispatch(conn, limit=10, attempt_id=attempt)
            conn.rollback()
        self.assertEqual(reserved, [], "cancelled work must not reach the dispatcher")

    def test_acknowledgement_does_not_override_a_newer_claim(self):
        # A worker that started is the truth; a late acknowledgement from the original dispatch must not
        # push the attempt back into a waiting window.
        with connect() as conn:
            user, workspace = seed(conn)
            job, attempt = queued_job(conn, workspace, user)
            reservation = attempts.reserve_dispatch(conn, limit=10, attempt_id=attempt)[0]
            conn.execute("UPDATE xoclip.job_attempts SET status = 'running' WHERE id = %s", (attempt,))
            attempts.acknowledge_dispatch(conn, reservation)
            after = conn.execute("SELECT dispatch_after FROM xoclip.job_attempts WHERE id = %s",
                                 (attempt,)).fetchone()["dispatch_after"]
            conn.rollback()
        # Unchanged is the point: the guard is `status = 'queued'`, so a running attempt is left alone.
        self.assertEqual(after, reservation["dispatch_after"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
