"""The frozen rubric (Goals.md G4.2).

A score is only useful if you can say what it was measured against. This module is that statement: six named criteria, each
with a range, a question put to the model, and - for the two that make a claim about the source - the requirement that the
claim be checkable against the transcript.

Why a separate module rather than more constants in `brain.py`:

* **It has a version, and the version is what gets stored.** `selection_prompt` holds `RUBRIC_VERSION`, so a score can be
  read back and known to have been produced under a specific rubric. Ratings from two versions are never silently compared.
* **Its criteria are validated, not assumed.** A model returns `"hook_score": 11`, `"hook_score": "strong"`, or nothing at
  all; the rubric is where those become a clamped integer or an absence.
* **Its claims are checkable.** A rationale that quotes words the video does not contain is a fabricated citation, and it is
  the failure a creator would never catch and would rightly stop trusting the product over.

Frozen means frozen: promoting a new rubric means a new `Rubric` instance with a new version string, kept here beside the old
one so a score rated under the previous version can still be explained.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Criterion:
    """One thing the rubric measures.

    `key` is the wire name. `low`/`high` bound the score. `needs_evidence` marks the criteria whose answer is a claim about
    what the video contains, so the model must point at the span that supports it - those are the ones where fabrication is
    possible and where it matters.
    """

    key: str
    label: str
    question: str
    low: int = 0
    high: int = 10
    needs_evidence: bool = False


@dataclass(frozen=True)
class Rubric:
    version: str
    criteria: tuple[Criterion, ...]
    # Free-form notes for the prompt, kept with the rubric so a version and its wording cannot drift apart.
    scale_note: str = ""
    promoted_at: str | None = None
    notes: str = ""

    @property
    def keys(self) -> tuple[str, ...]:
        return tuple(c.key for c in self.criteria)

    @property
    def max_total(self) -> int:
        """The highest total this rubric can produce, so a 0-100 scale can be derived rather than assumed."""
        return sum(c.high for c in self.criteria)

    def by_key(self, key: str) -> Criterion | None:
        return next((c for c in self.criteria if c.key == key), None)


# --------------------------------------------------------------------------------------------------------------- the rubric
#
# v5 replaces v4's four dimensions (hook, coherence, connection, trend) with six that a creator can act on, because two of
# v4's named one feeling rather than one property: "connection" mixed audience value with payoff, and "trend" was scored
# with no evidence behind it at all. The two new ones are the ones a creator can fix.
RUBRIC = Rubric(
    version="recorded-v5",
    criteria=(
        Criterion("hook", "Hook", "How hard does the first two seconds pull a stranger in?"),
        Criterion("coherence", "Flow", "Does the clip make sense on its own, without the rest of the stream?"),
        Criterion("audience_value", "Value",
                  "Does the viewer leave with something - a fact, a laugh, a take they can repeat?"),
        Criterion("relevance", "Relevance",
                  "Is the moment relevant to the video's stated subject, rather than an unrelated tangent?",
                  needs_evidence=True),
        Criterion("payoff", "Payoff",
                  "Does the setup land on a resolution, punchline or result inside the clip?",
                  needs_evidence=True),
        Criterion("independent_context", "Standalone",
                  "How much outside knowledge does this need before it makes sense?",
                  # Reversed: self-contained is GOOD, and a creator reading "needs context: 9/10" would take it the wrong
                  # way. The label and the scale therefore say the same thing.
                  ),
    ),
    scale_note=(
        "Each criterion is 0-10 where higher is better. `Standalone` is the amount of context the clip stands without: "
        "10 means a stranger needs nothing, 0 means nothing makes sense."
    ),
    notes=(
        "Promotes v4. v4's 'connection' merged audience value with payoff and 'trend' was rated without evidence. "
        "Relevance and Payoff now require an evidentiary span, because they are claims about what the video contains."
    ),
)

# The rubric every score written before v5 was produced under. Kept so a legacy read can be explained rather than dangling.
RUBRIC_V4 = Rubric(
    version="recorded-v4",
    criteria=(
        Criterion("hook", "Hook", "how hard the first line pulls a stranger in"),
        Criterion("coherence", "Flow", "whether the clip makes sense on its own"),
        Criterion("connection", "Value", "whether it leaves the viewer with something"),
        Criterion("trend", "Trend", "whether it fits what is being watched right now"),
    ),
    notes="Four dimensions. Still readable; no longer produced.",
)

BY_VERSION = {rubric.version: rubric for rubric in (RUBRIC, RUBRIC_V4)}
CURRENT_VERSION = RUBRIC.version


class RubricViolation(ValueError):
    """A judgement that this rubric cannot accept. The message is written for a log, not a creator."""


def rubric_for(version: str | None) -> Rubric | None:
    """The rubric a stored score was rated under, or None when the version is unknown.

    None rather than an exception: a row written by a future deployment must be readable by this one, and calling it an
    error would take down a page that only needed to list clips.
    """
    if not version:
        return None
    return BY_VERSION.get(version)


# --------------------------------------------------------------------------------------------------------- score handling

def clamp(score, criterion: Criterion) -> int | None:
    """One sub-score as an integer in range, or None when it is not a number.

    A boolean is not a score (`True` is an `int` in Python and would otherwise sail through). A value outside the range is
    clamped rather than refused: the model's intent is clear from a 12, and failing a whole clip over it would lose the
    judgement. `None` means "not answered", which stays distinct from a real 0.
    """
    if score is None or isinstance(score, bool):
        return None
    try:
        number = float(score)
    except (TypeError, ValueError):
        return None
    if number != number or number in (float("inf"), float("-inf")):  # NaN or infinity
        return None
    return max(criterion.low, min(criterion.high, int(round(number))))


def derive_total(scores: dict[str, int | None], rubric: Rubric = RUBRIC) -> int | None:
    """The 0-100 total from the sub-scores, or None when nothing was judged.

    Only the criteria that were answered count. Averaging answered criteria over the full set would punish a partial answer
    as if the model had condemned the missing ones, which is the same mistake as scoring an unanswered dimension as zero.
    """
    answered = [(rubric.by_key(key), value) for key, value in scores.items() if value is not None]
    answered = [(criterion, value) for criterion, value in answered if criterion is not None]
    if not answered:
        return None
    span = sum(c.high - c.low for c, _ in answered)
    if span <= 0:
        return None
    got = sum(value - c.low for c, value in answered)
    return max(0, min(100, int(round(got / span * 100))))


def missing_criteria(scores: dict[str, int | None], rubric: Rubric = RUBRIC) -> tuple[str, ...]:
    """The criteria this judgement did not answer, in rubric order.

    Reported so a client can say "5 of 6" rather than drawing an empty grade for the one that was never judged.
    """
    return tuple(c.key for c in rubric.criteria if scores.get(c.key) is None)


# ------------------------------------------------------------------------------------------------------- evidence checks

_QUOTED = re.compile(r"[\"“”](.+?)[\"“”]")


def _flat(text: str) -> str:
    """Lower-case, punctuation-free, single-spaced. The form both a claim and the transcript are compared in.

    Deliberately aggressive: a transcript is ASR output, so "Octopus," in the source and "octopus" in a claim are the same
    word, and a check that failed on the comma would report a fabrication that is not there.
    """
    text = unicodedata.normalize("NFKC", text or "").lower()
    text = re.sub(r"[^a-z0-9' ]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def fabricated_quotes(claim: str, source_text: str, *, minimum_words: int = 3) -> list[str]:
    """Quoted fragments in `claim` that do not appear in `source_text`.

    Quoting is where fabrication becomes concrete: a rationale that says the streamer *"admitted the bug"* is checkable, and
    if those words are not in the transcript the claim is invented. Fragments shorter than `minimum_words` are ignored
    because a one-word quote ("he said *no*") is not a citation anyone could verify and would produce false alarms.

    Returns the offending fragments, so a caller can log them and strip the rationale rather than failing the whole clip.
    """
    haystack = _flat(source_text)
    bad = []
    for match in _QUOTED.finditer(claim or ""):
        fragment = _flat(match.group(1))
        if len(fragment.split()) < minimum_words:
            continue
        if fragment and fragment not in haystack:
            bad.append(match.group(1))
    return bad


@dataclass(frozen=True)
class Judgement:
    """One criterion's answer plus, where the criterion demands it, the span that supports it."""

    key: str
    score: int
    rationale: str = ""
    span: tuple[float, float] | None = None
    field_notes: dict = field(default_factory=dict)


