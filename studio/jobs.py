"""Job pipeline: get video -> audio -> transcript -> AI picks -> rendered clips. One heavy task at a time."""
import concurrent.futures
import json
import os
import math
import queue
import shutil
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import brain, config, creators, ctx, facecam, games, load, media, quality, render, roman, safe, trace, transcribe, usage
from .selection.inputs import save_inputs
from .selection.recorded import select_for_job
from .job_queue import _FairQueue


_q = _FairQueue()
_render_q = _FairQueue(max_running=lambda: config.RENDER_WORKERS, stagger=0.0, check_load=False, count_quick=True)
_live_q: "queue.Queue" = queue.Queue()   # live clips never wait behind a long video
_ahead_pool: ThreadPoolExecutor | None = None
_render_started = False
_pool_lock = threading.Lock()
_jobs: dict = {}
_by_user: dict = {}                       # user -> {job id: job}: listing one person's videos never scans everyone's
_lock = threading.RLock()
on_clip_ready: list = []   # callbacks (job, clip), run once when a clip first finishes

DEFAULTS = {"max_clips": 0, "min_len": 15, "max_len": 60, "style": "bounce", "layout": "blur", "quality": 720,
            "range_start": None, "range_end": None, "captions": True,
            "facecam_mode": "overlay", "facecam_corner": "top-right", "facecam_side": "top", "facecam_ratio": 30}


LIMITS = {"max_clips": (0, 20), "min_len": (5, 120), "max_len": (10, 180), "quality": (360, 1080)}


def clean_options(options) -> dict:
    """Only known settings, each inside its allowed range. Raises ValueError on nonsense."""
    out = {}
    for k, v in (options if isinstance(options, dict) else {}).items():
        if k == "captions":
            if not isinstance(v, bool):
                raise ValueError("Captions must be on or off.")
            out[k] = v
            continue
        if k not in DEFAULTS or v in ("", None):
            continue
        if k in LIMITS:
            lo, hi = LIMITS[k]
            v = max(lo, min(hi, int(float(v))))
        elif k == "style":
            v = v if v in render.STYLES else DEFAULTS["style"]
        elif k == "layout":
            v = v if v in render.LAYOUTS else DEFAULTS["layout"]
        elif k == "facecam_mode":
            v = v if v in ("overlay", "split") else DEFAULTS[k]
        elif k == "facecam_corner":
            v = v if v in ("top-left", "top-right", "bottom-left", "bottom-right") else DEFAULTS[k]
        elif k == "facecam_side":
            v = v if v in ("top", "bottom") else DEFAULTS[k]
        elif k == "facecam_ratio":
            v = int(float(v))
            v = v if v in (30, 50, 70) else DEFAULTS[k]
        else:                                    # range_start, range_end: seconds into the video
            v = float(v)
            if not math.isfinite(v) or v < 0:
                raise ValueError("That part of the video isn't valid.")
        out[k] = v
    if out.get("range_end") is not None and out["range_end"] <= out.get("range_start", 0):
        raise ValueError("The end of the chosen part must be after its start.")
    return out


def job_dir(jid) -> Path:
    return Path(_jobs[jid]["dir"])


HIDDEN = ("dir", "user", "source_path", "recover")

# How fast a video is going, for the time-left estimate on its card. The progress bar is not a straight line (it
# waits on the AI, then sprints through rendering), so the estimate follows the last few minutes rather than the
# whole run.
_recent = {}
_ETA_WINDOW = 180          # seconds of history the estimate is worked out over


def _sample(job):
    p = job.get("progress") or 0
    if job.get("status") not in ("queued", "running") or p <= 0:
        return
    with _lock:
        hist = _recent.setdefault(job["id"], [])
        if hist and abs(hist[-1][1] - p) < 0.0001:
            hist[-1] = (time.time(), p)      # same progress, later time: keep the newest stamp only once it moves
            return
        hist.append((time.time(), p))
        cut = time.time() - _ETA_WINDOW
        while len(hist) > 2 and hist[0][0] < cut:
            hist.pop(0)
        if len(hist) > 60:
            del hist[:-60]


def _eta(job):
    """Seconds left, or None while there is nothing honest to say yet. A number nobody can believe is worse than no
    number, so a guess over a few hours is dropped rather than shown."""
    if job.get("status") not in ("queued", "running"):
        return None
    p = float(job.get("progress") or 0)
    if p < 0.02:
        return None                            # still starting: no idea, and a guess would jump about
    left = None
    with _lock:
        hist = list(_recent.get(job["id"]) or [])
    if len(hist) >= 2:
        (t0, p0), (t1, p1) = hist[0], hist[-1]
        if p1 - p0 > 0.01 and t1 - t0 > 5:
            left = (1 - p1) / ((p1 - p0) / (t1 - t0))
    if left is None:
        # nothing measured yet: fall back to the whole run, but only for a video that started recently (a video
        # picked up again days later would otherwise suggest days of work)
        since = time.time() - float(job.get("created") or time.time())
        if 20 < since < 6 * 3600:
            left = since * (1 - p) / p
    return max(1, int(left)) if left is not None and left < 6 * 3600 else None


def public(job) -> dict:
    """What the browser may see: no server paths, no owner id."""
    out = {k: v for k, v in job.items() if k not in HIDDEN}
    out["source"] = {k: v for k, v in job["source"].items() if k != "path"}
    out["clips"] = [{k: v for k, v in c.items() if k not in ("src", "source_words", "fixed_words", "fixed_for")} for c in job["clips"]]
    ai = job.get("ai") or {}
    out["ai"] = {"tokens": ai.get("tokens", 0), "note": ai.get("note", ""), "used": bool(ai.get("model"))}   # never the model, never raw errors
    _sample(job)
    out["eta"] = _eta(job)
    if job.get("status") == "queued":
        n = _q.ahead().get(job["id"])
        if n:
            out["stage"] = (f"High demand right now: {n} video{'s' if n != 1 else ''} ahead of yours" if _q.held else
                            f"Waiting in line: {n} video{'s' if n != 1 else ''} ahead of yours")
        elif n == 0 and _q.held:
            out["stage"] = "High demand right now: yours is next"
    return out


