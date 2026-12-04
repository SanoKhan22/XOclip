"""Hosted API timing, pooled transactions and locally verified creator sessions."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import os
import sys
import time
from threading import Event
from uuid import uuid4

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

sys.path.insert(0, ".")
from saas.api.app import create_app
from saas.api.dependencies import Database
from saas.api.settings import Settings


def main():
    owner = uuid4()
    key = ec.generate_private_key(ec.SECP256R1())
    public = json.loads(jwt.algorithms.ECAlgorithm.to_jwk(key.public_key()))
    public.update(kid="creator-key", alg="ES256", use="sig")
    calls = Counter()
    refresh_started = Event()
    let_refresh_finish = Event()
    email = "owner@example.test"
    settings = Settings(
        database_url=os.environ["XOCLIP_HOSTED_DATABASE_URL"],
        supabase_url="https://supabase.example.test",
        supabase_publishable_key="fixture",
        local_jwt=True,
        pool_size=1,
        staging_email_allowlist=frozenset({email}),
        operator_emails=frozenset({email}),
        job_quota_exempt_email=email,
        max_daily_source_seconds=1200,
    )

    reject_live = False

    def identity(request):
        calls[request.url.path] += 1
        if request.url.path.endswith("/jwks.json"):
            if calls[request.url.path] > 1:
                refresh_started.set()
                assert let_refresh_finish.wait(timeout=5)
            return httpx.Response(200, json={"keys": [public]})
        assert request.url.path == "/auth/v1/user"
        if reject_live:
            return httpx.Response(401)
        return httpx.Response(200, json={
            "id": str(owner), "email": email, "email_confirmed_at": "2026-12-01",
            "role": "authenticated", "is_anonymous": False, "app_metadata": {"providers": ["google"]},
        })

    def authorization(kid="creator-key", **overrides):
        now = int(time.time())
        claims = {
            "iss": settings.supabase_url + "/auth/v1", "aud": "authenticated", "sub": str(owner),
            "exp": now + 300, "iat": now, "session_id": str(session_id), "email": email,
            "role": "authenticated", "is_anonymous": False, "app_metadata": {"providers": ["google"]},
        }
        claims.update(overrides)
        return {"Authorization": "Bearer " + jwt.encode(claims, key, algorithm="ES256", headers={"kid": kid})}

    app = create_app(settings, auth_transport=httpx.MockTransport(identity))

    @app.get("/pool-test")
    def pool_test(conn: Database, reject: bool = False):
        pid = conn.execute("SELECT pg_backend_pid() AS pid").fetchone()["pid"]
        if reject:
            conn.execute("SELECT 1 / 0")
        return {"pid": pid}

    session_id = uuid4()
    with TestClient(app, raise_server_exceptions=False) as client:
        health = client.get("/healthz")
        assert health.status_code == 200 and "api;dur=" in health.headers["Server-Timing"]
        assert len(health.headers["X-Request-ID"]) == 32
        first = client.get("/v1/me/profile", headers=authorization())
        assert first.status_code == 200 and first.json()["email"] == email
        assert "auth_http;dur=" in first.headers["Server-Timing"]
        second = client.get("/v1/me/profile", headers=authorization())
        assert second.status_code == 200 and "jwt;dur=" in second.headers["Server-Timing"]
        assert "auth_http;dur=" not in second.headers["Server-Timing"]
        assert calls["/auth/v1/user"] == 1
        assert calls["/auth/v1/.well-known/jwks.json"] == 1
        invalid = (
            {"aud": "wrong"}, {"iss": "https://wrong.example.test/auth/v1"},
            {"exp": int(time.time()) - 60}, {"sub": "not-a-uuid"}, {"session_id": "not-a-uuid"},
        )
        for claims in invalid:
            assert client.get("/v1/me/profile", headers=authorization(**claims)).status_code == 401, claims
        assert client.get("/v1/me/profile", headers=authorization(is_anonymous=True)).status_code == 403
        assert client.get("/v1/me/profile", headers=authorization(app_metadata={"providers": ["email"]})).status_code == 403
        token = authorization()["Authorization"]
        prefix, signature = token.rsplit(".", 1)
        damaged = prefix + "." + ("A" if signature[0] != "A" else "B") + signature[1:]
        assert client.get("/v1/me/profile", headers={"Authorization": damaged}).status_code == 401
        assert calls["/auth/v1/user"] == 1
        assert client.get("/v1/ops/admission", headers=authorization()).status_code == 200
        assert calls["/auth/v1/user"] == 2, "operator calls must still check live Auth"
        first_pid = client.get("/pool-test")
        assert first_pid.status_code == 200
        assert all(f"{phase};dur=" in first_pid.headers["Server-Timing"] for phase in ("api", "db_pool", "sql"))
        assert client.get("/pool-test?reject=true").status_code == 500
        again = client.get("/pool-test")
        assert again.status_code == 200 and again.json() == first_pid.json()
        session_id = uuid4()
        assert client.get("/v1/me/profile", headers=authorization()).status_code == 200
        assert calls["/auth/v1/user"] == 3, "a different session must be verified before trusting its profile"

        app.state.creator_sessions.next_refresh = 0
        with ThreadPoolExecutor(max_workers=2) as threads:
            missing = threads.submit(client.get, "/v1/me/profile", headers=authorization(kid="unknown"))
            try:
                assert refresh_started.wait(timeout=5)
                known = threads.submit(client.get, "/v1/me/profile", headers=authorization())
                assert known.result(timeout=2).status_code == 200
            finally:
                let_refresh_finish.set()
            assert missing.result(timeout=5).status_code == 401

        provisioned = client.post("/v1/workspaces/personal", headers=authorization())
        assert provisioned.status_code == 200 and provisioned.json()["job_quota_exempt"]
        auth_calls = calls["/auth/v1/user"]
        bootstrap = client.get("/v1/me/bootstrap", headers=authorization())
        usage = client.get("/v1/me/processing-usage", headers=authorization())
        assert bootstrap.status_code == 200 and bootstrap.json()["workspace"]["job_quota_exempt"]
        assert usage.status_code == 200 and usage.json()["limit_seconds"] is None
        assert calls["/auth/v1/user"] == auth_calls, "warm quota hints should use the verified session"
        assert all("auth_http;dur=" not in response.headers["Server-Timing"] for response in (bootstrap, usage))
        reject_live = True
        assert client.post("/v1/workspaces/personal", headers=authorization()).status_code == 401
        assert calls["/auth/v1/user"] == auth_calls + 1, "quota exemption on writes must still check live Auth"
        print("PASS warm quota hints avoid Supabase Auth and protected writes keep fresh checks")

    print("PASS API timings, pool reuse after rollback, ES256 validation and fresh operator checks")


if __name__ == "__main__":
    main()
