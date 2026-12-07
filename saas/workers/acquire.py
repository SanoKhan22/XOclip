"""Turn a pending Twitch VOD source into a ready one, or fail it with a reason.

Goals.md G1.3 / TWITCH-VOD-PLAN.md step 2. The whole point is convergence: an acquired VOD and an uploaded file
must end up as the **same shape** in `upload_sessions`, so nothing downstream needs to know which path produced
it. This module does the download and the upload; it does not decide policy or talk to the browser.

Everything it needs already exists — `prepare_twitch_source` does the yt-dlp work with the range and size limits,
`R2Store.put_artifact` uploads and verifies a local file, and the row's own `object_key` is reused so the
preview and render paths find the media without a second convention.
"""

import logging
from pathlib import Path
from tempfile import TemporaryDirectory

from .twitch_source import prepare_twitch_source

log = logging.getLogger("saas.acquire")

# Six hours, decided 2026-12-06 in TWITCH-VOD-PLAN.md §5 and recorded there with the R2 cost for a 1 h and a 6 h
# recording. Reject above it rather than clamp: a clamp would deliver a partial recording the creator did not ask
# for, and the worst case costs cents.
MAX_SOURCE_SECONDS = 6 * 60 * 60

# Shown to the creator when the acquisition fails. Deliberately generic: an exception message can carry a URL, a
# filesystem path or a token, and this string is rendered in the dashboard.
FAILED_REASON = "This recording could not be fetched from Twitch. Try again, or upload an MP4 instead."
_FAILED_BY_KIND = {
    "youtube": "YouTube would not send this video. Try again later, or upload an MP4 instead.",
    "google_drive": "That Drive file could not be read. Check it is shared with anyone who has the link.",
}


def _failed_reason(kind, exc):
    """The sentence a creator sees, chosen from the provider and the failure.

    A blocked provider is a temporary condition, not a bad link, and saying so is the difference between the
    person retrying and the person believing their video is broken.
    """
    if kind == "youtube" and "verify it is not a bot" in str(exc):
        return "YouTube asked this server to confirm it is not a bot. Try again in a few hours, or upload an MP4."
    return _FAILED_BY_KIND.get(kind, FAILED_REASON)


def _status(conn, source_id):
    row = conn.execute(
        "SELECT status, source_kind, source_ref FROM xoclip.upload_sessions WHERE id = %s FOR UPDATE",
        (source_id,),
    ).fetchone()
    return row


def _preparer_for(kind):
    """The downloader for a source kind.

    Chosen from the row, not from the caller, so a job cannot be acquired by the wrong provider's rules. Twitch
    and Drive have different failure modes (a removed VOD vs a permissions page) and different range abilities.
    """
    if kind == "google_drive":
        from .drive_source import prepare_drive_source

        return prepare_drive_source
    if kind == "youtube":
        from .youtube_source import prepare_youtube_source

        return prepare_youtube_source
    return prepare_twitch_source


def acquire(conn, store, source_id, *, prepare=None, max_seconds=MAX_SOURCE_SECONDS,
            timeout=180):
    """Fetch the referenced recording and mark the source ready.

    Returns `"ready"`, `"failed"` or `"skipped"`. `skipped` means the row was no longer pending — a creator
    abandoned it, or the acquisition already ran — so a late worker cannot overwrite a cancellation.
    """
    row = _status(conn, source_id)
    if row is None:
        return "skipped"
    if row["status"] != "pending":
        return "skipped"

    def fail(reason, *, log_detail=None):
        if log_detail:
            # The specific cause goes to the log, never to the creator-facing column.
            log.warning("acquisition failed for %s: %s", source_id, log_detail)
        conn.execute(
            "UPDATE xoclip.upload_sessions SET status = 'rejected', acquisition_reason = %s WHERE id = %s",
            (reason, source_id),
        )
        return "failed"

    if row["source_ref"] is None:
        return fail(FAILED_REASON, log_detail="no source_ref on a twitch_vod row")

    # The duration was verified at preview time and is not known here, so it is passed as the expected value the
    # helper checks the download against. A row without it cannot be acquired safely.
    window = conn.execute(
        """SELECT source_seconds, source_start_seconds, source_end_seconds, source_recording_seconds
           FROM xoclip.upload_sessions WHERE id = %s""", (source_id,)).fetchone()
    expected = window["source_seconds"]
    if not expected:
        return fail(FAILED_REASON, log_detail="no verified duration recorded")
    # `expected` is the length of the requested window; the range check inside `prepare_twitch_source` needs the
    # recording's own length, which is what the creator's preview measured.
    recording_seconds = window["source_recording_seconds"] or expected

    if not 0 < expected <= max_seconds:
        # Refused before any bytes move, which is the point of rejecting rather than clamping.
        return fail("This recording is too long to import.", log_detail=f"duration {expected} exceeds {max_seconds}")

    try:
        with TemporaryDirectory(prefix="xoclip-acquire-") as directory:
            path, seconds = (prepare or _preparer_for(row["source_kind"]))(
                row["source_ref"], Path(directory), expected_seconds=recording_seconds,
                max_seconds=max_seconds, timeout=timeout,
                start_seconds=window["source_start_seconds"], end_seconds=window["source_end_seconds"],
            )
            etag, size = store.put_artifact(str(source_id), path)
    except Exception as exc:  # noqa: BLE001 - any failure must settle the row rather than leave it pending
        return fail(_failed_reason(row["source_kind"], exc), log_detail=f"{type(exc).__name__}: {exc}")

    changed = conn.execute(
        """UPDATE xoclip.upload_sessions
           SET status = 'ready', object_etag = %s, size_bytes = %s, source_seconds = %s,
               acquisition_reason = NULL
           WHERE id = %s AND status = 'pending'""",
        (etag, size, seconds, source_id),
    )
    if changed.rowcount != 1:
        # Someone settled the row while the download ran. Their decision stands.
        return "skipped"
    return "ready"
