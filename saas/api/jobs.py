"""Admit an authenticated workspace's ready uploads into the durable job queue."""

import asyncio
import json
import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from datetime import datetime, timezone
from math import ceil
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError, Field, field_validator

from saas.data import artifacts, creators, jobs, ops, remakes, transcripts, workspaces
from saas.events import emit
from saas.storage.r2 import StorageUnavailable

from .auth import has_job_quota_exemption
from .creators import ClipDefaults
from .dependencies import Database, UserId
from .timing import measure
from .uploads import Storage, upload_store

router = APIRouter(prefix="/v1/workspaces/{workspace_id}/jobs", tags=["Jobs"])
MEDIA_LINK_SECONDS = 300
RECENT_JOBS_LIMIT = 10


class NewJob(BaseModel):
    source_id: UUID
    creator_id: UUID | None = None
    options: dict[str, bool | str | int] = Field(default_factory=dict)


class Job(BaseModel):
    id: UUID
    source_id: UUID
    creator_id: UUID | None = None
    clip_options: dict[str, bool | str | int] = Field(default_factory=dict)
    filename: str | None = None
    status: Literal["queued", "running", "done", "failed", "cancelled"]
    stage: str
    progress: float
    created_at: datetime
    cancel_requested: bool
    pos_in_queue: int | None = None


class RecentJob(Job):
    filename: str
    attempt_count: int
    clip_count: int
    thumbnail_url: str | None = None
    source_seconds: int | None = None


class Clip(BaseModel):
    id: str
    title: str
    start: float
    end: float
    size: int
    thumbnail_url: str | None = None
    score: int | None = None
    reason: str | None = None
    description: str | None = None
    hashtags: list[str] | None = None
    style: str | None = None
    layout: str | None = None
    hook: str | None = None
    captions: bool | None = None
    dimensions: dict[str, dict[str, object]] | None = None
    recommendation_rank: int | None = None
    media_revision: str | None = None


class ChoiceFilters(BaseModel):
    model_config = ConfigDict(extra="forbid")
    score: Literal["60", "70", "80"] | None = None
    len: Literal["15", "30", "60"] | None = None
    caps: Literal["on", "off"] | None = None


class ClipChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,48}$")]
    media_revision: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
    kind: Literal["impression", "download_requested"]
    surface: Literal["grid", "list", "dialog"]
    position: Annotated[int | None, Field(ge=1, le=20)] = None
    sort: Literal["score", "new", "longest", "title"]
    filters: ChoiceFilters = Field(default_factory=ChoiceFilters)


