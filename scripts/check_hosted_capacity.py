"""Measure hosted job endpoints against a fresh disposable PostgreSQL database."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
from threading import Event, Lock
from time import perf_counter
from uuid import UUID, uuid4

import httpx
from fastapi.testclient import TestClient
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from saas.api.app import create_app
from saas.api.settings import Settings
from saas.data import attempts, workspaces
from saas.workers.dispatch import dispatch_recorded, recover_recorded


def ready_source(conn, user):
    workspace = workspaces.ensure_personal(conn, user)["id"]
    source = uuid4()
    conn.execute(
        """INSERT INTO xoclip.upload_sessions
        (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status, object_etag, source_seconds)
        VALUES (%s, %s, %s, 'fixture.mp4', 100, %s, 'fixture', 'ready', 'fixture-etag', 300)""",
        (source, workspace, user, str(source)),
    )
    return workspace, source


def seed(database_url, backlog, users):
    with workspaces.open_database(database_url) as conn:
        if conn.execute("SELECT EXISTS (SELECT 1 FROM xoclip.jobs) AS populated").fetchone()["populated"]:
            raise ValueError("Use a fresh disposable database for every run.")
        owner = uuid4()
        workspace, source = ready_source(conn, owner)
        conn.execute(
            """WITH seeded AS (
                INSERT INTO xoclip.jobs (workspace_id, source_id, created_by, idempotency_key, source_seconds)
                SELECT %s, %s, %s, gen_random_uuid(), 300 FROM generate_series(1, %s) RETURNING id
            )
            INSERT INTO xoclip.job_attempts (job_id, attempt_no, dispatch_after)
            SELECT id, 1, now() + interval '1 hour' FROM seeded""",
            (workspace, source, owner, backlog),
        )
        return [(user, *ready_source(conn, user), uuid4()) for user in users]


def measure(client, pool, requests, expected_status):
    def send(item):
        method, path, headers, body = item
        start = perf_counter()
        response = client.request(method, path, headers=headers, json=body)
        return response, (perf_counter() - start) * 1000

    start = perf_counter()
    results = list(pool.map(send, requests))
    elapsed = perf_counter() - start
    responses, durations = zip(*results)
    assert all(r.status_code == expected_status for r in responses), [r.status_code for r in responses]
    p95 = sorted(durations)[math.ceil(len(durations) * 0.95) - 1]
    return [response.json() for response in responses], {
        "requests": len(results), "p95_ms": round(p95, 1), "requests_per_second": round(len(results) / elapsed, 1),
    }


def sample_connections(database_url, stop):
    peak = 0
    observer_url = make_conninfo(database_url, application_name="xoclip-capacity-observer")
    with workspaces.open_database(observer_url) as conn:
        conn.autocommit = True
        while not stop.is_set():
            count = conn.execute(
                """SELECT count(*) AS total FROM pg_stat_activity
                WHERE datname = current_database() AND application_name = 'xoclip-capacity-api'"""
            ).fetchone()["total"]
            peak = max(peak, count)
            stop.wait(0.01)
    return peak


def run(database_url, backlog, count, concurrency):
    users = [uuid4() for _ in range(count)]
    records = seed(database_url, backlog, users)
    failed_attempt = []
    failure_lock = Lock()
    operator = users[0]

    def auth(request):
        user = UUID(request.headers["authorization"].removeprefix("Bearer "))
        email = "operator@example.test" if user == operator else "creator@example.test"
        return httpx.Response(200, json={
            "id": str(user), "role": "authenticated", "email": email,
            "app_metadata": {"providers": ["google"]}, "email_confirmed_at": "2026-12-01T10:00:00Z",
        })

    def dispatch(job_id, attempt_id):
        def fake_spawn(job, attempt):
            with failure_lock:
                if not failed_attempt:
                    failed_attempt.append((job, attempt))
                    raise TimeoutError("simulated handoff loss")
        dispatch_recorded(database_url, fake_spawn, job_id, attempt_id)

    settings = Settings(database_url, "https://auth.example.test", "sb_publishable_test",
                        max_active_jobs_per_workspace=1, max_daily_jobs_per_workspace=3,
                        operator_emails=frozenset({"operator@example.test"}), max_daily_source_seconds=1200)
    app = create_app(settings, auth_transport=httpx.MockTransport(auth), upload_store=object(),
                     job_dispatch=dispatch)
    submissions = [("POST", f"/v1/workspaces/{workspace}/jobs",
                    {"Authorization": f"Bearer {user}", "Idempotency-Key": str(key)},
                    {"source_id": str(source)}) for user, workspace, source, key in records]
    stop = Event()
    with ThreadPoolExecutor(max_workers=1) as observer:
        sampling = observer.submit(sample_connections, database_url, stop)
        try:
            with TestClient(app) as client, ThreadPoolExecutor(max_workers=concurrency) as pool:
                accepted, admission = measure(client, pool, submissions, 202)
                replayed, replay = measure(client, pool, submissions[:20], 202)
                assert [row["id"] for row in replayed] == [row["id"] for row in accepted[:20]]
                repeats = [(method, path, {**headers, "Idempotency-Key": str(uuid4())}, body)
                           for method, path, headers, body in submissions[:20]]
                _, repeat = measure(client, pool, repeats, 429)
                reads = [("GET", f"{request[1]}/{job['id']}", {"Authorization": request[2]["Authorization"]}, None)
                         for request, job in zip(submissions, accepted)]
                _, polling = measure(client, pool, reads * 3, 200)
                if count > 1:
                    assert client.get(reads[0][1], headers=reads[1][2]).status_code == 404
                snapshot = client.get("/v1/ops/queue", headers={"Authorization": f"Bearer {operator}"})
                assert snapshot.status_code == 200 and snapshot.json()["queued"] == backlog + count
                queue = snapshot.json()
        finally:
            stop.set()
        peak_connections = sampling.result()

    failed_job, failed_id = failed_attempt[0]
    with workspaces.open_database(database_url) as conn:
        conn.execute("UPDATE xoclip.job_attempts SET dispatch_after = now() WHERE id = %s", (failed_id,))
        assert conn.execute("SELECT count(*) AS total FROM xoclip.job_attempts").fetchone()["total"] == backlog + count

    recovered = []
    start = perf_counter()
    result = recover_recorded(database_url, lambda job, attempt: recovered.append((job, attempt)))
    recovery_ms = (perf_counter() - start) * 1000
    assert result == {"recovered": 0, "dispatched": 1} and recovered == [(failed_job, failed_id)]
    with workspaces.open_database(database_url) as conn:
        claim = attempts.claim(conn, failed_job, failed_id, lease_seconds=120)
        assert claim is not None
        conn.execute("UPDATE xoclip.job_attempts SET lease_expires_at = now() WHERE id = %s", (failed_id,))
    recovered.clear()
    result = recover_recorded(database_url, lambda job, attempt: recovered.append((job, attempt)))
    assert result == {"recovered": 1, "dispatched": 1}
    replacement, = recovered
    assert replacement[0] == failed_job and replacement[1] != failed_id
    with workspaces.open_database(database_url) as conn:
        assert attempts.claim(conn, failed_job, failed_id, lease_seconds=120) is None
        assert attempts.claim(conn, *replacement, lease_seconds=120) is not None
    return {
        "seeded_backlog": backlog, "request_concurrency": concurrency, "oldest_queued_seconds": queue["oldest_queued_seconds"],
        "admission": admission, "same_key_replay": replay, "new_key_rejected": repeat, "status_reads": polling,
        "peak_sampled_db_connections": peak_connections, "dispatch_recovery_pass_ms": round(recovery_ms, 1),
        "expired_claim_replaced": True, "unexpected_http_statuses": 0,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backlog", type=int, default=10000)
    parser.add_argument("--submissions", type=int, default=200)
    parser.add_argument("--concurrency", type=int, default=10)
    args = parser.parse_args()
    if args.backlog < 0 or args.submissions < 1 or args.concurrency < 1:
        parser.error("Use a nonnegative backlog and positive submissions and concurrency.")
    database_url = os.environ.get("XOCLIP_CAPACITY_DATABASE_URL", "")
    config = conninfo_to_dict(database_url)
    if (config.get("host") not in {"127.0.0.1", "localhost", "xoclip-capacity-db"}
            or config.get("hostaddr") or config.get("service")
            or not config.get("dbname", "").startswith("xoclip_capacity_")):
        parser.error("XOCLIP_CAPACITY_DATABASE_URL must target a local disposable xoclip_capacity_* database.")
    print(json.dumps(run(make_conninfo(database_url, application_name="xoclip-capacity-api"),
                         args.backlog, args.submissions, args.concurrency), indent=2))


if __name__ == "__main__":
    main()
