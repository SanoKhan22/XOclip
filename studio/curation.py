"""Curation: the named recipe, the bounded window, and the rerank (Goals.md G4.4).

Three ideas, kept apart because they fail differently:

* **The recipe** is what a creator asked for - how many clips, how long, and any special instruction. It is named and
  versioned so two runs of the same recipe are comparable, and a job that predates a field still runs rather than raising.
* **The window** is how much transcript the model is shown at once. Bounded, because a two-hour stream will not fit in a
  prompt and an unbounded one silently truncates at the model's limit.
* **The rerank** reorders existing candidates under a new instruction. Its failure mode is the dangerous one: a rerank that
  fails must leave the PREVIOUS recommendations untouched, not empty them. A creator who asked for "funnier" and got an
  error still has the clips they had; a creator who got an empty list has lost their work.

No AI calls here. This module decides *what to ask* and *how to reconcile the answer*; `brain.py` does the asking.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field, replace

# The recipe fields that change WHAT is selected. `style` and `layout` are rendering choices and are deliberately not here:
# two jobs with different captions but the same selection are the same search, and rebuilding them would waste a run.
SELECTION_FIELDS = ("max_clips", "min_len", "max_len", "mode", "caption_language", "range_start", "range_end",
                    "instruction")

RECIPE_VERSION = 2
# Bound on a free-text instruction. Long enough for a real request, short enough that it cannot become a second prompt.
MAX_INSTRUCTION = 280

# How much transcript the model is shown at once. 15 minutes of speech is roughly 2500 words, which is a comfortable prompt;
# the overlap exists so a moment that straddles a boundary is offered whole in one of the two windows.
WINDOW_SEC = 15 * 60
OVERLAP_SEC = 60

# Two candidates are "the same clip" when they overlap by more than this share of the shorter one. 35% is the threshold the
# selection loop already used, kept identical here so the two cannot disagree about what a duplicate is.
DUPLICATE_OVERLAP = 0.35


@dataclass(frozen=True)
class Recipe:
    """What a creator asked for, in the terms the selection loop reads.

    Every field has a default, so a job stored before a field existed still builds a recipe (G1.3's rule, applied again).
    """

    max_clips: int = 6
    min_len: int = 15
    max_len: int = 60
    mode: str = "basic"
    caption_language: str | None = None
    range_start: float | None = None
    range_end: float | None = None
    # The creator's own words. Optional; absent means "use the default recipe", which is not the same as an empty
    # instruction but produces the same selection, so the two are normalised together.
    instruction: str = ""
    version: int = RECIPE_VERSION

    def __post_init__(self):
        if self.max_clips < 1:
            raise ValueError("A recipe needs at least one clip.")
        if self.min_len < 1 or self.max_len < self.min_len:
            raise ValueError("A recipe's lengths must be positive and ordered.")
        if self.range_start is not None and self.range_end is not None and self.range_end <= self.range_start:
            raise ValueError("The range must end after it starts.")
        if len(self.instruction) > MAX_INSTRUCTION:
            raise ValueError(f"Keep the instruction under {MAX_INSTRUCTION} characters.")

    @property
    def normalised_instruction(self) -> str:
        return " ".join(self.instruction.split())

    def as_job_options(self) -> dict:
        """The subset `find_clips` reads, so a caller cannot accidentally pass a rendering field into selection."""
        return {name: getattr(self, name) for name in SELECTION_FIELDS}

    def fingerprint(self) -> str:
        """A stable identity for this recipe, for caching and for "is this the same search".

        Sorted keys, so the same recipe built in a different order hashes the same. The instruction is normalised first,
        so trailing whitespace does not create a second cache entry for the same question.
        """
        payload = {**self.as_job_options(), "instruction": self.normalised_instruction, "version": self.version}
        return hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()


def recipe_from(options: dict | None) -> Recipe:
    """A `Recipe` from the loose options dict a job carries.

    Unknown keys are ignored rather than rejected: job options also hold rendering fields, and a recipe that refused them
    would break every existing job.
    """
    options = options or {}
    known = {name: options[name] for name in SELECTION_FIELDS if name in options}
    if "instruction" not in known:
        known["instruction"] = ""
    return Recipe(**known)


# ---------------------------------------------------------------------------------------------------------------- windows

def windows(start: float, end: float, *, window: float = WINDOW_SEC, overlap: float = OVERLAP_SEC) -> list[tuple]:
    """The transcript windows to show the model, in order, covering `start`..`end`.

    Bounded on purpose. An unbounded prompt silently truncates at the model's limit, which means the end of a long stream
    is never looked at and nothing says so.

    The last window is clamped to `end` rather than allowed to run past it. A window ending beyond the audio is how a
    candidate gets a payoff time the file does not contain.
    """
    if end <= start:
        return []
    out = []
    t = float(start)
    while t < end:
        out.append((t, min(end, t + window)))
        if t + window >= end:
            break
        t += window - overlap
    return out


# ----------------------------------------------------------------------------------------------------------------- dedupe

def overlap_share(a: tuple, b: tuple) -> float:
    """How much of the SHORTER span the two share, 0..1. 0 when they do not touch."""
    start, end = max(a[0], b[0]), min(a[1], b[1])
    if end <= start:
        return 0.0
    return (end - start) / min(a[1] - a[0], b[1] - b[0])


def is_duplicate(a: tuple, b: tuple, threshold: float = DUPLICATE_OVERLAP) -> bool:
    """Whether two candidates describe the same moment.

    Measured against the shorter span rather than the longer, because a 60 s clip containing a 15 s one is a duplicate
    mostly by the small one's measure - and measuring against the long one would let it through and ship two near-identical
    clips.
    """
    return overlap_share(a, b) > threshold


def dedupe(candidates: list[dict], *, key=lambda c: (c.get("start", 0.0), c.get("end", 0.0))) -> list[dict]:
    """Keep the first of any overlapping group, in the order given, and report what was dropped.

    Order matters and is the caller's: passing candidates sorted by score keeps the best of each group. That is deliberate -
    a `dedupe` that sorted internally would silently override the ranking it was given.
    """
    kept, dropped = [], []
    for candidate in candidates:
        span = key(candidate)
        twin = next((other for other in kept if is_duplicate(span, key(other))), None)
        if twin is None:
            kept.append(candidate)
        else:
            dropped.append({"candidate": candidate, "same_as": twin})
    return kept


# ----------------------------------------------------------------------------------------------------------------- rerank

@dataclass
class RerankResult:
    """The outcome of a rerank, good or bad.

    `ok` exists so a caller cannot mistake a failure for a successful empty reranking. Both have `clips`; only one of them
    means the creator's request was honoured.
    """

    clips: list
    ok: bool
    note: str = ""
    dropped: int = 0


def rerank(existing: list[dict], refreshed: list[dict] | None, *, error: str = "") -> RerankResult:
    """Reconcile a rerank against what the creator already had.

    The rule: **a failed rerank keeps the old recommendations.** A creator who asked for "funnier" and hit an error still has
    the clips they were looking at; replacing them with an empty list loses their work and looks like a successful search for
    nothing.

    A rerank that succeeds but returns nothing is treated as a failure for the same reason - "no clips match that" and "the
    search broke" are different messages, and the caller can only send the second one safely without more evidence.

    Candidates are matched to the existing ones by span, so a clip the creator already renamed or re-rendered keeps its
    identity through the reorder.
    """
    if refreshed is None or not refreshed:
        return RerankResult(clips=list(existing), ok=False,
                            note=error or "The rerank returned nothing, so the previous clips are unchanged.")

    clean = dedupe(list(refreshed))
    known = {(round(c.get("start", 0.0), 2), round(c.get("end", 0.0), 2)): c for c in existing}
    merged = []
    for candidate in clean:
        span = (round(candidate.get("start", 0.0), 2), round(candidate.get("end", 0.0), 2))
        # An existing clip whose span matches keeps whatever the creator changed about it; only the ORDER is new.
        merged.append({**known.get(span, {}), **candidate})
    return RerankResult(clips=merged, ok=True, dropped=len(refreshed) - len(clean))


# ----------------------------------------------------------------------------------------------------------- instructions

DEFAULT_INSTRUCTION = ("Pick moments that work for someone who has never seen the stream: funny moments, fails, clutch "
                       "plays, rage, shock, hot takes, or a short story with a payoff.")


def instruction_block(recipe: Recipe) -> str:
    """What to tell the model about THIS creator's request, beyond the standing rules.

    Returned as a separate block rather than woven into the rubric so a custom instruction cannot contradict the scoring
    criteria - it changes WHICH moments are wanted, not how they are judged.
    """
    text = recipe.normalised_instruction
    if not text:
        return DEFAULT_INSTRUCTION
    return (f"{DEFAULT_INSTRUCTION}\n\nThis creator also asked, in their own words: \"{text}\"\n"
            "Follow that where it does not contradict the rules above, and do not invent a moment to satisfy it: if nothing "
            "in this window matches, return [].")