class ClipDetails(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    description: Annotated[str, StringConstraints(max_length=2000)]

    @field_validator("title", "description")
    @classmethod
    def validate_text(cls, value):
        if chr(0) in value:
            raise ValueError("Text cannot contain a null character.")
        return value


class ProjectClip(Clip):
    preview_url: str
    preview_expires_at: int


class ProjectDetail(BaseModel):
    job: Job
    clips: list[ProjectClip]


class TranscriptWord(BaseModel):
    w: str
    s: float
    e: float


class RecordedTranscript(BaseModel):
    words: list[TranscriptWord]
    word_count: int
    model: str | None
    language: str | None
    coverage_start: float | None
    coverage_end: float | None
    source_preview_url: str


class ClipLinks(BaseModel):
    preview_url: str
    download_url: str
    expires_in: int


def _view(row):
    row = {**row, "cancel_requested": row["cancel_requested_at"] is not None}
    place = row.pop("queue_place", None)
    # A job that is not waiting has no place, whatever the row said before the status changed. Deciding it here
    # keeps every response consistent: a cancel returns the same view a later read would.
    waiting = row["status"] == "queued" and not row["cancel_requested"]
    row["pos_in_queue"] = place if waiting and place is not None else None
    return row


def _get_job(conn, workspace_id, job_id, user_id, *, lock=False):
    row = jobs.for_member(conn, workspace_id, job_id, user_id, lock=lock)
    if row is None:
        raise HTTPException(404, "Job not found.")
    return row


def _notify(dispatch, job_id, attempt_id):
    try:
        dispatch(job_id, attempt_id)
    except Exception as exc:
        emit("job.dispatch_failed", job_id=job_id, attempt_id=attempt_id, component="api",
             level=logging.WARNING, error_code=type(exc).__name__)


@router.post("", response_model=Job, status_code=202)
def submit(workspace_id: UUID, body: NewJob, request: Request, background: BackgroundTasks,
           idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")], user_id: UserId, conn: Database):
    if workspaces.get_for_user(conn, workspace_id, user_id) is None:
        raise HTTPException(404, "Workspace not found.")
    jobs.lock_admission(conn, workspace_id)
    existing = jobs.by_key(conn, workspace_id, idempotency_key)
    if existing is not None:
        if (existing["source_id"], existing["creator_id"], existing["clip_overrides"]) != (body.source_id, body.creator_id, body.options):
            raise HTTPException(409, "This idempotency key belongs to a different job submission.")
        return _view(existing)
    settings = request.app.state.settings
    if settings.operator_emails is not None and ops.admission(conn, lock=True)["paused"]:
        raise HTTPException(503, "New clip jobs are temporarily paused. Your upload is saved.")
    source = jobs.ready_source(conn, workspace_id, body.source_id)
    if source is None:
        raise HTTPException(409, "Choose a ready upload in this workspace.")
    source_seconds = source["source_seconds"]
    if not has_job_quota_exemption(request):
        source_limit = settings.max_daily_source_seconds
        if source_limit is not None:
            if source_seconds is None:
                raise HTTPException(409, "Verify the length of this upload before making clips.")
            if source_seconds > source_limit:
                raise HTTPException(422, "This video exceeds your daily processing allowance. Trim it and try again.")
            jobs.lock_account_usage(conn, user_id)
            usage = jobs.processing_usage(conn, user_id)
            if usage["used_seconds"] + source_seconds > source_limit:
                retry_after = max(1, ceil((usage["resets_at"] - datetime.now(timezone.utc)).total_seconds()))
                raise HTTPException(429, "This video exceeds your remaining processing time. Use a shorter video or try again after midnight UTC.",
                                    headers={"Retry-After": str(retry_after)})
        if settings.max_daily_jobs_per_workspace is not None:
            daily = jobs.daily_admissions(conn, workspace_id)
            if daily["used"] >= settings.max_daily_jobs_per_workspace:
                raise HTTPException(429, "Daily clip job limit reached. Try again after midnight UTC.",
                                    headers={"Retry-After": str(daily["retry_after"])})
        if jobs.active_count(conn, workspace_id) >= settings.max_active_jobs_per_workspace:
            raise HTTPException(429, "This workspace already has the maximum number of active jobs.")

    defaults = {}
    if body.creator_id is not None:
        creator = creators.get(conn, workspace_id, body.creator_id)
        if creator is None:
            raise HTTPException(404, "Creator not found.")
        defaults = creator["defaults"]
    try:
        effective = ClipDefaults.model_validate(defaults | body.options).model_dump() if defaults or body.options else {}
    except ValidationError:
        raise HTTPException(422, "Invalid clip options.") from None
    job = jobs.create(conn, workspace_id, body.source_id, user_id, idempotency_key, source_seconds,
                      creator_id=body.creator_id, clip_options=effective, overrides=body.options)
    dispatch = request.app.state.job_dispatch
    background.add_task(emit, "job.admitted", job_id=job["id"], attempt_id=job["attempt_id"], component="api",
                        source_seconds=source_seconds)
    if dispatch is not None:
        # The function-scoped transaction commits before the response's background tasks run.
        background.add_task(_notify, dispatch, job["id"], job["attempt_id"])
    return _view(job)


@router.get("", response_model=list[RecentJob])
def recent(workspace_id: UUID, request: Request, response: Response, user_id: UserId, conn: Database, before: UUID | None = None, creator_id: UUID | None = None):
    if workspaces.get_for_user(conn, workspace_id, user_id) is None:
        raise HTTPException(404, "Workspace not found.")
    response.headers["Cache-Control"] = "no-store"
    rows = jobs.recent_for_member(conn, workspace_id, user_id, limit=RECENT_JOBS_LIMIT, before=before, creator_id=creator_id)
    return recent_cards(rows, request)


def recent_cards(rows, request):
    for row in rows:
        key = row.pop("thumbnail_key")
        if key:
            with measure("signing"):
                row["thumbnail_url"] = upload_store(request).sign_thumbnail(key, MEDIA_LINK_SECONDS)
    return [_view(row) for row in rows]


@router.get("/{job_id}", response_model=Job)
def get_job(workspace_id: UUID, job_id: UUID, user_id: UserId, conn: Database):
    return _view(_get_job(conn, workspace_id, job_id, user_id))


@router.post("/{job_id}/cancel", response_model=Job)
def cancel(workspace_id: UUID, job_id: UUID, user_id: UserId, conn: Database):
    job = _get_job(conn, workspace_id, job_id, user_id, lock=True)
    if job["status"] in ("done", "failed"):
        raise HTTPException(409, "This job has already finished.")
    if job["cancel_requested_at"] is None and job["status"] != "cancelled":
        job = {**job, **jobs.request_cancel(conn, job_id, queued=job["status"] == "queued")}
    return _view(job)


# How often a held stream looks for a new status, and how long it may stay open before asking the client to
# reconnect. The cap keeps a forgotten tab from holding a socket forever.
EVENT_POLL_SECONDS = 1.0
EVENT_MAX_SECONDS = 300
TERMINAL_STATUSES = ("done", "failed", "cancelled")


def _status_event(row):
    """The same view the polled endpoint returns, so a client reads one shape whichever way it watches.

    Serialised through the response model rather than raw, so UUIDs and timestamps come out exactly as the polled
    endpoint formats them instead of raising in json.dumps.
    """
    return Job.model_validate(_view(row)).model_dump(mode="json")


@router.get("/{job_id}/events")
async def job_events(workspace_id: UUID, job_id: UUID, request: Request, user_id: UserId):
    """Stream one job's progress as it changes, then close when the job reaches a final state.

    A waiting creator polls the status route every few seconds; each poll costs a TLS handshake and a round trip
    through the proxy. This holds one connection instead. It deliberately takes no request-scoped database
    connection: that dependency lives for the whole request, and a held stream would keep it pinned. Each look
    instead opens and closes its own short connection, so open streams never become open connections.
    """
    settings = request.app.state.settings

    def read_once():
        with measure("db_connect"):
            conn = workspaces.open_database(settings.database_url)
        try:
            row = jobs.for_member(conn, workspace_id, job_id, user_id)
            return None if row is None else _status_event(row)
        finally:
            conn.close()

    first = await asyncio.to_thread(read_once)
    if first is None:
        raise HTTPException(404, "Job not found.")

    async def stream():
        sent = None
        started = asyncio.get_running_loop().time()
        while True:
            if await request.is_disconnected():
                return
            # The first read already happened during authorisation; do not re-read for it.
            current = first if sent is None else await asyncio.to_thread(read_once)
            if current is not None and current != sent:
                sent = current
                yield f"event: status\ndata: {json.dumps(current)}\n\n"
                if current["status"] in TERMINAL_STATUSES:
                    yield "event: end\ndata: {}\n\n"
                    return
            if asyncio.get_running_loop().time() - started > EVENT_MAX_SECONDS:
                # Tell the client to reconnect rather than dropping the socket silently.
                yield "event: end\ndata: {}\n\n"
                return
            await asyncio.sleep(EVENT_POLL_SECONDS)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={
        "cache-control": "no-store",
        # nginx and similar proxies buffer by default, which would hold every event until the stream ends.
        "x-accel-buffering": "no",
        "connection": "keep-alive",
    })


def _clip_cards(rows, store, *, previews=False):
    for row in rows:
        key = row.pop("thumbnail_key")
        with measure("signing"):
            row["thumbnail_url"] = store.sign_thumbnail(key, MEDIA_LINK_SECONDS) if key else None
            object_key = row.pop("object_key")
            if previews:
                row["preview_expires_at"] = int(datetime.now(timezone.utc).timestamp()) + MEDIA_LINK_SECONDS
                row["preview_url"] = store.sign_artifact(object_key, row["id"], download=False, expires=MEDIA_LINK_SECONDS)
    return rows


@router.get("/{job_id}/detail", response_model=ProjectDetail)
def project_detail(workspace_id: UUID, job_id: UUID, response: Response, user_id: UserId, conn: Database, store: Storage):
    job = _get_job(conn, workspace_id, job_id, user_id)
    response.headers["Cache-Control"] = "no-store"
    rows = artifacts.list_for_member(conn, workspace_id, job_id, user_id) if job["status"] == "done" else []
    return project_cards(store, job, rows)


def project_cards(store, job, rows):
    return {"job": _view(job), "clips": _clip_cards(rows, store, previews=True)}


@router.get("/{job_id}/transcript", response_model=RecordedTranscript)
def read_transcript(workspace_id: UUID, job_id: UUID, response: Response, user_id: UserId,
                    conn: Database, store: Storage):
    row = transcripts.for_member(conn, workspace_id, job_id, user_id)
    if row is None:
        raise HTTPException(404, "Transcript not available for this video.", headers={"Cache-Control": "no-store"})
    with TemporaryDirectory(prefix="xoclip-transcript-") as directory:
        path = Path(directory) / "words.json"
        store.stage(row["object_key"], row["object_etag"], row["size_bytes"], path, lambda: None)
        try:
            words = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(words, list) or len(words) != row["word_count"]:
                raise ValueError
            transcript = RecordedTranscript.model_validate({
                **row, "words": words, "source_preview_url": store.sign_source_preview(row["source_key"], MEDIA_LINK_SECONDS),
            })
        except (ValueError, UnicodeError):
            raise StorageUnavailable from None
    response.headers["Cache-Control"] = "no-store"
    return transcript


@router.get("/{job_id}/clips", response_model=list[Clip])
def list_clips(workspace_id: UUID, job_id: UUID, response: Response, user_id: UserId, conn: Database, store: Storage):
    _get_job(conn, workspace_id, job_id, user_id)
    response.headers["Cache-Control"] = "no-store"
    return _clip_cards(artifacts.list_for_member(conn, workspace_id, job_id, user_id), store)


@router.post("/{job_id}/clip-choices", status_code=204)
def record_clip_choices(workspace_id: UUID, job_id: UUID,
                        choices: Annotated[list[ClipChoice], Field(min_length=1, max_length=20)],
                        user_id: UserId, conn: Database):
    metadata = artifacts.choice_metadata(conn, workspace_id, job_id, user_id,
                                         sorted({choice.clip_id for choice in choices}))
    if any(choice.clip_id not in metadata for choice in choices):
        raise HTTPException(404, "Clip not found.")
    if any(choice.media_revision != metadata[choice.clip_id]["media_revision"] for choice in choices):
        raise HTTPException(409, "Clip media has changed.")
    events = [choice.model_dump() | {"filters": choice.filters.model_dump(exclude_none=True)} for choice in choices]
    artifacts.record_choices(conn, workspace_id, job_id, user_id, events, metadata)
    return Response(status_code=204)


@router.delete("/{job_id}")
def delete_video(workspace_id: UUID, job_id: UUID, user_id: UserId, conn: Database, response: Response):
    member = workspaces.get_for_user(conn, workspace_id, user_id)
    if member is None or member["role"] != "owner":
        raise HTTPException(404, "Video not found.")
    jobs.lock_admission(conn, workspace_id)
    job = jobs.for_member(conn, workspace_id, job_id, user_id, lock=True, include_deleted=True)
    if job is None:
        raise HTTPException(404, "Video not found.")
    if job["status"] in ("queued", "running") or remakes.active_for_job(conn, job_id):
        raise HTTPException(409, "Wait for processing to finish before deleting this video.")
    jobs.hide(conn, workspace_id, job_id)
    response.headers["Cache-Control"] = "no-store"
    return {"deleted": True}


@router.delete("/{job_id}/clips/{clip_id}")
def delete_clip(workspace_id: UUID, job_id: UUID, clip_id: str, user_id: UserId, conn: Database, response: Response):
    member = workspaces.get_for_user(conn, workspace_id, user_id)
    if member is None or member["role"] != "owner":
        raise HTTPException(404, "Clip not found.")
    _get_job(conn, workspace_id, job_id, user_id)
    jobs.lock_admission(conn, workspace_id)
    clip = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if clip is not None:
        if remakes.active_for_clip(conn, clip["attempt_id"], clip_id):
            raise HTTPException(409, "Wait for the current remake before deleting this clip.")
        artifacts.hide(conn, workspace_id, job_id, clip["attempt_id"], clip_id)
    response.headers["Cache-Control"] = "no-store"
    return {"deleted": True}


@router.patch("/{job_id}/clips/{clip_id}/details", response_model=ClipDetails)
def save_clip_details(workspace_id: UUID, job_id: UUID, clip_id: str, details: ClipDetails,
                      response: Response, user_id: UserId, conn: Database):
    _get_job(conn, workspace_id, job_id, user_id)
    jobs.lock_admission(conn, workspace_id)
    clip = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if clip is None:
        raise HTTPException(404, "Clip not found.")
    if remakes.active_for_clip(conn, clip["attempt_id"], clip_id):
        raise HTTPException(409, "Wait for the current remake before saving details.")
    saved = artifacts.update_details(conn, clip["attempt_id"], clip_id, details.title, details.description)
    if saved is None:
        raise HTTPException(404, "Clip not found.")
    response.headers["Cache-Control"] = "no-store"
    return saved


@router.get("/{job_id}/clips/{clip_id}/links", response_model=ClipLinks)
def clip_links(workspace_id: UUID, job_id: UUID, clip_id: str, response: Response,
               user_id: UserId, conn: Database, store: Storage):
    clip = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if clip is None:
        raise HTTPException(404, "Clip not found.")
    key = clip["object_key"]
    with measure("signing"):
        preview = store.sign_artifact(key, clip_id, download=False, expires=MEDIA_LINK_SECONDS)
        download = store.sign_artifact(key, clip_id, download=True, expires=MEDIA_LINK_SECONDS)
    response.headers["Cache-Control"] = "no-store"
    emit("clip.links_issued", job_id=job_id, attempt_id=clip["attempt_id"], component="api", clip_id=clip_id)
    return {"preview_url": preview, "download_url": download, "expires_in": MEDIA_LINK_SECONDS}