def save(job):
    ctx.bump(job.get("user"))
    with _lock:
        d = Path(job["dir"])
        for _ in range(5):
            try:
                text = json.dumps(job, indent=1)
                break
            except RuntimeError:  # changed mid-dump by another thread
                time.sleep(0.05)
        else:
            return
        tmp = d / "job.json.tmp"
        tmp.write_text(text, encoding="utf-8")
        tmp.replace(d / "job.json")


def _set(job, **kw):
    with _lock:
        if "stage" in kw and kw["stage"] != job.get("stage"):
            print(f"XOclip job {job.get('id')} at {time.time():.1f}: {kw['stage']}", flush=True)
        job.update(kw)
    _sample(job)
    save(job)


def _remap(path, folder: Path):
    """Paths saved before data moved into per-user folders (or on another machine): find the file by name."""
    if path and not Path(path).exists():
        cand = folder / Path(str(path).replace("\\", "/")).name
        if cand.exists():
            return str(cand)
    return path


def _load_file(f: Path, uid: str):
    try:
        job = json.loads(f.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return
    job.update(dir=str(f.parent), user=uid)
    job.setdefault("kind", "video")
    job.setdefault("creator", None)
    job.setdefault("options", {}).setdefault("captions", True)
    if job.get("source_path"):
        job["source_path"] = _remap(job["source_path"], f.parent)
    if job.get("source", {}).get("path"):
        job["source"]["path"] = _remap(job["source"]["path"], f.parent)
    if job.get("status") in ("queued", "running") and job.get("kind") != "live":
        # Picked up again as soon as the server is back (jobs.start), from the last finished part of the transcript.
        job.update(status="queued", stage="Picking up where it stopped", error=None, resume=True)
    if job.get("status") == "live":
        job.update(status="done", stage="Recording paused by a server update", was_live=True)
    buffered = job.get("kind") == "live" and any((f.parent / "buffer").glob("*.ts"))
    for c in job.get("clips", []):
        c.setdefault("captions", job["options"]["captions"])
        if c.get("src"):
            c["src"] = _remap(c["src"], f.parent / "clips")
        if c.get("status") in ("rendering", "queued"):
            if buffered and not c.get("src"):
                c["status"] = "queued"  # the stream is still on disk: live.recover() finishes these
                job["recover"] = True
            elif job.get("resume"):
                c["status"] = "queued"  # the video is being picked up again: this clip is made then
            elif job.get("kind") != "live" and (f.parent / "words.json").is_file():
                c["status"] = "queued"  # a single clip being re-made: jobs.start() makes it again
                job.setdefault("remake", []).append(c["id"])
            else:
                c.update(status="error", error="Interrupted by a restart. Open it and press Save and re-make.")
    _jobs[job["id"]] = job
    _by_user.setdefault(uid, {})[job["id"]] = job


def load_user(uid: str):
    d = config.USERS_DIR / uid
    for f in list((d / "jobs").glob("*/job.json")) + list((d / "creators").glob("*/*/*/job.json")):
        _load_file(f, uid)


def load_all():
    for d in config.USERS_DIR.iterdir():
        if d.is_dir():
            load_user(d.name)


def all_jobs() -> list:
    """Every user's jobs. Only for background work; never send this to a browser."""
    with _lock:
        return list(_jobs.values())


def list_jobs():
    u = ctx.uid()
    with _lock:
        return sorted((dict(j) for j in _by_user.get(u, {}).values()), key=lambda j: -j["created"])


def get(jid):
    """The job, only if it belongs to whoever this code is running for."""
    job = _jobs.get(jid)
    return job if job and job["user"] == ctx.uid() else None


def busy_count() -> int:
    u = ctx.uid()
    return sum(1 for j in list(_by_user.get(u, {}).values()) if j["kind"] == "video" and j["status"] in ("queued", "running"))


def waiting_total() -> int:
    return sum(1 for j in list(_jobs.values()) if j["kind"] == "video" and j["status"] == "queued")


def queue_epoch() -> int:
    return _q.epoch + _render_q.epoch


def _timed_transcribe(audio, on_progress=None, block=None):
    """Speech to text, with how long it took and how much speech it read written to the trace."""
    began = time.time()
    out = transcribe.transcribe(audio, on_progress)
    trace.event("transcribe", block=block, ms=int((time.time() - began) * 1000), words=len(out),
                audio_sec=round(len(audio) / 16000, 1))
    return out


def _ahead_executor() -> ThreadPoolExecutor:
    global _ahead_pool
    with _pool_lock:
        if _ahead_pool is None:
            _ahead_pool = ThreadPoolExecutor(max(2, transcribe.COPIES), thread_name_prefix="ahead")
        return _ahead_pool


def _render_worker():
    while True:
        item = _render_q.get()
        fn, fut, queued = item
        try:
            res = fn()
            if not fut.done():
                fut.set_result(res)
        except Exception as exc:  # noqa: BLE001
            trace.event("fail", operation="render", error=str(exc)[:200], waited=round(time.time() - queued, 1))
            if not fut.done():
                fut.set_exception(exc)
        finally:
            trace.event("queue", lane="render", waited=round(time.time() - queued, 1))
            if item is not None:
                _render_q.done()


def _ensure_render_workers():
    global _render_started
    with _pool_lock:
        if _render_started:
            return
        _render_started = True
        for i in range(max(1, config.RENDER_WORKERS)):
            threading.Thread(target=_render_worker, daemon=True, name=f"render-{i}").start()


_fetchers: dict[str, "ThreadPoolExecutor"] = {}      # job id -> the thread downloading its video


def _fetcher(job_id: str) -> "ThreadPoolExecutor":
    """One background download per job, remembered so it can be stopped whatever happens to the job."""
    ex = _fetchers.get(job_id)
    if ex is None:
        ex = ThreadPoolExecutor(1, thread_name_prefix="fetch")
        _fetchers[job_id] = ex
    return ex


def _stop_fetcher(job_id: str):
    ex = _fetchers.pop(job_id, None)
    if ex is not None:
        ex.shutdown(wait=False)


def _submit_render(fn, user=None) -> concurrent.futures.Future:
    _ensure_render_workers()
    fut: concurrent.futures.Future = concurrent.futures.Future()
    _render_q.put((ctx.bind(fn), fut, time.time()), user=user)
    return fut


def window(todo: list, n: int, submit, drain=False):
    """Hands up to n items from todo to submit and says whether anything is left.

    A video's clips are handed over a few at a time, not all at once: each clip takes minutes to make, so a video
    with ten clips that filled every render slot would leave every other video waiting behind it for a long time."""
    if drain:                       # out of time: report what was never submitted, so it is not left queued for ever
        out = [(None, item[0] if isinstance(item, tuple) else item) for item in todo]
        todo.clear()
        return out
    out = []
    n = max(1, int(n))
    while todo and len(out) < n:
        out.append(submit(todo.pop(0)))
    return out, bool(todo)


def running_now() -> int:
    return _q.running


def create(source: dict, options: dict, enqueue=True, creator=None, kind="video") -> dict:
    jid = time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:10]
    c = creators.get(creator) if creator else None
    if c:
        d = creators.root(c["id"]) / ("live" if kind == "live" else "videos") / jid
        base = {**DEFAULTS, **{k: c[k] for k in ("max_clips", "min_len", "max_len", "style", "layout", "captions",
                                                   "facecam_mode", "facecam_corner", "facecam_side", "facecam_ratio")}}
    else:
        d, base, creator = config.user_dir(ctx.uid()) / "jobs" / jid, dict(DEFAULTS), None
    opts = {**base, **clean_options(options)}
    if opts["min_len"] >= opts["max_len"]:
        opts["min_len"] = max(5, opts["max_len"] - 5)
    job = {"id": jid, "user": ctx.uid(), "kind": kind, "creator": creator, "dir": str(d), "created": time.time(), "source": source,
           "options": opts, "status": "queued", "stage": "Waiting", "progress": 0.0,
           "title": source.get("name", ""), "uploader": "", "duration": 0, "clips": [], "error": None, "ai": {}}
    if kind == "video":
        job["selection_version"] = 1
    d.mkdir(parents=True)
    with _lock:
        _jobs[jid] = job
        _by_user.setdefault(job["user"], {})[jid] = job
    save(job)
    if enqueue:
        _q.put(("job", jid, None), user=job["user"])
    return job


