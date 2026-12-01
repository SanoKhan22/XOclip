"""Copy scratch clips to immutable, attempt-scoped R2 keys."""

import logging
import re

from saas.events import emit
from saas.storage.r2 import StorageUnavailable


def upload_clips(store, claim, directory, clips, check_active):
    published = []
    for clip in clips:
        clip_id = clip["id"]
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", clip_id) or clip.get("file") != f"{clip_id}.mp4":
            raise ValueError("Invalid rendered clip filename.")
        path = directory / "clips" / clip["file"]
        key = f"workspaces/{claim.workspace_id}/jobs/{claim.job_id}/attempts/{claim.attempt_id}/clips/{clip_id}.mp4"
        check_active()
        try:
            etag, size = store.put_artifact(key, path)
        except StorageUnavailable:
            emit("delivery.retry", job_id=claim.job_id, attempt_id=claim.attempt_id, component="worker",
                 clip_id=clip_id, level=logging.WARNING)
            check_active()
            etag, size = store.put_artifact(key, path)
        published.append({"id": clip_id, "key": key, "etag": etag, "size": size,
                          "title": (clip.get("title") or "Clip")[:120], "start": clip["start"], "end": clip["end"]})
        emit("clip.stored", job_id=claim.job_id, attempt_id=claim.attempt_id, component="worker",
             clip_id=clip_id, size_bytes=size)
    return published
