"""On-demand Modal entry points for the hosted XOclip render worker."""

import logging
import os
from pathlib import Path
from uuid import UUID

import modal

ROOT = Path(__file__).resolve().parents[2]
DATABASE_KEY = "XOCLIP_HOSTED_DATABASE_URL"

app = modal.App("xoclip-recorded-worker")
database_secret = modal.Secret.from_name("xoclip-worker-db", required_keys=[DATABASE_KEY])
storage_secret = modal.Secret.from_name("xoclip-worker-r2", required_keys=[
    "XOCLIP_R2_ENDPOINT", "XOCLIP_R2_BUCKET", "XOCLIP_R2_ACCESS_KEY_ID", "XOCLIP_R2_SECRET_ACCESS_KEY",
])
recorded_ai_enabled = os.environ.get("XOCLIP_ENABLE_RECORDED_AI") == "1"
recorded_ai_secrets = []
if recorded_ai_enabled:
    recorded_ai_secrets.append(modal.Secret.from_name("xoclip-worker-ai", required_keys=[
        "XOCLIP_AI_PROVIDER", "XOCLIP_AI_MODELS", "XOCLIP_AI_KEY",
    ]))

database_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install_from_requirements(str(ROOT / "saas/api/requirements.txt"))
    .add_local_python_source("saas", copy=True)
)
database_ca = os.environ.get("XOCLIP_HOSTED_DB_CA_FILE")
if database_ca:
    certificate_path = "/usr/local/share/xoclip/postgres-ca.crt"
    database_image = (
        database_image.add_local_file(database_ca, certificate_path, copy=True)
        .env({"PGSSLROOTCERT": certificate_path})
    )

render_image = (
    database_image.apt_install("ffmpeg", "fonts-noto-core", "fonts-noto-cjk", "ca-certificates", "bzip2")
    .pip_install_from_requirements(str(ROOT / "requirements.txt"))
    .env({"PYTHONPATH": "/root", "XOCLIP_DATA": "/tmp/xoclip-data", "XOCLIP_MODELS": "/opt/xoclip/models",
          "XOCLIP_FETCH_MODEL": "0", "XOCLIP_UPDATE_CHECK": "0"})
    .add_local_python_source("studio", copy=True)
    .add_local_dir(ROOT / "studio/fonts", "/root/studio/fonts", copy=True)
    .run_commands("python -m studio.fetch_model")
)
if recorded_ai_enabled:
    # Modal reimports this module in the container and must see the same secret bindings.
    ai_environment = {"XOCLIP_ENABLE_RECORDED_AI": "1"}
    database_image = database_image.env(ai_environment)
    render_image = render_image.env(ai_environment)

revision = os.environ.get("XOCLIP_REVISION")
if revision:
    database_image = database_image.env({"XOCLIP_REVISION": revision})
    render_image = render_image.env({"XOCLIP_REVISION": revision})


@app.function(image=render_image, secrets=[database_secret, storage_secret, *recorded_ai_secrets],
              cpu=2, memory=4096, timeout=1800, max_containers=2)
def render_attempt(job_id: str, attempt_id: str) -> dict:
    from saas.storage.r2 import R2Store
    from saas.workers.runner import run_attempt

    store = R2Store.from_env()
    if store is None:
        raise RuntimeError("The worker R2 secret is incomplete.")
    try:
        return run_attempt(os.environ[DATABASE_KEY], store, UUID(job_id), UUID(attempt_id))
    finally:
        store.close()


@app.function(image=database_image.add_local_python_source("studio", copy=True),
              secrets=recorded_ai_secrets, timeout=65, max_containers=1)
