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
import re

SCHEMA_VERSION = 1

# A correction is a short replacement for a misheard word, not a rewrite of the transcript.
MAX_CORRECTION = 200
# One overlay in v1, per the contract's "video segment list, captions and one overlay".
#
# `hook` was ADDED, not folded into `overlay`. They are different things on screen: the hook is dark text in a white
# rounded heading box that auto-fits over one or two lines and is repositioned per layout (it dodges the webcam in the
# gameplay layout), while the overlay is plain outlined text at a fixed fraction with a start and an end. Storing the hook
# as an overlay would have silently restyled every existing clip's heading on its next export.
ALLOWED_TOP_KEYS = {"schema_version", "segments", "captions", "geometry", "audio", "overlay", "source", "marks", "hook"}

# The heading box is measured to fit, so this is a layout bound as much as a storage one. It matches the column the
# hook used to live in (`clip_artifacts.hook`, varchar(60)).
MAX_HOOK = 60

# Where the captions and the heading sit on the frame, when a creator has moved them (DG4.1).
#
# Until this existed NEITHER layer had a stored position: `render.py::geometry` returned a per-layout constant and
# `_text_positions` adjusted it for the gameplay webcam, so "where the captions are" was computed rather than data, and
# dragging them in the editor had nowhere to write. Both are OPTIONAL and absent means "use the layout's own placement", so
# every document written before today exports exactly as it did.
CAPTION_KEYS = {"x", "y", "size"}
HOOK_KEYS = {"x", "y", "scale"}
# Caption size is a fraction of the frame HEIGHT and OVERRIDES the active style's size when present. The range is the
# style table's own span (its smallest and largest `size`), so the override cannot produce something a style could not.
CAPTION_MIN_SIZE = 0.02
CAPTION_MAX_SIZE = 0.30
# The hook is a MULTIPLIER on the auto-fitted size, not an absolute one. The heading auto-fits to `max_w` with a 40 px floor
# precisely so it can never overflow the frame; an absolute size would let a creator reintroduce the overflow that rule
# exists to prevent, so a scale preserves the guarantee whatever is stored.
HOOK_MIN_SCALE = 0.5
HOOK_MAX_SCALE = 2.5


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


# A text layer is one pinned piece of text on top of the clip (Goals.md G3.5.2). The `overlay` key existed from the start
# and was assigned through without validation, so a malformed overlay was stored and then silently ignored by the renderer.
OVERLAY_KEYS = {"kind", "text", "x", "y", "size", "colour", "from_us", "to_us"}
MAX_OVERLAY_TEXT = 280


