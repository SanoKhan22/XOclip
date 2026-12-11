"""Copy scratch clips to immutable, attempt-scoped R2 keys."""

import json
import logging
import re

from saas.data.transcripts import MAX_BYTES
from saas.events import emit
from saas.storage.r2 import StorageUnavailable

from .clip_metadata import clip_metadata


def put_with_retry(store, key, path, check_active, on_retry):
    check_active()
    try:
        return store.put_artifact(key, path)
    except StorageUnavailable:
        on_retry()
        check_active()
        return store.put_artifact(key, path)


def upload_clips(store, claim, directory, clips, check_active):
    published = []
    for clip in clips:
        clip_id = clip["id"]
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", clip_id) or clip.get("file") != f"{clip_id}.mp4":
            raise ValueError("Invalid rendered clip filename.")
        path = directory / "clips" / clip["file"]
        key = f"workspaces/{claim.workspace_id}/jobs/{claim.job_id}/attempts/{claim.attempt_id}/clips/{clip_id}.mp4"
        def retry_delivery():
            emit("delivery.retry", job_id=claim.job_id, attempt_id=claim.attempt_id, component="worker",
                 clip_id=clip_id, level=logging.WARNING)

        etag, size = put_with_retry(store, key, path, check_active, retry_delivery)
        thumbnail_key = key[:-4] + ".jpg"
        put_with_retry(store, thumbnail_key, path.with_suffix(".jpg"), check_active, retry_delivery)
        # The carried fields live in one place so a new one cannot be forgotten here. This inline tuple omitted
        # `dimensions`, which meant the four-dimension breakdown was computed, written to the scratch clip, and then
        # dropped before it reached the artifact row - so the column existed and nothing filled it (G4.1).
        metadata = clip_metadata(clip)
        published.append({**metadata, "id": clip_id, "key": key, "etag": etag, "size": size,
                          "thumbnail_key": thumbnail_key, "title": clip.get("title") or "Clip",
                          "start": clip["start"], "end": clip["end"]})
        emit("clip.stored", job_id=claim.job_id, attempt_id=claim.attempt_id, component="worker",
             clip_id=clip_id, size_bytes=size)
    return published


def upload_transcript(store, claim, directory, state, *, asr_model, check_active):
    path = directory / "words.json"
    if not path.is_file():
        return None
    if path.stat().st_size > MAX_BYTES:
        raise StorageUnavailable
    words = json.loads(path.read_text(encoding="utf-8"))
    key = f"workspaces/{claim.workspace_id}/jobs/{claim.job_id}/attempts/{claim.attempt_id}/transcript.json"

    def retry_delivery():
        emit("transcript.delivery_retry", job_id=claim.job_id, attempt_id=claim.attempt_id, component="worker")

    etag, size = put_with_retry(store, key, path, check_active, retry_delivery)
    model = asr_model if state.get("transcript_from") != "youtube" else None
    return {"key": key, "etag": etag, "size": size, "word_count": len(words),
            "model": model, "language": state.get("lang") or None,
            "coverage_start": min((word["s"] for word in words), default=None),
            "coverage_end": max((word["e"] for word in words), default=None)}
