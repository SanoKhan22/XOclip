"""Job progress can be watched over one held connection instead of polled.

A creator waiting on a job polls the status endpoint every few seconds. Every poll pays for a fresh TLS
handshake, an auth check, and (through nginx) CORS preflight — on the preview proxy that is where the
measured ceiling sits. One held connection streams the same information and pays those costs once.

What this pins down, and why each matters:
  * a waiting job streams its status and then closes when the job finishes, so a client never has to guess;
  * the stream is authenticated and workspace-scoped, exactly like the status endpoint it replaces;
  * it does NOT hold a database connection for its lifetime. The request-scoped database dependency is
    deliberately unused here: 10,000 open streams must not mean 10,000 pinned connections.
"""

import json
import os
import sys
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import httpx

sys.path.insert(0, ".")
from fastapi import FastAPI
from fastapi.testclient import TestClient

from saas.api import jobs as jobs_api
from saas.api.auth import current_user
from saas.api.dependencies import database
from saas.data import jobs, workspaces

fails = []


def check(name, got, want=True):
    ok = want(got) if callable(want) else got == want
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"   got {got!r}"))
    ok or fails.append(name)


def frames(text):
    """Parse an event-stream body into (event, data) pairs, skipping comments and blank separators."""
    out = []
    for block in text.split("\n\n"):
        name, data = None, []
        for line in block.splitlines():
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                data.append(line[5:].strip())
        if name:
            out.append((name, json.loads("\n".join(data)) if data else None))
    return out


def build(database_url, user, workspace):
    app = FastAPI()
    # The stream opens its own short-lived connections, so it reads the URL from app settings rather than
    # taking the request-scoped database dependency.
    app.state.settings = SimpleNamespace(database_url=database_url)
    app.include_router(jobs_api.router)
    app.dependency_overrides[current_user] = lambda: user

    def test_database():
        with workspaces.open_database(database_url) as conn:
            yield conn

    app.dependency_overrides[database] = test_database
    return app


def main():
    url = os.environ["XOCLIP_HOSTED_DATABASE_URL"]
    user, stranger = uuid4(), uuid4()

    with workspaces.open_database(url) as conn:
        conn.execute("TRUNCATE xoclip.jobs, xoclip.job_attempts, xoclip.upload_sessions CASCADE")
        conn.commit()
        workspace = workspaces.ensure_personal(conn, user)["id"]
        source = uuid4()
        conn.execute(
            """INSERT INTO xoclip.upload_sessions
            (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status, object_etag, source_seconds)
            VALUES (%s, %s, %s, 'fixture.mp4', 100, %s, 'fixture', 'ready', 'fixture-etag', 60)""",
            (source, workspace, user, str(source)),
        )
        job = conn.execute(
            """INSERT INTO xoclip.jobs (workspace_id, source_id, created_by, idempotency_key, status, stage)
            VALUES (%s, %s, %s, gen_random_uuid(), 'running', 'Finding the best moments') RETURNING id""",
            (workspace, source, user),
        ).fetchone()["id"]
        conn.execute("""INSERT INTO xoclip.job_attempts (job_id, attempt_no, status)
                        VALUES (%s, 1, 'running')""", (job,))
        conn.commit()

    app = build(url, user, workspace)

    # ---- the stream carries status immediately, and stays open while the job is still working
    with TestClient(app) as client:
        with client.stream("GET", f"/v1/workspaces/{workspace}/jobs/{job}/events") as response:
            check("the stream opens with 200", response.status_code, 200)
            check("it is served as an event stream",
                  response.headers.get("content-type", "").startswith("text/event-stream"))
            check("proxies must not buffer it", response.headers.get("x-accel-buffering"), "no")
            check("caches must not keep it", response.headers.get("cache-control"), "no-store")
            # A running job keeps the connection open, so read the first frame and stop rather than waiting
            # for a close that only happens when the job finishes.
            chunks, head = [], ""
            for text in response.iter_text():
                chunks.append(text)
                head += text
                if "\n\n" in head:
                    break

    events = frames(head)
    names = [name for name, _ in events]
    check("it sends a status event", names.count("status") >= 1, True)
    check("it does not announce an end while the job runs", "end" in names, False)
    first = events[0][1]
    check("the first event carries the job status", first["status"], "running")
    check("it carries the stage a creator reads", first["stage"], "Finding the best moments")
    check("it carries the queue place field", "pos_in_queue" in first, True)

    # ---- a finished job ends the stream immediately rather than hanging
    with workspaces.open_database(url) as conn:
        conn.execute("UPDATE xoclip.jobs SET status = 'done', stage = 'Clips ready' WHERE id = %s", (job,))
        conn.commit()

    with TestClient(app) as client:
        with client.stream("GET", f"/v1/workspaces/{workspace}/jobs/{job}/events") as response:
            body = ""
            for text in response.iter_text():
                body += text
    finished = frames(body)
    check("a finished job reports done and closes", finished[0][1]["status"], "done")
    check("and nothing follows it", [n for n, _ in finished].count("status"), 1)

    # ---- an event stream must not pin a database connection for its lifetime
    from saas.api import jobs as source_module
    import inspect
    signature = inspect.signature(source_module.job_events)
    annotations = {name: str(value.annotation) for name, value in signature.parameters.items()}
    check("the stream does not take the request-scoped database dependency",
          any("Database" in value for value in annotations.values()), False)

    # ---- access control: a stranger's workspace is not readable, and neither is a missing job
    stranger_app = build(url, stranger, workspace)
    with TestClient(stranger_app) as client:
        response = client.get(f"/v1/workspaces/{workspace}/jobs/{job}/events")
        check("another user cannot stream this workspace", response.status_code, 404)
        check("a missing job is not streamed",
              client.get(f"/v1/workspaces/{workspace}/jobs/{uuid4()}/events").status_code, 404)

    print()
    if fails:
        print(f"{len(fails)} failed")
        raise SystemExit(1)
    print("ALL PASSED")


if __name__ == "__main__":
    main()