def enqueue(job):
    save(job)
    _q.put(("job", job["id"], None), user=job["user"])


def submit(fn):
    """Run any heavy task (a render, a cleanup) on the single worker, in order."""
    _q.put(("fn", ctx.bind(fn), None))


def submit_live(fn):
    """Live-stream renders and cleanups: their own worker, so a long video can never hold them up."""
    _live_q.put(ctx.bind(fn))


def _live_worker():
    while True:
        fn = _live_q.get()
        try:
            fn()
        except Exception:  # noqa: BLE001
            traceback.print_exc()


def delete(jid):
    with _lock:
        _recent.pop(jid, None)
        job = _jobs.pop(jid, None)
        if job:
            _by_user.get(job["user"], {}).pop(jid, None)
    if job:
        ctx.bump(job["user"])
        shutil.rmtree(job["dir"], ignore_errors=True)
    return bool(job)


def request_render(jid, cid, changes: dict):
    job = _jobs[jid]
    clip = next(c for c in job["clips"] if c["id"] == cid)
    new = dict(clip)
    if "captions" in changes:
        new.update(clean_options({"captions": changes["captions"]}))
    for k in ("start", "end"):
        if k in changes:
            new[k] = round(float(changes[k]), 2)
    if "src_offset" in clip:  # live clip: can only move inside the saved piece of stream
        new["start"] = max(new["start"], clip["src_offset"])
        new["end"] = min(new["end"], clip["src_end"])
    if not (math.isfinite(new["start"]) and math.isfinite(new["end"])) or new["start"] < 0:
        raise ValueError("Those times aren't valid.")
    if not 3 <= new["end"] - new["start"] <= 180:
        raise ValueError("A clip can be 3 to 180 seconds long.")
    for k in ("hook", "title", "description", "style", "layout"):
        if k in changes:
            new[k] = str(changes[k])[:{"hook": 60, "title": 100, "description": 2000}.get(k, 20)]
    if new.get("style") not in render.STYLES:
        new["style"] = DEFAULTS["style"]
    if new.get("layout") not in render.LAYOUTS:
        new["layout"] = DEFAULTS["layout"]
    for k in ("facecam_mode", "facecam_corner", "facecam_side", "facecam_ratio"):
        if k in changes:
            new.update(clean_options({k: changes[k]}))
    clip.update(new, status="queued")
    save(job)
    _q.put(("clip", jid, cid))


def render_one(job, clip, words):
    d = Path(job["dir"])
    clip["status"] = "rendering"
    save(job)
    try:
        if not clip.get("src") and not job.get("source_path"):
            _piece_again(job, clip)
        off = clip.get("src_offset", 0.0)
        src = Path(clip["src"]) if clip.get("src") else Path(job["source_path"])
        if not clip.get("src"):
            clip["end"] = min(clip["end"], job["duration"])
        local = dict(clip, start=clip["start"] - off, end=clip["end"] - off, hook=roman.to_roman(clip.get("hook") or ""))
        near = _caption_words(job, clip, words, off) if clip.get("captions", True) else []
        out = render.render_clip(src, d / "clips", clip["id"], local, near, job["width"], job["height"],
                                 (job.get("options") or {}).get("quality"), job.get("fps"))
        clip.update(out, status="done", version=clip.get("version", 0) + 1, error=None)
        if not job.get("thumb") and clip.get("cover"):
            # no picture of the video itself (a recording whose stream picture could not be fetched): the first
            # finished clip stands in for it, which is far more use than a blank card
            cover = d / "clips" / clip["cover"]
            if cover.is_file():
                shutil.copyfile(cover, d / "clips" / "thumb.jpg")
                job["thumb"] = True
        post = {k: clip[k] for k in ("title", "description", "hashtags", "hook", "start", "end", "score")}
        (d / "clips" / f"{clip['id']}.json").write_text(json.dumps(post, indent=1), encoding="utf-8")
        if clip["version"] == 1:
            clip.setdefault("made_at", time.time())
            creators.log(job["creator"], f"Clip ready (score {clip['score']}): {clip['title'] or clip['hook']}")
            save(job)
            for fn in on_clip_ready:
                try:
                    fn(job, clip)
                except Exception:  # noqa: BLE001
                    traceback.print_exc()
    except Exception as e:  # noqa: BLE001
        clip.update(status="error", error=safe.friendly(e, 400))
        creators.log(job["creator"], f"Clip failed: {safe.friendly(e, 200)}")
    save(job)


