"""The holdout harness for promoting a rubric (Goals.md G4.2, criterion C2.5).

**This produces a SIMULATED measurement. It is not a human review, and nothing it prints may be reported as one.**

The goal asks for reviewer agreement and preferred-clip rate on a holdout before a rubric is promoted. That needs people
watching clips and choosing between them. There are no people here, so this harness exists to answer a narrower and honest
question: *given judgements, does the comparison machinery work, and what would it report?* It runs on synthetic judgements
so the arithmetic, the agreement metric and the preference metric are exercised and pinned by tests.

Run it with `--simulate` (the only mode) and it prints every number with `SIMULATED` beside it. A future session with real
reviewers replaces the `judgements()` source with their answers and drops the flag; until then a real promotion decision
must not rest on this.

What it measures, and why each one:

* **Pairwise agreement** - when two raters judge the same clip, how often do they agree within one point? Reported per
  criterion, because a rubric can be reliable on hook and arbitrary on trend.
* **Preferred-clip rate** - of pairs where one clip was scored clearly higher, how often did the preference agree? This is
  the number that decides whether a rubric is useful, not merely consistent.
* **Coverage** - how often each criterion was actually answered. A criterion nobody answers is not a criterion.

Cohen's kappa is deliberately NOT computed: with six criteria on a 0-10 scale and few samples, kappa is dominated by how the
marginals happen to fall and reads as precision it does not have. Agreement-within-one plus a preference rate is cruder and
harder to misread.
"""
from __future__ import annotations

import argparse
import json
import random
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from studio.rubric import RUBRIC, Rubric, derive_total, missing_criteria  # noqa: E402

SIMULATED = "SIMULATED"


@dataclass(frozen=True)
class Judged:
    """One rater's judgement of one clip."""

    rater: str
    clip: str
    scores: dict[str, int | None]
    preferred_over: str | None = None


def agreement(rows: list[Judged], rubric: Rubric = RUBRIC) -> dict:
    """Per-criterion agreement within one point, between every pair of raters who judged the same clip.

    A pair is only counted where BOTH raters answered that criterion: counting an unanswered one as a disagreement would
    punish the rubric for a model that chose to stay silent.
    """
    by_clip: dict[str, list[Judged]] = {}
    for row in rows:
        by_clip.setdefault(row.clip, []).append(row)

    per_criterion = {c.key: {"compared": 0, "agreed": 0} for c in rubric.criteria}
    for judgements in by_clip.values():
        for i, left in enumerate(judgements):
            for right in judgements[i + 1:]:
                for criterion in rubric.criteria:
                    a = left.scores.get(criterion.key)
                    b = right.scores.get(criterion.key)
                    if a is None or b is None:
                        continue
                    per_criterion[criterion.key]["compared"] += 1
                    if abs(a - b) <= 1:
                        per_criterion[criterion.key]["agreed"] += 1

    out = {}
    for key, counts in per_criterion.items():
        out[key] = {
            "compared": counts["compared"],
            "agreed": counts["agreed"],
            "rate": round(counts["agreed"] / counts["compared"], 3) if counts["compared"] else None,
        }
    return out


def preferred_rate(rows: list[Judged], rubric: Rubric = RUBRIC) -> dict:
    """Of the clips where one clearly outscored another, how often was that the preferred one?

    "Clearly" means a gap of at least `MARGIN` on the 0-100 total. A tie carries no preference to agree with, and including
    ties would let a rubric that scores everything identically look good.
    """
    margin = 5
    totals = {(row.rater, row.clip): derive_total(
        {k: v for k, v in row.scores.items()}, rubric) for row in rows}
    preferences = [row for row in rows if row.preferred_over]
    agreed = compared = 0
    for row in preferences:
        theirs = totals.get((row.rater, row.preferred_over))
        mine = totals.get((row.rater, row.clip))
        if theirs is None or mine is None:
            continue
        if mine - theirs < margin and theirs - mine < margin:
            continue  # too close to call, so there is no preference to test
        compared += 1
        # `row.clip` is the clip this rater preferred; `row.preferred_over` is the one it was preferred to. Agreement means
        # the rubric also scores it higher. (The first version of this compared a condition with itself, so it always
        # "agreed" - a tautology that would have reported a perfect rate for any rubric at all.)
        if mine > theirs:
            agreed += 1
    return {"compared": compared, "agreed": agreed,
            "rate": round(agreed / compared, 3) if compared else None, "margin": margin}


