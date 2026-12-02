"""Hosted identity checks with a real PostgreSQL database and a Supabase HTTP fixture."""

import os
import sys
from dataclasses import replace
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
    settings = Settings(
        database_url=os.environ["XOCLIP_HOSTED_DATABASE_URL"],
        supabase_url="https://supabase.example.test",
        supabase_publishable_key="sb_publishable_test",
    )

    def supabase(request):
        assert request.method == "GET"
        assert str(request.url) == "https://supabase.example.test/auth/v1/user"
        assert request.headers["apikey"] == "sb_publishable_test"
        token = request.headers["authorization"].removeprefix("Bearer ")
        if token in {"expired", "invalid"}:
            return httpx.Response(401)
        if token == "unavailable":
            raise httpx.ReadTimeout("Auth service timeout", request=request)
        if token == "limited":
            return httpx.Response(429)
        if token == "malformed":
            return httpx.Response(200, json={"id": "not-a-uuid"})
        user = second if token == "second" else first
        return httpx.Response(200, json={
            "id": str(user),
            "email": "OWNER@example.test" if user == first else "other@example.test",
            "email_confirmed_at": None if token == "unconfirmed" else "2026-12-01T10:00:00Z",
            "role": "authenticated",
            "is_anonymous": token == "anonymous",
            "app_metadata": {"providers": ["email"] if token == "email-only" else ["google"]},
            "user_metadata": {"id": str(second), "role": "admin"},
        })

    def bearer(token):
        return {"Authorization": f"Bearer {token}"}

    staging_settings = replace(settings, staging_email_allowlist=frozenset({"owner@example.test"}))
    with TestClient(create_app(staging_settings, auth_transport=httpx.MockTransport(supabase))) as staging:
        endpoint = "/v1/workspaces/personal"
        for token in ("second", "unconfirmed", "email-only"):
            assert staging.post(endpoint, headers=bearer(token)).status_code == 403
        assert staging.get("/v1/me", headers=bearer("first")).json()["id"] == str(first)
        profile = staging.get("/v1/me/profile", headers=bearer("first"))
        assert profile.status_code == 200 and profile.headers["Cache-Control"] == "no-store"
        assert profile.json() == {"id": str(first), "email": "owner@example.test"}
        assert staging.get("/v1/me/profile", headers=bearer("second")).status_code == 403
        assert staging.get("/v1/me/profile").status_code == 401
        print("PASS staging only allows the verified email of an invited Google user")

    with TestClient(create_app(settings, auth_transport=httpx.MockTransport(supabase))) as client:
        assert client.get("/healthz").json() == {"ok": True}
        config = client.get("/staging/config")
        assert config.status_code == 200 and config.headers["Cache-Control"] == "no-store"
        assert config.json() == {"url": settings.supabase_url, "publishable_key": settings.supabase_publishable_key}
        for path in ("/", "/videos/", "/staging/", "/staging/ops/"):
            assert client.get(path).status_code == 404, path
        print("PASS FastAPI provides browser auth configuration and serves only API routes")
        assert client.get("/openapi.json").json()["paths"]["/v1/me"]["get"]["security"]
        requests = [None, "Basic c2Vzc2lvbg==", "Bearer", "Bearer expired", "Bearer invalid"]
        for authorization in requests:
            response = client.get("/v1/me", headers={"Authorization": authorization} if authorization else {})
            assert response.status_code == 401, response.text
            assert response.headers["WWW-Authenticate"] == "Bearer"
        response = client.get("/v1/me", headers=[(b"authorization", b"Bearer bad\xff")])
        assert response.status_code == 401
        for token in ("unavailable", "limited", "malformed"):
            assert client.get("/v1/me", headers=bearer(token)).status_code == 503
        for token in ("anonymous", "email-only"):
            assert client.get("/v1/me", headers=bearer(token)).status_code == 403
        print("PASS authentication rejects invalid, expired and ineligible sessions and handles provider failures")

        assert client.get("/v1/me", headers=bearer("first")).json() == {"id": str(first), "workspaces": []}

        def provision(_):
            response = client.post("/v1/workspaces/personal", headers=bearer("first"),
                                   json={"user_id": str(second), "role": "admin"})
            assert response.status_code == 200, response.text
            return response.json()

        with ThreadPoolExecutor(max_workers=4) as threads:
            results = list(threads.map(provision, range(4)))
        workspace = results[0]
        assert all(result == workspace for result in results)
        assert workspace["role"] == "owner"
        workspace_url = f"/v1/workspaces/{workspace['id']}"
        assert client.get("/v1/me", headers=bearer("first")).json() == {"id": str(first), "workspaces": [workspace]}
        assert client.get("/v1/me", headers=bearer("second")).json() == {"id": str(second), "workspaces": []}
        second_profile = client.get("/v1/me/profile", headers=bearer("second"),
                                    params={"user_id": str(first)})
        assert second_profile.json() == {"id": str(second), "email": "other@example.test"}
        with psycopg.connect(settings.database_url) as conn:
            assert conn.execute("SELECT COUNT(*) FROM xoclip.workspaces WHERE personal_owner_id = %s",
                                (first,)).fetchone() == (1,)
            assert conn.execute("SELECT role FROM xoclip.workspace_members WHERE workspace_id = %s",
                                (workspace["id"],)).fetchall() == [("owner",)]
        print("PASS concurrent personal workspace creation returns one workspace owned by the verified user")

        assert client.get(workspace_url, headers=bearer("first")).json() == workspace
        foreign = client.get(workspace_url, headers=bearer("second"))
        missing = client.get(f"/v1/workspaces/{uuid4()}", headers=bearer("second"))
        assert foreign.status_code == missing.status_code == 404 and foreign.json() == missing.json()
        creator_url = workspace_url + "/creators"
        owner = bearer("first")
        created = client.post(creator_url, headers=owner, json={"name": "  Creator A  "})
        assert created.status_code == 201, created.text
        creator = created.json()
        assert creator["name"] == "Creator A" and creator["defaults"]["min_len"] == 15
        item = creator_url + "/" + creator["id"]
        assert client.get(item, headers=bearer("second")).status_code == 404
        assert client.patch(item, headers=bearer("second"), json={"name": "Other"}).status_code == 404
        assert client.post(creator_url, headers=owner, json={"name": "Creator A"}).json()["id"] != creator["id"]
        assert client.patch(item, headers=owner, json={"defaults": {"min_len": 100}}).status_code == 422
        updated = client.patch(item, headers=owner, json={"defaults": {"captions": False}})
        assert updated.status_code == 200 and updated.json()["defaults"]["captions"] is False
        assert updated.json()["defaults"]["max_len"] == 60 and updated.headers["cache-control"] == "no-store"
        assert client.get(item, headers=owner).json() == updated.json()
        assert len(client.get(creator_url, headers=owner).json()) == 2
        with psycopg.connect(settings.database_url) as conn:
            conn.execute("INSERT INTO xoclip.workspace_members (workspace_id, user_id, role) VALUES (%s, %s, 'member')",
                         (workspace["id"], second))
        member = dict(workspace, role="member")
        assert client.get(workspace_url, headers=bearer("second")).json() == member
        assert client.get("/v1/me", headers=bearer("second")).json()["workspaces"] == [member]
        assert client.get(item, headers=bearer("second")).status_code == 200
        assert client.patch(item, headers=bearer("second"), json={"name": "Member edit"}).status_code == 403
        print("PASS creator profiles persist defaults, validate updates and enforce workspace roles")
        print("PASS workspace lookup and listing depend on membership and hide foreign workspaces")


if __name__ == "__main__":
    main()
