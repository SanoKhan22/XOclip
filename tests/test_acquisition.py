"""An acquired Twitch VOD becomes one ready source row, or fails with a reason.

Goals.md G1.3 / TWITCH-VOD-PLAN.md order-of-work step 2. The point of this slice is that an acquired VOD and an
uploaded file converge on **one** job contract: both end up as a `ready` row in `upload_sessions` with an
object key and a measured duration, so nothing downstream needs to know which path produced it.

What this pins down:
  * a successful acquisition marks the row ready with the real duration and etag;
  * a failure marks it failed **with a reason**, so the dashboard can say why rather than showing a spinner;
  * a failed row stays retryable, which the schema's partial index already allows;
  * the caller cannot accidentally settle a row that is no longer pending, so a late worker cannot overwrite a
    cancellation;
  * a source that is too long is refused before any download is attempted.
"""

import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

sys.path.insert(0, ".")

import psycopg
from psycopg.rows import dict_row

from saas.data import workspaces
from saas.workers import acquire

DATABASE_URL = os.environ.get(
    "XOCLIP_HOSTED_DATABASE_URL",
    "postgresql://postgres:local_ci_only@127.0.0.1:55432/xoclip_ci3",
)


def connect():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=5)


def pending_source(conn, *, seconds=600, ref="123456789"):
    user = uuid4()
    workspace = workspaces.ensure_personal(conn, user)["id"]
    source = uuid4()
    conn.execute(
        """INSERT INTO xoclip.upload_sessions
           (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status,
            source_kind, source_ref, source_seconds)
           VALUES (%s, %s, %s, 'vod.mp4', 0, %s, NULL, 'pending', 'twitch_vod', %s, %s)""",
        (source, workspace, user, str(source), ref, seconds),
    )
    conn.commit()
    return source, workspace, user


class FakeStore:
    def __init__(self):
        self.puts = []

    def put_artifact(self, key, path):
        self.puts.append((key, Path(path).name))
        return "etag-abc", 1234


def fake_prepare(seconds=600, fail=None):
    def prepare(video_id, directory, *, expected_seconds, max_seconds, timeout=180, **kwargs):
        if fail:
            raise fail
        target = Path(directory) / "source.mp4"
        target.write_bytes(b"not really a video")
        return target, seconds
    return prepare


class AcquisitionTests(unittest.TestCase):
    def test_a_successful_acquisition_marks_the_row_ready(self):
        with connect() as conn:
            source, workspace, user = pending_source(conn)
            store = FakeStore()
            outcome = acquire.acquire(conn, store, source, prepare=fake_prepare(600), max_seconds=21_600)
            row = conn.execute("SELECT status, source_seconds, object_etag FROM xoclip.upload_sessions "
                               "WHERE id = %s", (source,)).fetchone()
            conn.rollback()
        self.assertEqual(outcome, "ready")
        self.assertEqual(row["status"], "ready")
        self.assertEqual(row["source_seconds"], 600)
        self.assertEqual(row["object_etag"], "etag-abc")

    def test_the_acquired_media_is_uploaded_under_the_source_key(self):
        # The key must match the row's object_key, so the existing preview and render paths find it.
        with connect() as conn:
            source, workspace, user = pending_source(conn)
            store = FakeStore()
            acquire.acquire(conn, store, source, prepare=fake_prepare(), max_seconds=21_600)
            conn.rollback()
        self.assertEqual(len(store.puts), 1)
        self.assertEqual(store.puts[0][0], str(source))

    def test_a_failed_acquisition_records_a_reason(self):
        with connect() as conn:
            source, workspace, user = pending_source(conn)
            outcome = acquire.acquire(conn, FakeStore(), source, max_seconds=21_600,
                                      prepare=fake_prepare(fail=RuntimeError("Twitch media could not be prepared.")))
            row = conn.execute("SELECT status, acquisition_reason FROM xoclip.upload_sessions WHERE id = %s",
                               (source,)).fetchone()
            conn.rollback()
        self.assertEqual(outcome, "failed")
        self.assertEqual(row["status"], "rejected")
        self.assertTrue(row["acquisition_reason"])

    def test_the_reason_does_not_leak_internal_detail(self):
        # The reason is shown to a creator; an exception repr can carry a URL or a filesystem path.
        with connect() as conn:
            source, workspace, user = pending_source(conn)
            acquire.acquire(conn, FakeStore(), source, max_seconds=21_600,
                            prepare=fake_prepare(fail=RuntimeError("/tmp/private/secret-token")))
            reason = conn.execute("SELECT acquisition_reason FROM xoclip.upload_sessions WHERE id = %s",
                                  (source,)).fetchone()["acquisition_reason"]
            conn.rollback()
        self.assertNotIn("private", reason)
        self.assertNotIn("secret-token", reason)

    def test_a_source_over_the_limit_is_refused_before_downloading(self):
        # The plan says reject rather than clamp, and the check must happen before any bytes move.
        with connect() as conn:
            source, workspace, user = pending_source(conn, seconds=21_601)
            store = FakeStore()
            outcome = acquire.acquire(conn, store, source, prepare=fake_prepare(), max_seconds=21_600)
            conn.rollback()
        self.assertEqual(outcome, "failed")
        self.assertEqual(store.puts, [], "nothing was downloaded")

    def test_a_late_worker_cannot_reopen_a_cancelled_source(self):
        # A worker that finishes after the creator abandoned the row must not mark it ready.
        with connect() as conn:
            source, workspace, user = pending_source(conn)
            conn.execute("UPDATE xoclip.upload_sessions SET status = 'expired' WHERE id = %s", (source,))
            conn.commit()
            store = FakeStore()
            outcome = acquire.acquire(conn, store, source, prepare=fake_prepare(), max_seconds=21_600)
            row = conn.execute("SELECT status FROM xoclip.upload_sessions WHERE id = %s", (source,)).fetchone()
            conn.rollback()
        self.assertEqual(outcome, "skipped")
        self.assertEqual(row["status"], "expired")
        self.assertEqual(store.puts, [])

    def test_acquiring_twice_is_harmless(self):
        with connect() as conn:
            source, workspace, user = pending_source(conn)
            store = FakeStore()
            acquire.acquire(conn, store, source, prepare=fake_prepare(), max_seconds=21_600)
            again = acquire.acquire(conn, store, source, prepare=fake_prepare(), max_seconds=21_600)
            conn.rollback()
        self.assertEqual(again, "skipped")
        self.assertEqual(len(store.puts), 1, "the media was uploaded once")


class LimitTests(unittest.TestCase):
    def test_the_documented_maximum_is_six_hours(self):
        # The number recorded in TWITCH-VOD-PLAN.md's answered pricing questions.
        self.assertEqual(acquire.MAX_SOURCE_SECONDS, 6 * 60 * 60)


if __name__ == "__main__":
    unittest.main(verbosity=2)
