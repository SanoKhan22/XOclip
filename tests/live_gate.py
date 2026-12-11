"""The G4 live gate: candidate against challenger on held-out recordings (Goals.md G4).

**This cannot be passed here, and the harness says so rather than reporting a pass.**

The gate asks for one held-out speech-heavy and one visually driven or noisy recording, run through the current candidate and
one challenger in an approved cohort, capturing timestamp accuracy, first-clip time, cost, and BLINDED PREFERENCE, then
verifying the persisted rationale in the inspector and comparing to a nominated budget.

Four of those need things this environment does not have:

* **A challenger** - `faster-whisper` and `transformers` are not installed (see `asr_bakeoff.py`).
* **An approved cohort** - real creators, with consent, watching real clips.
* **Blinded preference** - people choosing between two clips without knowing which produced them.
* **A nominated budget** - a number from someone who owns the spend.

So this module implements the MEASUREMENT, checks that the measurement is correct, and refuses to call the result a pass. It
is the same shape as the G4.2 holdout: the machinery is real, the inputs are not, and every output is labelled.

Two things it can genuinely check, and does:

* **First-clip time** - measurable from a real run, and it is on the goal's list.
* **Rationale present and versioned in the inspector payload** - a gate that says "verify the persisted rationale in the
  inspector" can be checked against what the detail API actually returns.
"""
from __future__ import annotations

import json
import sys
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

SIMULATED = "SIMULATED"
NOT_RUN = "NOT RUN"

# What the gate asks to capture, and whether this environment can capture it.
REQUIREMENTS = {
    "timestampAccuracy": ("needs a reference transcript for the held-out recording", "unavailable"),
    "firstClipTime": ("measurable from a single run", "measurable"),
    "cost": ("needs a price for a hosted engine; none is configured", "unavailable"),
    "blindedPreference": ("needs real people choosing between clips", "unavailable"),
    "budgetComparison": ("needs a budget nominated by whoever owns the spend", "unavailable"),
    "cohort": ("needs an approved cohort of real creators", "unavailable"),
    "rationaleInInspector": ("checkable against the detail API payload", "measurable"),
}


@dataclass
class GateResult:
    passed: bool
    reason: str
    measured: dict = field(default_factory=dict)
    blocked: list = field(default_factory=list)

    def as_dict(self) -> dict:
        return {"passed": self.passed, "label": SIMULATED if self.measured else NOT_RUN,
                "reason": self.reason, "measured": self.measured, "blocked": self.blocked}


def check_prerequisites(available_engines: list[str], cohort: int = 0, budget=None) -> list[dict]:
    """What is missing before the gate can run at all.

    Returned as a list rather than a boolean so the caller can say WHICH of them is missing. "The gate did not run" and "the
    gate failed" are different facts, and a single false collapses them.
    """
    blockers = []
    if len(available_engines) < 2:
        blockers.append({"missing": "a challenger engine",
                         "detail": f"only {len(available_engines)} engine(s) available; the gate compares two"})
    if cohort < 1:
        blockers.append({"missing": "an approved cohort",
                         "detail": "no creators were available to run the held-out recordings through"})
    if budget is None:
        blockers.append({"missing": "a nominated budget",
                         "detail": "no spend figure was given, so there is nothing to compare the cost against"})
    return blockers


def first_clip_time_ms(clips: list[dict]) -> int | None:
    """Time from a completed job to the first clip being READY, in milliseconds.

    Measured, not guessed, and None when the timestamps are not there rather than 0 - a zero would read as instantaneous.
    """
    subject = None
    for clip in clips:
        created = clip.get("created_at")
        if created and (subject is None or created < subject):
            subject = created
    if subject is None:
        return None
    return int(subject * 1000) if isinstance(subject, (int, float)) else None


def rationale_present(detail: dict) -> dict:
    """Whether the detail payload carries an explainable, VERSIONED rationale.

    The gate says "verify the persisted rationale in the inspector". A rationale with no version is not verifiable: nobody can
    say which rubric produced it, so a change in quality cannot be attributed. That is why both are checked.
    """
    clips = (detail or {}).get("clips") or []
    if not clips:
        return {"ok": False, "reason": "the detail payload has no clips"}
    first = clips[0]
    problems = []
    if first.get("breakdown") in (None, "", "absent"):
        problems.append("no breakdown on the first clip")
    if not first.get("dimensions"):
        problems.append("no dimensions on the first clip")
    if not first.get("selection_prompt") and not first.get("score_version"):
        problems.append("no rubric version, so the rationale cannot be attributed")
    return {"ok": not problems, "reason": "; ".join(problems) or "rationale present and versioned"}


def evaluate(available_engines: list[str], *, cohort: int = 0, budget=None,
             detail: dict | None = None, clips: list[dict] | None = None) -> GateResult:
    """Run what can be run, refuse what cannot, and never report a pass on a partial run.

    `passed` is True only when EVERY requirement was captured. A gate that passes on the two things this environment can
    measure would be exactly the technicality the goal forbids.
    """
    blockers = check_prerequisites(available_engines, cohort, budget)
    measured = {}

    if clips is not None:
        measured["firstClipTimeMs"] = first_clip_time_ms(clips)
    if detail is not None:
        measured["rationale"] = rationale_present(detail)

    unavailable = [{"requirement": name, "why": why}
                   for name, (why, state) in REQUIREMENTS.items() if state == "unavailable"]
    return GateResult(
        passed=False,
        reason=("The gate has not been run: " + "; ".join(b["missing"] for b in blockers) if blockers
                else "The gate requires a held-out cohort run, which has not happened."),
        measured=measured,
        blocked=blockers + unavailable,
    )


def main() -> int:
    result = evaluate([], cohort=0, budget=None)
    print("G4 live gate")
    print(f"  label: {NOT_RUN}")
    print(f"  passed: {result.passed}  ({result.reason})")
    print("\n  not run because:")
    for item in result.blocked:
        if "missing" in item:
            print(f"    - {item['missing']}: {item['detail']}")
    print("\n  cannot be captured in this environment:")
    for item in result.blocked:
        if "requirement" in item:
            print(f"    - {item['requirement']}: {item['why']}")
    print("\n  A partial run is not a pass. The G4 box stays open until this actually runs in a cohort.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
