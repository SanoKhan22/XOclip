"""The cost/quality scorecard for model selection (Goals.md G4 deliverable).

Turns the bake-off's measurements into a decision: which transcript engine, at what cost, for what quality. Written because
"we benchmarked them" is not a decision until someone can see the trade-off in one place.

**Every number here is either measured or marked unavailable. None is estimated.**

That rule is the whole design, and it comes from G4.3's own instruction. A scorecard is read by someone choosing what to spend
money on, so an invented price is worse than a blank: it is a number they would act on. Where an engine was not installed,
the scorecard says so and refuses to score the row rather than filling it with zeroes that read as perfection.

Cost comes from two different places and is labelled accordingly:

* **Local engines** have no per-minute price. Their cost is the GPU time already paid for, so the column says `local` and the
  comparable quantity is throughput (`realtimeFactor`), not money.
* **Hosted engines** have a published price. None is configured here, so none is listed - a price remembered from a blog post
  would be worse than the word `unknown`.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from asr_bakeoff import UNAVAILABLE, run  # noqa: E402

# Weights for a combined score. Named and explicit rather than buried in an expression, because the reason two engines swap
# places should be visible to whoever disagrees with the ranking.
#   accuracy  - word error rate, the thing a creator notices first
#   timing    - timestamp error, which decides whether a caption lands on the word
#   coverage  - dropout, which decides whether words vanish entirely
#   speed     - realtime factor, which decides whether a long VOD is usable at all
WEIGHTS = {"accuracy": 0.45, "timing": 0.25, "coverage": 0.20, "speed": 0.10}

# A realtime factor at or above this is fast enough that speed stops mattering; below it, a two-hour VOD takes too long.
GOOD_RTF = 4.0
# A median timestamp error at or below this is below a frame at 30 fps, so it cannot be heard.
GOOD_TIMESTAMP_MS = 40


def _score_accuracy(wer: float | None) -> float | None:
    """1.0 for a perfect transcript, 0.0 at 50% word error. None when nothing was measured."""
    if wer is None:
        return None
    return max(0.0, min(1.0, 1.0 - (wer / 0.5)))


def _score_timing(ms: float | None) -> float | None:
    if ms is None:
        return None
    return max(0.0, min(1.0, 1.0 - (ms / (GOOD_TIMESTAMP_MS * 4))))


def _score_coverage(dropout: float | None) -> float | None:
    if dropout is None:
        return None
    return max(0.0, min(1.0, 1.0 - (dropout / 0.5)))


def _score_speed(rtf: float | None) -> float | None:
    if rtf is None:
        return None
    return max(0.0, min(1.0, rtf / GOOD_RTF))


def row(measurement: dict) -> dict:
    """One engine's scorecard row, or a refusal to score it.

    An `unavailable` engine gets NO combined score. Giving it 0.0 would rank it last as if it had been tested and failed,
    when the truth is that it was never tested - a different statement, and the one an operator can act on ("install it" vs
    "don't use it").
    """
    if measurement.get("status") != "measured":
        return {"engine": measurement.get("engine"), "status": UNAVAILABLE,
                "reason": measurement.get("reason", ""), "score": None}

    parts = {
        "accuracy": _score_accuracy(measurement.get("wer")),
        "timing": _score_timing(measurement.get("timestampErrorMs")),
        "coverage": _score_coverage(measurement.get("dropout")),
        "speed": _score_speed(measurement.get("realtimeFactor")),
    }
    # Only the parts that were measured count, and they are re-weighted so a missing metric does not count as a zero. This is
    # the same mistake the rubric makes elsewhere, and it would be just as wrong here.
    present = {name: value for name, value in parts.items() if value is not None}
    if not present:
        return {"engine": measurement.get("engine"), "status": "measured, not scoreable",
                "reason": "no metric could be computed (an empty reference gives no error rate)",
                "score": None, "parts": parts}
    # Accuracy is REQUIRED, not merely preferred. Re-weighting over whatever was measured is right for timing, coverage and
    # speed - but an engine whose word error rate is unknown cannot be ranked on quality at all, and scoring it on throughput
    # alone would recommend a fast engine that might be transcribing nonsense.
    if "accuracy" not in present:
        return {"engine": measurement.get("engine"), "status": "measured, not scoreable",
                "reason": "word error rate was not measured, so quality cannot be ranked",
                "score": None, "parts": parts}

    weight = sum(WEIGHTS[name] for name in present)
    combined = sum(WEIGHTS[name] * value for name, value in present.items()) / weight
    return {
        "engine": measurement.get("engine"),
        "status": "measured",
        "score": round(combined, 3),
        "parts": {name: (None if value is None else round(value, 3)) for name, value in parts.items()},
        # `local` rather than 0.00: a local engine has no per-minute price, and a zero in a money column reads as free.
        "costPerMinute": "local" if measurement.get("costPerMinute") == 0.0 else measurement.get("costPerMinute"),
        "realtimeFactor": measurement.get("realtimeFactor"),
        "peakMemoryMiB": measurement.get("peakMemoryMiB"),
        "wer": measurement.get("wer"),
        "timestampErrorMs": measurement.get("timestampErrorMs"),
    }


def build(results: dict | None = None) -> dict:
    """The whole scorecard, one section per fixture case."""
    results = results if results is not None else run()
    cases = {}
    for case, measurements in results["cases"].items():
        if measurements.get("status") == "no fixture":
            cases[case] = {"status": "no fixture", "reason": measurements["reason"], "rows": []}
            continue
        rows = [row(measurement) for measurement in measurements.values()]
        # Scored engines first, best first. Unscored rows keep their declaration order beneath, so a missing engine is visible
        # rather than sorted out of sight.
        scored = sorted((r for r in rows if r.get("score") is not None), key=lambda r: -r["score"])
        unscored = [r for r in rows if r.get("score") is None]
        cases[case] = {"status": "measured", "rows": scored + unscored}
    return {
        "cases": cases,
        "weights": WEIGHTS,
        "ranking_basis": ("A weighted score over accuracy, timestamp error, dropout and throughput. It ranks the engines that "
                          "were MEASURED against each other; it says nothing about the ones that were not."),
        "limitation": results["environment"]["limitation"],
    }


def main(argv=None) -> int:
    card = build()
    if argv and "--json" in argv:
        print(json.dumps(card, indent=2))
        return 0

    print("Cost/quality scorecard — which transcript engine to use\n")
    print(f"  weights: {card['weights']}")
    for case, section in card["cases"].items():
        print(f"\n  {case}")
        if section["status"] == "no fixture":
            print(f"    {section['reason']}")
            continue
        print(f"    {'engine':18} {'score':>6} {'WER':>7} {'ts ms':>7} {'rtf':>6} {'mem MiB':>8} {'cost/min':>9}")
        for row in section["rows"]:
            if row.get("score") is None:
                print(f"    {row['engine']:18} {'—':>6} {'unavailable':>7}")
                if row.get("reason"):
                    print(f"      {row['reason']}")
                continue
            fmt = lambda v, spec=".3f": "n/a" if v is None else format(v, spec)  # noqa: E731
            print(f"    {row['engine']:18} {row['score']:>6.3f} {fmt(row['wer']):>7} "
                  f"{fmt(row['timestampErrorMs'], '.0f'):>7} {fmt(row['realtimeFactor'], '.2f'):>6} "
                  f"{row['peakMemoryMiB']:>8.1f} {str(row['costPerMinute']):>9}")
    print(f"\n  {card['ranking_basis']}")
    print(f"  {card['limitation']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
