"""Granting the browser a proxy URL (Goals.md G3.1.3).

This is an authorization decision, not a lookup. Three rules, each of which is a way to leak footage if it is missed:

1. **Sign the derivative, never the source.** The key is checked against this workspace's prefix, so a key from another
   tenant can never be signed even if it reaches this function.
2. **Refuse, do not explain.** A workspace mismatch is a refusal with no URL; the caller turns it into the same 404 as a
   missing clip, so the response does not reveal that the clip exists elsewhere.
3. **Fall back quietly when the proxy is absent.** A newly created clip has no proxy for a few seconds. An editor that
   refuses to open is worse than one that opens unoptimised, so a missing derivative is a normal state that serves the
   source preview and says so.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum

#: Long enough for a seek to complete, short enough that a copied URL dies quickly.
PROXY_URL_SECONDS = 300


class GrantState(str, Enum):
    READY = "ready"
    PENDING = "pending"
    REFUSED = "refused"


@dataclass(frozen=True)
class Grant:
    state: GrantState
    url: str | None
    fallback: bool
    expires_in: int


def grant_for_clip(store, key: str, fallback_url: str, *, expires: int = PROXY_URL_SECONDS,
                   workspace_id: str | None = None,
                   expected_prefix: str | None = None) -> Grant:
    """Decide what this caller may be given, and sign only that."""
    if expected_prefix is not None and not key.startswith(expected_prefix):
        return Grant(GrantState.REFUSED, None, False, 0)
    if workspace_id is not None:
        # Defence in depth: even without an explicit prefix, the key must live under this workspace.
        if not key.startswith(f"workspaces/{workspace_id}/"):
            return Grant(GrantState.REFUSED, None, False, 0)

    try:
        # head_object_size, not head_object: the store exposes the former, and calling a missing method was caught by the
        # `except` below and turned into a permanent PENDING - the proxy existed and was never served.
        head = store.head_object_size(key)
    except Exception:
        # We cannot prove the object exists, so signing it would hand out a URL that 404s. The source is a safe answer.
        return Grant(GrantState.PENDING, fallback_url, True, expires)

    if not head:
        return Grant(GrantState.PENDING, fallback_url, True, expires)

    return Grant(GrantState.READY, store.sign_proxy(key, expires), False, expires)


# --- the HTTP surface ------------------------------------------------------------------------------------------------

from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from saas.data import artifacts
from saas.data import proxies as proxy_rows
from saas.api.dependencies import Database, UserId
from saas.api.uploads import Storage
from saas.events import emit
from saas.storage.r2 import StorageUnavailable
from saas.workers.proxy import proxy_key

router = APIRouter(prefix="/v1/workspaces/{workspace_id}/jobs", tags=["Proxy"])

PROXY_PREFIX = "workspaces/{workspace_id}/proxies/"


class ClipProxy(BaseModel):
    url: str
    kind: str          # "proxy" or "source"
    expires_in: int
    fallback: bool
    # The clip's own source window, which is what the proxy was encoded from. The client needs it to map its own timeline:
    # the proxy's t=0 is this start, not the source's.
    start_us: int
    end_us: int


@router.get("/{job_id}/clips/{clip_id}/proxy", response_model=ClipProxy)
def clip_proxy(workspace_id: UUID, job_id: UUID, clip_id: str, response: Response,
               user_id: UserId, conn: Database, store: Storage, request: Request):
    """Where the editor should load this clip's video from."""
    clip = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if clip is None:
        # The same answer for "no such clip" and "not yours": the response must not reveal that a clip exists elsewhere.
        raise HTTPException(404, "Clip not found.")

    # The proxy is keyed on the clip's current range; the edit window is what the compositor needs to draw.
    start_us = int(clip.get("start", clip.get("start_seconds", 0)) * 1_000_000)
    end_us = int(clip.get("end", clip.get("end_seconds", 0)) * 1_000_000)
    source = conn.execute(
        """SELECT u.object_key, u.object_etag, u.source_seconds
           FROM xoclip.job_attempts AS a
           JOIN xoclip.jobs AS j ON j.id = a.job_id
           JOIN xoclip.upload_sessions AS u ON u.workspace_id = j.workspace_id AND u.id = j.source_id
           WHERE a.id = %s AND j.workspace_id = %s""",
        (clip["attempt_id"], workspace_id),
    ).fetchone()
    if source is None:
        # The artifact outlived its source row; there is nothing to fall back to, so say so rather than 500.
        raise HTTPException(404, "Clip media is unavailable.")
    # The etag is part of the key's identity, so it must be the real one: an empty etag would make every re-ingest share a
    # proxy with the previous bytes, which is a wrong preview that looks like an editor bug.
    key = proxy_key(str(workspace_id), str(clip["attempt_id"]), clip_id, start_us, end_us,
                    str(source.get("object_etag") or ""))
    fallback = store.sign_source_preview(source["object_key"], PROXY_URL_SECONDS)

    grant = grant_for_clip(store, key, fallback, expires=PROXY_URL_SECONDS,
                           workspace_id=str(workspace_id),
                           expected_prefix=f"workspaces/{workspace_id}/proxies/")
    if grant.state is GrantState.REFUSED:
        raise HTTPException(404, "Clip not found.")
    if grant.state is GrantState.PENDING:
        # Queue the build so the next request finds it ready. Enqueue is idempotent, so two editors opening the same clip
        # produce one row rather than two encodes racing to write the same key.
        proxy_rows.enqueue(conn, workspace_id, clip["attempt_id"], clip_id, key, start_us, end_us)
        # Spawn whenever the row is not ready, NOT only when the insert created it. `ON CONFLICT DO NOTHING` returns None
        # for a row that is already queued, so keying the spawn on the insert result meant a proxy orphaned by a failed
        # build - or one whose spawn was lost - could never be retried by any later request.
        row = proxy_rows.status(conn, workspace_id, key)
        spawn = getattr(request.app.state, "proxy_dispatch", None)
        if row is not None and row["status"] != "ready" and spawn is not None:
            spawn(str(workspace_id), key)
        # Not an error: a fresh clip has no proxy for a few seconds and the editor should still open.
        response.headers["Cache-Control"] = "no-store"
        emit("clip.proxy_pending", job_id=job_id, attempt_id=clip["attempt_id"], component="api", clip_id=clip_id)
        # The fallback is the ORIGINAL upload, not the clip window: it starts at source zero and runs to the source's end.
        # Reporting the clip's window here made the client believe a full-length video began at the clip's start, so the
        # picture played the wrong moment while the captions described the right one - which reads as "captions stacked
        # over the wrong video" (DG3.1). The client maps its timeline from these two numbers, so they must describe the
        # file the URL actually resolves to.
        whole_source_us = int(float(source["source_seconds"] or 0) * 1_000_000)
        return {"url": grant.url, "kind": "source", "expires_in": grant.expires_in, "fallback": True,
                "start_us": 0,
                # An unknown duration (a row from before the column was filled) must not claim the clip's end either: the
                # honest answer is the clip's window, because that is the part the creator is looking at.
                "end_us": whole_source_us if whole_source_us > 0 else end_us}

    response.headers["Cache-Control"] = "no-store"
    emit("clip.proxy_issued", job_id=job_id, attempt_id=clip["attempt_id"], component="api", clip_id=clip_id)
    return {"url": grant.url, "kind": "proxy", "expires_in": grant.expires_in, "fallback": False,
            "start_us": start_us, "end_us": end_us}