def check_recorded_ai(test: bool, discover: bool = False, candidate: str | None = None) -> dict:
    from studio import ai

    ready = bool(recorded_ai_secrets) and ai.ready()
    models = ai.models() if ready else []
    tested_model = None
    candidate_result = {}
    if ready:
        try:
            if test:
                with ai.use_selected_model(candidate):
                    tested_model = ai.test()["model"]
            elif discover:
                models = ai.list_models()
            elif candidate:
                from saas.workers.ai_probe import probe
                candidate_result = probe(candidate)
        except Exception:
            raise RuntimeError("The configured AI provider did not complete the request.") from None
    return {"ready": ready, "provider": ai.label() if ready else "",
            "models": models, "tested_model": tested_model, **candidate_result}


@app.function(image=render_image, secrets=[database_secret, storage_secret],
              cpu=2, memory=4096, timeout=1800, max_containers=2)
def acquire_source(source_id: str) -> dict:
    """Fetch a Twitch recording and settle its source row (Goals.md G1.3 step 2).

    Its own function rather than a branch of `render_attempt`: a download can take minutes and is billed for CPU
    only, so sharing the render pool would let one long fetch hold a render slot. The image is shared because
    `yt-dlp` and `ffmpeg` already live there.
    """
    from saas.data import workspaces
    from saas.storage.r2 import R2Store
    from saas.workers import acquire

    store = R2Store.from_env()
    if store is None:
        raise RuntimeError("The worker R2 secret is incomplete.")
    try:
        with workspaces.open_database(os.environ[DATABASE_KEY]) as conn:
            outcome = acquire.acquire(conn, store, UUID(source_id))
            conn.commit()
        return {"source_id": source_id, "outcome": outcome}
    finally:
        store.close()


def spawn_acquire(source_id: str):
    acquire_source.spawn(str(source_id))


@app.function(image=render_image, secrets=[database_secret, storage_secret],
              cpu=2, memory=4096, timeout=1800, max_containers=2)
def render_remake(remake_id: str) -> str:
    from saas.storage.r2 import R2Store
    from saas.workers.remake_runner import run_remake

    store = R2Store.from_env()
    if store is None:
        raise RuntimeError("The worker R2 secret is incomplete.")
    try:
        return run_remake(os.environ[DATABASE_KEY], store, UUID(remake_id))
    finally:
        store.close()


@app.function(image=render_image, secrets=[database_secret, storage_secret],
              cpu=1, memory=2048, timeout=900, max_containers=4)
def build_clip_proxy(workspace_id: str, proxy_key: str) -> str:
    """Build one queued proxy. Its own function and lane so a proxy never waits behind a render."""
    from saas.storage.r2 import R2Store
    from saas.workers.proxy_runner import run_proxy

    store = R2Store.from_env()
    if store is None:
        raise RuntimeError("The worker R2 secret is incomplete.")
    try:
        return run_proxy(os.environ[DATABASE_KEY], store, workspace_id, proxy_key)
    finally:
        store.close()


def spawn_recorded(job_id, attempt_id):
    render_attempt.spawn(str(job_id), str(attempt_id))


def _recover_recorded():
    from saas.events import configure
    from saas.workers.dispatch import recover_recorded

    configure()
    return recover_recorded(os.environ[DATABASE_KEY], spawn_recorded)


recovery_schedule = modal.Period(minutes=2) if os.environ.get("XOCLIP_SCHEDULE_RECORDED_RECOVERY") == "1" else None


@app.function(image=database_image, secrets=[database_secret], schedule=recovery_schedule,
              timeout=60, max_containers=1)
def recover_recorded_pending() -> dict:
    return _recover_recorded()


