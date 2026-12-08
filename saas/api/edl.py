"""The edit document (Goals.md G2.3.2).

Times are **integer microseconds** on a half-open `[start, end)` interval. Two reasons, both practical:

- floating seconds accumulate rounding across a chain of edits, and a boundary frame counted twice is a visible glitch;
- half-open intervals make adjacency unambiguous — the end of one segment is exactly the start of the next, with no
  shared frame to double-count.

v1 refuses overlap rather than guessing intent. Two segments drawing from the same source interval cannot be ordered
deterministically, and a silent choice there would show up as a wrong clip much later.

This module validates and hashes. It stores nothing and renders nothing: the source of truth is an immutable row
(see `saas/data/edits.py`) and rendering belongs to G3.
"""
from __future__ import annotations

import hashlib
import json

SCHEMA_VERSION = 1

# A correction is a short replacement for a misheard word, not a rewrite of the transcript.
MAX_CORRECTION = 200
# One overlay in v1, per the contract's "video segment list, captions and one overlay".
ALLOWED_TOP_KEYS = {"schema_version", "segments", "captions", "geometry", "audio", "overlay", "source"}


class EdlError(ValueError):
    """The document cannot be stored as given. Always a client error, never a server fault."""


def _int(value, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise EdlError(f"{field} must be a whole number of microseconds.")
    return value


def _normalise_segments(raw) -> list[dict]:
    if not isinstance(raw, list) or not raw:
        raise EdlError("An edit needs at least one segment.")
    segments = []
    cursor = 0
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise EdlError("Each segment must be an object.")
        start = _int(item.get("source_start_us"), f"segment {index} start")
        end = _int(item.get("source_end_us"), f"segment {index} end")
        output = _int(item.get("output_start_us"), f"segment {index} output start")
        if start < 0 or end < 0:
            raise EdlError("Segment times cannot be negative.")
        if end <= start:
            raise EdlError("A segment must end after it starts.")
        # Output positions must butt up: a gap would be an unexplained hole in the finished clip.
        if output != cursor:
            raise EdlError("Segments must be contiguous in the output timeline.")
        segments.append({"source_start_us": start, "source_end_us": end, "output_start_us": output})
        cursor = output + (end - start)

    # Overlap is checked after ordering, so the message can name the pair.
    ordered = sorted(segments, key=lambda s: s["source_start_us"])
    for previous, current in zip(ordered, ordered[1:]):
        if current["source_start_us"] < previous["source_end_us"]:
            raise EdlError("Segments cannot overlap in the source timeline.")
    return segments


def _normalise_captions(raw) -> dict:
    if raw is None:
        return {"hidden": [], "text": {}}
    if not isinstance(raw, dict):
        raise EdlError("Captions must be an object.")
    hidden = raw.get("hidden") or []
    text = raw.get("text") or {}
    if not isinstance(hidden, list) or not all(isinstance(w, str) for w in hidden):
        raise EdlError("Hidden words must be a list of word ids.")
    if not isinstance(text, dict):
        raise EdlError("Corrections must map a word id to text.")
    for word_id, value in text.items():
        if not isinstance(word_id, str) or not isinstance(value, str):
            raise EdlError("A correction maps a word id to a string.")
        if "\x00" in value:
            raise EdlError("Text cannot contain a null character.")
        if len(value) > MAX_CORRECTION:
            raise EdlError("That correction is too long.")
    return {"hidden": list(hidden), "text": dict(text)}


def _normalise_geometry(raw) -> dict:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise EdlError("Geometry must be an object.")
    out = {}
    crop = raw.get("crop")
    if crop is not None:
        if not isinstance(crop, dict):
            raise EdlError("Crop must be an object.")
        for key in ("x", "y", "w", "h"):
            if key in crop:
                value = crop[key]
                if isinstance(value, bool) or not isinstance(value, (int, float)):
                    raise EdlError("Crop values must be numbers.")
                if not -1 <= value <= 1:
                    raise EdlError("Crop values are fractions between 0 and 1.")
                out.setdefault("crop", {})[key] = float(value)
    if "aspect" in raw:
        out["aspect"] = str(raw["aspect"])
    if "caption_style" in raw:
        out["caption_style"] = str(raw["caption_style"])
    return out


class EdlDocument:
    """Validation and normalisation. Deliberately stateless so it cannot drift from what is stored."""

    @staticmethod
    def validate(raw) -> dict:
        if not isinstance(raw, dict):
            raise EdlError("The edit must be an object.")
        # Refusing unknown keys rather than dropping them: a silently discarded field is an edit that vanishes with no
        # error, which is worse than a 422 naming it.
        unknown = set(raw) - ALLOWED_TOP_KEYS
        if unknown:
            raise EdlError(f"Unknown field: {sorted(unknown)[0]}.")
        version = raw.get("schema_version", SCHEMA_VERSION)
        if version != SCHEMA_VERSION:
            raise EdlError("That edit was made by a different version of the editor.")
        return {
            "schema_version": SCHEMA_VERSION,
            "segments": _normalise_segments(raw.get("segments")),
            "captions": _normalise_captions(raw.get("captions")),
            "geometry": _normalise_geometry(raw.get("geometry")),
            "audio": dict(raw.get("audio") or {}) if isinstance(raw.get("audio") or {}, dict) else {},
            "overlay": raw.get("overlay"),
            "source": dict(raw.get("source") or {}) if isinstance(raw.get("source") or {}, dict) else {},
        }


def hash_document(document: dict) -> str:
    """A stable hash of the normalised document.

    Key order must not matter, or two identical edits would produce different hashes and a retried save would look like a
    different one. `sort_keys` is what makes the comparison meaningful.
    """
    canonical = json.dumps(document, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def from_clip(start: float, end: float) -> dict:
    """Revision 0: a document derived from the rendered clip, for edits made before anything is saved.

    Never stored. Deriving it means a clip is editable the moment it exists, and the first save is a normal revision
    rather than a special case.
    """
    document = {
        "schema_version": SCHEMA_VERSION,
        "segments": [{"source_start_us": round(start * 1_000_000),
                      "source_end_us": round(end * 1_000_000),
                      "output_start_us": 0}],
        "captions": {"hidden": [], "text": {}},
        "geometry": {},
        "audio": {},
        "overlay": None,
        "source": {},
    }
    return EdlDocument.validate(document)
