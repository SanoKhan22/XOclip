"""Deploy the XOclip API and private render workers on Modal."""

import os
from uuid import UUID

import modal

from saas.workers.modal_app import app, database_image, render_attempt, render_remake, storage_secret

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

)


@app.function(image=api_image, secrets=[api_secret, storage_secret, operator_secret, quota_owner_secret],
              max_containers=2, timeout=120)
@modal.asgi_app(label="xoclip-api")
def api():
    from saas.api.app import create_app
    from saas.api.settings import Settings
    from saas.events import emit

    settings = Settings.from_env()
    if not settings.staging_email_allowlist:
        raise RuntimeError("XOclip staging requires at least one invited Google account.")

    def dispatch(job_id: UUID, attempt_id: UUID):
        render_attempt.spawn(str(job_id), str(attempt_id))
        emit("job.dispatched", job_id=job_id, attempt_id=attempt_id, component="api")

    return create_app(settings, job_dispatch=dispatch, remake_dispatch=lambda rid: render_remake.spawn(str(rid)))
