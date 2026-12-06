"""The four Twitch scenarios end to end, through the real endpoints.

Goals.md G1.3 step 6: "Fixtures: a fresh account that is not eligible, a happy path, a failed acquisition that
retries, and a duplicate request proving one download."

These are the scenarios a creator will actually live through, so they are exercised against the routes rather
than by calling the data layer directly. Each one covers a failure that would otherwise be found in production:
an ineligible account being offered a button it cannot use, a happy path that never reaches `ready`, a retry
that silently starts a second fetch, and a double click that downloads a six-hour recording twice.
"""

import os
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

import httpx
import psycopg
from fastapi.testclient import TestClient
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from saas.api.app import create_app
from saas.api.settings import Settings
from saas.data import uploads as uploads_data
from saas.data import workspaces
from saas.workers import acquire

DATABASE_URL = os.environ.get(
    "XOCLIP_HOSTED_DATABASE_URL",
    "postgresql://postgres:local_ci_only@127.0.0.1:55432/xoclip_g13b",
)


def connect():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=5)


def supabase_for(user_id):
    def supabase(_request):
        return httpx.Response(200, json={
            "id": str(user_id), "role": "authenticated", "app_metadata": {"providers": ["google"]},
            "email": "creator@example.test", "email_confirmed_at": "2026-12-01T10:00:00Z",
        })
    return httpx.MockTransport(supabase)


class FakeStore:
    def __init__(self):
        self.puts = []

    def put_artifact(self, key, path):
        self.puts.append(key)
        return "etag-1", 4096


def prepare_ok(video_id, directory, **kwargs):
    from pathlib import Path
    target = Path(directory) / "source.mp4"
    target.write_bytes(b"media")
    return target, 600


class ScenarioTests(unittest.TestCase):
    def setUp(self):
        self.user = uuid4()
        with connect() as conn:
            self.workspace = workspaces.ensure_personal(conn, self.user)["id"]
            self.creator = uuid4()
            conn.execute(
                """INSERT INTO xoclip.creators (id, workspace_id, name, twitch_channel, defaults)
                   VALUES (%s, %s, 'Creator', %s, '{}'::jsonb)""",
                (self.creator, self.workspace, Jsonb({"id": "12345", "login": "creator"})),
            )
            conn.commit()
        self.dispatched = []
        settings = Settings(database_url=DATABASE_URL, supabase_url="https://example.supabase.co",
                            supabase_publishable_key="k")
        self.client = TestClient(create_app(
            settings, auth_transport=supabase_for(self.user), upload_store=object(),
            acquire_dispatch=lambda source_id: self.dispatched.append(str(source_id)),
        ))
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)

    @property
    def base(self):
        return f"/v1/workspaces/{self.workspace}/creators/{self.creator}"

    def submit(self, video_id, duration=600, url=None):
        return self.client.post(
            f"{self.base}/twitch-vod/jobs",
            json={"url": url or f"https://www.twitch.tv/videos/{video_id}", "video_id": video_id,
                  "duration_seconds": duration},
            headers={"Authorization": "Bearer token"},
        )

    def status(self, video_id):
        return self.client.get(f"{self.base}/twitch-vod/status", params={"video_id": video_id},
                               headers={"Authorization": "Bearer token"}).json()

    def without_channel(self):
        """A creator on **this** account that has not connected Twitch.

        It has to be the same workspace: a different one would test membership rather than eligibility, and
        would answer 404 before the channel is ever consulted.
        """
        creator = uuid4()
        with connect() as conn:
            conn.execute(
                """INSERT INTO xoclip.creators (id, workspace_id, name, twitch_channel, defaults)
                   VALUES (%s, %s, 'Lonely', NULL, '{}'::jsonb)""",
                (creator, self.workspace),
            )
            conn.commit()
        return creator

    def test_fresh_account_without_a_channel_is_refused_with_a_reason(self):
        # Not a 500 and not a disabled button with no explanation. 409 rather than 422: the request is
        # well-formed, the account is simply not set up yet.
        creator = self.without_channel()
        response = self.client.post(
            f"/v1/workspaces/{self.workspace}/creators/{creator}/twitch-vod/jobs",
            json={"url": "https://www.twitch.tv/videos/4242", "video_id": "4242", "duration_seconds": 600},
            headers={"Authorization": "Bearer token"},
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["reason"], "channel_not_connected")

    def test_happy_path_reaches_ready_and_becomes_an_admittable_source(self):
        response = self.submit("100001")
        self.assertEqual(response.status_code, 202)
        source_id = response.json()["id"]
        with connect() as conn:
            row = uploads_data.for_member(conn, self.workspace, source_id, self.user)
            outcome = acquire.acquire(conn, FakeStore(), source_id, prepare=prepare_ok)
            conn.commit()
        self.assertEqual(row["status"], "pending", "it starts pending")
        self.assertEqual(outcome, "ready")
        self.assertEqual(self.status("100001")["state"], "ready")

    def test_a_failed_acquisition_can_be_retried_and_the_retry_runs(self):
        first = self.submit("100002").json()
        with connect() as conn:
            acquire.acquire(conn, FakeStore(), first["id"], prepare=lambda *a, **k: (_ for _ in ()).throw(
                RuntimeError("download failed")))
            conn.commit()
        self.assertEqual(self.status("100002")["state"], "failed")
        self.assertTrue(self.status("100002")["retryable"])

        again = self.submit("100002")
        self.assertEqual(again.status_code, 202)
        self.assertNotEqual(again.json()["id"], first["id"], "a retry is a new attempt, not the failed row")
        with connect() as conn:
            self.assertEqual(acquire.acquire(conn, FakeStore(), again.json()["id"], prepare=prepare_ok), "ready")
            conn.commit()
        self.assertEqual(self.status("100002")["state"], "ready")

    def test_a_duplicate_request_downloads_once(self):
        first = self.submit("100003").json()
        second = self.submit("100003").json()
        self.assertEqual(second["id"], first["id"])
        self.assertEqual(len(self.dispatched), 1, "the recording was dispatched once")

    def test_a_duplicate_request_while_fetching_still_downloads_once(self):
        # The expensive window: the row is pending and the worker is already running.
        first = self.submit("100004").json()
        for _ in range(3):
            self.assertEqual(self.submit("100004").json()["id"], first["id"])
        self.assertEqual(len(self.dispatched), 1)

    def test_an_acquisition_that_finished_is_not_dispatched_again(self):
        first = self.submit("100005").json()
        with connect() as conn:
            acquire.acquire(conn, FakeStore(), first["id"], prepare=prepare_ok)
            conn.commit()
        self.submit("100005")
        self.assertEqual(len(self.dispatched), 1, "a ready source is reused, not re-fetched")


if __name__ == "__main__":
    unittest.main(verbosity=2)
