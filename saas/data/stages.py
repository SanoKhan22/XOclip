"""A job's stages as data, beside the sentence a person reads.

Goals.md G1.4. The worker reports its stage as prose — "Rendering complete", "Source could not be prepared" —
which is good copy and unusable as data. Nothing can ask how long curation took, and because the set is open
nothing can be counted or charted.

This module supplies the closed vocabulary and the timeline arithmetic. The prose is kept: it is the product
copy, and replacing it would change what a creator reads.
"""

from enum import Enum


class Stage(str, Enum):
    """The stages a job passes through, in the order a client should expect them.

    Closed on purpose. A worker may write any sentence it likes, but the stage it maps to is one of these,
    so a client can render a progress model without discovering new names at runtime.
    """

    acquisition = "acquisition"
    transcription = "transcription"
    curation = "curation"
    first_output = "first_output"
    done = "done"
    failed = "failed"
    cancelled = "cancelled"
    # A worker sentence this module does not recognise. Reported as such rather than guessed at, so a new
    # stage in the worker shows up as unknown instead of being silently mislabelled.
    unknown = "unknown"


# The worker's own sentences, mapped to the stage they mean. Matching is by substring so a sentence that
# gains a detail ("Rendering complete ✓") still classifies.
# The fragments must match what the worker actually sends, not what a reader would guess. Three of these were
# missing until a live job showed it: "Getting the audio", "Writing the transcript" and "Finishing the clips"
# all classified as `unknown`, so stage_spans never reported acquisition, transcription or first output.
_SENTENCES = (
    ("rendering complete", Stage.done),
    ("render failed", Stage.failed),
    ("source could not be prepared", Stage.failed),
    ("cancelled", Stage.cancelled),
    ("writing the transcript", Stage.transcription),
    ("transcrib", Stage.transcription),
    ("curat", Stage.curation),
    ("finding the best moments", Stage.curation),
    ("getting the audio", Stage.acquisition),
    ("acquir", Stage.acquisition),
    ("fetching from twitch", Stage.acquisition),
    ("finishing the clips", Stage.first_output),
    ("first output", Stage.first_output),
)

# Ordering used to decide whether a reported stage is progress or a repeat.
_ORDER = [Stage.acquisition, Stage.transcription, Stage.curation, Stage.first_output, Stage.done]


def classify(label: str | None) -> Stage:
    """Which stage a worker's sentence belongs to, or `unknown` when it is new."""
    text = (label or "").strip().lower()
    if not text:
        return Stage.unknown
    for fragment, stage in _SENTENCES:
        if fragment in text:
            return stage
    return Stage.unknown


def spans(timeline: dict[str, float]) -> dict[str, float]:
    """Durations between consecutive recorded stages that actually both happened.

    A missing stage yields no duration at all rather than a zero, because zero reads as "instant" — a claim
    the data does not support.
    """
    present = [(stage, timeline[stage.value]) for stage in _ORDER if stage.value in timeline]
    out: dict[str, float] = {}
    for (earlier, start), (later, end) in zip(present, present[1:]):
        delta = end - start
        # A caller-supplied clock that went backwards would otherwise produce a negative duration.
        if delta >= 0:
            out[f"{earlier.value}_to_{later.value}"] = delta
    return out
