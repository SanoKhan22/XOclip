"""Review recent stream intervals in a single background slot."""
from bisect import bisect_left
import math
import threading
import time

from .. import brain, config, ctx, jobs, load, usage
from .clip_audio import PAD
from .source import media_safe

REVIEW_SPAN = 300
REVIEW_CONTEXT = 30
_review_slot = threading.BoundedSemaphore(1)


def review_recent(session):
    """Try one review when the worker is free. The cursor is the backlog."""
    if not config.LIVE_REVIEW or session.reviewing or session.user_stopped:
        return
    state = session.job.setdefault("review", {})
    if time.time() < state.get("retry_at", 0):
        return
    start = state.get("through", 0)
    delay = min(600, session.settings["buffer_min"] * 60 - REVIEW_SPAN - REVIEW_CONTEXT - PAD)
    if delay < REVIEW_CONTEXT:
        return
    with session.lock:
        if not session.segments:
            return
        oldest = session.segments[0][1]
        if start < oldest:
            next_start = math.ceil(oldest / REVIEW_SPAN) * REVIEW_SPAN
            state["expired"] = state.get("expired", 0) + (next_start - start) // REVIEW_SPAN
            state["through"] = start = next_start
            jobs.save(session.job)
        end = start + REVIEW_SPAN
        if session.t_done < end + delay or session.segments[-1][2] < end + REVIEW_CONTEXT:
            return
        if not config.ai_ready() or load.busy() or not _review_slot.acquire(blocking=False):
            return
        left, right = max(0, start - REVIEW_CONTEXT), end + REVIEW_CONTEXT
        first = bisect_left(session.words, left, key=lambda word: word["s"])
        last = bisect_left(session.words, right, key=lambda word: word["s"])
        words = session.words[first:last]
        existing = list(state.get("candidates", []))
        chat_peaks = sorted(((session.chat.get(t, 0), t) for t in range(start, end)), reverse=True)[:3]
        loud_peaks = sorted(((session.db[t], t) for t in range(start, min(end, len(session.db)))),
                            reverse=True)[:3]
        signals = {
            "chat": [(t, count) for count, t in chat_peaks if count],
            "audio": [(t, round(db)) for db, t in loud_peaks if db > -50],
        }
    session.reviewing = True

    def review():
        try:
            usage.set_context(session.job["creator"], session.job["title"] or "Live stream")
            candidates = brain.review_live(words, start, end, left, right, session.job["title"],
                                           session.settings["min_len"], session.settings["max_len"], signals)
            with session.lock:
                existing.extend(session.job["clips"])
                picked = [c for c in candidates if not brain._overlaps(c["start"], c["end"], existing)]
                state.update(through=end, error=None, candidates=(state.get("candidates", []) + picked)[-20:])
                jobs.save(session.job)
        except Exception as e:  # noqa: BLE001 - a failed review can retry while the footage is still there
            state.update(error=media_safe(e), retry_at=time.time() + 60)
            jobs.save(session.job)
        finally:
            _review_slot.release()
            session.reviewing = False

    threading.Thread(target=ctx.bind(review), daemon=True, name="live_review").start()
