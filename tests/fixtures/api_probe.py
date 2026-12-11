"""Prove G4.5's outcome events over the real HTTP surface: dedup (C5.1) and tenant isolation (C5.2)."""
import sys
sys.path.insert(0, "/src")
from fastapi.testclient import TestClient
import httpx, psycopg
from psycopg.rows import dict_row
from saas.api.app import create_app
from saas.api.settings import Settings

DSN = "postgresql://postgres:g4test@172.17.0.3:5432/xoclip_g4"
WS, OTHER_WS, USER, OTHER = ("11111111-1111-4111-8111-111111111111", "66666666-6666-4666-8666-666666666666",
                             "22222222-2222-4222-8222-222222222222", "77777777-7777-4777-8777-777777777777")
SRC, JOB, ATT, CLIP = ("99999999-9999-4999-8999-999999999999", "33333333-3333-4333-8333-333333333333",
                       "44444444-4444-4444-8444-444444444444", "c1")


class Auth(httpx.BaseTransport):
    def handle_request(self, request):
        if request.url.path.endswith("/auth/v1/user"):
            return httpx.Response(200, json={"id": USER, "email": "p@gmail.com", "role": "authenticated",
                                             "app_metadata": {"providers": ["google"]}})
        if "/jwks" in request.url.path:
            return httpx.Response(200, json={"keys": []})
        return httpx.Response(404, json={})


with psycopg.connect(DSN, autocommit=True, row_factory=dict_row) as conn:
    for t in ("clip_choice_events", "clip_artifacts", "job_attempts", "jobs", "upload_sessions",
              "workspace_members", "workspaces"):
        conn.execute(f"DELETE FROM xoclip.{t}")
    for ws, owner in ((WS, USER), (OTHER_WS, OTHER)):
        conn.execute("INSERT INTO xoclip.workspaces (id, personal_owner_id) VALUES (%s, %s)", (ws, owner))
        conn.execute("INSERT INTO xoclip.workspace_members (workspace_id, user_id, role) VALUES (%s, %s, 'owner')",
                     (ws, owner))
    conn.execute("INSERT INTO xoclip.upload_sessions (id, workspace_id, created_by, filename, size_bytes, object_key, "
                 "object_etag, status) VALUES (%s, %s, %s, 'p.mp4', 1024, 'p/s.mp4', 'e', 'ready')", (SRC, WS, USER))
    conn.execute("INSERT INTO xoclip.jobs (id, workspace_id, source_id, created_by, idempotency_key, status, stage) "
                 "VALUES (%s, %s, %s, %s, '55555555-5555-4555-8555-555555555555', 'done', 'done')", (JOB, WS, SRC, USER))
    conn.execute("INSERT INTO xoclip.job_attempts (id, job_id, attempt_no, status) VALUES (%s, %s, 1, 'done')",
                 (ATT, JOB))
    conn.execute("INSERT INTO xoclip.clip_artifacts (attempt_id, clip_id, object_key, object_etag, size_bytes, title, "
                 "start_seconds, end_seconds, score, recommendation_rank, selection_model, selection_prompt) VALUES "
                 "(%s, %s, 'p/c1.mp4', 'e1', 2048, 'Probe', 1, 4, 72, 1, 'gemini-3-pro', 'v9')", (ATT, CLIP))
    rev = conn.execute("SELECT md5(object_key) AS r FROM xoclip.clip_artifacts").fetchone()["r"]

settings = Settings(database_url=DSN, supabase_url="https://p.invalid", supabase_publishable_key="p", pool_size=0)
app = create_app(settings, auth_transport=Auth())
HEAD = {"Authorization": "Bearer p.t.v"}
BASE = f"/v1/workspaces/{WS}/jobs/{JOB}"

def count():
    with psycopg.connect(DSN, autocommit=True) as c:
        return c.execute("SELECT count(*) FROM xoclip.clip_choice_events").fetchone()[0]

with TestClient(app) as client:
    body = [{"clip_id": CLIP, "media_revision": rev, "kind": "exported", "surface": "grid", "sort": "score",
            "event_id": "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"}]
    print("record exported ->", client.post(BASE + "/clip-choices", headers=HEAD, json=body).status_code, "rows:", count())
    print("replay same     ->", client.post(BASE + "/clip-choices", headers=HEAD, json=body).status_code, "rows:", count())
    bad_rev = [body[0] | {"media_revision": "0" * 32}]
    print("stale media rev ->", client.post(BASE + "/clip-choices", headers=HEAD, json=bad_rev).status_code)
    other = f"/v1/workspaces/{OTHER_WS}/jobs/{JOB}/clip-choices"
    print("other workspace ->", client.post(other, headers=HEAD, json=body).status_code, "rows:", count())
