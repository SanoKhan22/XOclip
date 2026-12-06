"""Run the API locally with real ES256 authentication and measure it with the load generator.

Goals.md G0.4. The generator's authenticated profile has never been exercised because no token exists. This
starts the genuine app -- same `create_app`, same `CreatorSessions.verify`, same membership checks -- against a
local JWKS, mints a valid token, and serves it on a port the generator can drive.

This is a measurement of the authenticated path, not the live gate. The gate still needs a real invited
account through 8769.
"""

import argparse
import json
import os
import sys
from uuid import UUID, uuid4

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import httpx
import uvicorn

from scripts.local_auth_jwks import make_key, mint, serve_jwks


class _SigningStore:
    """Enough of R2Store to build a response, so project routes can be measured offline.

    The real store signs against R2; without credentials this harness previously passed `object()`, which has no
    `sign_thumbnail` at all, so every route listing a project raised `AttributeError` and could only be measured
    as an empty page. These URLs are deliberately obvious placeholders - nothing here is fetchable.
    """

    def sign_thumbnail(self, key, expires):
        return f"https://example.invalid/thumb/{key}" if key else None

    def sign_artifact(self, key, clip_id, *, download, expires):
        return f"https://example.invalid/clip/{clip_id}"

    def sign_source_preview(self, key, expires):
        return f"https://example.invalid/source/{key}"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8799)
    parser.add_argument("--database-url", required=True)
    parser.add_argument("--user", default=None, help="Existing user id to authenticate as")
    parser.add_argument("--token-out", required=True, help="Write the minted bearer token here")
    parser.add_argument("--warm-workspace", action="store_true",
                        help="Create the personal workspace and a ready source so reads return rows")
    parser.add_argument("--cert", help="TLS certificate for the local JWKS endpoint")
    parser.add_argument("--key", help="TLS key for the local JWKS endpoint")
    parser.add_argument("--ca", help="CA bundle the API should trust for the local issuer")
    args = parser.parse_args()

    # The API validates the issuer as an HTTPS origin, which is correct; trust the throwaway certificate
    # explicitly rather than relaxing the check.
    if args.ca:
        os.environ["SSL_CERT_FILE"] = args.ca

    from saas.api.app import create_app
    from saas.api.settings import Settings
    from saas.data import workspaces

    private, jwk = make_key()
    user = UUID(args.user) if args.user else uuid4()
    server, base = serve_jwks(jwk, args.cert, args.key, user={
        "id": str(user), "email": "load@example.test", "role": "authenticated",
        "email_confirmed_at": "2026-12-01T10:00:00Z",
        "app_metadata": {"providers": ["google"]},
    })
    if args.warm_workspace:
        with workspaces.open_database(args.database_url) as conn:
            workspace = workspaces.ensure_personal(conn, user)["id"]
            source = uuid4()
            conn.execute(
                """INSERT INTO xoclip.upload_sessions
                (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status,
                 object_etag, source_seconds)
                VALUES (%s, %s, %s, 'load.mp4', 100, %s, 'load', 'ready', 'load-etag', 120)
                ON CONFLICT DO NOTHING""",
                (source, workspace, user, str(source)),
            )
            conn.commit()

    settings = Settings(database_url=args.database_url, supabase_url=base,
                        supabase_publishable_key="local", min_source_seconds=45)
    # `trust_env=False` in create_app means SSL_CERT_FILE is ignored, so the CA is supplied as a real TLS
    # transport rather than an environment variable. This is still a genuine HTTPS round trip to the issuer.
    transport = httpx.HTTPTransport(verify=args.ca) if args.ca else None
    app = create_app(settings, upload_store=_SigningStore(), auth_transport=transport)

    token = mint(private, base.rstrip("/") + "/auth/v1", user)
    with open(args.token_out, "w", encoding="utf-8") as handle:
        handle.write(token)
    os.chmod(args.token_out, 0o600)

    print(json.dumps({"base": f"http://127.0.0.1:{args.port}", "workspace_user": str(user),
                      "jwks": base, "token_file": args.token_out}), flush=True)
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
