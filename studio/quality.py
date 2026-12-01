"""Ad breaks and static screens.

Twitch and YouTube stitch commercials into a stream, and a "be right back" slate
can sit where the good moment is. A clip taken from there is worthless, so those
seconds are found and left out.

Metric: mean absolute luma difference between consecutive frames
(tblend=difference + signalstats). Measured on real captures:

    ad slate         ~0.19
    gameplay clip    ~1.6 - 2.5

A flat 0-255 luma difference separates them with a wide margin, so no OCR, no
reference image and no model is needed. The frames are read once for the whole
video, and clips are then checked against that map.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

from . import config
from .media import NO_WINDOW

_FFMPEG = "ffmpeg"

_PTS = re.compile(r"pts_time:([0-9.]+)")
_YAVG = re.compile(r"lavfi\.signalstats\.YAVG=([0-9.]+)")


def motion_map(path: str | Path, bucket: float = 2.0) -> list[tuple[float, float]]:
    """(time, motion) for every bucket of the video, or nothing if it cannot be read.

    Motion is the mean luma difference between consecutive frames: near zero for a
    frozen screen, high for anything actually moving."""
    try:
        proc = subprocess.run(
            [_FFMPEG, "-hide_banner", "-loglevel", "error",
             "-i", str(path),
             "-vf", "tblend=all_mode=difference,signalstats,metadata=print:file=-",
             "-an", "-f", "null", "-"],
            capture_output=True, text=True, timeout=900,
        )
    except Exception:  # noqa: BLE001 - a missing ffmpeg must not stop a job
        return []
    times: list[float] = []
    vals: list[float] = []
    at = 0.0
    for line in (proc.stdout or "").splitlines():
        m = _PTS.search(line)
        if m:
            at = float(m.group(1))
            continue
        m = _YAVG.search(line)
        if m:
            times.append(at)
            vals.append(float(m.group(1)))
    if len(vals) > 1:
        times, vals = times[1:], vals[1:]      # the first blended frame is against black
    if not vals:
        return []
    buckets: dict[int, list[float]] = {}
    for t, v in zip(times, vals):
        buckets.setdefault(int(t / bucket), []).append(v)
    return [(i * bucket, sum(v) / len(v)) for i, v in sorted(buckets.items())]


def static_ranges(path: str | Path, bucket: float = 2.0, threshold: float | None = None,
                  min_seconds: float | None = None) -> list[tuple[float, float]]:
    """The stretches that look like an ad break, a slate or a frozen screen."""
    threshold = config.STATIC_THRESHOLD if threshold is None else threshold
    min_seconds = config.STATIC_MIN_SECONDS if min_seconds is None else min_seconds
    pairs = motion_map(path, bucket)
    if not pairs:
        return []
    runs: list[tuple[float, float]] = []
    start = None
    for t, v in pairs:
        if v < threshold:
            if start is None:
                start = t
        elif start is not None:
            runs.append((start, t))
            start = None
    if start is not None:
        runs.append((start, pairs[-1][0] + bucket))
    return [(a, b) for a, b in runs if b - a >= min_seconds]


def static_overlap(start: float, end: float, ranges: list[tuple[float, float]]) -> float:
    """How much of a clip (in seconds) sits inside a static stretch."""
    total = 0.0
    for a, b in ranges:
        lo, hi = max(a, start), min(b, end)
        if hi > lo:
            total += hi - lo
    return total


_CAP_WIDTH, _CAP_HEIGHT = 320, 256
_CAP_SAMPLES = (0.1, 0.3, 0.5, 0.7, 0.9)


def _caption_rows(frame):
    """Find one centered line of bright marks with dark outlines in the lower frame."""
    shaded = np.asarray(Image.fromarray(frame).filter(ImageFilter.MinFilter(5)))
    ink = (frame > 195) & (shaded < 80)
    ink[:int(_CAP_HEIGHT * 0.54)] = False
    ink[int(_CAP_HEIGHT * 0.92):] = False
    active = np.flatnonzero(ink.sum(axis=1) >= 9)
    best = None
    for rows in np.split(active, np.flatnonzero(np.diff(active) > 2) + 1):
        if not len(rows):
            continue
        top, bottom = int(rows[0]), int(rows[-1] + 1)
        if not 6 <= bottom - top <= 30:
            continue
        mask = ink[top:bottom]
        columns = np.flatnonzero(mask.sum(axis=0) >= 2)
        if not len(columns):
            continue
        left, right = columns[0], columns[-1]
        if not (32 <= right - left <= 246 and abs(left + right - _CAP_WIDTH) <= 52
                and np.count_nonzero(np.diff(columns) > 1) >= 2):
            continue
        if best is None or mask.sum() > best[2].sum():
            best = (top, bottom, mask)
    return best


def source_caption_band(path: Path, start: float, end: float) -> tuple[float, float] | None:
    """Return a recurring line's top and bottom as fractions of the source frame."""
    if end - start < 1 or not path.is_file():
        return None
    candidates = []
    for fraction in _CAP_SAMPLES:
        at = start + (end - start) * fraction
        try:
            proc = subprocess.run(
                [_FFMPEG, "-nostdin", "-v", "error", "-ss", f"{at:.3f}", "-threads", "1",
                 "-i", str(path.resolve()), "-map", "0:v:0", "-frames:v", "1", "-filter_threads", "1",
                 "-vf", f"scale={_CAP_WIDTH}:{_CAP_HEIGHT},format=gray", "-threads", "1",
                 "-f", "rawvideo", "pipe:1"],
                capture_output=True, timeout=3, creationflags=NO_WINDOW,
            )
        except (OSError, subprocess.TimeoutExpired):
            return None
        if proc.returncode or len(proc.stdout) != _CAP_WIDTH * _CAP_HEIGHT:
            return None
        frame = np.frombuffer(proc.stdout, dtype=np.uint8).reshape(_CAP_HEIGHT, _CAP_WIDTH)
        found = _caption_rows(frame)
        if found is not None:
            candidates.append(found)
    for top, bottom, _ in candidates:
        # A subtitle line holds its position while the glyphs change. Require three distinct
        # shapes in the same band so a persistent title or score panel does not move captions.
        nearby = [(a, b, ink) for a, b, ink in candidates if abs(a + b - top - bottom) <= 12]
        shapes = []
        for a, b, ink in nearby:
            mask = np.zeros((_CAP_HEIGHT, _CAP_WIDTH), dtype=bool)
            mask[a:b] = ink
            if all(np.count_nonzero(mask & other) < 0.75 * np.count_nonzero(mask | other) for other in shapes):
                shapes.append(mask)
        if len(shapes) >= 3:
            return min(a for a, _, _ in nearby) / _CAP_HEIGHT, max(b for _, b, _ in nearby) / _CAP_HEIGHT
    return None
