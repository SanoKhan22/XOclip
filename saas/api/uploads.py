"""Workspace upload routes. Video bytes go directly to object storage."""

import math
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from saas.data import uploads, workspaces

from .dependencies import UploadDatabase, UserId

router = APIRouter(prefix="/v1/workspaces/{workspace_id}/uploads", tags=["Uploads"])

PART_SIZE = 16 * 1024 * 1024
MAX_SIZE = 512 * 1024 * 1024
URL_SECONDS = 900


class NewUpload(BaseModel):
    filename: str = Field(min_length=5, max_length=255)
    size: int = Field(strict=True, gt=0, le=MAX_SIZE)


class UploadSession(BaseModel):
    id: UUID
    filename: str
    size: int
    part_size: int
    status: Literal["pending", "ready", "rejected", "expired"]
    expires_at: datetime
    uploaded_parts: list[int]
    source_seconds: int | None = None


class PartURL(BaseModel):
    url: str
    length: int
    expires_in: int


def upload_store(request: Request):
    store = request.app.state.upload_store
    if store is None:
        raise HTTPException(503, "Uploads are temporarily unavailable.")
    return store


Storage = Annotated[object, Depends(upload_store)]


def upload_limits(request: Request):
    """The minimum source length a clip job needs. Enforced here, not only in the browser."""
    return request.app.state.settings.min_source_seconds


MinSourceSeconds = Annotated[int, Depends(upload_limits)]


def _clock(seconds: int) -> str:
    """A length a person reads: 45 seconds, 1 minute, 1 minute 30 seconds."""
    seconds = int(seconds)
    if seconds < 60:
        return f"{seconds} second{'s' if seconds != 1 else ''}"
    minutes, rest = divmod(seconds, 60)
    head = f"{minutes} minute{'s' if minutes != 1 else ''}"
    return f"{head} {rest} seconds" if rest else head


def _require_long_enough(source_seconds: int, min_seconds: int):
    """An already-ready upload must still satisfy the current minimum."""
    if source_seconds < min_seconds:
        raise HTTPException(422, f"This video is only {_clock(source_seconds)} long. Upload a video that is at least "
                                 f"{_clock(min_seconds)} long.")


def _session(conn, workspace_id, upload_id, user_id, *, lock=False):
    row = uploads.for_member(conn, workspace_id, upload_id, user_id, lock=lock)
    if row is None:
        raise HTTPException(404, "Upload not found.")
    return row


def _remaining(row):
    return int((row["expires_at"] - datetime.now(timezone.utc)).total_seconds())


def _view(row, received=()):
    status = row["status"]
    if status == "pending" and _remaining(row) <= 0:
        status = "expired"
    return {"id": row["id"], "filename": row["filename"], "size": row["size_bytes"], "part_size": PART_SIZE,
            "status": status, "expires_at": row["expires_at"], "uploaded_parts": sorted(received),
            "source_seconds": row["source_seconds"]}


def _require_pending(row):
    if row["status"] != "pending":
        raise HTTPException(409, "This upload no longer accepts parts.")
    remaining = _remaining(row)
    if remaining <= 0:
        raise HTTPException(410, "This upload session has expired.")
    return remaining


def release(store, row):
    """Abandon an upload and release whatever it stored.

    One path for both cases: a creator who gives up, and a sweep for one nobody came back to. Two paths would
    drift, and the second would be the one that leaks.

    A finished upload is left alone — deleting a `ready` source would destroy a video the creator still wants.
    """
    if row["status"] != "pending":
        return False
    # Abort first: parts already sent are billed storage until the multipart upload is abandoned.
    store.abort_multipart(row["object_key"], row["multipart_id"])
    # A completed-but-unverified object can also exist, so remove it if present.
    if store.head(row["object_key"]) is not None:
        store.delete(row["object_key"])
    return True


def sweepable(row) -> bool:
    """Whether an upload is past its window and safe to release.

    Only `pending` rows: a live upload is still receiving bytes, and a finished one is a source in use.
    """
    return row["status"] == "pending" and _remaining(row) <= 0


def _part_length(row, number):
    return max(0, min(PART_SIZE, row["size_bytes"] - (number - 1) * PART_SIZE))


@router.post("", response_model=UploadSession, status_code=201)
def start(workspace_id: UUID, body: NewUpload, user_id: UserId, conn: UploadDatabase, store: Storage):
    if workspaces.get_for_user(conn, workspace_id, user_id) is None:
        raise HTTPException(404, "Workspace not found.")
    if not body.filename.lower().endswith(".mp4") or any(c in body.filename for c in "/\\\0"):
        raise HTTPException(422, "Choose an MP4 video.")
    upload_id = uuid4()
    key = f"workspaces/{workspace_id}/sources/{upload_id}.mp4"
    multipart_id = store.begin(key, upload_id)
    row = uploads.create(conn, upload_id, workspace_id, user_id, body.filename, body.size, key, multipart_id)
    return _view(row)


