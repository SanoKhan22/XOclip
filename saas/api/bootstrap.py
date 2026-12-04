"""One private read for the dashboard's initial workspace and cards."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field

from saas.data import dashboard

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
    snapshot = dashboard.bootstrap(conn, user_id, job_id, RECENT_JOBS_LIMIT)
    if snapshot is None:
        return Bootstrap()

    rows = snapshot["jobs"]
    page = rows[:RECENT_JOBS_LIMIT]
    selected = snapshot["selected"]
    detail = None
    if selected is not None:
        store = upload_store(request) if selected["status"] == "done" else None
        detail = project_cards(store, selected, snapshot["clips"])
    return {
        "workspace": {**snapshot["workspace"], "job_quota_exempt": job_quota_exemption_hint(request)},
        "jobs": recent_cards(page, request),
        "next_cursor": page[-1]["id"] if len(rows) > RECENT_JOBS_LIMIT else None,
        "favourites": [f"j:{job_id}" for job_id in snapshot["favourites"]],
        "detail": detail,
    }
