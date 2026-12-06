"""Serve a local JWKS and mint ES256 tokens so the authenticated path can be load-tested.

Goals.md G0.4 requires an authenticated profile. No signed-in session exists in this worktree, and the
deployed API cannot be given one. But the API verifies a normal ES256 JWT against a JWKS it fetches, so a
local JWKS plus locally minted tokens exercises the **same code path** a real session does: the same
`CreatorSessions.verify`, the same `_authenticate`, the same per-workspace membership checks.

This is not the live gate. It proves the authenticated path is measurable and that the generator's
authenticated verdict works; a real invited account through 8769 is still required for the gate itself.
"""

import json
import os
import ssl
import sys
import threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import serialization

KID = "local-load-test"


def make_key():
    private = ec.generate_private_key(ec.SECP256R1())
    numbers = private.public_key().public_numbers()
    jwk = {
        "kty": "EC", "crv": "P-256", "alg": "ES256", "use": "sig", "kid": KID,
        "x": jwt.utils.base64url_encode(numbers.x.to_bytes(32, "big")).decode(),
        "y": jwt.utils.base64url_encode(numbers.y.to_bytes(32, "big")).decode(),
    }
    return private, jwk


def mint(private, issuer, subject, *, email="load@example.test", seconds=3600):
    now = datetime.now(timezone.utc)
    claims = {
        "iss": issuer, "aud": "authenticated", "sub": str(subject),
        "iat": int(now.timestamp()), "exp": int((now + timedelta(seconds=seconds)).timestamp()),
        "session_id": str(uuid4()), "email": email, "role": "authenticated",
        "app_metadata": {"providers": ["google"]},
    }
    return jwt.encode(claims, private, algorithm="ES256", headers={"kid": KID})


class JwksHandler(BaseHTTPRequestHandler):
    # One connection per request would close before a browser's follow-up arrives.
    protocol_version = "HTTP/1.1"

    document = {}
    # The API verifies the token against the keys and then asks the issuer who the user is. The second call is
    # what makes a session "live", so an authenticating test has to answer it too.
    user = {}

    def _cors(self):
        """Allow the dashboard origin, echoing whatever headers the preflight asked for.

        The issuer is a different origin from the app, so a browser preflights every request and refuses it
        unless each header is named. A fixed list went stale the moment supabase-js added
        `x-supabase-api-version`, which broke a request that curl served without complaint.
        """
        self.send_header("access-control-allow-origin", "*")
        self.send_header("access-control-allow-headers",
                         self.headers.get("access-control-request-headers", "authorization, apikey, content-type"))
        self.send_header("access-control-allow-methods", "GET, POST, PUT, OPTIONS")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def _reply(self, payload):
        body = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.endswith("/auth/v1/user"):
            self._reply(self.user)
            return
        if not self.path.endswith("/.well-known/jwks.json"):
            self.send_response(404)
            self.end_headers()
            return
        body = json.dumps(self.document).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def serve_jwks(jwk, cert=None, key=None, user=None):
    """Run the JWKS endpoint on a free port in a background thread.

    The API requires an HTTPS issuer origin, and that check is right -- it is the same validation a real
    deployment relies on. Rather than weaken it for a test, the local endpoint speaks TLS with a throwaway
    certificate and the client trusts that certificate explicitly.
    """
    JwksHandler.document = {"keys": [jwk]}
    JwksHandler.user = user or {}
    server = ThreadingHTTPServer(("127.0.0.1", 0), JwksHandler)
    if cert and key:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        scheme = "https"
    else:
        scheme = "http"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"{scheme}://127.0.0.1:{server.server_port}"
