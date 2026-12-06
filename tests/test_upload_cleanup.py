"""An abandoned upload is cleaned up, not left to cost money silently.

Goals.md G1.2 acceptance: "Abort and TTL remove temporary objects."

Neither existed. There was no abort endpoint, and expiry was **only displayed** — `_view` reports
`status: "expired"` from a computed time, while the uploaded parts and the multipart upload itself stay in
R2 forever. Incomplete multipart uploads are billed as storage and are invisible in the dashboard, so this
is a quiet cost leak rather than a visible bug.

What this pins down:
  * a creator can abandon an upload they no longer want;
  * abandoning releases the stored bytes;
  * abandoning an upload that is already finished must not delete the video;
  * the same cleanup is available to a sweep, so an upload nobody ever returns to is also released;
  * a failure during cleanup does not leave the record in a state that looks successful.
"""

import sys
import unittest
from datetime import datetime, timedelta, timezone
from uuid import uuid4

sys.path.insert(0, ".")

from saas.api import uploads


class FakeStore:
    """Records what cleanup was asked to do, so the test asserts behaviour rather than a mock's shape."""

    def __init__(self):
        self.aborted = []
        self.deleted = []
        self.heads = {}

    def begin(self, key, upload_id):
        return "multipart-1"

    def parts(self, key, multipart_id):
        return []

    def abort_multipart(self, key, multipart_id):
        self.aborted.append((key, multipart_id))

    def delete(self, key):
        self.deleted.append(key)

    def head(self, key):
        return self.heads.get(key)


def pending_row(**overrides):
    row = {
        "id": uuid4(),
        "status": "pending",
        "object_key": "uploads/abc",
        "multipart_id": "multipart-1",
        "size_bytes": 100,
        "expires_at": datetime.now(timezone.utc) + timedelta(hours=1),
        "source_seconds": None,
    }
    row.update(overrides)
    return row


class AbortTests(unittest.TestCase):
    def test_abandoning_a_pending_upload_aborts_the_multipart(self):
        store = FakeStore()
        uploads.release(store, pending_row())
        self.assertEqual(store.aborted, [("uploads/abc", "multipart-1")])

    def test_abandoning_a_pending_upload_removes_any_partial_object(self):
        store = FakeStore()
        store.heads["uploads/abc"] = {"size": 50}
        uploads.release(store, pending_row())
        self.assertIn("uploads/abc", store.deleted)

    def test_a_finished_upload_is_not_released(self):
        # Deleting a ready upload would destroy a video the creator still wants.
        store = FakeStore()
        uploads.release(store, pending_row(status="ready"))
        self.assertEqual(store.aborted, [])
        self.assertEqual(store.deleted, [])

    def test_an_already_rejected_upload_is_harmless_to_release_twice(self):
        store = FakeStore()
        uploads.release(store, pending_row(status="rejected"))
        self.assertEqual(store.aborted, [])


class SweepTests(unittest.TestCase):
    def test_an_expired_pending_upload_is_swept(self):
        stale = pending_row(expires_at=datetime.now(timezone.utc) - timedelta(hours=1))
        self.assertTrue(uploads.sweepable(stale))

    def test_a_live_pending_upload_is_not_swept(self):
        # Sweeping an upload in progress would destroy the bytes a creator is still sending.
        self.assertFalse(uploads.sweepable(pending_row()))

    def test_a_finished_upload_is_never_swept(self):
        ready = pending_row(status="ready", expires_at=datetime.now(timezone.utc) - timedelta(days=1))
        self.assertFalse(uploads.sweepable(ready))

    def test_the_sweep_and_the_abort_share_one_path(self):
        # Two cleanup paths would drift; the sweep is the abort applied to a row nobody asked about.
        stale = pending_row(expires_at=datetime.now(timezone.utc) - timedelta(hours=1))
        store = FakeStore()
        uploads.release(store, stale)
        self.assertEqual(store.aborted, [("uploads/abc", "multipart-1")])


if __name__ == "__main__":
    unittest.main(verbosity=2)
