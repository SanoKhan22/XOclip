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


def _ordered_segments(document: dict) -> list[dict]:
    segments = document.get("segments") or []
    if not segments:
        raise ExportError("This edit has no segments, so there is nothing to render.")
    ordered = sorted(segments, key=lambda s: (s["output_start_us"], s["source_start_us"]))
    for index, segment in enumerate(ordered):
        if segment["source_end_us"] <= segment["source_start_us"]:
            raise ExportError(f"Segment {index + 1} ends before it starts.")
    # The renderer draws ONE contiguous source range per clip (`render_clip` takes a single src and start/end). It has no
    # notion of joining disconnected pieces, so a document with two segments - a gap removed from the middle - cannot be
    # exported correctly yet. Refusing is deliberate: the alternative is rendering the outer start..end, which quietly
    # re-includes the footage the creator cut out. The time-map code below already handles several segments, so enabling
    # this is a renderer change, not a rewrite of this module.
    if len(ordered) > 1:
        span = sum(s["source_end_us"] - s["source_start_us"] for s in ordered) / US
        raise ExportError(
            f"This edit removes a gap, leaving {len(ordered)} pieces totalling {span:.1f}s. Exporting joined pieces is "
            "not supported yet - the renderer draws one continuous range. Make the edit a single range to export it."
        )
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
        start=round(start_us / US, 3),
        end=round(end_us / US, 3),
        style=str(geometry.get("caption_style") or settings.get("style") or "bounce"),
        layout=str(geometry.get("layout") or settings.get("layout") or "blur"),
        captions=captions_on,
        hook=str(hook or ""),
        highlight_words=tuple(str(w) for w in (settings.get("highlight_words") or ())),
        words=tuple(words),
        hidden_count=len(hidden),
        corrected_count=len(corrections),
        duration=round(time_map.output_duration_us / US, 3),
    )


def clip_from_plan(plan: ExportPlan, base: dict | None = None) -> dict:
    """The `clip` dict `render_one` expects, with the document's answers overriding the stored ones.

    Separate from `plan_export` so the derivation stays testable without importing the renderer, which pulls in ffmpeg and
    the font tables.
    """
    clip = dict(base or {})
    clip.update(start=plan.start, end=plan.end, style=plan.style, layout=plan.layout,
                captions=plan.captions, hook=plan.hook,
                highlight_words=list(plan.highlight_words))
    return clip
