"""Keeping the words of a part of a video, so the same part is never listened to twice.

Listening to a video is the slowest step in making clips: a long stream can take longer to understand than to
download. When the same video, or a video a creator uploads again, is made into clips a second time, the words
of each part are already known. This module stores them and hands them back.

An entry is found by the sound itself and by the speech model, never by the file name or the job. So a different
video, a trimmed part, or a different model can never be given the wrong words. Each person's entries live in
their own folder, which is what keeps one person's video out of another's results. The whole cache is disposable:
if an entry is missing, damaged, or deleted, the words are simply heard again.
"""
import hashlib
import json
import os
import re
import tempfile
import threading
import time
from pathlib import Path

from . import config, ctx

# Bumped when the shape of a stored entry changes, so entries written by an older XOclip are ignored rather than
# half-read.
FORMAT = "words-v1"

_lock = threading.Lock()


def _safe(uid: str) -> str:
    """A folder name for a person. Real ids are used unchanged; anything else is made harmless here, because an
    id comes from a session and must never be able to point somewhere else on the disk."""
    name = re.sub(r"[^A-Za-z0-9_.-]", "_", str(uid or ""))[:60]
    return name or "_"


def folder(uid: str) -> Path:
    """Where this person's stored words live. Inside their own data folder, so deleting the account deletes it."""
    return config.USERS_DIR / _safe(uid) / "transcripts"


def fingerprint() -> str:
    """What produced the words: a different model, a different machine, or a different kind of run would give
    different words for the same sound, so each gets its own entries."""
    from . import transcribe
    return "|".join((FORMAT, config.ASR_MODEL_NAME, transcribe.PROVIDER, transcribe.REMOTE))


def key(audio, stamp: str = "") -> str:
    """A name for one part of a video: a fingerprint of its sound plus the model that would hear it."""
    h = hashlib.sha256()
    h.update((stamp or fingerprint()).encode("utf-8", "replace"))
    h.update(b"\n")
    h.update(audio.tobytes())
    return h.hexdigest()


def load(uid: str, name: str) -> list | None:
    """The stored words for this part, or None. Anything wrong with an entry counts as a miss."""
    if not config.TRANSCRIPT_CACHE or not uid:
        return None
    path = folder(uid) / f"{name}.json"
    expiry = config.TRANSCRIPT_CACHE_DAYS * 86400
    try:
        with path.open(encoding="utf-8") as entry:
            if expiry > 0 and time.time() - os.fstat(entry.fileno()).st_mtime > expiry:
                return None
            got = json.load(entry)
    except (OSError, ValueError):
        return None
    if not isinstance(got, dict) or got.get("v") != FORMAT:
        return None
    words = got.get("words")
    if not isinstance(words, list) or not words:
        return None
    for w in words:
        # The shape the rest of XOclip expects. A partial or edited file is not trusted.
        if not isinstance(w, dict) or not isinstance(w.get("w"), str) or not isinstance(w.get("s"), (int, float)) \
                or not isinstance(w.get("e"), (int, float)):
            return None
    return [{"w": w["w"], "s": float(w["s"]), "e": float(w["e"])} for w in words]


def store(uid: str, name: str, words: list) -> None:
    """Keep these words for next time. Written to a temporary file and moved into place, so an interrupted write
    leaves no half entry behind."""
    if not config.TRANSCRIPT_CACHE or not uid or not words:
        return
    d = folder(uid)
    try:
        d.mkdir(parents=True, exist_ok=True)
        body = json.dumps({"v": FORMAT, "model": fingerprint(), "words": words, "saved": time.time()},
                          separators=(",", ":"))
        fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=d)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(body)
            os.replace(tmp, d / f"{name}.json")       # an older entry for the same part is simply replaced
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
    except OSError:
        return          # a cache that cannot be written is not a failure: the words are simply not kept
    prune(d)


def _age(path: Path) -> float:
    try:
        return path.stat().st_mtime
    except OSError:
        return 0.0


def prune(d: Path) -> None:
    """Keep the cache small and short-lived: the oldest entries go first, and anything past its expiry is removed.
    Called after a write, under a lock, so two videos finishing at once cannot both fight over the same files."""
    limit = max(0, int(config.TRANSCRIPT_CACHE_MB)) * 1024 * 1024
    expiry = float(config.TRANSCRIPT_CACHE_DAYS) * 86400
    now = time.time()
    with _lock:
        try:
            entries = [(p, p.stat().st_size, now - _age(p)) for p in Path(d).iterdir() if p.is_file()]
        except OSError:
            return
        for p, _, age in entries:
            if expiry > 0 and age > expiry:
                try:
                    p.unlink()
                except OSError:
                    pass
        left = [(p, size) for p, size, age in entries if not (expiry > 0 and age > expiry)]
        total = sum(size for _, size in left)
        if total <= limit:
            return
        target = int(limit * 0.8)
        for p, size in sorted(left, key=lambda pair: _age(pair[0])):
            if total <= target:
                break
            try:
                p.unlink()
            except OSError:
                continue
            total -= size


def forget(uid: str) -> None:
    """Throw this person's stored words away. Used when their account is deleted."""
    import shutil
    shutil.rmtree(folder(uid), ignore_errors=True)


def words(audio, on_progress=None) -> list:
    """The words for this part of a video: from the cache when they are there, otherwise heard once and kept."""
    from . import transcribe
    if not config.TRANSCRIPT_CACHE:
        return transcribe.transcribe(audio, on_progress)
    uid = ctx.uid_or_none()
    if not uid:
        return transcribe.transcribe(audio, on_progress)
    name = key(audio)
    got = load(uid, name)
    if got is not None:
        if on_progress:
            on_progress(1.0)
        return got
    got = transcribe.transcribe(audio, on_progress)
    store(uid, name, got)
    return got
