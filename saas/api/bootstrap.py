"""One private read for the dashboard's initial workspace and cards."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field

from saas.data import jobs, library, workspaces

from .auth import job_quota_exemption_hint
from .dependencies import Database, UserId
from .jobs import ProjectDetail, RecentJob, RECENT_JOBS_LIMIT, project_cards, recent_cards
from .uploads import upload_store

router = APIRouter(prefix="/v1/me", tags=["Account"])


class BootstrapWorkspace(BaseModel):
    id: UUID
    role: Literal["owner", "member"]
    job_quota_exempt: bool


class Bootstrap(BaseModel):
    workspace: BootstrapWorkspace | None = None
    jobs: list[RecentJob] = Field(default_factory=list)
    next_cursor: UUID | None = None
    favourites: list[str] = Field(default_factory=list)
    detail: ProjectDetail | None = None


@router.get("/bootstrap", response_model=Bootstrap)
def bootstrap(request: Request, response: Response, user_id: UserId, conn: Database, job_id: UUID | None = None):
    response.headers["Cache-Control"] = "private, no-store"
    workspace = workspaces.personal_for_user(conn, user_id)
    if workspace is None:
        return Bootstrap()

    workspace_id = workspace["id"]
    rows = jobs.recent_for_member(conn, workspace_id, user_id, limit=RECENT_JOBS_LIMIT + 1)
    page = rows[:RECENT_JOBS_LIMIT]
    selected = jobs.for_member(conn, workspace_id, job_id, user_id) if job_id is not None else None
    detail = None
    if selected is not None:
        store = upload_store(request) if selected["status"] == "done" else None
        detail = project_cards(conn, store, workspace_id, user_id, selected)
    return {
        "workspace": {**workspace, "job_quota_exempt": job_quota_exemption_hint(request)},
        "jobs": recent_cards(page, request),
        "next_cursor": page[-1]["id"] if len(rows) > RECENT_JOBS_LIMIT else None,
        "favourites": library.video_favourites(conn, workspace_id, user_id, [row["id"] for row in page]),
        "detail": detail,
    }