def _caption_words(job, clip, words, off):
    source_words = clip.get("source_words")
    if source_words:
        words = [dict(w, s=w["s"] + off, e=w["e"] + off) for w in source_words]
    span = [round(clip["start"], 2), round(clip["end"], 2), "live2" if source_words else "en2"]      # "en2": captions made always-English
    if clip.get("fixed_for") == span and clip.get("fixed_words") and not any(
            roman.needs_roman(w.get("w", "")) for w in clip["fixed_words"]):
        raw = clip["fixed_words"]          # already tidied for this exact span: no second AI call
    else:
        raw = [w for w in words if clip["start"] - 1 <= w["s"] <= clip["end"] + 1]
        try:
            usage.set_context(job.get("creator"), job.get("title") or "")
            raw = brain.english_captions(raw, job.get("lang") or "", job.get("title") or "",
                                         youtube_english=lambda: _english_part(job, clip))
            clip.update(fixed_words=raw, fixed_for=span)
        except Exception:  # noqa: BLE001 - captions still render with the words as heard
            pass
    # the last word on it: whatever was said, nothing is drawn in Hindi or Urdu script
    return [dict(w, s=w["s"] - off, e=w["e"] - off) for w in roman.words(raw)]


CLIP_MINUTES = float(config.env("XOCLIP_CLIP_MINUTES", "15"))     # the longest one clip may take to make
try:
    RENDER_WINDOW = max(1, int(float(config.env("XOCLIP_RENDER_WINDOW", "2"))))
except (TypeError, ValueError):
    RENDER_WINDOW = 2
# ^ how many of one video's clips may wait for a
# slot at once: each clip takes minutes, so a long video that fills every slot leaves the other videos waiting.


def _wait_for_clips(job, futures, began, workers, refill=None):
    """Wait for a video's clips, but not for ever. A clip that hangs (a download that stalls, an encoder that
    freezes) is marked as failed after CLIP_MINUTES and the video finishes with the clips that did work.

    A clip that has not started yet is never counted as one of those: it is only waiting for its turn in the
    render queue, and killing it for that would throw away a clip nobody tried to make.

    refill hands in the video's next clips as slots come free, so a long video works through its clips a few at a
    time instead of filling the whole queue and making every other video wait behind it."""
    left = list(futures)
    late = "This clip took too long and was stopped. Open it and press Save and re-make to try again."
    deadline = time.time() + CLIP_MINUTES * 60 * 3      # the whole set, so a long queue is not mistaken for a hang
    waiting = bool(refill)
    while left or waiting:
        if refill:
            if waiting and time.time() > deadline:
                # the whole video has run out of time: the clips still waiting for a slot are stopped too, rather
                # than sitting as "queued" for ever
                waiting = False
                try:
                    for _, clip in refill(stop=True)[0]:
                        clip.update(status="error", error=late)
                        save(job)
                except Exception:  # noqa: BLE001 - the video keeps the clips it has either way
                    traceback.print_exc()
            try:
                more, waiting = refill()
            except Exception as e:  # noqa: BLE001
                # Handing out the next clips is plumbing, not the video itself. If it breaks, the video keeps the
                # clips it already made and says so, instead of failing with a Python message nobody can act on.
                trace.event("fail", operation="render queue", why="could not hand out the next clips",
                            error=repr(e)[:160])
                traceback.print_exc()
                waiting, more = False, []
                for clip in job.get("clips") or []:      # nothing may be left looking like it is still coming
                    if clip.get("status") == "queued":
                        clip.update(status="error", error=late)
                save(job)
            left.extend(more)
        still = []
        for f, clip in left:
            if f.done():
                f.result()
                continue
            t = began.get(clip["id"])
            running_too_long = bool(t) and time.time() - t > CLIP_MINUTES * 60
            never_started = not t and time.time() > deadline
            if running_too_long or never_started:
                clip.update(status="error", error=late)
                trace.event("fail", operation="render", clip=clip["id"], why="timed out",
                            started=bool(t), waited=round(time.time() - (t or deadline - CLIP_MINUTES * 180)))
                creators.log(job["creator"], f"Clip stopped after {CLIP_MINUTES:g} minutes: {clip.get('title') or clip.get('hook') or clip['id']}")
                save(job)
                continue
            still.append((f, clip))
        left = still
        if left or waiting:
            time.sleep(1)


def _english_part(job, clip):
    """YouTube's English captions for just this clip, for a video in another language. Fetched once per video."""
    if (job.get("source") or {}).get("type") != "url":
        return None
    f = Path(job["dir"]) / "words_en.json"
    if f.is_file():
        en = json.loads(f.read_text(encoding="utf-8"))
    else:
        try:
            en = media.youtube_english_words(job["source"]["url"]) or []
        except Exception:  # noqa: BLE001 - YouTube often refuses its translations: the AI translates instead
            en = []
        f.write_text(json.dumps(en), encoding="utf-8")       # asked once per video, refused or not
    return [w for w in en if clip["start"] - 0.5 <= w["s"] <= clip["end"] + 0.5]


LONG_VIDEO = 40 * 60   # above this, fetch only the pieces that become clips
PAD = 8                # seconds kept either side of a fetched piece, so clips can be re-trimmed