def coverage(rows: list[Judged], rubric: Rubric = RUBRIC) -> dict:
    """How often each criterion was answered at all."""
    total = len(rows) or 1
    return {c.key: round(sum(1 for r in rows if r.scores.get(c.key) is not None) / total, 3)
            for c in rubric.criteria}


def simulated(seed: int = 7, raters: int = 3, clips: int = 12) -> list[Judged]:
    """Synthetic judgements with a known amount of disagreement, so the metrics have something to measure.

    Deterministic: the same seed gives the same numbers, so a test can assert them and a re-run is comparable.
    """
    rng = random.Random(seed)
    rows = []
    clip_ids = [f"clip-{i}" for i in range(clips)]
    base = {clip: {c.key: rng.randint(2, 9) for c in RUBRIC.criteria} for clip in clip_ids}
    for rater in range(raters):
        for clip in clip_ids:
            scores = {}
            for criterion in RUBRIC.criteria:
                value = base[clip][criterion.key] + rng.choice((-1, 0, 0, 0, 1))
                scores[criterion.key] = max(0, min(10, value))
            # Each clip is preferred over exactly one other, so the preference metric has something to measure. Without
            # this it reported "None over 0 pairs" - a metric that never runs and a test that cannot fail.
            index = clip_ids.index(clip)
            other = clip_ids[(index + rng.randint(1, clips - 1)) % clips]
            rows.append(Judged(rater=f"r{rater}", clip=clip, scores=scores,
                               preferred_over=None if other == clip else other))
    return rows


def report(rows: list[Judged], rubric: Rubric = RUBRIC) -> dict:
    return {
        "label": SIMULATED,
        "note": ("These numbers come from synthetic judgements, not from people. They exercise the measurement, they do "
                 "not measure a rubric."),
        "rubric": rubric.version,
        "criteria": list(rubric.keys),
        "samples": len(rows),
        "agreement": agreement(rows, rubric),
        "preferred": preferred_rate(rows, rubric),
        "coverage": coverage(rows, rubric),
        "missing": sorted({key for r in rows for key in missing_criteria(r.scores, rubric)}),
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--simulate", action="store_true",
                        help="the only supported mode: synthetic judgements, labelled SIMULATED")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    parser.add_argument("--seed", type=int, default=7)
    args = parser.parse_args(argv)

    if not args.simulate:
        print("This harness only produces a SIMULATED measurement; there are no human reviewers available.\n"
              "Pass --simulate to run it, and do not report its output as a review.", file=sys.stderr)
        return 2

    rows = simulated(seed=args.seed)
    result = report(rows)
    if args.json:
        print(json.dumps(result, indent=2))
        return 0

    print(f"{SIMULATED} holdout for rubric {result['rubric']} — {result['samples']} judgements")
    print(f"  {result['note']}")
    print(f"  {'criterion':22} {'compared':>9} {'agreed':>7} {'rate':>6} {'coverage':>9}")
    for key in result["criteria"]:
        row = result["agreement"][key]
        rate = "n/a" if row["rate"] is None else f"{row['rate']:.2f}"
        print(f"  {key:22} {row['compared']:>9} {row['agreed']:>7} {rate:>6} {result['coverage'][key]:>9.2f}")
    preferred = result["preferred"]
    print(f"  preferred-clip rate: {preferred['rate']} over {preferred['compared']} pairs "
          f"(margin {preferred['margin']} points)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
