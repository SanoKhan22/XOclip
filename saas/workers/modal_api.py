"""Deploy the XOclip API and private render workers on Modal."""

import os
from uuid import UUID

import modal

from saas.workers.modal_app import (app, check_recorded_ai, database_image, render_remake, spawn_acquire,
                                     spawn_recorded, storage_secret)

api_secret = modal.Secret.from_name("xoclip-staging-api", required_keys=[
    "XOCLIP_HOSTED_DATABASE_URL", "XOCLIP_SUPABASE_URL", "XOCLIP_SUPABASE_PUBLISHABLE_KEY",
    "XOCLIP_STAGING_GOOGLE_EMAILS",
])
operator_secret = modal.Secret.from_name("xoclip-staging-ops", required_keys=["XOCLIP_HOSTED_OPERATOR_EMAILS"])
quota_owner_secret = modal.Secret.from_name("xoclip-staging-quota-owner",
                                           required_keys=["XOCLIP_HOSTED_JOB_QUOTA_EXEMPT_EMAIL"])
api_image = (
    database_image.apt_install("ffmpeg", "ca-certificates")
    # Same pin as the root requirements, because the worker and the API must agree on what the extractor supports.
    .pip_install("yt-dlp==2026.10.21")
    .env({"XOCLIP_HOSTED_MAX_DAILY_JOBS": os.environ.get("XOCLIP_STAGING_DAILY_JOBS", "3"),
          "XOCLIP_HOSTED_MAX_DAILY_SOURCE_SECONDS": "1200",
          # Which build answered, so a measured result can be attributed to a deployment.
          "XOCLIP_REGION": os.environ.get("XOCLIP_REGION", "us-east")})

)
if os.environ.get("XOCLIP_REVISION"):
    api_image = api_image.env({"XOCLIP_REVISION": os.environ["XOCLIP_REVISION"]})


twitch_secrets = [modal.Secret.from_name("xoclip-twitch-api", required_keys=[
    "XOCLIP_TWITCH_CLIENT_ID", "XOCLIP_TWITCH_CLIENT_SECRET",
])]


@app.function(image=api_image, secrets=[api_secret, storage_secret, operator_secret, quota_owner_secret, *twitch_secrets],
              max_containers=2, timeout=120)
@modal.asgi_app(label="xoclip-api")
def api():
    from saas.api.app import create_app
    from saas.api.settings import Settings
    from saas.workers.dispatch import dispatch_recorded

    settings = Settings.from_env()
    if not settings.staging_email_allowlist:
        raise RuntimeError("XOclip staging requires at least one invited Google account.")

    def dispatch(job_id: UUID, attempt_id: UUID):
        dispatch_recorded(settings.database_url, spawn_recorded, job_id, attempt_id)

    return create_app(settings, job_dispatch=dispatch, remake_dispatch=lambda rid: render_remake.spawn(str(rid)),
                      recorded_ai=check_recorded_ai.remote, acquire_dispatch=spawn_acquire)