def validate_judgement(judgement: Judgement, rubric: Rubric, *, clip: tuple[float, float],
                       source_text: str) -> Judgement:
    """Check one criterion's answer against the rubric and the clip it describes.

    Raises `RubricViolation` for anything that would make the number untrustworthy:

    * a score outside the criterion's range (after clamping, so this is for values that are not numbers at all)
    * a criterion that needs evidence with no span
    * a span outside the clip it is meant to describe
    * a rationale quoting words the source does not contain

    The score itself is clamped, not rejected. Everything about *evidence* is rejected, because a claim that cannot be
    checked is not a weaker claim - it is a different kind of thing.
    """
    criterion = rubric.by_key(judgement.key)
    if criterion is None:
        raise RubricViolation(f"{rubric.version} has no criterion {judgement.key!r}.")
    if not isinstance(judgement.score, int) or isinstance(judgement.score, bool):
        raise RubricViolation(f"{judgement.key}: the score must be an integer.")
    if not criterion.low <= judgement.score <= criterion.high:
        raise RubricViolation(
            f"{judgement.key}: {judgement.score} is outside {criterion.low}-{criterion.high}.")

    if criterion.needs_evidence:
        if judgement.span is None:
            raise RubricViolation(f"{judgement.key}: this criterion needs the span that supports it.")
        start, end = judgement.span
        if not (clip[0] <= start < end <= clip[1]):
            raise RubricViolation(
                f"{judgement.key}: the evidence span {start}-{end} is not inside the clip {clip[0]}-{clip[1]}.")

    bad = fabricated_quotes(judgement.rationale, source_text)
    if bad:
        raise RubricViolation(f"{judgement.key}: the rationale quotes words that are not in the source: {bad!r}")
    return judgement
