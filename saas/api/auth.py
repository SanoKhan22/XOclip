"""Verify a user's bearer token with the configured Supabase project."""

import logging
import re
from typing import Annotated
from uuid import UUID

import httpx
from fastapi import HTTPException, Request, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

log = logging.getLogger(__name__)
bearer = HTTPBearer(auto_error=False)


def _invalid_session():
    return HTTPException(401, "A valid XOclip session is required.", headers={"WWW-Authenticate": "Bearer"})


def current_user(request: Request, credentials: Annotated[HTTPAuthorizationCredentials | None, Security(bearer)]) -> UUID:
    if credentials is None or not re.fullmatch(r"[A-Za-z0-9._-]+", credentials.credentials):
        raise _invalid_session()

    try:
        response = request.app.state.auth_client.get(
            "/auth/v1/user", headers={"Authorization": f"Bearer {credentials.credentials}"}
        )
    except httpx.RequestError as exc:
        log.warning("Supabase user lookup failed (%s)", type(exc).__name__)
        raise HTTPException(503, "Sign-in verification is temporarily unavailable.") from None
    if response.status_code in (401, 403):
        raise _invalid_session()
    if response.status_code != 200:
        log.warning("Supabase user lookup returned status %d", response.status_code)
        raise HTTPException(503, "Sign-in verification is temporarily unavailable.")

    try:
        user = response.json()
        user_id = UUID(user["id"])
    except (ValueError, KeyError, TypeError, AttributeError):
        log.warning("Supabase user lookup returned an invalid user record")
        raise HTTPException(503, "Sign-in verification is temporarily unavailable.") from None

    metadata = user.get("app_metadata")
    providers = metadata.get("providers") if isinstance(metadata, dict) else None
    if (user.get("role") != "authenticated" or user.get("is_anonymous") is True
            or not isinstance(providers, list) or "google" not in providers):
        raise HTTPException(403, "Sign in with a Google account to use XOclip.")
    email = user.get("email")
    verified_email = email.casefold() if isinstance(email, str) and user.get("email_confirmed_at") else None
    allowlist = request.app.state.settings.staging_email_allowlist
    if allowlist is not None and verified_email not in allowlist:
        raise HTTPException(403, "This Google account has not been invited to XOclip staging.")
    request.state.verified_email = verified_email
    return user_id


def has_job_quota_exemption(request: Request) -> bool:
    email = request.app.state.settings.job_quota_exempt_email
    return email is not None and request.state.verified_email == email
