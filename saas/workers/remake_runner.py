"""Run one recorded remake under its own lease and publish the verified media pair."""

import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread

import psycopg

from saas.data import remakes, workspaces
from saas.data.attempts import LeaseLost
from saas.events import configure, emit

from saas.storage.media import has_mp4_header, probe_mp4

from .delivery import put_with_retry
from .remake import ClipEdit, render_edit
from .runner import HEARTBEAT_SECONDS, LEASE_SECONDS


def _stored_words(store, transcript, scratch):
    """The published transcript's words, or None when there is none.

    None is meaningful: `render_edit` then falls back to transcribing, which is the behaviour every clip without a
    published transcript already had. A transcript that cannot be read is also None rather than an error - a caption
    layer is not worth failing an export over, and the fallback still produces captions.
    """
    if not transcript or not transcript.get("object_key"):
        return None
    import json
    path = scratch / "stored-words.json"
    try:
        store.stage(transcript["object_key"], transcript["object_etag"], transcript["size_bytes"], path,
                    lambda: None)
        words = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - see the docstring: fall back rather than fail the export
        return None
    return words if isinstance(words, list) and words else None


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
            # The words the document was written against, read from the published transcript. The document refers to
            # words by the transcript's ids ('w58'), so captioning from a FRESH transcription invents new ids and every
            # hidden word comes back - which is exactly the owner's report that caption edits do not reach the file.
            # Re-transcribing also produces different timings and drifts the captions off the voice.
            stored_words = _stored_words(store, claim.get("transcript"), scratch)
            clip = renderer(source, work, claim["original"], ClipEdit.model_validate(claim["edit"]),
                            check_active=check_active,
                            document=claim.get("edit_document"),
                            stored_words=stored_words)
            # VERIFY BEFORE PUBLISHING (DG5.1). Until this existed the worker uploaded whatever the renderer left behind and
            # marked the remake `done`, so a truncated file, a zero-byte file from a killed ffmpeg, or an error document
            # written to the key all became a working download link with nothing playable behind it. The API cannot catch
            # that afterwards: an object that exists is one it will sign. So the check has to be here, before the upload.
            rendered = work / "clips" / clip["file"]
            if not rendered.exists():
                raise RuntimeError("The export produced no file. Nothing was published.")
            with open(rendered, "rb") as handle:
                header = handle.read(16)
            if not has_mp4_header(header):
                # The box type is the difference between a video and an error page saved under an `.mp4` name.
                raise RuntimeError("The export did not produce a playable video. Nothing was published.")
            seconds = probe_mp4(rendered)
            if not seconds or seconds <= 0:
                raise RuntimeError("The exported video has no duration. Nothing was published.")
            event("remake.verified", seconds=seconds, size_bytes=rendered.stat().st_size)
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
        # `detail` is the MESSAGE, not just the class. This event recorded only `error_code`, so a failed export said
        # "RuntimeError" and nothing else, and the reason had to be recovered by reproducing the render by hand. The
        # message is bounded and goes through the same path as every other field; it carries no media or credentials.
        event("remake.failed", stage=phase, error_code=type(error).__name__,
              detail=str(error)[:400], level=logging.WARNING)
        try:
            # Stored as well as logged: the creator saw "The export failed. Try again, or shorten the clip." and had no
            # way to learn that the cause was, for example, a frame the renderer could not resolve.
            status = transaction(remakes.finish, claim, reason=str(error))
        except (LeaseLost, psycopg.Error):
            status = "lease_lost"
    finally:
        stop.set()
        thread.join(timeout=15)
    event("remake.finished", status=status)
    return status
