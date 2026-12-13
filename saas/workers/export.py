"""A clip rendered from its edit document (Goals.md G2.3 / G2.4.3).

Before this, every edit went through `remake`, which renders from a flat list of settings (start, end, style, layout) and
had no idea what the creator had actually hidden or retyped. The edit document has been saved since G2.3 and was read by
nothing on the export path, so what was saved and what was rendered could disagree with no error anywhere: the document
was a record of intent rather than an input.

This module makes the document the input. It is deliberately small and pure - it turns a document plus a transcript into
the arguments `studio.recorded.render_one` already accepts - so it can be tested without ffmpeg, fonts or a database.

Three things it does NOT do, on purpose:

* It does not re-transcribe. The transcript is stored per attempt and is the source of truth for word timings; running
  speech recognition again produces different timings and drifts the captions off the voice.
* It does not move audio on a caption operation. Hiding a word is a caption edit, so words keep their times and the line
  closes the gap, which is what the preview already does (`caption-painter.ts`).
* It does not join segments into one flat range. A clip may be several pieces of the source with gaps removed, so the
  words are mapped through the document's own time map and each piece is captioned in its own place.
"""
from __future__ import annotations

from dataclasses import dataclass

from saas.api.timemap import TimeMap

US = 1_000_000


class ExportError(ValueError):
    """The document asks for something the renderer cannot draw."""


@dataclass(frozen=True)
class ExportPlan:
    """Everything `render_one` needs, derived from the document rather than from loose settings."""

    start: float
    end: float
    style: str
    layout: str
    captions: bool
    hook: str
    highlight_words: tuple[str, ...]
    # Word timings, corrections applied, in OUTPUT seconds. Empty when captions are off.
    words: tuple[dict, ...]
    hidden_count: int
    corrected_count: int
    # How long the exported clip will be, summed from the segments rather than taken as end - start.
    duration: float
    # The source ranges to join, in output order, as (start, end) in seconds. One entry means a plain trim.
    pieces: tuple[tuple[float, float], ...] = ()
    # The text layer, already normalised by `edl.py`, or None. Carried through so the renderer draws the same overlay the
    # preview did (G3.5.2) - a plan that dropped it would produce an export missing a layer the creator saw.
    overlay: dict | None = None
    # The output frame (width, height), when the creator chose a resolution. None means the renderer's default 1080x1920,
    # which is what every export before the selector existed produced.
    frame_size: tuple[int, int] | None = None
    # The custom reframe, as fractions of the source: {x, y, w, h}. None means the full frame. Passed to the renderer so
    # the export is cropped where the preview showed it (G3.5.1).
    crop: dict | None = None
    # Fades and a gain trim (G3.5.3), already validated by `edl.py`. Empty means the audio is untouched.
    audio: dict | None = None
    # Where the creator put the captions and the heading (DG4.1), already normalised by `edl.py`. Absent means the layout's own
    # placement. Without this the renderer fell back to the defaults for EVERY export, so a moved layer appeared at its old
    # position in the file while the editor showed the new one.
    geometry: dict | None = None


def _crop_of(geometry: dict) -> dict | None:
    """The stored reframe, refused rather than half-applied when it cannot mean anything.

    `edl.py` already validates the shape on the way in, so this is a second check rather than the only one: a document stored
    before that validation existed could still hold something odd, and a crop of zero width would make ffmpeg fail with a
    message a creator cannot act on.
    """
    raw = geometry.get("crop")
    if not isinstance(raw, dict):
        return None
    try:
        x, y, w, h = (float(raw[key]) for key in ("x", "y", "w", "h"))
    except (KeyError, TypeError, ValueError):
        return None
    if w <= 0 or h <= 0 or x < 0 or y < 0 or x + w > 1.0001 or y + h > 1.0001:
        return None
    # A crop covering the whole frame is the same as no crop; returning None keeps the filter chain simpler.
    if abs(w - 1) < 1e-6 and abs(h - 1) < 1e-6 and abs(x) < 1e-6 and abs(y) < 1e-6:
        return None
    return {"x": x, "y": y, "w": w, "h": h}


def _ordered_segments(document: dict) -> list[dict]:
    segments = document.get("segments") or []
    if not segments:
        raise ExportError("This edit has no segments, so there is nothing to render.")
    ordered = sorted(segments, key=lambda s: (s["output_start_us"], s["source_start_us"]))
    for index, segment in enumerate(ordered):
        if segment["source_end_us"] <= segment["source_start_us"]:
            raise ExportError(f"Segment {index + 1} ends before it starts.")
    return ordered


def word_ids(words: list[dict]) -> list[str]:
    """The id the API gives each transcript word: `w<index>` in the attempt, not a hash.

    Two identical words at the same millisecond would collide under a content hash, and the source transcript is
    immutable, so the index is already stable - which is exactly the reasoning `transcript_doc.py` records. Deriving
    them here means a raw transcript (which carries only `{w, s, e}`) can be used without the API having named it first.
    """
    return [str(word.get("id") or f"w{index}") for index, word in enumerate(words)]


def _words_for_segment(source_words: list[dict], segment: dict, hidden: set[str],
                       corrections: dict, time_map: TimeMap) -> list[dict]:
    """The words belonging to one segment, re-timed into output seconds and clipped to the segment's own edges."""
    seg_start, seg_end = segment["source_start_us"], segment["source_end_us"]
    ids = word_ids(source_words)
    out: list[dict] = []
    for index, word in enumerate(source_words):
        word_id = ids[index]
        if word_id in hidden:
            continue
        word_start = round(float(word["s"]) * US)
        word_end = round(float(word["e"]) * US)
        if word_end <= seg_start or word_start >= seg_end:
            continue
        # Keep the word inside the segment it was found in. A word straddling a cut would otherwise be drawn over footage
        # that is no longer in the clip.
        word_start = max(word_start, seg_start)
        word_end = min(word_end, seg_end)
        text = corrections.get(word_id)
        text = text.strip() if isinstance(text, str) and text.strip() else str(word.get("w", ""))
        if not text:
            continue
        at = time_map.source_to_output(word_start)
        if at is None:
            at = segment["output_start_us"] + (word_start - seg_start)
        out.append({"id": word_id, "w": text,
                    "s": round(at / US, 3), "e": round((at + (word_end - word_start)) / US, 3)})
    return out


