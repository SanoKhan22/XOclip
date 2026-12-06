"""Stage a ready upload and run the shared recorded engine under a lease."""

import logging
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Lock, Thread
from time import monotonic

import psycopg

from saas.data import attempts, workspaces
from saas.events import configure, emit

from .delivery import upload_clips, upload_transcript

LEASE_SECONDS = 120
HEARTBEAT_SECONDS = 30


def run_attempt(database_url, store, job_id, attempt_id, *, engine=None, rendered=None):
    """Run once if the attempt can be claimed. The optional consumer sees files before scratch cleanup."""
    configure()
    started = monotonic()

    def event(name, **fields):
        emit(name, job_id=job_id, attempt_id=attempt_id, component="worker",
             elapsed_ms=round((monotonic() - started) * 1000), **fields)

    def transaction(operation, *args, **kwargs):
        with workspaces.open_database(database_url) as conn:
            conn.execute("SET LOCAL lock_timeout = '5s'")
            conn.execute("SET LOCAL statement_timeout = '10s'")
            return operation(conn, *args, **kwargs)

    claim = transaction(attempts.claim, job_id, attempt_id, lease_seconds=LEASE_SECONDS)
    if claim is None:
        event("job.skipped")
        return {"status": "skipped", "clips_rendered": 0}
    event("job.claimed")
    stop, errors = Event(), []

    def heartbeat():
        while not stop.wait(HEARTBEAT_SECONDS):
            try:
                transaction(attempts.heartbeat, claim, lease_seconds=LEASE_SECONDS)
            except (attempts.LeaseLost, attempts.CancellationRequested, psycopg.Error) as exc:
                errors.append(exc)
                return

    def check_active():
        if errors:
            raise errors[0]

    lock = Lock()
    last_checkpoint = None

    def checkpoint(state):
        nonlocal last_checkpoint
        with lock:
            check_active()
            summary = {"blocks": state.get("done_blocks", 0),
                       "clips_rendered": sum(c.get("status") == "done" for c in state.get("clips", []))}
            stage = "Rendering complete" if state.get("status") == "done" else state["stage"]
            progress = round(0.10 + 0.88 * state.get("progress", 0), 2)
            payload = (stage, progress, summary)
            if payload != last_checkpoint:
                transaction(attempts.checkpoint, claim, *payload)
                if last_checkpoint is None or stage != last_checkpoint[0]:
                    event("job.stage", stage=stage, progress=progress)
                last_checkpoint = payload

    def update(state, **changes):
        state.update(changes)
        checkpoint(state)

    heartbeat_thread = Thread(target=heartbeat, daemon=True)
    heartbeat_thread.start()
    clips = []
    phase = "staging"
    try:
        # Keep engine initialization inside the attempt so Modal's dispatcher can stay lightweight.
        from studio import ai, config, ctx, recorded, render, usage

        render.install_fonts()
        # Declared before the attempt so the failure handler can keep whatever was already delivered
        # (Goals.md G1.4 "partial output"): a render that fails during delivery still produced those clips.
        artifacts = []
        with TemporaryDirectory(prefix="xoclip-attempt-") as directory, ctx.as_user(str(claim.workspace_id)):
            directory = Path(directory)
            (directory / "clips").mkdir()
            source = directory / "source.mp4"
            event("source.staging", size_bytes=claim.size)
            store.stage(claim.key, claim.etag, claim.size, source, check_active)
            event("source.staged", size_bytes=claim.size)
            phase = "render"
            state = {"id": str(job_id), "dir": str(directory), "kind": "video", "creator": None,
                     "title": claim.filename, "uploader": "", "options": {**recorded.DEFAULTS, **claim.clip_options},
                     "source": {"type": "file", "path": str(source), "name": claim.filename}}
            def report_ai_call(tokens_in, tokens_out, purpose):
                event("ai.call_completed", tokens_in=tokens_in, tokens_out=tokens_out, purpose=purpose)

            def report_selection(**fields):
                event("ai.selection_block", **fields)

            run_engine = engine or partial(recorded.run, report_selection=report_selection)
            with ai.use_selected_model(claim.recorded_ai_model), usage.report_to(report_ai_call):
                run_engine(state, update=update, checkpoint=checkpoint, log=lambda _message: None,
                           clip_ready=lambda job, _clip: checkpoint(job))
            if selection := state.get("ai"):
                event("ai.selection_finished", model=selection.get("model") or None,
                      selection_tokens=selection["tokens"], loudness_only=bool(selection.get("note")))
            clips = [clip for clip in state["clips"] if clip.get("status") == "done"]
            if state["clips"] and not clips:
                raise RuntimeError("no clips rendered")
            transaction(attempts.heartbeat, claim, lease_seconds=LEASE_SECONDS)
            if rendered is not None:
                rendered(claim, directory, clips)
            phase = "delivery"
            event("delivery.started", clips_rendered=len(clips))
            artifacts = upload_clips(store, claim, directory, clips, check_active)
            transcript = upload_transcript(store, claim, directory, state, asr_model=config.ASR_MODEL_NAME,
                                           check_active=check_active)
            status = transaction(attempts.finish, claim, "done", "Ready" if clips else "No clips found",
                                 artifacts=artifacts, transcript=transcript)
            if status == "done" and transcript is not None:
                event("transcript.published", word_count=transcript["word_count"])
            if status == "done":
                event("delivery.published", clips_published=len(artifacts))
    except attempts.LeaseLost:
        status = "lease_lost"
    except psycopg.Error as exc:
        # The dispatcher can recover this job after the last committed lease expires.
        event("job.worker_access_lost", stage=phase, error_code=type(exc).__name__, level=logging.WARNING)
        status = "lease_lost"
    except Exception as exc:
        if isinstance(exc, attempts.CancellationRequested):
            status, stage = "cancelled", "Cancelled"
        else:
            status = "failed"
            stage = {"staging": "Source could not be prepared", "render": "Render failed",
                     "delivery": "Could not save clips"}[phase]
            event("job.failed", stage=phase, error_code=type(exc).__name__, level=logging.WARNING)
        try:
            status = transaction(attempts.finish, claim, status, stage, artifacts=artifacts)
        except (attempts.LeaseLost, psycopg.Error):
            status = "lease_lost"
    finally:
        stop.set()
        heartbeat_thread.join(timeout=15)
    event("job.finished", status=status, clips_rendered=len(clips) if status == "done" else 0)
    return {"status": status, "clips_rendered": len(clips) if status == "done" else 0}