def _piece_again(job, clip):
    """Remaking a clip whose own piece of the video was never fetched (its first try failed) and whose whole video
    is not here: fetch the piece now, cut exactly at the asked time, so no sound matching is needed."""
    src = job.get("source") or {}
    if src.get("type") != "url" or not src.get("url"):
        raise RuntimeError("The original video is no longer here, so this clip can't be made again. Add the video again.")
    d = Path(job["dir"])
    want = max(0.0, clip["start"] - PAD)
    until = clip["end"] + PAD if not job.get("duration") else min(job["duration"], clip["end"] + PAD)
    try:
        piece = media.download_section(src["url"], d / "clips", f"{clip['id']}.src", want, until,
                                       int(job["options"]["quality"]), exact=True)
        meta = media.probe(piece)
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"Could not fetch this part of the video: {safe.friendly(e, 250)}") from e
    clip.update(src=str(piece), src_offset=round(want, 2), src_end=round(want + meta["duration"], 2))
    clip["end"] = min(clip["end"], clip["src_end"])
    job.setdefault("width", meta["width"])
    job.setdefault("height", meta["height"])


def _fetch_piece(job, clip, full_audio):
    """Long videos: download just this clip's stretch and pin down exactly where it starts."""
    d = Path(job["dir"])
    o = job["options"]
    try:
        want = max(0.0, clip["start"] - PAD)
        piece = media.download_section(job["source"]["url"], d / "clips", f"{clip['id']}.src", want,
                                       min(job["duration"], clip["end"] + PAD), int(o["quality"]))
        wav = d / "clips" / f"{clip['id']}.wav"
        media.extract_audio(piece, wav)
        part = media.load_audio(wav)
        wav.unlink(missing_ok=True)
        meta = media.probe(piece)
        off = media.find_offset(full_audio, part, want)
        clip.update(src=str(piece), src_offset=round(off, 2), src_end=round(off + meta["duration"], 2))
        clip["start"], clip["end"] = max(clip["start"], clip["src_offset"]), min(clip["end"], clip["src_end"])
        job.setdefault("width", meta["width"])
        job.setdefault("height", meta["height"])
    except Exception as e:  # noqa: BLE001
        clip.update(status="error", error=f"Could not fetch this part of the video: {safe.friendly(e, 250)}")


BLOCK = 10 * 60         # long videos are transcribed and clipped one block at a time
PROGRESSIVE_FROM = 20 * 60


def _covers(words: list, start: float, end: float) -> bool:
    """Is a borrowed transcript good enough to find clips with? It has to reach the end of the part being clipped
    and have a normal amount of talking in it; otherwise our own model writes the transcript."""
    inside = [w for w in words if start <= w["s"] <= end]
    minutes = max(0.5, (end - start) / 60)
    return len(inside) >= 25 * minutes and inside[-1]["s"] >= start + 0.85 * (end - start)


def _facecam(job) -> list | None:
    """Where the webcam is in the source: once for the whole video, for every clip of it.

    Only a sure answer is used. A box that is a scoreboard drawn over the game would
    put a picture of a scoreboard in the corner of the clip. One frame is also shown to
    the AI, which tells a person from a game character better than any measurement can;
    what it says is measured again on the picture, so it cannot do any harm."""
    path = job.get("source_path")
    if not path or not Path(path).is_file():
        return None
    try:
        box = facecam.detect(path, ask=brain.look_for_facecam)
    except Exception:  # noqa: BLE001 - a missing facecam is not a failure
        return None
    if not box or box.get("conf") != "high":
        return None
    job["facecam"] = [box["x"], box["y"], box["w"], box["h"]]
    return job["facecam"]


