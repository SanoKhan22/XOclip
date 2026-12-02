"""Copy scratch clips to immutable, attempt-scoped R2 keys."""

import logging
import re

from saas.events import emit
from saas.storage.r2 import StorageUnavailable


def _store(store, claim, clip_id, key, path, check_active):
    check_active()
    try:
        return store.put_artifact(key, path)
    except StorageUnavailable:
        emit("delivery.retry", job_id=claim.job_id, attempt_id=claim.attempt_id, component="worker",
             clip_id=clip_id, level=logging.WARNING)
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
        etag, size = _store(store, claim, clip_id, key, path, check_active)
        thumbnail_key = key[:-4] + ".jpg"
        _store(store, claim, clip_id, thumbnail_key, path.with_suffix(".jpg"), check_active)
        metadata = {name: clip.get(name) for name in
                    ("score", "reason", "description", "hashtags", "style", "layout", "hook", "captions")}
        published.append({**metadata, "id": clip_id, "key": key, "etag": etag, "size": size,
                          "thumbnail_key": thumbnail_key, "title": clip.get("title") or "Clip",
                          "start": clip["start"], "end": clip["end"]})
        emit("clip.stored", job_id=claim.job_id, attempt_id=claim.attempt_id, component="worker",
             clip_id=clip_id, size_bytes=size)
    return published