@router.get("/{upload_id}", response_model=UploadSession)
def status(workspace_id: UUID, upload_id: UUID, user_id: UserId, conn: UploadDatabase, store: Storage):
    row = _session(conn, workspace_id, upload_id, user_id)
    received = ()
    if row["status"] == "pending" and _remaining(row) > 0:
        received = (p["PartNumber"] for p in store.parts(row["object_key"], row["multipart_id"])
                    if p["PartNumber"] >= 1 and p["Size"] == _part_length(row, p["PartNumber"]))
    return _view(row, received)


@router.post("/{upload_id}/parts/{number}", response_model=PartURL)
def part_url(workspace_id: UUID, upload_id: UUID, number: int, response: Response,
             user_id: UserId, conn: UploadDatabase, store: Storage):
    row = _session(conn, workspace_id, upload_id, user_id)
    remaining = _require_pending(row)
    length = _part_length(row, number) if number >= 1 else 0
    if not length:
        raise HTTPException(422, "Part number is outside this upload.")
    expires = min(URL_SECONDS, remaining)
    response.headers["Cache-Control"] = "no-store"
    url = store.sign_part(row["object_key"], row["multipart_id"], number, length, expires)
    return {"url": url, "length": length, "expires_in": expires}


@router.delete("/{upload_id}", response_model=UploadSession)
def abandon(workspace_id: UUID, upload_id: UUID, user_id: UserId, conn: UploadDatabase, store: Storage):
    """Give up on an upload and release what it stored.

    Without this an abandoned upload keeps every sent part billed as storage, with nothing in the dashboard to
    show it (Goals.md G1.2). A finished upload is refused rather than deleted, because that would destroy a
    source the creator is still using.
    """
    row = _session(conn, workspace_id, upload_id, user_id, lock=True)
    if row["status"] == "ready":
        raise HTTPException(409, "This upload finished and cannot be abandoned. Delete the video instead.")
    if not release(store, row):
        return _view(row)
    return _view(uploads.finish(conn, upload_id, "expired"))


@router.post("/{upload_id}/finalize", response_model=UploadSession)
def finalize(workspace_id: UUID, upload_id: UUID, user_id: UserId, conn: UploadDatabase, store: Storage,
             min_seconds: MinSourceSeconds):
    row = _session(conn, workspace_id, upload_id, user_id, lock=True)
    if row["status"] == "ready":
        if row["source_seconds"] is not None:
            _require_long_enough(row["source_seconds"], min_seconds)
            return _view(row)
        # Older ready uploads have a verified object but lack a measured duration.
        source_seconds = store.video_seconds(row["object_key"], row["object_etag"])
        if source_seconds is None:
            raise HTTPException(422, "Could not verify the length of this video. Upload a new copy.")
        _require_long_enough(source_seconds, min_seconds)
        return _view(uploads.finish(conn, upload_id, "ready", row["object_etag"], source_seconds))
    if row["status"] == "rejected":
        raise HTTPException(422, "The uploaded file was rejected.")
    _require_pending(row)

    key, multipart_id = row["object_key"], row["multipart_id"]
    obj = store.head(key)
    if obj is None:
        parts = sorted(store.parts(key, multipart_id), key=lambda p: p["PartNumber"])
        count = (row["size_bytes"] + PART_SIZE - 1) // PART_SIZE
        if len(parts) != count or any(p["PartNumber"] != n or p["Size"] != _part_length(row, n)
                                      for n, p in enumerate(parts, 1)):
            raise HTTPException(409, "Upload all parts at the expected sizes before finalizing.")
        store.complete(key, multipart_id, parts)
        obj = store.head(key)
        if obj is None:
            raise HTTPException(503, "The uploaded file could not be verified yet.")

    if obj["upload_id"] != str(upload_id):
        raise HTTPException(409, "The stored object does not match this upload.")
    # One probe, not two: `media_facts` carries the duration as well as rotation, frame rate and the VFR flag, so the
    # admission check below and the compositor downstream are reading the same measurement of the same bytes (G3.1.1).
    facts = store.media_facts(key, obj["etag"]) if obj["size"] == row["size_bytes"] else None
    # Rounded UP, matching `probe_mp4`: a 59.4 second file counts as 60, so the "at least 60 seconds" gate does not refuse
    # a video that is a fraction short in the container but a full minute to a creator.
    source_seconds = None
    if facts is not None and facts.duration_seconds is not None:
        source_seconds = max(1, math.ceil(facts.duration_seconds))
    if source_seconds is None:
        store.delete(key)
        uploads.finish(conn, upload_id, "rejected")
        return JSONResponse({"detail": "Upload an MP4 with audio and a readable video length at the declared size."},
                            status_code=422)
    if source_seconds < min_seconds:
        # There is not enough material to find a clip in. Refuse before a job is admitted and keep the
        # message specific about what to send instead.
        store.delete(key)
        uploads.finish(conn, upload_id, "rejected")
        return JSONResponse({"detail": f"This video is only {_clock(source_seconds)} long. Upload a video that is at "
                                       f"least {_clock(min_seconds)} long."}, status_code=422)
    return _view(uploads.finish(conn, upload_id, "ready", obj["etag"], source_seconds,
                                media_facts=facts.as_dict() if facts is not None else None))
