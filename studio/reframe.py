"""Subject-aware dynamic 9:16 reframing driven natively inside ffmpeg via sendcmd.

Samples the clip range once at low resolution (320px wide, 2 fps), detects scene cuts and
speaker/subject centers (using OpenCV Haar face detection when available, with a pure-numpy
motion-weighted fallback), smooths camera movement per scene with deadband hysteresis, and
emits deduped ffmpeg sendcmd keyframes for single-pass native cropping.
"""
from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np

try:
    import cv2  # optional: bundled haar cascade gives fast CPU face tracking without PyTorch/MediaPipe
except ImportError:  # pragma: no cover - zero-dependency fallback still runs
    cv2 = None

from .media import NO_WINDOW

SAMPLE_W = 320
SAMPLE_FPS = 2.0
SCENE_CUT_DELTA = 24.0
DEADBAND_FRAC = 0.045
SMOOTH_ALPHA = 0.35

_CASCADE = None


def _face_detector():
    global _CASCADE
    if cv2 is None:
        return None
    if _CASCADE is None:
        xml = Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml"
        if xml.is_file():
            det = cv2.CascadeClassifier(str(xml))
            _CASCADE = det if not det.empty() else False
        else:
            _CASCADE = False
    return _CASCADE or None


def _sample_frames(src: Path, start: float, end: float, src_w: int, src_h: int) -> tuple[np.ndarray, int, int]:
    """Decode [start, end] once at SAMPLE_FPS and SAMPLE_W wide in BGR24."""
    dur = max(0.5, end - start)
    sw = min(SAMPLE_W, src_w)
    sw -= sw % 2
    sh = max(2, int(round(sw * src_h / max(1, src_w))))
    sh -= sh % 2
    cmd = [
        "ffmpeg", "-v", "error", "-ss", f"{max(0.0, start):.2f}", "-t", f"{dur:.2f}",
        "-i", str(src), "-vf", f"fps={SAMPLE_FPS},scale={sw}:{sh}",
        "-pix_fmt", "bgr24", "-f", "rawvideo", "-",
    ]
    try:
        raw = subprocess.run(cmd, capture_output=True, timeout=120, creationflags=NO_WINDOW).stdout or b""
    except Exception:  # noqa: BLE001
        return np.zeros((0, sh, sw, 3), dtype=np.uint8), sw, sh
    frame_bytes = sw * sh * 3
    n = len(raw) // frame_bytes
    if n < 2:
        return np.zeros((0, sh, sw, 3), dtype=np.uint8), sw, sh
    return np.frombuffer(raw[:n * frame_bytes], dtype=np.uint8).reshape(n, sh, sw, 3), sw, sh


def _detect_subject_centers(frames: np.ndarray, sw: int, sh: int) -> tuple[list[float | None], int]:
    """Return normalized horizontal centers [0..1] per frame and total face detections."""
    det = _face_detector()
    centers: list[float | None] = []
    face_hits = 0
    for idx, frame in enumerate(frames):
        cx = None
        if det is not None:
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            faces = det.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=4, minSize=(20, 20))
            if len(faces):
                # Prefer the largest face; mild preference for central/upper-frame faces.
                best = max(faces, key=lambda b: int(b[2]) * int(b[3]) * (1.15 - 0.3 * abs((b[0] + b[2] / 2) / sw - 0.5)))
                cx = float(best[0] + best[2] / 2) / sw
                face_hits += 1
        if cx is None and idx > 0:
            # Numpy fallback: track horizontal activity in the upper 75% of the frame (speakers/action).
            hi = max(2, int(sh * 0.75))
            diff = np.abs(frame[:hi].astype(np.int16) - frames[idx - 1][:hi].astype(np.int16)).mean(axis=(0, 2))
            if float(diff.max()) > 6.0 and float(diff.sum()) > 0:
                xs = np.linspace(0.0, 1.0, sw, dtype=np.float32)
                weights = np.maximum(0.0, diff - float(np.median(diff)))
                total = float(weights.sum())
                if total > 0:
                    cx = float((xs * weights).sum() / total)
        centers.append(cx)
    return centers, face_hits


def build_trajectory(centers: list[float | None], cut_flags: list[bool], src_w: int, src_h: int,
                     out_w: int, out_h: int) -> tuple[int, int, int, list[str]]:
    """Turn per-sample normalized centers into (crop_w, crop_h, x0, sendcmd_lines)."""
    crop_h = src_h - (src_h % 2)
    crop_w = int(round(crop_h * out_w / max(1, out_h)))
    crop_w = min(src_w, crop_w + (crop_w % 2))
    max_x = max(0, src_w - crop_w)
    if max_x == 0:
        return crop_w, crop_h, 0, []

    def to_x(cx: float) -> int:
        return max(0, min(max_x, int(round(cx * src_w - crop_w / 2.0))))

    deadband = max(4, int(round(crop_w * DEADBAND_FRAC)))
    default_x = max_x // 2
    cur_x: float | None = None
    xs: list[int] = []

    for i, cx in enumerate(centers):
        is_cut = cut_flags[i] if i < len(cut_flags) else False
        target = to_x(cx) if cx is not None else (default_x if is_cut or cur_x is None else int(round(cur_x)))
        if cur_x is None or is_cut:
            cur_x = float(target)
        elif abs(target - cur_x) > deadband:
            cur_x = cur_x + SMOOTH_ALPHA * (target - cur_x)
        xs.append(max(0, min(max_x, int(round(cur_x)))))

    if not xs:
        return crop_w, crop_h, default_x, []

    lines: list[str] = []
    prev = xs[0]
    for i, x in enumerate(xs[1:], 1):
        if x != prev:
            lines.append(f"{i / SAMPLE_FPS:.3f} crop@c x {x};")
            prev = x
    return crop_w, crop_h, xs[0], lines


def analyze_clip(src: Path, start: float, end: float, src_w: int, src_h: int,
                 out_w: int, out_h: int) -> dict | None:
    """Analyze a clip segment and return crop geometry + sendcmd lines, or fallback hint."""
    if src_h >= src_w or src_w <= 0 or src_h <= 0:
        return None
    frames, sw, sh = _sample_frames(src, start, end, src_w, src_h)
    if len(frames) < 2:
        return None

    deltas = np.abs(frames[1:].astype(np.int16) - frames[:-1].astype(np.int16)).mean(axis=(1, 2, 3))
    cut_flags = [True] + [bool(d >= SCENE_CUT_DELTA) for d in deltas]
    centers, face_hits = _detect_subject_centers(frames, sw, sh)

    # Low-motion screen share / presentation with no detected faces: blur preserves wide content better than cropping.
    if face_hits == 0 and float(np.median(deltas)) < 2.0:
        return {"fallback": "blur"}

    crop_w, crop_h, x0, lines = build_trajectory(centers, cut_flags, src_w, src_h, out_w, out_h)
    return {"crop_w": crop_w, "crop_h": crop_h, "x0": x0, "lines": lines}
