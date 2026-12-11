"""Run one recorded remake under its own lease and publish the verified media pair."""

import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread

import psycopg

from saas.data import remakes, workspaces
from saas.data.attempts import LeaseLost
from saas.events import configure, emit

from .delivery import put_with_retry
from .remake import ClipEdit, render_edit
from .runner import HEARTBEAT_SECONDS, LEASE_SECONDS


def run_remake(database_url, store, remake_id, *, renderer=render_edit):
    from studio import ctx

    configure()

    def transaction(operation, *args, **kwargs):
        with workspaces.open_database(database_url) as conn:
            conn.execute("SET LOCAL lock_timeout = '5s'")
            conn.execute("SET LOCAL statement_timeout = '10s'")
            return operation(conn, *args, **kwargs)

    claim = transaction(remakes.claim, remake_id, lease_seconds=LEASE_SECONDS)
    if claim is None:
        return "skipped"

    def event(name, **fields):
        emit(name, job_id=claim["job_id"], attempt_id=claim["attempt_id"], component="worker",
             clip_id=claim["clip_id"], remake_id=str(claim["id"]), **fields)

    def renew():
        transaction(remakes.heartbeat, claim, lease_seconds=LEASE_SECONDS)

    stop = Event()
    errors = []

    def heartbeat():
        while not stop.wait(HEARTBEAT_SECONDS):
            try:
                renew()
            except (LeaseLost, psycopg.Error) as error:
                errors.append(error)
                return

    def check_active():
        if errors:
            raise errors[0]

    thread = Thread(target=heartbeat, daemon=True)
    thread.start()
    phase = "staging"
    event("remake.claimed")
    try:
        if claim["source_status"] != "ready" or not claim["source_etag"]:
            raise ValueError("The original source is unavailable.")
        with TemporaryDirectory(prefix="xoclip-remake-") as directory, ctx.as_user(str(claim["workspace_id"])):
            scratch = Path(directory)
            source = scratch / "source.mp4"
            store.stage(claim["source_key"], claim["source_etag"], claim["source_size"], source, check_active)
            event("remake.source_staged", size_bytes=claim["source_size"])
            phase = "render"
            work = scratch / "edit"
            # The saved edit document is the input when there is one, so hidden words and corrections reach the file.
            # `transcripts.for_member` gives the words the document was written against; re-transcribing would produce
            # different timings and drift the captions off the voice.
            # A pinned revision that no longer resolves means the edit was deleted under us. Rendering the clip without
            # it would silently fall back to the quick-dialog settings and produce a file that matches neither the
            # request nor the preview, so it is refused instead.
            if claim.get("edit_revision") is not None and claim.get("edit_document") is None:
                raise RuntimeError("The edit this export was made from is no longer available. "
                                   "Reload the clip and export again.")
            clip = renderer(source, work, claim["original"], ClipEdit.model_validate(claim["edit"]),
                            check_active=check_active,
                            document=claim.get("edit_document"))
            phase = "delivery"
            prefix = (f"workspaces/{claim['workspace_id']}/jobs/{claim['job_id']}"
                      f"/remakes/{claim['id']}/{claim['lease_token']}")
            key, thumbnail = f"{prefix}.mp4", f"{prefix}.jpg"
            def check_delivery():
                check_active()
                renew()

            etag, size = put_with_retry(store, key, work / "clips" / clip["file"], check_delivery,
                                       lambda: event("remake.delivery_retry", artifact="video", level=logging.WARNING))
            put_with_retry(store, thumbnail, work / "clips" / clip["cover"], check_delivery,
                           lambda: event("remake.delivery_retry", artifact="cover", level=logging.WARNING))
            check_active()
            metadata = {field: clip.get(field) for field in ("description", "hook", "style", "layout", "captions")}
            status = transaction(remakes.finish, claim, {
                **metadata, "key": key, "etag": etag, "size": size, "thumbnail": thumbnail,
                "start": clip["start"], "end": clip["end"], "title": clip["title"] or "Clip",
            })
    except (LeaseLost, psycopg.Error) as error:
        status = "lease_lost"
        event("remake.worker_lost", stage=phase, error_code=type(error).__name__, level=logging.WARNING)
    except Exception as error:
        event("remake.failed", stage=phase, error_code=type(error).__name__, level=logging.WARNING)
        try:
            status = transaction(remakes.finish, claim)
        except (LeaseLost, psycopg.Error):
            status = "lease_lost"
    finally:
        stop.set()
        thread.join(timeout=15)
    event("remake.finished", status=status)
    return status
