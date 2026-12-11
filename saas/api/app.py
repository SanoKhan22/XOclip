"""FastAPI entry point for the hosted XOclip application."""

from contextlib import ExitStack, asynccontextmanager
from datetime import datetime
from typing import Callable, Literal
from uuid import UUID

import httpx
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from saas.data import jobs, workspaces
from saas.events import configure
from saas.storage.r2 import R2Store, StorageUnavailable

from . import build as build_identity
from .source_codes import SourceError
from .auth import CreatorSessions, has_job_quota_exemption, job_quota_exemption_hint
from .bootstrap import router as bootstrap_router
from .db_pool import make_pool
from .creators import router as creators_router
from .dependencies import Database, UserId
from .jobs import router as jobs_router
from .library import router as library_router
from .ops import router as ops_router
from .public_sources import router as public_sources_router
from .edits import router as edits_router
from .proxy import router as proxy_router
from .interchange import router as interchange_router
from .remakes import router as remakes_router
from .settings import Settings
from .timing import RequestTiming
from .twitch import TwitchMetadata, router as twitch_router
from .uploads import router as upload_router


class Workspace(BaseModel):
    id: UUID
    role: Literal["owner", "member"]


class Account(BaseModel):
    id: UUID
    workspaces: list[Workspace]

class Profile(BaseModel):
    id: UUID
    email: str | None


class PersonalWorkspace(Workspace):
    job_quota_exempt: bool = False


class ProcessingUsage(BaseModel):
    used_seconds: int
    limit_seconds: int | None
    remaining_seconds: int | None
    resets_at: datetime


def create_app(settings: Settings | None = None, *, auth_transport: httpx.BaseTransport | None = None,
               twitch_transport: httpx.BaseTransport | None = None, upload_store=None, job_dispatch: Callable[[UUID, UUID], None] | None = None,
               remake_dispatch: Callable[[UUID], None] | None = None,
               proxy_dispatch: Callable[[str, str], None] | None = None,
               recorded_ai: Callable[[bool, bool, str | None], dict] | None = None,
               acquire_dispatch: Callable[[str], None] | None = None) -> FastAPI:
    settings = settings if settings is not None else Settings.from_env()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        configure()
        with httpx.Client(base_url=settings.supabase_url, headers={"apikey": settings.supabase_publishable_key},
                          timeout=5.0, transport=auth_transport, trust_env=False) as client, httpx.Client(
                          timeout=5.0, transport=twitch_transport, trust_env=False) as twitch_client, ExitStack() as resources:
            app.state.auth_client = client
            app.state.creator_sessions = CreatorSessions(client, settings) if settings.local_jwt else None
            app.state.db_pool = app.state.upload_pool = None
            if settings.pool_size:
                app.state.db_pool = resources.enter_context(
                    make_pool(settings, size=settings.pool_size, name="interactive", warm=True))
                app.state.upload_pool = resources.enter_context(
                    make_pool(settings, size=1, name="upload", warm=False))
            app.state.twitch_metadata = (
                TwitchMetadata(twitch_client, settings.twitch_client_id, settings.twitch_client_secret)
                if settings.twitch_client_id and settings.twitch_client_secret else None
            )
            store = R2Store.from_env() if upload_store is None else upload_store
            app.state.upload_store = store
            try:
                yield
            finally:
                if isinstance(store, R2Store):
                    store.close()

    app = FastAPI(title="XOclip Hosted API", version="1", lifespan=lifespan)
    app.add_middleware(RequestTiming)
    app.state.settings = settings
    app.state.job_dispatch = job_dispatch
    app.state.acquire_dispatch = acquire_dispatch
    app.state.remake_dispatch = remake_dispatch
    app.state.proxy_dispatch = proxy_dispatch
    app.state.recorded_ai = recorded_ai
    app.include_router(bootstrap_router)
    app.include_router(upload_router)
    app.include_router(jobs_router)
    app.include_router(creators_router)
    app.include_router(twitch_router)
    app.include_router(library_router)
    app.include_router(ops_router)
    app.include_router(remakes_router)
    app.include_router(edits_router)
    app.include_router(proxy_router)
    app.include_router(interchange_router)
    # Public, session-free routes for the signed-out Home composer (roadmap 03a).
    app.include_router(public_sources_router)

    @app.exception_handler(SourceError)
    async def refused_source(_request: Request, exc: SourceError):
        # The sentence stays the same for anything that shows it; `reason` is additive so a client can
        # choose the right remedy instead of matching prose (Goals.md G1.1).
        return JSONResponse(exc.body(), status_code=exc.status_code)

    @app.exception_handler(StorageUnavailable)
    async def unavailable(_request: Request, _exc: StorageUnavailable):
        return JSONResponse({"detail": "Upload storage is temporarily unavailable."}, status_code=503)

    @app.get("/staging/config", include_in_schema=False)
    def browser_auth_config():
        return JSONResponse({"url": settings.supabase_url, "publishable_key": settings.supabase_publishable_key},
                            headers={"Cache-Control": "no-store"})

    @app.get("/healthz")
    def health(build: str | None = None):
        # `build.matches()` was written for G0.1 and never called, so a client could read `X-XOclip-Build` and still
        # have no way to know whether the export it runs agrees with the API answering it. Naming the build here
        # answers that in one request; naming nothing still answers `agree: null`, which is the honest "cannot say".
        identity = build_identity.identity()
        return {"ok": True,
                "build": {"revision": identity.get("revision"),
                          "region": identity.get("region"),
                          "agree": build_identity.matches(build, identity)}}

    @app.get("/v1/me", response_model=Account)
    def account(user_id: UserId, conn: Database):
        return {"id": user_id, "workspaces": workspaces.list_for_user(conn, user_id)}

    @app.get("/v1/me/processing-usage", response_model=ProcessingUsage)
    def processing_usage(request: Request, response: Response, user_id: UserId, conn: Database):
        response.headers["Cache-Control"] = "no-store"
        usage = jobs.processing_usage(conn, user_id)
        limit = None if job_quota_exemption_hint(request) else settings.max_daily_source_seconds
        used = usage["used_seconds"]
        return {**usage, "limit_seconds": limit, "remaining_seconds": max(0, limit - used) if limit is not None else None}

    @app.get("/v1/me/profile", response_model=Profile)
    def profile(request: Request, response: Response, user_id: UserId):
        response.headers["Cache-Control"] = "no-store"
        return {"id": user_id, "email": request.state.verified_email}

    @app.post("/v1/workspaces/personal", response_model=PersonalWorkspace, response_model_exclude_defaults=True)
    def personal_workspace(request: Request, response: Response, user_id: UserId, conn: Database):
        response.headers["Cache-Control"] = "no-store"
        return {**workspaces.ensure_personal(conn, user_id), "job_quota_exempt": has_job_quota_exemption(request)}

    @app.get("/v1/workspaces/{workspace_id}", response_model=Workspace)
    def get_workspace(workspace_id: UUID, user_id: UserId, conn: Database):
        workspace = workspaces.get_for_user(conn, workspace_id, user_id)
        if workspace is None:
            raise HTTPException(404, "Workspace not found.")
        return workspace

    return app