def _run_job(job):
    import math
    from concurrent.futures import ThreadPoolExecutor
    d = Path(job["dir"])
    o = job["options"]
    src = job["source"]
    # Which game this is: what the creator set, or what the title says. It decides the extra rules the AI
    # reads and the tags every post carries.
    game = job.get("game") or ""
    if not game and job.get("creator"):
        try:
            game = (creators.get(job["creator"]) or {}).get("game") or ""
        except Exception:  # noqa: BLE001
            game = ""
    if not game:
        game = games.detect(job["title"], src.get("name"))[0] or ""
    if game and job.get("game") != game:
        job["game"] = game
    t0 = time.time()
    trace.event("stage", stage="job start", job=job["id"][-10:], resuming=bool(job.get("resume")),
                threads=threading.active_count(), kind=job.get("kind"), model=(job.get("ai") or {}).get("model"))
    notes = []
    face = False       # where the webcam is in the source, found once; False means not looked for yet
    usage.set_context(job["creator"], job["title"] or src.get("name"))
    resuming = bool(job.pop("resume", False)) and (d / "words.json").is_file()
    if resuming:   # after a restart: keep the transcript parts, clips and AI answers already made, and carry on
        _set(job, status="running", stage="Picking up where it stopped", error=None)
    else:
        _set(job, status="running", stage="Getting the audio", progress=0.03, error=None, clips=[], ai={}, done_blocks=0)
    if not transcribe.model_ready() and not transcribe.REMOTE:
        from . import fetch_model
        _set(job, stage="Getting the speech model (one time, about 480 MB)")
        fetch_model.ensure()
        _set(job, stage="Getting the audio")
    fetch = _fetcher(job["id"])
    video = None
    cached = None
    if resuming and src["type"] == "url" and job.get("duration"):
        path = d / "source.mp4"
        if path.is_file():
            try:
                info = media.probe(path)
                if abs(info["duration"] - job["duration"]) <= 2 and info["width"]:
                    cached = path
            except (RuntimeError, OSError, ValueError):
                pass
    if cached:
        pieces, audio_file = False, cached
        _set(job, source_path=str(cached), width=info["width"], height=info["height"], fps=info.get("fps", 0))
    elif src["type"] == "url":
        meta = media.info(src["url"])
        if meta["kind"] != "video":
            raise RuntimeError("That link is a channel or playlist, not a single video. Paste the link of one video.")
        if ((o["range_end"] or meta["duration"]) - (o["range_start"] or 0)) > config.MAX_VIDEO_HOURS * 3600:
            raise RuntimeError(f"That is longer than {config.MAX_VIDEO_HOURS:g} hours. Choose a shorter part of it under Options.")
        if meta["is_live"]:
            raise RuntimeError("This link is a live stream, so it would never finish downloading. Open the creator, "
                               "put this link under Setup, and press Start recording instead.")
        _set(job, title=meta["title"], uploader=meta["uploader"], duration=meta["duration"])
        if not job.get("thumb") and media.save_thumb(d, url=src["url"]):
            _set(job, thumb=True)
        usage.set_context(job["creator"], meta["title"])
        span = (o["range_end"] or meta["duration"]) - (o["range_start"] or 0)
        pieces = span > LONG_VIDEO or meta["duration"] <= 0
        if not pieces:  # shorter video: fetch all of it in the background while the audio is worked on
            video = fetch.submit(media.download, src["url"], d, int(o["quality"]))
        audio_file = media.download_audio(src["url"], d, lambda p: _set(job, progress=0.03 + 0.1 * p))
    else:
        pieces, audio_file = False, Path(src["path"])
        info = media.probe(audio_file)
        if info["duration"] > config.MAX_VIDEO_HOURS * 3600:
            raise RuntimeError(f"That video is longer than {config.MAX_VIDEO_HOURS:g} hours, which is the limit.")
        _set(job, source_path=str(audio_file), width=info["width"], height=info["height"], duration=info["duration"],
             fps=info.get("fps", 0))
        if not job.get("thumb") and media.save_thumb(d, video=audio_file):
            _set(job, thumb=True)
    wav = d / "audio.wav"
    media.extract_audio(audio_file, wav)
    audio = media.load_audio(wav)
    wav.unlink(missing_ok=True)
    if src["type"] == "url" and not cached:
        audio_file.unlink(missing_ok=True)
    if not job["duration"]:
        job["duration"] = len(audio) / 16000
    lo = int((o["range_start"] or 0) * 16000)
    hi = min(len(audio), int(o["range_end"] * 16000)) if o["range_end"] else len(audio)
    span = (hi - lo) / 16000
    db = media.loudness_per_second(audio[lo:hi])

    vlock, vstate = threading.Lock(), {}

    def whole_video():
        """Wait for the background download once; retry it, or give up and use pieces."""
        if cached:
            return cached
        with vlock:
            if "path" not in vstate:
                path = None
                try:
                    path = video.result()
                except Exception as e:  # noqa: BLE001 - sites sometimes refuse a download
                    notes.append(f"Video download refused once ({str(e)[-80:]}), retrying")
                    try:
                        path = media.download(src["url"], d, int(o["quality"]))
                    except Exception as e2:  # noqa: BLE001
                        notes.append(f"Whole-video download failed ({str(e2)[-80:]}), fetching clip parts instead")
                if path:
                    info = media.probe(path)
                    job.update(source_path=str(path), width=info["width"], height=info["height"], fps=info.get("fps", 0))
                vstate["path"] = path
            return vstate["path"]

    exact = {}      # clip id -> (from, to, words): our own model's words for just that clip

    began = {}      # clip id -> when work on it started

    def make(clip, words_now):
        began[clip["id"]] = time.time()
        if src["type"] == "url" and (pieces or not whole_video()):
            _fetch_piece(job, clip, audio)
        if clip["status"] != "error" and clip.get("captions", True) and yt and yt[1].lower().startswith("en"):
            # The clip was found with YouTube's transcript. What is shown on screen comes from our own model,
            # run on just this clip: full punctuation, nothing blanked out, timings to the word.
            a0, b0 = max(lo, int((clip["start"] - 1.5) * 16000)), min(hi, int((clip["end"] + 1.5) * 16000))
            try:
                tw = [dict(w, s=round(w["s"] + a0 / 16000, 2), e=round(w["e"] + a0 / 16000, 2)) for w in transcribe.transcribe(audio[a0:b0])]
            except Exception:  # noqa: BLE001 - the clip is still made, with YouTube's words
                tw = []
            if len(tw) >= 3:
                exact[clip["id"]] = (a0 / 16000, b0 / 16000, tw)
                words_now = tw
        if clip["status"] != "error":
            render_one(job, clip, words_now)

    cpus = os.cpu_count() or 4
    render_workers = max(1, config.RENDER_WORKERS)
    futures = []
    todo = []       # clips of this video not handed to the render queue yet: one video must not fill every slot
    step = BLOCK * 16000 if span > PROGRESSIVE_FROM else hi - lo
    blocks = [(x, min(hi, x + step)) for x in range(lo, hi, step)] or [(lo, hi)]
    words, tokens, model = [], 0, None
    done_blocks = 0
    if resuming:
        try:
            words = json.loads((d / "words.json").read_text(encoding="utf-8"))
        except ValueError:
            words = []
        done_blocks = min(int(job.get("done_blocks", 0)), len(blocks)) if words else 0
    yt = None
    if resuming and done_blocks == len(blocks):
        if job.get("transcript_from") == "youtube":
            yt = ([], job.get("lang") or "")
    elif src["type"] == "url" and config.YT_TRANSCRIPT and media.is_youtube(src["url"]):
        try:
            yt = media.youtube_words(src["url"])
        except Exception:  # noqa: BLE001 - no transcript to borrow: ours is written as usual
            yt = None
        if yt and not _covers(yt[0], lo / 16000, hi / 16000):
            yt = None
        if yt and not config.YT_FOREIGN and brain.needs_translation(yt[1]):
            # A track in a language we would have to translate is a bad bargain: its words are line-timed, so every
            # caption lands late, and when YouTube picked a dub rather than the original it says words nobody spoke.
            # Our own model writes the transcript instead, which is right for the language the video is in.
            trace.event("stage", note="borrowed transcript ignored", lang=yt[1], reason="not the spoken language")
            yt = None
        job["transcript_from"] = "youtube" if yt else "own"
        job["lang"] = yt[1] if yt else ""          # the language spoken, when YouTube says (decides the captions)
        trace.event("stage", note="transcript decided", source=job["transcript_from"], lang=job["lang"] or "unknown")
    def put_next(n=RENDER_WINDOW, stop=False):
        """Hands the next n of this video's clips to the render queue, returning (submitted, still_waiting)."""
        def submit(item):
            c, snap = item
            return (_submit_render(lambda c=c, sn=snap: make(c, sn), user=job["user"]), c)
        if stop:
            return window(todo, 0, submit, drain=True), False
        return window(todo, n, submit)
    if resuming:
        tokens, model = int((job.get("ai") or {}).get("tokens", 0)), (job.get("ai") or {}).get("model")
        if done_blocks < len(blocks):     # words past the last finished part are transcribed again
            cut = blocks[done_blocks][0] / 16000
            words = [w for w in words if w["s"] < cut]
        for c in job["clips"]:            # clips found before the restart that were not finished yet
            if c.get("status") not in ("done", "error"):
                c["status"] = "queued"
                todo.append((c, list(words)))
        futures.extend(put_next(RENDER_WINDOW)[0])
        save(job)
    # The transcript of the next part is written while the AI is still reading this one (the AI is a wait on the
    # network, the transcript is work on this machine), so neither waits for the other.
    ahead = _ahead_executor()
    heard, now_on = {}, [done_blocks]

    def hear(i):
        if i < len(blocks) and i >= done_blocks and i not in heard:
            a_, b_ = blocks[i]
            last = [0.0]

            def tp(p, i=i, a_=a_, b_=b_):
                if now_on[0] == i and p - last[0] > 0.05:      # only the part being shown moves the bar
                    last[0] = p
                    _set(job, progress=max(job["progress"], 0.14 + 0.78 * ((a_ - lo) + p * (b_ - a_)) / max(1, hi - lo)))
            heard[i] = ahead.submit(ctx.bind(_timed_transcribe), audio[a_:b_], tp, i)

    # The ad breaks and static screens of the whole video, found once. It reads the video end to end,
    # so it is done here rather than for each clip, and only when asked for.
    if config.SKIP_STATIC and video is not None and job.get("selection_version"):
        whole_video()
    statics = quality.static_ranges(job.get("source_path") or "") if config.SKIP_STATIC else []
    def queue_clips(found, shift):
        nonlocal face
        queued = []
        for index, item in enumerate(found, len(job["clips"]) + 1):
            c = dict(item)
            c.update(id=f"clip{index:02d}", start=round(c["start"] + shift, 2),
                     end=round(c["end"] + shift, 2), style=o["style"], layout=o["layout"],
                     captions=o.get("captions", True), status="queued", version=0)
            for k in ("facecam_mode", "facecam_corner", "facecam_side", "facecam_ratio"):
                c[k] = o.get(k, DEFAULTS[k])
            # Only the gameplay layout uses a webcam, so it is only looked for then, and only once: a
            # stream with no webcam is not looked for again on every clip of it.
            if o["layout"] == "gameplay" and face is False:
                face = _facecam(job)
            if face:
                c["facecam"] = face
            queued.append(c)
        job["clips"].extend(queued)
        save(job)
        snapshot = list(words)
        todo.extend((c, snapshot) for c in queued)
        futures.extend(put_next(RENDER_WINDOW)[0])

    modern = bool(job.get("selection_version"))

    for bi, (a, b) in enumerate(blocks):
        if bi < done_blocks:
            continue                      # transcribed and checked by the AI before the restart
        shift = a / 16000
        where = f" (minute {round((a - lo) / 16000 / 60)} of {round(span / 60)})" if len(blocks) > 1 else ""
        if yt:
            _set(job, stage="Reading the transcript" + where)
            bw = [dict(w, s=round(w["s"] - shift, 2), e=round(w["e"] - shift, 2)) for w in yt[0] if a / 16000 <= w["s"] < b / 16000]
        else:
            _set(job, stage="Writing the transcript" + where)
            now_on[0] = bi
            hear(bi)
            hear(bi + 1)
            bw = heard.pop(bi).result()
        _set(job, progress=max(job["progress"], 0.14 + 0.78 * (b - lo) / max(1, hi - lo)))
        words += [dict(w, s=round(w["s"] + shift, 2), e=round(w["e"] + shift, 2)) for w in bw]
        tmp_words = d / "words.tmp"
        tmp_words.write_text(json.dumps(words), encoding="utf-8")
        tmp_words.replace(d / "words.json")
        if modern:
            job["done_blocks"] = bi + 1
            save(job)
            continue
        _set(job, stage="Finding the best moments" + where, word_count=len(words))
        left = int(o["max_clips"]) - len(job["clips"])
        if left <= 0 or len(bw) < 8:
            job["done_blocks"] = bi + 1
            save(job)
            continue
        quota = max(1, math.ceil(left / (len(blocks) - bi)))
        s0 = int((a - lo) / 16000)
        found, ai = brain.find_clips(bw, db[s0: s0 + int((b - a) / 16000) + 1], (b - a) / 16000, job["title"],
                                     job["uploader"], quota, int(o["min_len"]), int(o["max_len"]), notes.append, game=game)
        tokens += ai.get("tokens", 0)
        model = ai.get("model") or model
        if ai.get("note"):
            notes.append(ai["note"])
        if found and statics:
            # A commercial or a "be right back" slate is not a clip. Any clip that sits mostly inside one
            # is dropped.
            keep = []
            for c in found:
                a_s, b_s = c["start"] + shift, c["end"] + shift
                inside = quality.static_overlap(a_s, b_s, statics)
                if inside > 0.5 * max(1.0, b_s - a_s):
                    notes.append(f"A clip from {round(a_s)}s was left out: it sat in an ad break or a static screen.")
                else:
                    keep.append(c)
            found = keep
        queue_clips(found, shift)
        job["ai"] = {"model": model, "tokens": tokens, "note": "", "log": notes[-5:]}
        job["done_blocks"] = bi + 1       # a restart from here on carries on with the next part
        save(job)
    # A video from a file, or a site that does not say what language it is in, leaves the language unknown, and an
    # unknown language is treated as English: its captions are never translated. The words themselves say which
    # script they are in, and a script that has to be translated is exactly what this question is about. It is read
    # here, on the first words written, because every clip queued below is captioned with this answer.
    if not (job.get("lang") or "").strip() and words and job.get("transcript_from") != "youtube":
        guessed = roman.script_language(words)
        if guessed and brain.needs_translation(guessed):
            job["lang"] = guessed
            trace.event("stage", note="language read from the transcript", lang=guessed)
            save(job)
    if modern and not job["clips"]:
        if not words:
            notes.append("No speech found.")
        else:
            def progress(stage, fraction):
                _set(job, stage=stage, word_count=len(words), progress=max(job["progress"], 0.92 + 0.06 * fraction))

            try:
                save_inputs(d, words, db, statics, lo / 16000, hi / 16000)
                sbegan = time.time()
                plan = select_for_job(words, db, lo / 16000, hi / 16000, o, job["title"], game, d, progress, statics)
                trace.event("stage", stage="selection", ms=int((time.time() - sbegan) * 1000),
                            clips=len(plan["plan"]), tokens=plan.get("tokens"),
                            calls=len(plan.get("calls") or []), note=(plan.get("note") or "")[:120])
            except Exception:
                fetch.shutdown(wait=True)
                raise
            tokens, model = plan["tokens"], plan["model"]
            job["selection_note"] = plan.get("note", "")
            for call in plan.get("calls", [])[-6:]:     # where the time went, on the job's own card
                notes.append(f"{call['purpose']}: {call['sec']}s, {call['tokens']} tokens"
                             + (f" ({call['model']})" if call.get("model") else ""))
            job["ai"] = {"tokens": tokens, "model": model, "note": job["selection_note"]}
            selected = plan["plan"]
            if config.SKIP_STATIC and selected and not statics and job.get("source_path"):
                selected, dropped_slates = quality.filter_static_clips(selected, job["source_path"])
                if dropped_slates:
                    notes.append(f"Skipped {len(dropped_slates)} static/ad-break clip(s).")
            progress(f"Rendering {len(selected)} clips", 1)
            queue_clips(selected, 0)
    if futures:
        _set(job, stage="Finishing the clips", progress=max(job["progress"], 0.92))
    _wait_for_clips(job, futures, began, render_workers, refill=put_next)
    if exact:           # keep our own words for the clips in the saved transcript, so editing a clip later uses them
        for a_s, b_s, tw in exact.values():
            words = [w for w in words if not a_s <= w["s"] < b_s] + tw
        words.sort(key=lambda w: w["s"])
        (d / "words.json").write_text(json.dumps(words), encoding="utf-8")
    fetch.shutdown(wait=False)
    del audio
    clips = job["clips"]
    note = job.get("selection_note", "")
    if clips and not model and not note:
        note = "The AI was unavailable, so clips were picked by loudness only."
    job["ai"] = {"model": model, "tokens": tokens, "log": notes[-5:], "note": note}
    stage = "Done" if clips else "Done, but nothing clip-worthy was found"
    if modern and not words:
        stage = "Done, no speech found"
    _set(job, status="done", stage=stage, progress=1.0, took=round(time.time() - t0))
    trace.event("stage", stage="done", job=job["id"][-10:], took=round(time.time() - t0), clips=len(clips),
                threads=threading.active_count())
    try:
        from . import notices
        name = job.get("title") or job["source"].get("name") or "your video"
        notices.add(job.get("user"), "clips", f"{len(clips)} clip{'s' if len(clips) != 1 else ''} ready" if clips else "Nothing clip-worthy found",
                    name, f"/app/creators/{job['creator']}" if job.get("creator") else "/app/videos")
    except Exception:  # noqa: BLE001
        pass
    creators.log(job["creator"], f"Video finished with {len(clips)} clips in {round(time.time() - t0)}s: {job['title']}")


