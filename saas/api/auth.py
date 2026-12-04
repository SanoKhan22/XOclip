"""Verify creator sessions against the configured Supabase project."""

from collections import OrderedDict
import logging
import re
from threading import Lock
from time import monotonic
from typing import Annotated
from uuid import UUID

import httpx
import jwt
from fastapi import HTTPException, Request, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .timing import measure

log = logging.getLogger(__name__)
bearer = HTTPBearer(auto_error=False)
Credentials = Annotated[HTTPAuthorizationCredentials | None, Security(bearer)]
JWKS_PATH = "/auth/v1/.well-known/jwks.json"
KEY_TTL = 300
KEY_RETRY = 10
PROFILE_TTL = 60
MAX_SESSIONS = 1024


def _invalid_session():
    return HTTPException(401, "A valid XOclip session is required.", headers={"WWW-Authenticate": "Bearer"})


def _unavailable():
    return HTTPException(503, "Sign-in verification is temporarily unavailable.")


def _require_google(profile):
    metadata = profile.get("app_metadata")
    providers = metadata.get("providers") if isinstance(metadata, dict) else None
    if (profile.get("role") != "authenticated" or profile.get("is_anonymous") is True
            or not isinstance(providers, list) or "google" not in providers):
        raise HTTPException(403, "Sign in with a Google account to use XOclip.")


def _require_invite(settings, email):
    if settings.staging_email_allowlist is not None and email not in settings.staging_email_allowlist:
        raise HTTPException(403, "This Google account has not been invited to XOclip staging.")


class CreatorSessions:
    def __init__(self, client, settings):
        self.client = client
        self.settings = settings
        self.issuer = settings.supabase_url.rstrip("/") + "/auth/v1"
        self.key_lock = Lock()
        self.key_snapshot = ({}, 0.0)
        self.next_refresh = 0.0
        self.profile_lock = Lock()
        self.profiles: OrderedDict[tuple[UUID, UUID, str], float] = OrderedDict()

    def _key(self, kid):
        keys, expires = self.key_snapshot
        if monotonic() < expires and kid in keys:
            return keys[kid]
        with self.key_lock:
            now = monotonic()
            keys, expires = self.key_snapshot
            if now < expires and kid in keys:
                return keys[kid]
            if now >= self.next_refresh:
                self.next_refresh = now + KEY_RETRY
                try:
                    with measure("jwks"):
                        response = self.client.get(JWKS_PATH)
                        response.raise_for_status()
                        document = response.json()
                    keys = {}
                    for row in document["keys"]:
                        if row.get("kty") == "EC" and row.get("alg") == "ES256" and row.get("use", "sig") == "sig":
                            keys[row["kid"]] = jwt.PyJWK.from_dict(row, algorithm="ES256").key
                    expires = monotonic() + KEY_TTL
                    self.key_snapshot = (keys, expires)
                except (httpx.HTTPError, jwt.PyJWTError, ValueError, TypeError, KeyError, AttributeError) as exc:
                    log.warning("Supabase signing keys unavailable (%s)", type(exc).__name__)
                    raise _unavailable() from None
            if monotonic() >= expires:
                raise _unavailable()
            if kid not in keys:
                raise _invalid_session()
            return keys[kid]

    def verify(self, token: str):
        try:
            with measure("jwt"):
                header = jwt.get_unverified_header(token)
                kid = header.get("kid")
                if header.get("alg") != "ES256" or not isinstance(kid, str) or not kid or len(kid) > 256:
                    raise _invalid_session()
                claims = jwt.decode(token, self._key(kid), algorithms=["ES256"], issuer=self.issuer,
                                    audience="authenticated",
                                    options={"require": ["exp", "iat", "sub", "session_id"]})
                user_id = UUID(claims["sub"])
                session_id = UUID(claims["session_id"])
        except (jwt.PyJWTError, TypeError, ValueError, AttributeError):
            raise _invalid_session() from None
        _require_google(claims)
        email = claims.get("email")
        scope = (user_id, session_id, email.casefold()) if isinstance(email, str) and email else None
        return user_id, scope

    def confirmed(self, scope):
        if scope is None:
            return False
        with self.profile_lock:
            return self.profiles.get(scope, 0) > monotonic()

    def remember(self, scope, verified_email):
        if scope is None or scope[2] != verified_email:
            return
        with self.profile_lock:
            self.profiles[scope] = monotonic() + PROFILE_TTL
            self.profiles.move_to_end(scope)
            if len(self.profiles) > MAX_SESSIONS:
                self.profiles.popitem(last=False)

    def forget(self, scope):
        with self.profile_lock:
            self.profiles.pop(scope, None)


def _live_user(request: Request, token: str, expected_user: UUID | None):
    try:
        with measure("auth_http"):
            response = request.app.state.auth_client.get("/auth/v1/user", headers={"Authorization": f"Bearer {token}"})
    except httpx.RequestError as exc:
        log.warning("Supabase user lookup failed (%s)", type(exc).__name__)
        raise _unavailable() from None
    if response.status_code in (401, 403):
        raise _invalid_session()
    if response.status_code != 200:
        log.warning("Supabase user lookup returned status %d", response.status_code)
        raise _unavailable()

    try:
        user = response.json()
        user_id = UUID(user["id"])
    except (ValueError, KeyError, TypeError, AttributeError):
        log.warning("Supabase user lookup returned an invalid user record")
        raise _unavailable() from None
    if expected_user is not None and user_id != expected_user:
        raise _invalid_session()
    _require_google(user)
    email = user.get("email")
    verified_email = email.casefold() if isinstance(email, str) and user.get("email_confirmed_at") else None
    _require_invite(request.app.state.settings, verified_email)
    request.state.verified_email = verified_email
    request.state.auth_is_live = True
    return user_id


def _authenticate(request: Request, credentials, *, fresh: bool):
    if credentials is None or len(credentials.credentials) > 8192 or not re.fullmatch(r"[A-Za-z0-9._-]+", credentials.credentials):
        raise _invalid_session()
    token = credentials.credentials
    request.state.auth_token = token
    sessions = request.app.state.creator_sessions
    if sessions is None:
        return _live_user(request, token, None)

    user_id, scope = sessions.verify(token)
    request.state.auth_subject = user_id
    request.state.auth_scope = scope
    if not fresh and sessions.confirmed(scope):
        _require_invite(request.app.state.settings, scope[2])
        request.state.verified_email = scope[2]
        return user_id
    try:
        _live_user(request, token, user_id)
    except HTTPException as exc:
        if exc.status_code in (401, 403):
            sessions.forget(scope)
        raise
    sessions.remember(scope, request.state.verified_email)
    return user_id


def current_user(request: Request, credentials: Credentials) -> UUID:
    return _authenticate(request, credentials, fresh=False)


def fresh_user(request: Request, credentials: Credentials) -> UUID:
    return _authenticate(request, credentials, fresh=True)


def job_quota_exemption_hint(request: Request) -> bool:
    """Display the quota for the verified session. Admissions recheck it live."""
    email = request.app.state.settings.job_quota_exempt_email
    return email is not None and request.state.verified_email == email


def has_job_quota_exemption(request: Request) -> bool:
    if not job_quota_exemption_hint(request):
        return False
    if not getattr(request.state, "auth_is_live", False):
        try:
            _live_user(request, request.state.auth_token, request.state.auth_subject)
        except HTTPException as exc:
            if exc.status_code in (401, 403):
                request.app.state.creator_sessions.forget(request.state.auth_scope)
            raise
    return job_quota_exemption_hint(request)
