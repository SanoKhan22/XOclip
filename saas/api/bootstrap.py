"""One private read for the dashboard's initial workspace and cards."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field

from saas.data import dashboard

from .auth import job_quota_exemption_hint
from .dependencies import Database, UserId
from .jobs import ProjectDetail, RecentJob, RECENT_JOBS_LIMIT, project_cards, recent_cards
from .uploads import PART_SIZE, upload_store

router = APIRouter(prefix="/v1/me", tags=["Account"])


class BootstrapWorkspace(BaseModel):
    id: UUID
    role: Literal["owner", "member"]
    job_quota_exempt: bool


class BootstrapLimits(BaseModel):
    """What the shell needs in order to gate input honestly.

    These are scalars, not a catalog. The dashboard used to carry its own copy of `min_source_seconds: 45`
    while the server read the value from settings, so the two could disagree and a creator would be allowed
    to submit a source the server then rejected.
    """

    min_source_seconds: int
    max_active_jobs: int
    upload_part_mb: int
    # Absent means "no cap". A zero would read as "you may submit nothing", which is the opposite.
    max_daily_jobs: int | None = None
    max_daily_source_seconds: int | None = None


def limits_from(settings, *, exempt: bool) -> BootstrapLimits:
    """The live limits for this workspace, with exemptions already applied.

    Resolved on the server so the client never has to combine a limit with a separate exemption flag and
    get the combination wrong.
    """
    return BootstrapLimits(
        min_source_seconds=settings.min_source_seconds,
        max_active_jobs=settings.max_active_jobs_per_workspace,
        upload_part_mb=PART_SIZE // (1024 * 1024),
        max_daily_jobs=None if exempt else settings.max_daily_jobs_per_workspace,
        max_daily_source_seconds=None if exempt else settings.max_daily_source_seconds,
    )


class Bootstrap(BaseModel):
    workspace: BootstrapWorkspace | None = None
    jobs: list[RecentJob] = Field(default_factory=list)
    next_cursor: UUID | None = None
    favourites: list[str] = Field(default_factory=list)
    detail: ProjectDetail | None = None
    limits: BootstrapLimits | None = None


@router.get("/bootstrap", response_model=Bootstrap)
def bootstrap(request: Request, response: Response, user_id: UserId, conn: Database, job_id: UUID | None = None):
    response.headers["Cache-Control"] = "private, no-store"
    exempt = job_quota_exemption_hint(request)
    snapshot = dashboard.bootstrap(conn, user_id, job_id, RECENT_JOBS_LIMIT)
    if snapshot is None:
        return Bootstrap(limits=limits_from(request.app.state.settings, exempt=exempt))

    rows = snapshot["jobs"]
    page = rows[:RECENT_JOBS_LIMIT]
    selected = snapshot["selected"]
    detail = None
    if selected is not None:
        store = upload_store(request) if selected["status"] == "done" else None
        detail = project_cards(store, selected, snapshot["clips"])
    return {
        "workspace": {**snapshot["workspace"], "job_quota_exempt": exempt},
        "jobs": recent_cards(page, request),
        "next_cursor": page[-1]["id"] if len(rows) > RECENT_JOBS_LIMIT else None,
        "favourites": [f"j:{job_id}" for job_id in snapshot["favourites"]],
        "detail": detail,
        "limits": limits_from(request.app.state.settings, exempt=exempt),
    }
