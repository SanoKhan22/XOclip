"""Deploy the isolated hosted staging page, API and worker together."""

import os
from pathlib import Path
from uuid import UUID

import modal

from saas.workers.modal_app import app, database_image, render_attempt, render_remake, storage_secret

ROOT = Path(__file__).resolve().parents[2]
EXPORT = Path(os.environ.get("XOCLIP_STAGING_WEB_EXPORT", str(ROOT / "saas/web/out")))
STATIC = Path("/opt/xoclip/web")
api_secret = modal.Secret.from_name("xoclip-staging-api", required_keys=[
    "XOCLIP_HOSTED_DATABASE_URL", "XOCLIP_SUPABASE_URL", "XOCLIP_SUPABASE_PUBLISHABLE_KEY",
    "XOCLIP_STAGING_GOOGLE_EMAILS",
])
operator_secret = modal.Secret.from_name("xoclip-staging-ops", required_keys=["XOCLIP_HOSTED_OPERATOR_EMAILS"])
quota_owner_secret = modal.Secret.from_name("xoclip-staging-quota-owner",
                                           required_keys=["XOCLIP_HOSTED_JOB_QUOTA_EXEMPT_EMAIL"])
api_image = (
    database_image.apt_install("ffmpeg", "ca-certificates")
    .env({"XOCLIP_HOSTED_MAX_DAILY_JOBS": os.environ.get("XOCLIP_STAGING_DAILY_JOBS", "3"),
          "XOCLIP_HOSTED_MAX_DAILY_SOURCE_SECONDS": "1200"})
    .add_local_file(EXPORT / "index.html", str(STATIC / "index.html"), copy=True)
    .add_local_file(EXPORT / "videos/index.html", str(STATIC / "videos/index.html"), copy=True)
    .add_local_file(EXPORT / "settings/profile/index.html", str(STATIC / "settings/profile/index.html"), copy=True)
    .add_local_file(EXPORT / "usage/index.html", str(STATIC / "usage/index.html"), copy=True)
    .add_local_file(EXPORT / "xoclip-mark.svg", str(STATIC / "xoclip-mark.svg"), copy=True)
    .add_local_file(EXPORT / "staging/index.html", str(STATIC / "staging/index.html"), copy=True)
    .add_local_file(EXPORT / "staging/ops/index.html", str(STATIC / "staging/ops/index.html"), copy=True)
    .add_local_dir(EXPORT / "_next/static", str(STATIC / "_next/static"), copy=True)
)


@app.function(image=api_image, secrets=[api_secret, storage_secret, operator_secret, quota_owner_secret],
              max_containers=2, timeout=120)
@modal.asgi_app(label="xoclip-staging")
def staging():
    from fastapi.responses import FileResponse, JSONResponse
    from fastapi.staticfiles import StaticFiles

    from saas.api.app import create_app
    from saas.api.settings import Settings
    from saas.events import emit

    settings = Settings.from_env()
    if not settings.staging_email_allowlist:
        raise RuntimeError("XOclip staging requires at least one invited Google account.")

    def dispatch(job_id: UUID, attempt_id: UUID):
        render_attempt.spawn(str(job_id), str(attempt_id))
        emit("job.dispatched", job_id=job_id, attempt_id=attempt_id, component="api")

    service = create_app(settings, job_dispatch=dispatch, remake_dispatch=lambda rid: render_remake.spawn(str(rid)))

    @service.get("/", include_in_schema=False)
    def home():
        return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-store"})

    @service.get("/videos/", include_in_schema=False)
    def videos():
        return FileResponse(STATIC / "videos/index.html", headers={"Cache-Control": "no-store"})

    @service.get("/settings/profile/", include_in_schema=False)
    def profile():
        return FileResponse(STATIC / "settings/profile/index.html", headers={"Cache-Control": "no-store"})

    @service.get("/usage/", include_in_schema=False)
    def usage():
        return FileResponse(STATIC / "usage/index.html", headers={"Cache-Control": "no-store"})

    @service.get("/xoclip-mark.svg", include_in_schema=False)
    def mark():
        return FileResponse(STATIC / "xoclip-mark.svg", media_type="image/svg+xml")

    @service.get("/staging/", include_in_schema=False)
    def page():
        return FileResponse(STATIC / "staging/index.html", headers={"Cache-Control": "no-store"})

    @service.get("/staging/ops/", include_in_schema=False)
    def operations():
        return FileResponse(STATIC / "staging/ops/index.html", headers={"Cache-Control": "no-store"})

    @service.get("/staging/config", include_in_schema=False)
    def config():
        return JSONResponse({"url": settings.supabase_url, "publishable_key": settings.supabase_publishable_key},
                            headers={"Cache-Control": "no-store"})

    service.mount("/_next/static", StaticFiles(directory=STATIC / "_next/static"))
    return service
