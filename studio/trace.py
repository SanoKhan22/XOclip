"""A plain record of what the machine is doing, so a slow video can be explained after the fact.

One line of JSON per event in `data/logs/trace.jsonl`: the time, the area (stage, ai, render, queue, transcribe,
fail), and whatever numbers belong to it. Events are also printed while a job runs, so `docker logs` shows the same
story live. Nothing here ever raises: a log that breaks must not break a video.
"""
from __future__ import annotations

import json
import os
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from . import config

_lock = threading.Lock()
MAX_BYTES = 8 * 1024 * 1024        # a full log is renamed once, never deleted
_quiet = os.environ.get("XOCLIP_TRACE", "").strip() == "0"


def path() -> Path:
    return Path(config.DATA_DIR) / "logs" / "trace.jsonl"


def event(area: str, **data) -> None:
    """One line. `area` is the part of the machine it came from."""
    if _quiet:
        return
    row = {"t": round(time.time(), 3), "area": area, **data}
    try:
        with _lock:
            p = path()
            p.parent.mkdir(parents=True, exist_ok=True)
            if p.exists() and p.stat().st_size > MAX_BYTES:
                p.replace(p.with_suffix(".1.jsonl"))
            with p.open("a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
        if area in ("stage", "fail") or data.get("slow"):
            bits = " ".join(f"{k}={v}" for k, v in data.items() if not k.startswith("_"))
            print(f"  [xoclip] {area}: {bits}"[:220], flush=True)
    except Exception:  # noqa: BLE001 - a log that fails must not stop a clip
        pass


@contextmanager
def timed(area: str, **data):
    """`with trace.timed("render", clip=cid): ...` logs how long it took, even when it raises."""
    began = time.time()
    box = {"ok": True}
    try:
        yield box
    except Exception as exc:  # noqa: BLE001
        event("fail", operation=area, error=str(exc)[:200], ms=int((time.time() - began) * 1000), **data)
        raise
    finally:
        if box.get("ok"):
            event(area, ms=int((time.time() - began) * 1000), **data)


def tail(lines: int = 200) -> list:
    """The last lines, for a page or a person looking at the log."""
    try:
        with path().open(encoding="utf-8") as f:
            return [json.loads(x) for x in f.readlines()[-lines:] if x.strip()]
    except Exception:  # noqa: BLE001
        return []
