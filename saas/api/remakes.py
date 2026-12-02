"""Queue and read revisions of published clips."""

import logging
from datetime import datetime, timezone
from math import ceil
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Request, Response
from pydantic import BaseModel

from saas.data import artifacts, jobs, ops, remakes, workspaces
from saas.events import emit
from saas.workers.remake import ClipEdit

from .auth import has_job_quota_exemption
from .dependencies import Database, UserId

router = APIRouter(prefix="/v1/workspaces/{workspace_id}", tags=["Clip remakes"])
CLIP_REMAKES = "/jobs/{job_id}/clips/{clip_id}/remakes"


class Remake(BaseModel):
    id: UUID
    clip_id: str
    status: Literal["queued", "running", "done", "failed"]
    created_at: datetime


def _clip_for_member(conn, workspace_id, job_id, user_id, clip_id):
    clip = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if clip is None:
        raise HTTPException(404, "Clip not found.")
    return clip


def _notify(dispatch, job_id, attempt_id, remake_id):
    try:
        dispatch(remake_id)
    except Exception as error:
        emit("remake.dispatch_failed", job_id=job_id, attempt_id=attempt_id, component="api",
             remake_id=str(remake_id), level=logging.WARNING, error_code=type(error).__name__)
    else:
        emit("remake.dispatched", job_id=job_id, attempt_id=attempt_id, component="api", remake_id=str(remake_id))


@router.get("/clip-options")
def options(workspace_id: UUID, request: Request, response: Response, user_id: UserId, conn: Database):
    if workspaces.get_for_user(conn, workspace_id, user_id) is None:
        raise HTTPException(404, "Workspace not found.")
    response.headers["Cache-Control"] = "no-store"
    return {
        "available": request.app.state.remake_dispatch is not None,
        "styles": {"bounce": "Bounce", "hype": "Hype", "clean": "Clean"},
        "layouts": {"blur": "Full frame + blurred fill", "zoom": "Zoomed in + blurred fill",
                    "crop": "Fill the screen (centre crop)", "gameplay": "Gameplay + facecam with placement options"},
    }


@router.get(CLIP_REMAKES, response_model=Remake | None)
def latest(workspace_id: UUID, job_id: UUID, clip_id: str, user_id: UserId, conn: Database, response: Response):
    clip = _clip_for_member(conn, workspace_id, job_id, user_id, clip_id)
    response.headers["Cache-Control"] = "no-store"
    return remakes.active_revision(conn, workspace_id, clip["attempt_id"], clip_id)


@router.post(CLIP_REMAKES, response_model=Remake, status_code=202)
def submit(workspace_id: UUID, job_id: UUID, clip_id: str, edit: ClipEdit, request: Request,
           response: Response, background: BackgroundTasks, user_id: UserId, conn: Database,
           key: Annotated[UUID, Header(alias="Idempotency-Key")]):
    if workspaces.get_for_user(conn, workspace_id, user_id) is None:
        raise HTTPException(404, "Workspace not found.")
    jobs.lock_admission(conn, workspace_id)
    clip = _clip_for_member(conn, workspace_id, job_id, user_id, clip_id)
    attempt_id = clip["attempt_id"]
    payload = edit.model_dump(mode="json", exclude_none=True)
    response.headers["Cache-Control"] = "no-store"
    existing = remakes.by_key(conn, workspace_id, user_id, key)
    if existing is not None:
        if (existing["attempt_id"], existing["clip_id"], existing["edit"]) != (attempt_id, clip_id, payload):
            raise HTTPException(409, "This idempotency key belongs to a different edit.")
        return existing

    settings = request.app.state.settings
    if settings.operator_emails is not None and ops.admission(conn, lock=True)["paused"]:
        raise HTTPException(503, "New clip processing is temporarily paused.")
    if remakes.active_for_clip(conn, attempt_id, clip_id):
        raise HTTPException(409, "This clip already has a remake in progress.")

    job = jobs.for_member(conn, workspace_id, job_id, user_id)
    if job is None:
        raise HTTPException(404, "Clip not found.")
    source = jobs.ready_source(conn, workspace_id, job["source_id"])
    if source is None:
        raise HTTPException(409, "The original source is unavailable.")
    if source["source_seconds"] is not None and edit.end > source["source_seconds"]:
        raise HTTPException(422, "The clip extends past the end of the source.")

    seconds = ceil(edit.end - edit.start)
    if not has_job_quota_exemption(request):
        if settings.max_daily_jobs_per_workspace is not None:
            daily = remakes.daily_admissions(conn, workspace_id)
            if daily["used"] >= settings.max_daily_jobs_per_workspace:
                raise HTTPException(429, "Daily remake limit reached. Try again after midnight UTC.",
                                    headers={"Retry-After": str(daily["retry_after"])})
        if jobs.active_count(conn, workspace_id) >= settings.max_active_jobs_per_workspace:
            raise HTTPException(429, "This workspace already has the maximum number of active jobs.")
        limit = settings.max_daily_source_seconds
        if limit is not None:
            jobs.lock_account_usage(conn, user_id)
            usage = jobs.processing_usage(conn, user_id)
            if usage["used_seconds"] + seconds > limit:
                retry_after = max(1, ceil((usage["resets_at"] - datetime.now(timezone.utc)).total_seconds()))
                raise HTTPException(429, "This remake exceeds your remaining processing time. Use a shorter range or try again after midnight UTC.",
                                    headers={"Retry-After": str(retry_after)})

    revision = remakes.create(conn, workspace_id, attempt_id, clip_id, user_id, key, payload)
    remakes.reserve_usage(conn, revision, user_id, seconds)
    background.add_task(emit, "remake.admitted", job_id=job_id, attempt_id=attempt_id,
                        component="api", clip_id=clip_id, remake_id=str(revision["id"]), processing_seconds=seconds)
    if request.app.state.remake_dispatch is not None:
        background.add_task(_notify, request.app.state.remake_dispatch, job_id, attempt_id, revision["id"])
    return revision


@router.get(CLIP_REMAKES + "/{remake_id}", response_model=Remake)
def status(workspace_id: UUID, job_id: UUID, clip_id: str, remake_id: UUID,
           user_id: UserId, conn: Database, response: Response):
    clip = _clip_for_member(conn, workspace_id, job_id, user_id, clip_id)
    revision = remakes.for_clip(conn, workspace_id, clip["attempt_id"], clip_id, remake_id)
    if revision is None:
        raise HTTPException(404, "Remake not found.")
    response.headers["Cache-Control"] = "no-store"
    return revision
