"""Submitting a Twitch VOD prepares a source and hands off; it never forks the job contract.

Goals.md G1.3 step 3: "POST /twitch-vod/jobs, reusing preview validation, returning 202", and D7's "file and
URL must converge on ONE job contract".

The convergence is the design decision worth stating: this endpoint does **not** create a job. It creates the
same `pending` source row an upload would create, starts the acquisition, and returns 202. Once the worker has
marked that row `ready`, the ordinary `POST /jobs` admits it — so there is one admission path, one idempotency
rule and one allowance check, not two.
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
from saas.data import workspaces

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


def creator_with_channel(conn, workspace, user):
    creator = uuid4()
    conn.execute(
        """INSERT INTO xoclip.creators (id, workspace_id, name, twitch_channel, defaults)
           VALUES (%s, %s, 'Creator', %s, '{}'::jsonb)""",
        (creator, workspace, Jsonb({"id": "12345", "login": "creator", "display_name": "Creator"})),
    )
    conn.commit()
    return creator


class TwitchSubmissionTests(unittest.TestCase):
    def setUp(self):
        self.user = uuid4()
        with connect() as conn:
            self.workspace = workspaces.ensure_personal(conn, self.user)["id"]
            self.creator = creator_with_channel(conn, self.workspace, self.user)
        self.dispatched = []
        settings = Settings(database_url=DATABASE_URL, supabase_url="https://example.supabase.co",
                            supabase_publishable_key="k")
        self.app = create_app(
            settings, auth_transport=supabase_for(self.user), upload_store=object(),
            acquire_dispatch=lambda source_id: self.dispatched.append(str(source_id)),
        )
        self.client = TestClient(self.app)
        self.client.__enter__()
        self.headers = {"Authorization": "Bearer token"}

    def tearDown(self):
        self.client.__exit__(None, None, None)

    def preview(self):
        # The metadata client is not configured in this fixture, so a real lookup cannot run; the endpoint's
        # validation path is exercised through the range checks that do not need the network.
        return self.app.state.twitch_metadata

    def submit(self, body, key=None):
        return self.client.post(
            f"/v1/workspaces/{self.workspace}/creators/{self.creator}/twitch-vod/jobs",
            json=body, headers={**self.headers, **( {"Idempotency-Key": key} if key else {} )},
        )

    def test_a_malformed_url_is_refused_with_a_typed_reason(self):
        response = self.submit({"url": "https://example.com/not-twitch", "video_id": "1", "duration_seconds": 600})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["reason"], "malformed_url")

    def test_a_missing_duration_is_refused_because_the_worker_needs_it(self):
        response = self.submit({"url": "https://www.twitch.tv/videos/123", "video_id": "123",
                                "duration_seconds": 0})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["reason"], "no_duration")

    def test_a_recording_over_six_hours_is_refused_with_its_own_reason(self):
        # The plan rejects rather than clamps; the reason must say so rather than looking like a bad URL.
        response = self.submit({"url": "https://www.twitch.tv/videos/123", "video_id": "123",
                                "duration_seconds": 6 * 60 * 60 + 1})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["reason"], "too_long")

    def test_an_accepted_submission_returns_202_and_a_pending_source(self):
        response = self.submit({"url": "https://www.twitch.tv/videos/123", "video_id": "123",
                                "duration_seconds": 600})
        self.assertEqual(response.status_code, 202)
        body = response.json()
        self.assertEqual(body["status"], "pending")

    def test_the_acceptance_creates_a_source_row_and_no_job(self):
        # The contract stays single: this endpoint prepares a source, POST /jobs admits it later.
        before = self._job_count()
        response = self.submit({"url": "https://www.twitch.tv/videos/123", "video_id": "123",
                                "duration_seconds": 600})
        source_id = response.json()["id"]
        self.assertEqual(self._job_count(), before, "no job is created here")
        with connect() as conn:
            row = conn.execute("SELECT status, source_kind, source_ref FROM xoclip.upload_sessions WHERE id = %s",
                               (source_id,)).fetchone()
        self.assertEqual(row["status"], "pending")
        self.assertEqual(row["source_kind"], "twitch_vod")
        self.assertEqual(row["source_ref"], "123")

    def test_the_acquisition_is_dispatched(self):
        response = self.submit({"url": "https://www.twitch.tv/videos/123", "video_id": "123",
                                "duration_seconds": 600})
        self.assertEqual(self.dispatched, [response.json()["id"]])

    def test_a_second_submission_for_the_same_recording_does_not_duplicate(self):
        # The schema's partial unique index enforces this; the endpoint must surface it as the existing source
        # rather than a 500.
        first = self.submit({"url": "https://www.twitch.tv/videos/999", "video_id": "999",
                             "duration_seconds": 600})
        second = self.submit({"url": "https://www.twitch.tv/videos/999", "video_id": "999",
                              "duration_seconds": 600})
        self.assertEqual(second.status_code, 202)
        self.assertEqual(second.json()["id"], first.json()["id"])
        self.assertEqual(len(self.dispatched), 1, "the recording is fetched once")

    def _job_count(self):
        with connect() as conn:
            return conn.execute("SELECT count(*) AS n FROM xoclip.jobs WHERE workspace_id = %s",
                                (self.workspace,)).fetchone()["n"]


if __name__ == "__main__":
    unittest.main(verbosity=2)