def _worker(quick_only=False):
    while True:
        kind, a, cid = _q.get(quick_only)
        if kind == "fn":
            try:
                a()
            except Exception:  # noqa: BLE001
                traceback.print_exc()
            continue
        job = _jobs.get(a)
        if not job:
            if kind == "job":
                _q.done()
            continue
        token = ctx._uid.set(job["user"])  # everything this job does runs as its owner
        try:
            if kind == "job":
                _run_job(job)
            else:
                clip = next(c for c in job["clips"] if c["id"] == cid)
                words = []
                if clip.get("captions", True) and not clip.get("source_words"):
                    words = json.loads((Path(job["dir"]) / "words.json").read_text(encoding="utf-8"))
                _submit_render(lambda: render_one(job, clip, words), user=None).result()
        except Exception as e:  # noqa: BLE001
            (Path(job["dir"]) / "error.log").write_text(traceback.format_exc(), encoding="utf-8")
            trace.event("fail", operation="job", job=job["id"][-10:], error=safe.friendly(e)[:200])
            if kind == "job":
                for c in job["clips"]:
                    if c.get("status") in ("queued", "rendering"):
                        c.update(status="error", error="The video stopped before this clip was made.")
                _set(job, status="error", error=safe.friendly(e), stage="Stopped")
                creators.log(job["creator"], f"Video failed: {safe.friendly(e)[:200]}")
        finally:
            ctx._uid.reset(token)
            _stop_fetcher(job["id"])      # a failed job must not leave its download thread behind
            if kind == "job":
                _q.done()


def _pick_up_after_restart():
    """Videos and single clips that were being made when the server stopped: queued again, oldest first."""
    waiting = sorted((j for j in all_jobs() if j.get("status") == "queued" and j.get("resume")), key=lambda j: j["created"])
    for j in waiting:
        _q.put(("job", j["id"], None), user=j["user"])
    for j in all_jobs():
        for cid in j.pop("remake", []):
            _q.put(("clip", j["id"], cid))
        if j.get("status") == "done":
            save(j)


def start():
    trace.event("stage", stage="server start", workers=config.JOB_WORKERS, renders=config.RENDER_WORKERS,
                ffmpeg_threads=config.FFMPEG_THREADS, asr_threads=transcribe.THREADS, asr_copies=transcribe.COPIES)
    load.start()
    load_all()
    _pick_up_after_restart()
    _ensure_render_workers()
    for _ in range(max(1, config.JOB_WORKERS)):
        threading.Thread(target=_worker, daemon=True).start()
    threading.Thread(target=_worker, args=(True,), daemon=True).start()   # re-making a single clip never waits behind whole videos
    threading.Thread(target=_live_worker, daemon=True).start()