def plan_export(document: dict, source_words: list[dict], *, hook: str = "",
                settings: dict | None = None) -> ExportPlan:
    """Turn an edit document into render arguments.

    `source_words` are the stored transcript's words in SOURCE seconds, each `{id, w, s, e}`. They are mapped through the
    document's own time map, so a word that survives across a cut is emitted once per segment, which is what makes a
    captioned clip correct after a cut rather than only after a plain trim.
    """
    segments = _ordered_segments(document)
    settings = settings or {}
    geometry = document.get("geometry") or {}
    captions_doc = document.get("captions") or {}
    # The document speaks for the frame, like everything else the editor owns. `frame_for` is the one place that turns a
    # ratio and a profile into numbers, and it refuses an unknown or out-of-range pair rather than guessing.
    from .interchange import frame_for

    ratio = geometry.get("aspect")
    profile = geometry.get("resolution")
    # Only pass what the document actually states. `frame_for` has defaults, but a default does NOT apply to an explicit
    # None, so `frame_for("9:16", None)` fell through to the allowlist and raised "Unknown profile None". A document that
    # sets the aspect but leaves the resolution to the UI default is the ordinary case - the Layout tab writes `aspect`
    # and shows a profile the document never receives - so that export failed with a message the creator could not act on.
    frame = {}
    if ratio:
        frame["ratio"] = ratio
    if profile:
        frame["profile"] = profile
    frame_size = frame_for(**frame) if frame else None

    hidden = set(captions_doc.get("hidden") or [])
    corrections = captions_doc.get("text") or {}

    captions_on = bool(settings.get("captions", True))
    time_map = TimeMap(document)

    words: list[dict] = []
    if captions_on and source_words:
        for segment in segments:
            words.extend(_words_for_segment(source_words, segment, hidden, corrections, time_map))
        words.sort(key=lambda w: (w["s"], w["e"]))

    start_us = min(s["source_start_us"] for s in segments)
    end_us = max(s["source_end_us"] for s in segments)
    if end_us <= start_us:
        raise ExportError("The edit covers no video.")

    return ExportPlan(
        frame_size=frame_size,
        start=round(start_us / US, 3),
        end=round(end_us / US, 3),
        style=str(geometry.get("caption_style") or settings.get("style") or "bounce"),
        layout=str(geometry.get("layout") or settings.get("layout") or "blur"),
        captions=captions_on,
        # THE DOCUMENT WINS, with the flat field as the fallback. Same precedence as the caption style and layout above:
        # a creator who edits the heading gets the document's, and one who never opened an editor still gets the value the
        # quick form posts. Before this the document had no hook at all, so every export silently dropped the heading -
        # every stored remake row recorded `edit_hook: null`.
        hook=str((document.get("hook") or {}).get("text") or hook or ""),
        highlight_words=tuple(str(w) for w in (settings.get("highlight_words") or ())),
        words=tuple(words),
        hidden_count=len(hidden),
        corrected_count=len(corrections),
        duration=round(time_map.output_duration_us / US, 3),
        pieces=tuple((round(s["source_start_us"] / US, 3), round(s["source_end_us"] / US, 3)) for s in segments),
        overlay=document.get("overlay"),
        crop=_crop_of(geometry),
        audio=dict(document.get("audio") or {}),
        # The two PLACEMENT keys only. `style`, `layout`, `aspect` and `resolution` are already resolved into their own plan
        # fields above, and `crop` has its own; copying the whole block would duplicate them and let the two disagree.
        geometry={key: geometry[key] for key in ("caption", "hook") if geometry.get(key)},
    )


def clip_from_plan(plan: ExportPlan, base: dict | None = None) -> dict:
    """The `clip` dict `render_one` expects, with the document's answers overriding the stored ones.

    Separate from `plan_export` so the derivation stays testable without importing the renderer, which pulls in ffmpeg and
    the font tables.
    """
    clip = dict(base or {})
    clip.update(start=plan.start, end=plan.end, style=plan.style, layout=plan.layout,
                captions=plan.captions, hook=plan.hook,
                highlight_words=list(plan.highlight_words),
                overlay=plan.overlay, crop=plan.crop, audio=plan.audio,
                # `render.py` reads `clip["geometry"]["caption"]` / `["hook"]`. This is the handoff that was missing, so the
                # plan could have carried the placement and the file would still have ignored it. Set unconditionally (to the
                # plan's value, which may be empty) so a stale `geometry` in `base` cannot win: the document is authoritative.
                geometry=dict(plan.geometry or {}),
                frame_size=list(plan.frame_size) if plan.frame_size else None)
    # `plan.words` are in OUTPUT seconds. A single-segment clip renders through the plain seek path, so `pieces` stays
    # absent (that path is unchanged), but the CAPTION clock still has to be the output one - otherwise every word stamp
    # is compared against a source-time window and filtered out, and the export renders with no captions at all.
    clip["captions_on_output_clock"] = True
    # Only multi-piece clips carry `pieces`; a plain trim keeps using start/end, so the render path stays untouched.
    if len(plan.pieces) > 1:
        clip["pieces"] = [list(piece) for piece in plan.pieces]
    return clip
