"""Transactional hosted job admission against disposable PostgreSQL."""

import os
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime
from unittest.mock import patch
from uuid import uuid4

import httpx
import psycopg
from fastapi.testclient import TestClient

sys.path.insert(0, ".")
from saas.api.app import create_app
from saas.api.settings import Settings


def main():
    first, second = uuid4(), uuid4()
    settings = Settings(os.environ["XOCLIP_HOSTED_DATABASE_URL"], "https://auth.example.test", "sb_publishable_test",
                        operator_emails=frozenset({"operator@example.test"}))
    notifications = []

    def supabase(request):
        token = request.headers["authorization"]
        user_id = first if token in {"Bearer first", "Bearer unverified-first"} else second
        email = "operator@example.test" if user_id == first else "creator@example.test"
        if token == "Bearer second-operator":
            email = "second-operator@example.test"
        return httpx.Response(200, json={"id": str(user_id), "role": "authenticated",
                                         "app_metadata": {"providers": ["google"]}, "email": email,
                                         "email_confirmed_at": None if token == "Bearer unverified-first"
                                         else "2026-12-01T10:00:00Z"})

    def dispatch(job_id, attempt_id):
        # A separate connection must see the row when a dispatcher is called.
        with psycopg.connect(settings.database_url) as conn:
            notifications.append((job_id, attempt_id, conn.execute(
                "SELECT status FROM xoclip.job_attempts WHERE job_id = %s AND id = %s", (job_id, attempt_id)
            ).fetchone()))
        raise TimeoutError("simulated dispatch timeout")

    def upload(workspace, owner, status="ready", *, seconds=None):
        source = uuid4()
        with psycopg.connect(settings.database_url) as conn:
            conn.execute(
                """INSERT INTO xoclip.upload_sessions
                (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status, object_etag,
                 source_seconds)
                VALUES (%s, %s, %s, 'test.mp4', 100, %s, 'test', %s, %s, %s)""",
                (source, workspace, owner, str(source), status, '"verified"' if status == "ready" else None, seconds),
            )
        return str(source)

    ai_checks = []

    def recorded_ai(test, discover=False, candidate=None):
        if candidate and not test:
            ai_checks.append(candidate)
            result = {"ready": True, "provider": "OpenRouter", "models": ["fixture-model"]}
            if candidate not in {"nvidia/fixture-candidate", "nvidia/fixture-second"}:
                return {**result, "candidate_error": candidate, "candidate_latency_ms": 12019}
            return {**result, "candidate_clip": {"start": 2, "end": 18, "score": 83, "provider_latency_ms": 2417}, "key": "must-not-return"}
        if discover:
            ai_checks.append("catalog")
            if ai_checks.count("catalog") == 2:
                raise TimeoutError("private-catalog-error")
            return {"ready": True, "provider": "OpenRouter", "models": ["fixture-alt", "fixture-model"],
                    "key": "must-not-return"}
        ai_checks.append(test)
        if test and len(ai_checks) == 3:
            raise TimeoutError("private-provider-details")
        return {"ready": True, "provider": "OpenRouter", "models": ["fixture-model"],
                "tested_model": (candidate or "fixture-model") if test else None, "key": "must-not-return"}

    settings_args = {"auth_transport": httpx.MockTransport(supabase), "job_dispatch": dispatch,
                     "recorded_ai": recorded_ai}
    with TestClient(create_app(settings, **settings_args)) as client:
        assert client.get("/v1/ops/recorded-ai").status_code == 401
        assert client.post("/v1/ops/recorded-ai/test", headers={"Authorization": "Bearer second"}).status_code == 403
        assert not ai_checks
        client.headers["Authorization"] = "Bearer first"
        status = client.get("/v1/ops/recorded-ai")
        assert status.status_code == 200 and status.headers["cache-control"] == "no-store"
        assert status.json() == {"ready": True, "provider": "OpenRouter", "models": ["fixture-model"], "tested_model": None}
        assert client.post("/v1/ops/recorded-ai/test").json()["tested_model"] == "fixture-model"
        failed = client.post("/v1/ops/recorded-ai/test")
        assert failed.status_code == 503 and "private-provider-details" not in failed.text
        assert ai_checks == [False, True, True]
        catalog = "/v1/ops/recorded-ai/models"
        assert client.get(catalog, headers={"Authorization": "Bearer second"}).status_code == 403
        assert ai_checks == [False, True, True]
        models = client.get(catalog)
        assert models.status_code == 200 and models.headers["cache-control"] == "no-store"
        assert models.json() == {"models": ["fixture-alt", "fixture-model"]}
        failed_catalog = client.get(catalog)
        assert failed_catalog.status_code == 503 and "private-catalog-error" not in failed_catalog.text
        assert client.get("/v1/ops/recorded-ai").json()["models"] == ["fixture-model"]
        assert ai_checks[-3:] == ["catalog", "catalog", False]
        candidate_test = "/v1/ops/recorded-ai/test-candidate"
        body = {"model": "nvidia/fixture-candidate"}
        assert client.post(candidate_test, headers={"Authorization": "Bearer second"}, json=body).status_code == 403
        assert client.post(candidate_test, json={"model": "https://evil.test", "key": "unknown"}).status_code == 422
        assert ai_checks[-3:] == ["catalog", "catalog", False]
        result = client.post(candidate_test, json=body)
        assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
        clip = result.json()
        assert {k: clip[k] for k in ("start", "end", "score")} == {"start": 2, "end": 18, "score": 83}
        assert clip["provider_latency_ms"] == 2417
        timeout = client.post(candidate_test, json={"model": "timeout"})
        assert timeout.status_code == 504 and "12.0 s" in timeout.json()["detail"]
        for error, code in (("not_in_catalog", 422), ("invalid_clip", 422), ("quota", 429),
                            ("access", 422), ("payment", 422), ("timeout", 504), ("unavailable", 503)):
            assert client.post(candidate_test, json={"model": error}).status_code == code
        assert client.get("/v1/ops/recorded-ai").json()["models"] == ["fixture-model"]
        default = "/v1/ops/recorded-ai/default"
        assert client.put(default, json={"test_id": str(uuid4())}).status_code == 409
        assert client.put(default, headers={"Authorization": "Bearer second"}, json={"test_id": clip["test_id"]}).status_code == 403
        assert client.put(default, json={"test_id": clip["test_id"]}).json() == {"model": "nvidia/fixture-candidate"}
        assert client.put(default, json={"test_id": clip["test_id"]}).status_code == 200
        assert client.get("/v1/ops/recorded-ai").json()["models"] == ["nvidia/fixture-candidate"]
        assert client.post("/v1/ops/recorded-ai/test").json()["tested_model"] == "nvidia/fixture-candidate"
        print("PASS candidate test checks operator access and leaves the active configuration unchanged")


        print("PASS recorded AI diagnostics use verified operator access and omit secrets")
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
        ops = "/v1/ops"
        queue = f"{ops}/queue"
        assert client.get(queue, headers=other_headers).status_code == 403
        assert client.get(queue, headers={"Authorization": ""}).status_code == 401
        snapshot = client.get(queue)
        assert snapshot.status_code == 200 and snapshot.headers["Cache-Control"] == "no-store"
        summary = snapshot.json()
        assert summary["queued"] == 1 and summary["running"] == 0 and summary["failures"] == []
        assert summary["oldest_queued_seconds"] >= 0
        with psycopg.connect(settings.database_url) as conn:
            conn.execute("UPDATE xoclip.jobs SET status='failed', stage='Render failed' WHERE id=%s", (job_id,))
            conn.execute("UPDATE xoclip.job_attempts SET status='failed' WHERE job_id=%s", (job_id,))
        snapshot = client.get(queue).json()
        assert snapshot["queued"] == 0 and snapshot["oldest_queued_seconds"] is None
        failure, = snapshot["failures"]
        assert failure == {"job_id": job_id, "attempt_id": str(notifications[0][1]),
                           "stage": "Render failed", "category": "render"}
        with psycopg.connect(settings.database_url) as conn:
            conn.execute("UPDATE xoclip.jobs SET status='queued', stage=%s WHERE id=%s", (accepted["stage"], job_id))
            conn.execute("UPDATE xoclip.job_attempts SET status='queued' WHERE job_id=%s", (job_id,))
        print("PASS operator queue reports safe failure details and rejects other accounts")
        control = f"{ops}/admission"
        assert client.get(control, headers=other_headers).status_code == 403
        assert client.get(control, headers={"Authorization": ""}).status_code == 401
        assert client.get(control).json()["paused"] is False
        assert client.put(control, json={"paused": True}, headers=other_headers).status_code == 403
        assert client.put(control, json={"paused": True}).json()["paused"] is True
        blocked_key = uuid4()
        assert submit(source, blocked_key).status_code == 503
        assert submit(source, key).json()["id"] == job_id
        assert client.get(f"{prefix}/{job_id}", headers=client.headers).status_code == 200
        assert len(notifications) == 1
        with psycopg.connect(settings.database_url) as conn:
            assert conn.execute("SELECT COUNT(*) FROM xoclip.jobs WHERE idempotency_key = %s",
                                (blocked_key,)).fetchone() == (0,)
        inspector = f"{ops}/jobs/{job_id}"
        assert client.get(inspector, headers=other_headers).status_code == 403
        inspected = client.get(inspector)
        assert inspected.status_code == 200 and inspected.headers["Cache-Control"] == "no-store"
        assert inspected.json()["stage"] == accepted["stage"]
        attempt = inspected.json()["attempts"][0]
        assert attempt["id"] == str(notifications[0][1]) and attempt["status"] == "queued"
        assert "lease_token" not in attempt and "source_id" not in inspected.json()
        assert client.get(f"{ops}/jobs/{uuid4()}").status_code == 404
        assert client.put(control, json={"paused": False}).json()["paused"] is False
        print("PASS operator pause blocks only new jobs and job lookup returns safe attempt state")
        alternate = upload(workspace, first)
        assert submit(alternate, key).status_code == 409
        print("PASS concurrent retries return one job and one attempt, and dispatch runs after commit")
        executions = []
        execute = psycopg.Connection.execute

        def count_execute(conn, *args, **kwargs):
            executions.append(1)
            return execute(conn, *args, **kwargs)

        with patch.object(psycopg.Connection, "execute", count_execute):
            boot = client.get("/v1/me/bootstrap", params={"job_id": job_id})
        assert len(executions) == 1, f"Project bootstrap made {len(executions)} database queries"
        assert boot.status_code == 200 and boot.headers["Cache-Control"] == "private, no-store"
        assert boot.json()["workspace"]["id"] == workspace
        assert boot.json()["jobs"][0]["id"] == job_id
        assert boot.json()["detail"]["job"]["id"] == job_id
        other_boot = client.get("/v1/me/bootstrap", headers=other_headers, params={"job_id": job_id})
        assert other_boot.status_code == 200 and other_boot.json()["detail"] is None
        assert all(row["id"] != job_id for row in other_boot.json()["jobs"])
        print("PASS bootstrap loads private workspace, jobs and authorized detail together")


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
        older = client.get(prefix, params={"before": records[0]["id"]})
        assert older.status_code == 200 and older.json() == records[1:]
        assert client.get(prefix, params={"before": str(uuid4())}).json() == []
        assert client.get(prefix, headers=other_headers).status_code == 404
        assert client.get(foreign_prefix).status_code == 404
        assert client.get(foreign_prefix, headers=other_headers).json() == []
        assert client.get(prefix, headers={"Authorization": ""}).status_code == 401
        print("PASS recent jobs are newest first, private to the workspace, and never cached")

        favourites_path = f"/v1/workspaces/{workspace}/favourites/job"
        for record in records:
            assert client.put(f"{favourites_path}/{record['id']}").status_code == 200
        with patch("saas.api.bootstrap.RECENT_JOBS_LIMIT", 1):
            page = client.get("/v1/me/bootstrap", params={"job_id": records[-1]["id"]}).json()
        assert page["jobs"] == records[:1]
        assert page["next_cursor"] == records[0]["id"]
        assert page["favourites"] == [f"j:{records[0]['id']}"]
        assert page["detail"]["job"]["id"] == records[-1]["id"]
        for record in records:
            assert client.delete(f"{favourites_path}/{record['id']}").status_code == 200
        print("PASS bootstrap keeps an older selected project and bounds jobs, favourites, and cursor")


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

    with psycopg.connect(settings.database_url) as conn:
        conn.execute(
            """INSERT INTO xoclip.jobs
            (workspace_id, source_id, created_by, idempotency_key, status, created_at, source_seconds)
            VALUES (%s, %s, %s, %s, 'done', date_trunc('day', now(), 'UTC') - interval '1 second', 1200)""",
            (other_workspace, other_source, second, uuid4()),
        )
    quota = replace(settings, max_daily_jobs_per_workspace=2)
    with TestClient(create_app(quota, **settings_args)) as client:
        client.headers["Authorization"] = "Bearer second"
        keys = [uuid4() for _ in range(3)]

        def submit_daily(key):
            return client.post(foreign_prefix, headers={"Idempotency-Key": str(key)}, json={"source_id": other_source})

        with ThreadPoolExecutor(max_workers=3) as threads:
            results = list(threads.map(submit_daily, keys))
        assert sorted(result.status_code for result in results) == [202, 202, 429]
        accepted_key, accepted = next((key, result.json()) for key, result in zip(keys, results)
                                      if result.status_code == 202)
        denied = next(result for result in results if result.status_code == 429)
        assert "midnight UTC" in denied.json()["detail"]
        assert 1 <= int(denied.headers["Retry-After"]) <= 86400
        assert client.post(f"{foreign_prefix}/{accepted['id']}/cancel").json()["status"] == "cancelled"
        assert submit_daily(uuid4()).status_code == 429
        replay = submit_daily(accepted_key)
        assert replay.status_code == 202 and replay.json()["id"] == accepted["id"]
        assert client.get(foreign_prefix).status_code == 200
        print("PASS the daily UTC quota excludes yesterday and preserves cancellations and replays")

    exempt = replace(quota, max_active_jobs_per_workspace=1, job_quota_exempt_email="operator@example.test",
                     operator_emails=frozenset({"operator@example.test", "second-operator@example.test"}))
    with TestClient(create_app(exempt, **settings_args)) as client:
        client.headers["Authorization"] = "Bearer first"
        assert client.post("/v1/workspaces/personal").json()["job_quota_exempt"] is True
        body = {"source_id": source}
        accepted = client.post(prefix, headers={"Idempotency-Key": str(uuid4())}, json=body)
        assert accepted.status_code == 202
        again = client.post(prefix, headers={"Idempotency-Key": str(uuid4())}, json=body)
        assert again.status_code == 202 and again.json()["id"] != accepted.json()["id"]

        unverified = {"Authorization": "Bearer unverified-first", "Idempotency-Key": str(uuid4())}
        assert client.post(prefix, headers=unverified, json=body).status_code == 429
        peer = {"Authorization": "Bearer second-operator", "Idempotency-Key": str(uuid4())}
        assert client.get("/v1/ops/admission", headers=peer).status_code == 200
        assert not client.post("/v1/workspaces/personal", headers=peer).json().get("job_quota_exempt", False)
        assert client.post(foreign_prefix, headers=peer, json={"source_id": other_source}).status_code == 429

        try:
            assert client.put("/v1/ops/admission", json={"paused": True}).status_code == 200
            assert client.post(prefix, headers={"Idempotency-Key": str(uuid4())}, json=body).status_code == 503
        finally:
            assert client.put("/v1/ops/admission", json={"paused": False}).status_code == 200
        print("PASS only the configured verified operator bypasses both job quotas and still respects pause")

    with psycopg.connect(settings.database_url) as conn:
        conn.execute("INSERT INTO xoclip.workspace_members VALUES (%s, %s, 'member')", (workspace, second))
    long = upload(workspace, first, seconds=7200)
    twelve = upload(workspace, first, seconds=720)
    nine = upload(other_workspace, second, seconds=540)
    eight = upload(other_workspace, second, seconds=480)
    usage_path = "/v1/me/processing-usage"
    duration_quota = replace(exempt, max_daily_jobs_per_workspace=None, max_active_jobs_per_workspace=10,
                             max_daily_source_seconds=1200)
    with TestClient(create_app(duration_quota, **settings_args)) as client:
        client.headers["Authorization"] = "Bearer second"

        def reserve(path, item, key):
            return client.post(path, headers={"Idempotency-Key": str(key)},
                               json={"source_id": item, "source_seconds": 1})

        response = client.get(usage_path)
        assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
        assert client.get(usage_path, headers={"Authorization": ""}).status_code == 401
        assert response.json()["used_seconds"] == 0 and response.json()["remaining_seconds"] == 1200
        assert datetime.fromisoformat(response.json()["resets_at"]).strftime("%H:%M:%S%z") == "00:00:00+0000"
        assert reserve(prefix, long, uuid4()).status_code == 422
        assert reserve(prefix, source, uuid4()).status_code == 409
        pair = [(prefix, twelve, uuid4()), (foreign_prefix, nine, uuid4())]
        with ThreadPoolExecutor(max_workers=2) as threads:
            results = list(threads.map(lambda args: reserve(*args), pair))
        assert sorted(result.status_code for result in results) == [202, 429], [r.text for r in results]
        (path, item, key), accepted = next((args, result) for args, result in zip(pair, results)
                                          if result.status_code == 202)
        used = 720 if item == twelve else 540
        assert reserve(path, item, key).json()["id"] == accepted.json()["id"]
        assert client.get(usage_path).json()["used_seconds"] == used
        assert reserve(foreign_prefix, eight, uuid4()).status_code == 202
        assert client.get(usage_path).json()["remaining_seconds"] == 1200 - used - 480
        assert reserve(foreign_prefix, eight, uuid4()).status_code == 429
        assert client.post(f"{path}/{accepted.json()['id']}/cancel").status_code == 200
        assert client.get(usage_path).json()["used_seconds"] == used + 480
        client.headers["Authorization"] = "Bearer first"
        assert reserve(prefix, long, uuid4()).status_code == 202
        owner_usage = client.get(usage_path).json()
        assert owner_usage["used_seconds"] == 7200 and owner_usage["limit_seconds"] is None
        print("PASS verified seconds are reserved once across workspaces, reset at UTC midnight, and keep the admin exemption")

        old_job = accepted.json()["id"]
        next_test = client.post(candidate_test, json={"model": "nvidia/fixture-second"}).json()["test_id"]
        assert client.put(default, headers={"Authorization": "Bearer second-operator"},
                          json={"test_id": next_test}).status_code == 409
        expired_test = uuid4()
        with psycopg.connect(settings.database_url) as conn:
            conn.execute("""INSERT INTO xoclip.recorded_ai_model_checks (id, tested_by, model, tested_at)
                            VALUES (%s, %s, 'expired-fixture', clock_timestamp() - interval '16 minutes')""",
                         (expired_test, first))
        assert client.put(default, json={"test_id": str(expired_test)}).status_code == 409
        assert client.put(default, json={"test_id": next_test}).status_code == 200
        assert client.put(default, json={"test_id": clip["test_id"]}).status_code == 409
        fresh = reserve(prefix, upload(workspace, first, seconds=17), uuid4())
        assert fresh.status_code == 202, fresh.text
        with psycopg.connect(settings.database_url) as conn:
            for job_id, expected in ((old_job, "nvidia/fixture-candidate"), (fresh.json()["id"], "nvidia/fixture-second")):
                assert conn.execute("SELECT recorded_ai_model FROM xoclip.jobs WHERE id = %s",
                                    (job_id,)).fetchone() == (expected,)
        print("PASS changing the default pins a new model only on newly admitted jobs")

        creator_path = prefix.removesuffix("/jobs") + "/creators"
        creator_id = client.post(creator_path, json={"name": "Activity creator"}).json()["id"]
        other_creator = client.post(creator_path, json={"name": "Separate creator"}).json()["id"]
        with workspaces.open_database(settings.database_url) as conn:
            ready = jobs.create(conn, workspace, source, first, uuid4(), creator_id=creator_id)
            stopped = jobs.create(conn, workspace, source, first, uuid4(), creator_id=creator_id)
            hidden = jobs.create(conn, workspace, source, first, uuid4(), creator_id=creator_id)
            jobs.create(conn, workspace, source, first, uuid4(), creator_id=other_creator)
            conn.execute("UPDATE xoclip.jobs SET status = 'done' WHERE id = %s", (ready["id"],))
            conn.execute("UPDATE xoclip.jobs SET status = 'cancelled' WHERE id = %s", (stopped["id"],))
            conn.execute("UPDATE xoclip.jobs SET deleted_at = now() WHERE id = %s", (hidden["id"],))
            conn.execute(
                "INSERT INTO xoclip.job_attempts (job_id, attempt_no, status) VALUES (%s, 2, 'done')",
                (ready["id"],),
            )
        scoped = {"creator_id": creator_id}
        feed = client.get(prefix, params=scoped)
        assert feed.status_code == 200 and feed.headers["Cache-Control"] == "no-store"
        entries = feed.json()
        assert [entry["id"] for entry in entries] == sorted(
            (str(ready["id"]), str(stopped["id"])), reverse=True,
        )
        assert entries[0]["created_at"] == entries[1]["created_at"]
        by_id = {entry["id"]: entry for entry in entries}
        assert by_id[str(ready["id"])]["attempt_count"] == 2
        assert by_id[str(ready["id"])]["clip_count"] == 0
        assert by_id[str(stopped["id"])]["status"] == "cancelled"
        assert client.get(prefix, params={**scoped, "before": entries[0]["id"]}).json() == entries[1:]
        assert client.get(prefix, params=scoped, headers={"Authorization": ""}).status_code == 401
        outsider = uuid4()
        with workspaces.open_database(settings.database_url) as conn:
            outsider_workspace = workspaces.ensure_personal(conn, outsider)["id"]
        assert client.get(f"/v1/workspaces/{outsider_workspace}/jobs", params=scoped).status_code == 404
        assert client.get(foreign_prefix, params=scoped, headers=other_headers).json() == []
        print("PASS creator activity scopes jobs, counts retries, excludes deleted projects and paginates equal timestamps")




if __name__ == "__main__":
    main()
