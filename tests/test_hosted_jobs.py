"""Transactional hosted job admission against disposable PostgreSQL."""

import os
import sys
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import psycopg
from fastapi.testclient import TestClient

sys.path.insert(0, ".")
from saas.api.app import create_app
from saas.api.settings import Settings


def main():
    first, second = uuid4(), uuid4()
    settings = Settings(os.environ["XOCLIP_HOSTED_DATABASE_URL"], "https://auth.example.test", "sb_publishable_test")
    notifications = []

    def supabase(request):
        user_id = first if request.headers["authorization"] == "Bearer first" else second
        return httpx.Response(200, json={"id": str(user_id), "role": "authenticated",
                                         "app_metadata": {"providers": ["google"]}})

    def dispatch(job_id, attempt_id):
        # A separate connection must see the row when a dispatcher is called.
        with psycopg.connect(settings.database_url) as conn:
            notifications.append((job_id, attempt_id, conn.execute(
                "SELECT status FROM xoclip.job_attempts WHERE job_id = %s AND id = %s", (job_id, attempt_id)
            ).fetchone()))
        raise TimeoutError("simulated dispatch timeout")

    def upload(workspace, owner, status="ready"):
        source = uuid4()
        with psycopg.connect(settings.database_url) as conn:
            conn.execute(
                """INSERT INTO xoclip.upload_sessions
                (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status, object_etag)
                VALUES (%s, %s, %s, 'test.mp4', 100, %s, 'test', %s, %s)""",
                (source, workspace, owner, str(source), status, '"verified"' if status == "ready" else None),
            )
        return str(source)

    settings_args = {"auth_transport": httpx.MockTransport(supabase), "job_dispatch": dispatch}
    with TestClient(create_app(settings, **settings_args)) as client:
        client.headers["Authorization"] = "Bearer first"
        other_headers = {"Authorization": "Bearer second"}
        workspace = client.post("/v1/workspaces/personal").json()["id"]
        other_workspace = client.post("/v1/workspaces/personal", headers=other_headers).json()["id"]
        source, other_source = upload(workspace, first), upload(other_workspace, second)
        pending = upload(workspace, first, "pending")
        prefix = f"/v1/workspaces/{workspace}/jobs"
        foreign_prefix = f"/v1/workspaces/{other_workspace}/jobs"

        def submit(source_id, key):
            return client.post(prefix, headers={"Idempotency-Key": str(key)}, json={"source_id": source_id})

        assert client.post(prefix, json={"source_id": source}).status_code == 422
        rejected_key = uuid4()
        assert submit(pending, rejected_key).status_code == 409
        assert submit(other_source, rejected_key).status_code == 409
        assert submit(str(uuid4()), rejected_key).status_code == 409
        assert not notifications

        key = rejected_key
        with ThreadPoolExecutor(max_workers=4) as threads:
            results = list(threads.map(lambda _: submit(source, key), range(4)))
        assert all(result.status_code == 202 for result in results), [r.text for r in results]
        accepted = results[0].json()
        job_id = accepted["id"]
        assert accepted["source_id"] == source and accepted["status"] == "queued"
        assert all(result.json() == accepted for result in results)
        assert len(notifications) == 1 and str(notifications[0][0]) == job_id and notifications[0][2] == ("queued",)
        alternate = upload(workspace, first)
        assert submit(alternate, key).status_code == 409
        print("PASS concurrent retries return one job and one attempt, and dispatch runs after commit")

        from saas.data import jobs, workspaces
        with workspaces.open_database(settings.database_url) as conn:
            recovered = jobs.pending_attempts(conn, limit=100)
        assert any(str(row["job_id"]) == job_id and row["attempt_id"] == notifications[0][1] for row in recovered)
        assert client.get(f"{prefix}/{job_id}", headers=other_headers).status_code == 404
        assert client.get(f"{foreign_prefix}/{job_id}", headers=other_headers).status_code == 404
        assert client.post(f"{prefix}/{job_id}/cancel", headers=other_headers).status_code == 404
        print("PASS a dispatch timeout leaves the committed attempt recoverable and workspace-scoped")

        requests = [uuid4() for _ in range(4)]
        with ThreadPoolExecutor(max_workers=4) as threads:
            results = list(threads.map(lambda key: submit(source, key), requests))
        assert sorted(result.status_code for result in results) == [202, 202, 429, 429]
        rejected = next(key for key, result in zip(requests, results) if result.status_code == 429)
        with psycopg.connect(settings.database_url) as conn:
            assert conn.execute("SELECT count(*) FROM xoclip.jobs WHERE workspace_id = %s", (workspace,)).fetchone() == (3,)
            assert conn.execute(
                "SELECT count(*) FROM xoclip.job_attempts WHERE job_id IN"
                " (SELECT id FROM xoclip.jobs WHERE workspace_id = %s)", (workspace,)
            ).fetchone() == (3,)
            assert conn.execute("SELECT 1 FROM xoclip.jobs WHERE workspace_id = %s AND idempotency_key = %s",
                                (workspace, rejected)).fetchone() is None
        print("PASS concurrent admissions enforce the active quota without saving rejected jobs or attempts")

        recent = client.get(prefix)
        assert recent.status_code == 200 and recent.headers["Cache-Control"] == "no-store"
        records = recent.json()
        assert {job["id"] for job in records} == {job_id, *(r.json()["id"] for r in results if r.status_code == 202)}
        assert all(job["filename"] == "test.mp4" and job["source_id"] == source for job in records)
        assert [job["created_at"] for job in records] == sorted(
            (job["created_at"] for job in records), reverse=True
        )
        assert client.get(prefix, headers=other_headers).status_code == 404
        assert client.get(foreign_prefix).status_code == 404
        assert client.get(foreign_prefix, headers=other_headers).json() == []
        assert client.get(prefix, headers={"Authorization": ""}).status_code == 401
        print("PASS recent jobs are newest first, private to the workspace, and never cached")


        url = f"{prefix}/{job_id}"
        cancelled = client.post(url + "/cancel")
        assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled", cancelled.text
        assert cancelled.json() == client.post(url + "/cancel").json() == client.get(url).json()
        assert submit(source, key).json()["status"] == "cancelled"
        assert submit(source, rejected).status_code == 202
        with workspaces.open_database(settings.database_url) as conn:
            assert all(str(row["job_id"]) != job_id for row in jobs.pending_attempts(conn, limit=100))
            attempt = conn.execute("SELECT status FROM xoclip.job_attempts WHERE job_id = %s", (job_id,)).fetchone()
            assert attempt["status"] == "cancelled"
        print("PASS cancelling queued work removes it from dispatch and frees one active slot")

        running_id = next(result.json()["id"] for result in results if result.status_code == 202)
        with psycopg.connect(settings.database_url) as conn:
            conn.execute("UPDATE xoclip.jobs SET status = 'running', stage = 'Transcribing' WHERE id = %s", (running_id,))
            conn.execute("UPDATE xoclip.job_attempts SET status = 'running' WHERE job_id = %s", (running_id,))
        running = client.post(f"{prefix}/{running_id}/cancel").json()
        assert running == client.post(f"{prefix}/{running_id}/cancel").json()
        assert running["status"] == "running" and running["cancel_requested"] is True
        assert submit(source, uuid4()).status_code == 429
        with psycopg.connect(settings.database_url) as conn:
            conn.execute("UPDATE xoclip.jobs SET status = 'cancelled', stage = 'Cancelled' WHERE id = %s", (running_id,))
            conn.execute("UPDATE xoclip.job_attempts SET status = 'cancelled' WHERE job_id = %s", (running_id,))
        print("PASS cancelling running work records a request and keeps it counted until the worker stops")


if __name__ == "__main__":
    main()
