"""A creator can see what is happening to their recording, including when nothing is.

Goals.md G1.3 step 4 / TWITCH-VOD-PLAN.md: "GET the source's acquisition state so the dashboard can show
'Fetching from Twitch…' and a failure reason. This is user-visible, so it needs a real empty, pending and
failed state."

The distinction that matters is between the three states a creator can actually meet:
  * empty — no acquisition has been started for this recording, so the confirm button should submit one;
  * pending — it is being fetched, so the button should wait;
  * failed — it will not arrive, so the button should offer a retry and say why.
A client that cannot tell empty from failed either hides a retry behind a spinner or offers a retry that
silently starts a second download.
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


class AcquisitionStatusTests(unittest.TestCase):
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
        settings = Settings(database_url=DATABASE_URL, supabase_url="https://example.supabase.co",
                            supabase_publishable_key="k")
        self.client = TestClient(create_app(settings, auth_transport=supabase_for(self.user),
                                            upload_store=object()))
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)

    def status(self, video_id):
        return self.client.get(
            f"/v1/workspaces/{self.workspace}/creators/{self.creator}/twitch-vod/status",
            params={"video_id": video_id}, headers={"Authorization": "Bearer token"},
        )

    def source(self, video_id, status, reason=None):
        with connect() as conn:
            row = uploads_data.create_acquiring(conn, uuid4(), self.workspace, self.user, "vod.mp4", video_id, 600)
            if status != "pending":
                # The schema ties a non-null etag to status 'ready'; a fixture that skipped it failed the check.
                conn.execute(
                    """UPDATE xoclip.upload_sessions
                       SET status = %s, acquisition_reason = %s,
                           object_etag = CASE WHEN %s = 'ready' THEN 'etag' ELSE object_etag END
                       WHERE id = %s""",
                    (status, reason, status, row["id"]),
                )
            conn.commit()
            return row["id"]

    def test_a_recording_nobody_started_reports_empty(self):
        # Not an error: this is the state where the confirm button should submit.
        response = self.status("555000111")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["state"], "empty")
        self.assertIsNone(body["source_id"])

    def test_an_acquisition_in_progress_reports_pending(self):
        source_id = self.source("555000112", "pending")
        body = self.status("555000112").json()
        self.assertEqual(body["state"], "pending")
        self.assertEqual(body["source_id"], str(source_id))

    def test_a_finished_acquisition_reports_ready(self):
        self.source("555000113", "ready")
        self.assertEqual(self.status("555000113").json()["state"], "ready")

    def test_a_refused_acquisition_reports_failed_with_the_reason(self):
        self.source("555000114", "rejected", reason="This recording could not be fetched from Twitch.")
        body = self.status("555000114").json()
        self.assertEqual(body["state"], "failed")
        self.assertEqual(body["reason"], "This recording could not be fetched from Twitch.")

    def test_an_empty_state_offers_no_retry(self):
        # A retry on `empty` would be a submit dressed as a retry.
        self.assertFalse(self.status("555000115").json()["retryable"])

    def test_a_failed_state_is_retryable(self):
        self.source("555000116", "rejected", reason="failed")
        self.assertTrue(self.status("555000116").json()["retryable"])

    def test_a_pending_state_is_not_retryable(self):
        # Retrying while a download runs would start a second one.
        self.source("555000117", "pending")
        self.assertFalse(self.status("555000117").json()["retryable"])

    def test_another_workspace_cannot_read_the_status(self):
        self.source("555000118", "pending")
        stranger = uuid4()
        with connect() as conn:
            other_workspace = workspaces.ensure_personal(conn, stranger)["id"]
        response = self.client.get(
            f"/v1/workspaces/{other_workspace}/creators/{self.creator}/twitch-vod/status",
            params={"video_id": "555000118"}, headers={"Authorization": "Bearer token"},
        )
        # The creator does not belong to that workspace, so the request is refused before any status is read.
        self.assertIn(response.status_code, (404, 403))


if __name__ == "__main__":
    unittest.main(verbosity=2)