@app.function(image=database_image, secrets=[database_secret], timeout=120, max_containers=1)
def report_duplicate_revisions(verbose: bool = False) -> dict:
    """Report the duplicate edit revisions the no-op save bug left behind. Read-only."""
    from saas.data import workspaces

    with workspaces.open_database(os.environ[DATABASE_KEY]) as conn:
        conn.execute("SET LOCAL statement_timeout = '20s'")
        summary = conn.execute("""
            WITH ordered AS (
                SELECT e.attempt_id, e.clip_id, e.revision, e.content_hash,
                       lag(e.content_hash) OVER (PARTITION BY e.attempt_id, e.clip_id ORDER BY e.revision) AS prev_hash
                  FROM xoclip.clip_edits e
            ), dupes AS (SELECT * FROM ordered WHERE content_hash = prev_hash)
            SELECT (SELECT count(*) FROM xoclip.clip_edits) AS total_revisions,
                   (SELECT count(*) FROM dupes) AS duplicate_revisions,
                   (SELECT count(*) FROM xoclip.clip_remakes r JOIN dupes d USING (attempt_id, clip_id)
                     WHERE r.edit_revision = d.revision) AS remakes_pinned,
                   (SELECT count(*) FROM xoclip.clip_edits e JOIN dupes d USING (attempt_id, clip_id)
                     WHERE e.parent_revision = d.revision) AS children_of_duplicates
        """).fetchone()
        detail = []
        if verbose:
            detail = conn.execute("""
                WITH ordered AS (
                    SELECT e.attempt_id, e.clip_id, e.revision, e.content_hash,
                           lag(e.content_hash) OVER (PARTITION BY e.attempt_id, e.clip_id ORDER BY e.revision) AS prev_hash
                      FROM xoclip.clip_edits e
                )
                SELECT clip_id, count(*) AS duplicates FROM ordered WHERE content_hash = prev_hash
                 GROUP BY attempt_id, clip_id ORDER BY duplicates DESC
            """).fetchall()
        conn.rollback()
    print(f"duplicate revision report: {summary}")
    for row in detail:
        print(f"  {row['clip_id']}: {row['duplicates']}")
    return {**{k: int(v) for k, v in summary.items()}, "detail": detail}


@app.function(image=database_image, secrets=[database_secret], timeout=300, max_containers=1)
def backfill_hook(dry_run: bool = False) -> dict:
    """Seed stored edit documents with the heading that only ever lived on the artifact row.

    Run once after the deploy that added `document.hook`. Idempotent, and it APPENDS a revision rather than rewriting
    history, so undo still reaches the pre-migration document. See `saas/maintenance/hook_backfill.py`.
    """
    from saas.data import workspaces
    from saas.maintenance.hook_backfill import backfill

    with workspaces.open_database(os.environ[DATABASE_KEY]) as conn:
        conn.execute("SET LOCAL lock_timeout = '5s'")
        conn.execute("SET LOCAL statement_timeout = '60s'")
        counts = backfill(conn, dry_run=dry_run, log=lambda line: print(line))
        if dry_run:
            conn.rollback()
        else:
            conn.commit()
    print(f"hook backfill: {counts}")
    return counts


@app.function(image=database_image, secrets=[database_secret], timeout=60, max_containers=1)
def dispatch_pending() -> dict:
    """Manually recover recorded jobs and remakes."""
    from saas.data import remakes, workspaces
    from saas.events import emit

    recorded = _recover_recorded()
    with workspaces.open_database(os.environ[DATABASE_KEY]) as conn:
        conn.execute("SET LOCAL lock_timeout = '5s'")
        conn.execute("SET LOCAL statement_timeout = '10s'")
        recovered_remakes = remakes.recover_expired(conn, limit=20)
        remake_batch = remakes.pending(conn, limit=2)

    dispatched_remakes = 0
    for remake in remake_batch:
        fields = {"job_id": remake["job_id"], "attempt_id": remake["attempt_id"],
                  "component": "dispatcher", "remake_id": str(remake["id"])}
        try:
            render_remake.spawn(str(remake["id"]))
        except Exception as exc:
            emit("remake.dispatch_failed", **fields, error_code=type(exc).__name__, level=logging.WARNING)
        else:
            dispatched_remakes += 1
            emit("remake.dispatched", **fields)
    return {**recorded,
            "recovered_remakes": recovered_remakes, "dispatched_remakes": dispatched_remakes}
