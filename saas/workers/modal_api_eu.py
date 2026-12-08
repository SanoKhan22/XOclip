"""EU API canary using the existing deployed processing workers."""

import os

import modal

from saas.workers.modal_api import api_image, api_secret, operator_secret, quota_owner_secret, storage_secret, twitch_secrets

app = modal.App("xoclip-cloud-api-eu")
# The processing workers, not this API's own app. `xoclip-cloud-api` is a retired app that still answers
# `render_attempt` from an old deployment, so the render paths appeared to work while anything added to
# `modal_app.py` since then was invisible here: `acquire_source` raised `NotFoundError` at call time, which the
# API reported as a 500 and the card showed as "Request failed (500)". Verified by hydrating both names —
# `xoclip-cloud-api` → NotFoundError, `xoclip-recorded-worker` → found.
worker_app = "xoclip-recorded-worker"
warm_containers = int(os.environ.get("XOCLIP_EU_API_MIN_CONTAINERS", "1"))

eu_image = api_image.env({
    "XOCLIP_HOSTED_LOCAL_JWT": "1",
    "XOCLIP_HOSTED_POOL_SIZE": "2",
    "XOCLIP_HOSTED_TRANSACTION_POOLER": os.environ.get("XOCLIP_HOSTED_TRANSACTION_POOLER", "0"),
    # Which build this is. Without it every response reports `unknown` and a measured result cannot be
    # attributed to a deployment, which is the gap Goals.md G0.1 closes. The processing workers already
    # set this; the API did not.
    "XOCLIP_REGION": "eu-west",
})
if os.environ.get("XOCLIP_REVISION"):
    eu_image = eu_image.env({"XOCLIP_REVISION": os.environ["XOCLIP_REVISION"]})


@app.function(image=eu_image, secrets=[api_secret, storage_secret, operator_secret, quota_owner_secret, *twitch_secrets],
              region="eu-west", routing_region="eu-west", min_containers=warm_containers, max_containers=2, timeout=120)
@modal.concurrent(max_inputs=4)
@modal.asgi_app(label="xoclip-api-eu")
def api():
    from saas.api.app import create_app
    from saas.api.settings import Settings
    from saas.workers.dispatch import dispatch_recorded

    settings = Settings.from_env()
    if not settings.staging_email_allowlist:
        raise RuntimeError("XOclip staging requires at least one invited Google account.")

    render = modal.Function.from_name(worker_app, "render_attempt")
    remake = modal.Function.from_name(worker_app, "render_remake")
    ai_check = modal.Function.from_name(worker_app, "check_recorded_ai")
    # Acquisition is its own function so a long download cannot hold a render slot (Goals.md G1.3 step 2).
    acquire_source = modal.Function.from_name(worker_app, "acquire_source")
    # Its own lane, so building a proxy never waits behind a render.
    build_proxy = modal.Function.from_name(worker_app, "build_clip_proxy")

    def dispatch(job_id, attempt_id):
        dispatch_recorded(settings.database_url, lambda job, attempt: render.spawn(str(job), str(attempt)),
                          job_id, attempt_id)

    return create_app(settings, job_dispatch=dispatch, remake_dispatch=lambda rid: remake.spawn(str(rid)),
                      proxy_dispatch=lambda ws, key: build_proxy.spawn(str(ws), str(key)),
                      recorded_ai=ai_check.remote,
                      acquire_dispatch=lambda source_id: acquire_source.spawn(str(source_id)))
