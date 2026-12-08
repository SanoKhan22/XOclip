"""Share tokens for clips (Goals.md G2.1).

The property that decides the design is what a database leak buys. Storing the token itself would make every leaked
row a working link to somebody's video, so only a SHA-256 hash is persisted and the plaintext is returned exactly once,
at creation. A token therefore cannot be reissued or re-read — it can only be replaced.

Expiry and revocation are deliberately different things:

- **expiry** bounds every link automatically, so a forgotten share stops working on its own;
- **revocation** kills one link deliberately and must win even before its expiry, otherwise "revoke" is advisory.

Both are checked on every redeem, and the order matters only for the message: a revoked token that has also expired is
reported as revoked, because that is what the owner did.
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone

DEFAULT_DAYS = 7
MAX_DAYS = 90


def token_hash(token: str) -> str:
    """SHA-256 of the token. Hex, so it is a fixed-width indexable column."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def issue(workspace_id: str, job_id: str, clip_id: str, *, days: int = DEFAULT_DAYS,
          now: datetime | None = None) -> tuple[dict, str]:
    """Create a share record and its plaintext token.

    The plaintext is returned once and never stored. `token_urlsafe(32)` gives 256 bits of entropy, which is far beyond
    guessable and short enough to put in a URL.
    """
    if days <= 0 or days > MAX_DAYS:
        raise ValueError(f"Choose an expiry between 1 and {MAX_DAYS} days.")
    issued = now or datetime.now(timezone.utc)
    token = secrets.token_urlsafe(32)
    return {
        "workspace_id": workspace_id,
        "job_id": job_id,
        "clip_id": clip_id,
        "token_hash": token_hash(token),
        "created_at": issued,
        "expires_at": issued + timedelta(days=days),
        "revoked_at": None,
    }, token


def revoke(record: dict, *, now: datetime | None = None) -> dict:
    """Mark a share as revoked. Idempotent: revoking twice keeps the first timestamp."""
    if record.get("revoked_at") is not None:
        return record
    return {**record, "revoked_at": now or datetime.now(timezone.utc)}


def redeem(record: dict, token: str, *, now: datetime | None = None) -> str:
    """`ok`, `invalid`, `expired` or `revoked`.

    An empty token is `invalid` rather than a match against an empty hash, which is the one way a caller could
    accidentally present "no token" as "the token".
    """
    if not token:
        return "invalid"
    if not secrets.compare_digest(token_hash(token), record.get("token_hash") or ""):
        return "invalid"
    if record.get("revoked_at") is not None:
        return "revoked"
    if (now or datetime.now(timezone.utc)) >= record["expires_at"]:
        return "expired"
    return "ok"
