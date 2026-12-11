"""What a clip's metadata is, and what a missing value means (Goals.md G4.1).

This module exists because the same three questions were being answered in three places and disagreeing:

* **Which fields travel from the worker to the artifact row?** `delivery.upload_clips` had an inline allowlist tuple. It
  omitted `dimensions`, so the four-dimension breakdown was computed by the brain, written to the scratch clip, and then
  dropped on the floor before it reached the database. The column existed; nothing filled it.
* **Is a missing score the same as a zero?** They are not. A clip the model never judged and a clip it judged worthless are
  different facts, and a creator acts differently on each. `brain._derive_total` returned `0` when no sub-scores arrived,
  which made an unjudged clip look like a bad one.
* **Is a sparse breakdown absent or partial?** A model that answers three of four dimensions said something real. Reporting
  it as absent throws that away.

Keeping the answers here - with no storage, network or framework imports - is what makes them testable without a database,
a bucket or an API stack. Every importer of this module can be exercised on a plain Python install.
"""
from __future__ import annotations

# The fields that travel from the worker's clip dictionary to the artifact row.
#
# This is an allowlist on purpose: a worker produces a lot of keys and only a named few are worth storing. But it is a
# list that has to be kept honest, which is exactly what the missing `dimensions` entry was not.
CARRIED_FIELDS = (
    "score",
    "reason",
    "description",
    "hashtags",
    "style",
    "layout",
    "hook",
    "captions",
    "selection_model",
    "selection_prompt",
    "dimensions",
    "scored_at",
)

# The four sub-scores of the recorded rubric, in the order the brain produces them.
DIMENSIONS = ("hook", "coherence", "connection", "trend")

# A judgement is either ABSENT (never made), SPARSE (partly answered) or COMPLETE (all four). The names are the contract:
# a client that collapses ABSENT and SPARSE cannot tell "the model said nothing" from "the model said three things".
BREAKDOWN_ABSENT = "absent"
BREAKDOWN_SPARSE = "sparse"
BREAKDOWN_COMPLETE = "complete"


def clip_metadata(clip: dict) -> dict:
    """The carried fields of one worker clip, with absent keys left absent rather than filled with None.

    Distinguishing "key missing" from "key present and null" matters downstream: `artifacts.publish` writes a NULL column
    for both, but the API layer can only report the difference if the difference survives this far.
    """
    return {name: clip[name] for name in CARRIED_FIELDS if name in clip}


def normalise_breakdown(raw) -> dict | None:
    """A stored or produced breakdown as `{name: {"score": int, "comment": str}}`, or None when there is none.

    Unknown dimension names are dropped and out-of-range scores clamped. A breakdown is model output like any other, so it
    gets the same treatment as the rest of `brain._tidy`: only a known shape leaves here.
    """
    if not isinstance(raw, dict):
        return None
    cleaned = {}
    for name in DIMENSIONS:
        entry = raw.get(name)
        if not isinstance(entry, dict):
            continue
        score = entry.get("score")
        if isinstance(score, bool) or not isinstance(score, (int, float)):
            continue
        # 0 is a real judgement and must survive; only a non-number is dropped.
        cleaned[name] = {"score": max(0, min(10, int(round(score)))),
                         "comment": str(entry.get("comment") or "")[:240]}
    return cleaned or None


def breakdown_state(raw) -> str:
    """ABSENT, SPARSE or COMPLETE for a breakdown. See the constants above for why the three are kept apart."""
    cleaned = normalise_breakdown(raw)
    if cleaned is None:
        return BREAKDOWN_ABSENT
    if len(cleaned) < len(DIMENSIONS):
        return BREAKDOWN_SPARSE
    return BREAKDOWN_COMPLETE


def score_of(clip: dict) -> int | None:
    """The clip's 0-100 total, or None when it was never judged.

    `None` rather than `0` is the whole point: a clip the model did not judge has no score, and writing 0 for it would put
    it at the bottom of every ranking as if it had been judged terrible. Callers that need a number must decide what to do
    about the absence, rather than being handed a lie.
    """
    value = clip.get("score")
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return max(0, min(100, int(round(value))))


def rank_key(clip: dict) -> tuple:
    """Sort order for a set of clips: highest score first, then earliest, then by id.

    Unjudged clips sort BELOW every judged one rather than tying with a score of zero, and they still sort deterministically
    against each other so a re-read returns the same order.
    """
    score = score_of(clip)
    judged = 0 if score is None else 1
    return (judged, score if score is not None else 0, -float(clip.get("start") or 0.0), str(clip.get("id") or ""))