def _normalise_overlay(raw, total_us: int):
    """One text layer, or None.

    Position and size are FRACTIONS of the frame, not pixels. The same document has to draw correctly at 1080x1920 in the
    browser, at 480x854 for a phone profile and at 2160x3840 for 4K; storing pixels would make the text tiny at one size and
    enormous at another, and every consumer would need to know the frame to interpret it.

    Times are output microseconds, half-open, the same convention as the segments.
    """
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise EdlError("The overlay must be an object.")
    unknown = set(raw) - OVERLAY_KEYS
    if unknown:
        raise EdlError(f"Unknown overlay field: {sorted(unknown)[0]}.")
    if raw.get("kind") != "text":
        # Named rather than inferred: a second kind later (an image, a shape) must not be guessed at from its fields.
        raise EdlError("The only overlay we can draw is text.")

    text = raw.get("text")
    if not isinstance(text, str) or not text.strip():
        raise EdlError("A text layer needs some text.")
    if len(text) > MAX_OVERLAY_TEXT:
        raise EdlError(f"Keep a text layer under {MAX_OVERLAY_TEXT} characters.")
    if "\x00" in text:
        raise EdlError("Text cannot contain a null character.")

    def fraction(key: str, default: float) -> float:
        value = raw.get(key, default)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise EdlError(f"The overlay's {key} must be a number.")
        if not 0 <= value <= 1:
            raise EdlError(f"The overlay's {key} is a fraction of the frame, between 0 and 1.")
        return float(value)

    size = fraction("size", 0.08)
    if not 0.02 <= size <= 0.4:
        raise EdlError("The overlay's text size is a fraction of the frame height, between 0.02 and 0.4.")

    colour = raw.get("colour", "#FFFFFF")
    if not isinstance(colour, str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", colour):
        raise EdlError("The overlay's colour must be a hex value like #FFFFFF.")

    start = _int(raw.get("from_us", 0), "overlay start")
    end = _int(raw.get("to_us", total_us), "overlay end")
    if start < 0 or end <= start:
        raise EdlError("The overlay must end after it starts.")
    if end > total_us:
        raise EdlError("The overlay runs past the end of the clip.")

    return {"kind": "text", "text": text, "x": fraction("x", 0.5), "y": fraction("y", 0.15),
            "size": size, "colour": colour.upper(), "from_us": start, "to_us": end}


def _normalise_hook(raw):
    """The clip's heading, or None.

    Shape is `{"text": "..."}` rather than a bare string so a later field (a colour, a position, a duration) can be added
    without a second top-level key. Anything else in the object is REFUSED rather than ignored: a silently-ignored field is
    exactly how the overlay came to be stored and then drawn as nothing.

    An empty or whitespace-only hook means "no hook" - the browser submits "" when the field is cleared, and storing that
    would draw an empty white box over the clip.
    """
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise EdlError("The hook must be an object with some text.")
    # `kind` is accepted and checked because the normaliser WRITES it: without this, validating an already-validated
    # document failed with "Unknown hook field: kind", which broke every round trip - including the backfill, which
    # validates a document it read back from the database.
    unknown = set(raw) - {"kind", "text"}
    if unknown:
        raise EdlError(f"Unknown hook field: {sorted(unknown)[0]}.")
    if raw.get("kind") not in (None, "text"):
        raise EdlError("The only hook we can draw is text.")
    text = raw.get("text")
    if text is None:
        return None
    if not isinstance(text, str):
        raise EdlError("The hook must be text.")
    if "\x00" in text:
        raise EdlError("The hook cannot contain a null character.")
    trimmed = text.strip()
    if not trimmed:
        return None
    if len(trimmed) > MAX_HOOK:
        raise EdlError(f"Keep the hook under {MAX_HOOK} characters.")
    # NOT escaping here: `studio/render.py` escapes when it writes the ASS file, and it must keep doing so because the same
    # escape is needed for captions and the overlay. The document stores what the creator typed.
    return {"kind": "text", "text": trimmed}


# Audio settings (Goals.md G3.5.3). Fades only, and only what the renderer can actually do: a gain envelope over the
# clip's own audio. A music bed is a second input and a ducking rule, which is a different piece of work and is not
# pretended here by storing a field nothing reads.
AUDIO_KEYS = {"fade_in_ms", "fade_out_ms", "gain_db"}
MAX_FADE_MS = 10_000


def _normalise_audio(raw, total_us: int) -> dict:
    """Fades and a gain trim, validated.

    The `audio` key was accepted from the first schema and assigned through with `dict(raw.get("audio") or {})` - stored,
    never checked. The overlay and the crop had the same shape of defect: a field a creator can set, that nothing validates
    and nothing draws. This closes it for audio before the renderer reads it.
    """
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise EdlError("Audio settings must be an object.")
    unknown = set(raw) - AUDIO_KEYS
    if unknown:
        raise EdlError(f"Unknown audio setting: {sorted(unknown)[0]}.")

    total_ms = total_us / 1000
    out = {}
    for key in ("fade_in_ms", "fade_out_ms"):
        if key not in raw:
            continue
        value = _int(raw[key], key)
        if value < 0:
            raise EdlError("A fade cannot be negative.")
        if value > MAX_FADE_MS:
            raise EdlError(f"A fade can be at most {MAX_FADE_MS // 1000} seconds.")
        # Two fades longer than the clip cannot both happen; the renderer would produce silence.
        out[key] = value
    if out.get("fade_in_ms", 0) + out.get("fade_out_ms", 0) > total_ms:
        raise EdlError("The fades are longer than the clip, so there would be no sound left in the middle.")

    if "gain_db" in raw:
        value = raw["gain_db"]
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise EdlError("The gain must be a number of decibels.")
        if not -30 <= value <= 12:
            raise EdlError("The gain must be between -30 and +12 decibels.")
        out["gain_db"] = float(value)
    return out


def _normalise_marks(raw, total_us: int) -> list[int]:
    """Split points in the output timeline (Goals.md G3.5.4).

    A marking, not a cut: split points change nothing that plays, so they are kept without touching the segments. Validated
    against the clip's own length, because a mark outside it would draw off the end of the timeline and could never be
    dragged back.
    """
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise EdlError("Marks must be a list of instants.")
    out = []
    for index, value in enumerate(raw):
        instant = _int(value, f"mark {index}")
        if instant <= 0 or instant >= total_us:
            raise EdlError("A split has to be inside the clip.")
        out.append(instant)
    ordered = sorted(out)
    for previous, current in zip(ordered, ordered[1:]):
        if current - previous < 100_000:
            raise EdlError("Two splits are too close together to tell apart.")
    return ordered


def _layer_fraction(raw, key, what):
    value = raw.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise EdlError(f"The {what} {key} must be a number.")
    if not 0 <= value <= 1:
        raise EdlError(f"The {what} {key} is a fraction of the frame, between 0 and 1.")
    return float(value)


def _normalise_caption_placement(raw):
    """Where the captions sit, or None to keep the layout's placement.

    `size` is absent unless a creator resized them: absent means "the active style's size", which is what keeps an existing
    clip looking identical. Present means it overrides the style in both the preview and the export.
    """
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise EdlError("The caption placement must be an object.")
    unknown = set(raw) - CAPTION_KEYS
    if unknown:
        raise EdlError(f"Unknown caption placement field: {sorted(unknown)[0]}.")
    out = {"x": _layer_fraction(raw, "x", "caption"), "y": _layer_fraction(raw, "y", "caption")}
    if raw.get("size") is not None:
        size = raw["size"]
        if isinstance(size, bool) or not isinstance(size, (int, float)):
            raise EdlError("The caption size must be a number.")
        if not CAPTION_MIN_SIZE <= size <= CAPTION_MAX_SIZE:
            raise EdlError(f"The caption size is a fraction of the frame height, "
                           f"between {CAPTION_MIN_SIZE} and {CAPTION_MAX_SIZE}.")
        out["size"] = float(size)
    return out


def _normalise_hook_placement(raw):
    """Where the heading sits and how big it is, or None to keep auto-placement.

    `scale` multiplies the auto-fitted size, so the heading still shrinks to fit the frame. A value of exactly 1 is stored
    rather than dropped: it is a deliberate answer, and dropping it would make the field flap in and out of the hash.
    """
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise EdlError("The hook placement must be an object.")
    unknown = set(raw) - HOOK_KEYS
    if unknown:
        raise EdlError(f"Unknown hook placement field: {sorted(unknown)[0]}.")
    out = {"x": _layer_fraction(raw, "x", "hook"), "y": _layer_fraction(raw, "y", "hook")}
    if raw.get("scale") is not None:
        scale = raw["scale"]
        if isinstance(scale, bool) or not isinstance(scale, (int, float)):
            raise EdlError("The hook scale must be a number.")
        if not HOOK_MIN_SCALE <= scale <= HOOK_MAX_SCALE:
            raise EdlError("The hook scale multiplies the auto-fitted size, "
                           f"between {HOOK_MIN_SCALE} and {HOOK_MAX_SCALE}.")
        out["scale"] = float(scale)
    return out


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
    # The layout is WHICH framing the clip uses. It was missing from this allowlist, so every "Apply" saved an edit
    # without it and the creator saw the default come back - while the API answered 201 Created (DG1.2).
    if "layout" in raw:
        # NOT `studio.render`: the API image ships `saas` only, so importing `studio` here raised
        # `ModuleNotFoundError` and turned every edit carrying a layout into a 500 (the same defect as
        # `ClipEdit._known_style`). `saas.caption_styles` holds the names both sides need.
        from saas.caption_styles import LAYOUTS

        if str(raw["layout"]) not in LAYOUTS:
            raise EdlError(f"Unknown layout {raw['layout']!r}. Choose one of {', '.join(LAYOUTS)}.")
        out["layout"] = str(raw["layout"])
    if "aspect" in raw:
        # Validated here rather than at the renderer: a ratio the renderer cannot draw must be a 422 naming the field, not a
        # worker failure ten seconds later.
        from saas.workers.interchange import RATIOS

        if str(raw["aspect"]) not in RATIOS:
            raise EdlError(f"Unknown aspect {raw['aspect']!r}. Choose one of {', '.join(RATIOS)}.")
        out["aspect"] = str(raw["aspect"])
    if "resolution" in raw:
        from saas.workers.interchange import PROFILE_HEIGHTS

        if str(raw["resolution"]) not in PROFILE_HEIGHTS:
            raise EdlError(f"Unknown resolution {raw['resolution']!r}. Choose one of {', '.join(PROFILE_HEIGHTS)}.")
        out["resolution"] = str(raw["resolution"])
    if "caption_style" in raw:
        out["caption_style"] = str(raw["caption_style"])
    # Absent means "the layout's own placement"; present means the creator moved or resized the layer.
    caption = _normalise_caption_placement(raw.get("caption"))
    if caption is not None:
        out["caption"] = caption
    hook = _normalise_hook_placement(raw.get("hook"))
    if hook is not None:
        out["hook"] = hook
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
        segments = _normalise_segments(raw.get("segments"))
        total_us = sum(s["source_end_us"] - s["source_start_us"] for s in segments)
        return {
            "schema_version": SCHEMA_VERSION,
            "segments": segments,
            "captions": _normalise_captions(raw.get("captions")),
            "geometry": _normalise_geometry(raw.get("geometry")),
            "audio": _normalise_audio(raw.get("audio"), total_us),
            "overlay": _normalise_overlay(raw.get("overlay"), total_us),
            "hook": _normalise_hook(raw.get("hook")),
            "marks": _normalise_marks(raw.get("marks"), total_us),
            "source": dict(raw.get("source") or {}) if isinstance(raw.get("source") or {}, dict) else {},
        }


def hash_document(document: dict) -> str:
    """A stable hash of the normalised document.

    Key order must not matter, or two identical edits would produce different hashes and a retried save would look like a
    different one. `sort_keys` is what makes the comparison meaningful.
    """
    canonical = json.dumps(document, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def from_clip(start: float, end: float, hook: str | None = None) -> dict:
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
        # The artifact still holds the heading for clips made before the document had one. Carrying it here means an
        # unedited clip previews its hook and an export keeps it, without rewriting anybody's stored document.
        "hook": {"text": hook} if hook and hook.strip() else None,
        "source": {},
    }
    return EdlDocument.validate(document)
