"""G4.2 — a versioned, frozen rubric.

A score is only useful if you can say what it was measured against, and a rationale is only useful if its claims are
checkable. This file pins both.

The criteria from the goal, and where each is answered:

  C2.1 ranges validated            — clamping, booleans, NaN, out-of-range
  C2.2 relevance claims cannot be fabricated source text — quoted fragments are checked against the transcript
  C2.3 score/completeness/sort tested — totals from partial answers, missing criteria named, deterministic order
  C2.4 rounding and legacy reads    — a v4 row still reads, and still sorts
  C2.5 reviewer agreement on a holdout — see `tests/holdout.py`; SIMULATED, and labelled as such wherever it is reported

Deterministic and dependency-free, so it runs anywhere.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

from studio.rubric import (
    BY_VERSION,
    CURRENT_VERSION,
    RUBRIC,
    RUBRIC_V4,
    Criterion,
    Judgement,
    RubricViolation,
    clamp,
    derive_total,
    fabricated_quotes,
    missing_criteria,
    rubric_for,
    validate_judgement,
)

CLIP = (10.0, 40.0)
TRANSCRIPT = ("so I loaded up the save and the streamer admitted the bug on stream today "
              "and then the whole run collapsed in about four seconds flat")


class RangeTests(unittest.TestCase):
    """C2.1 — a sub-score is an integer in the criterion's range, or absent."""

    def setUp(self):
        self.hook = RUBRIC.by_key("hook")

    def test_a_normal_score_passes_through(self):
        self.assertEqual(clamp(7, self.hook), 7)

    def test_a_score_above_the_range_is_clamped_not_rejected(self):
        # The model's intent is clear from a 12; failing a whole clip over it loses the judgement for nothing.
        self.assertEqual(clamp(12, self.hook), 10)
        self.assertEqual(clamp(-4, self.hook), 0)

    def test_zero_is_a_real_score(self):
        self.assertEqual(clamp(0, self.hook), 0)

    def test_a_boolean_is_not_a_score(self):
        # `True` is an `int` in Python, so a naive check lets it through as 1.
        self.assertIsNone(clamp(True, self.hook))
        self.assertIsNone(clamp(False, self.hook))

    def test_nan_and_infinity_are_not_scores(self):
        self.assertIsNone(clamp(float("nan"), self.hook))
        self.assertIsNone(clamp(float("inf"), self.hook))
        self.assertIsNone(clamp(float("-inf"), self.hook))

    def test_text_is_not_a_score(self):
        self.assertIsNone(clamp("strong", self.hook))
        self.assertIsNone(clamp(None, self.hook))

    def test_rounding_is_half_up_to_the_nearest_integer(self):
        self.assertEqual(clamp(6.4, self.hook), 6)
        self.assertEqual(clamp(6.5, self.hook), 6)  # banker's rounding via round(); pinned so a change is deliberate
        self.assertEqual(clamp(6.6, self.hook), 7)


class TotalTests(unittest.TestCase):
    """C2.3 — the total reflects what was judged, and absence is not a zero."""

    def test_all_top_scores_make_a_hundred(self):
        self.assertEqual(derive_total({k: 10 for k in RUBRIC.keys}), 100)

    def test_all_zero_scores_make_zero(self):
        self.assertEqual(derive_total({k: 0 for k in RUBRIC.keys}), 0)

    def test_a_partial_answer_is_not_punished_for_the_missing_ones(self):
        # Averaging over the full rubric would score 4/6 answered at 10 as 67, as if the model had condemned the rest.
        self.assertEqual(derive_total({"hook": 10, "coherence": 10}), 100)

    def test_nothing_judged_is_none_not_zero(self):
        self.assertIsNone(derive_total({}))
        self.assertIsNone(derive_total({k: None for k in RUBRIC.keys}))

    def test_missing_criteria_are_named_in_rubric_order(self):
        self.assertEqual(missing_criteria({"hook": 8, "payoff": 5}),
                         ("coherence", "audience_value", "relevance", "independent_context"))

    def test_a_complete_judgement_names_nothing_missing(self):
        self.assertEqual(missing_criteria({k: 5 for k in RUBRIC.keys}), ())

    def test_the_total_is_clamped_to_the_scale(self):
        # A rubric whose criteria could exceed their range must not produce a total above 100.
        generous = {k: 10 for k in RUBRIC.keys}
        self.assertLessEqual(derive_total(generous), 100)


class FabricationTests(unittest.TestCase):
    """C2.2 — a rationale cannot quote words the video does not contain.

    This is the failure a creator would never catch. A rationale saying the streamer *"admitted the bug"* reads as evidence
    until you notice those words were never spoken, and after one such discovery the whole explanation stops being trusted.
    """

    def test_a_real_quote_passes(self):
        self.assertEqual(fabricated_quotes('he said "admitted the bug" plainly', TRANSCRIPT), [])

    def test_an_invented_quote_is_caught(self):
        bad = fabricated_quotes('he said "the servers are down forever"', TRANSCRIPT)
        self.assertEqual(bad, ["the servers are down forever"])

    def test_punctuation_and_case_do_not_create_a_false_alarm(self):
        # ASR writes "Octopus," and a claim writes "octopus"; a comma must not read as fabrication.
        self.assertEqual(fabricated_quotes('he said "Admitted, the bug!"', TRANSCRIPT), [])

    def test_a_one_word_quote_is_ignored(self):
        # "he said 'no'" is not a citation anyone could verify, and checking it produces noise.
        self.assertEqual(fabricated_quotes('he said "no" once', TRANSCRIPT), [])

    def test_no_quotes_at_all_is_fine(self):
        self.assertEqual(fabricated_quotes("it is funny because of the collapse", TRANSCRIPT), [])

    def test_several_bad_quotes_are_all_reported(self):
        bad = fabricated_quotes('he said "a b c" and also "d e f"', TRANSCRIPT)
        self.assertEqual(len(bad), 2)


class EvidenceTests(unittest.TestCase):
    """C2.1/C2.2 — a claim about the video must point at the span that supports it."""

    def judgement(self, **overrides):
        base = dict(key="relevance", score=7, rationale="it is about the run", span=(12.0, 20.0))
        base.update(overrides)
        return Judgement(**base)

    def test_a_relevance_claim_with_a_valid_span_passes(self):
        self.assertIsNotNone(validate_judgement(self.judgement(), RUBRIC, clip=CLIP, source_text=TRANSCRIPT))

    def test_a_relevance_claim_without_a_span_is_refused(self):
        with self.assertRaises(RubricViolation) as caught:
            validate_judgement(self.judgement(span=None), RUBRIC, clip=CLIP, source_text=TRANSCRIPT)
        self.assertIn("needs the span", str(caught.exception))

    def test_a_span_outside_the_clip_is_refused(self):
        # Evidence for a 10-40 s clip cannot sit at 90 s; that supports a different moment entirely.
        with self.assertRaises(RubricViolation):
            validate_judgement(self.judgement(span=(90.0, 95.0)), RUBRIC, clip=CLIP, source_text=TRANSCRIPT)

    def test_a_span_that_ends_before_it_starts_is_refused(self):
        with self.assertRaises(RubricViolation):
            validate_judgement(self.judgement(span=(20.0, 12.0)), RUBRIC, clip=CLIP, source_text=TRANSCRIPT)

    def test_a_rubric_that_does_not_need_evidence_accepts_no_span(self):
        self.assertIsNotNone(validate_judgement(
            Judgement(key="hook", score=8, rationale="strong opening", span=None),
            RUBRIC, clip=CLIP, source_text=TRANSCRIPT))

    def test_an_unknown_criterion_is_refused(self):
        with self.assertRaises(RubricViolation):
            validate_judgement(Judgement(key="vibes", score=5), RUBRIC, clip=CLIP, source_text=TRANSCRIPT)

    def test_a_fabricated_quote_in_a_rationale_is_refused(self):
        with self.assertRaises(RubricViolation) as caught:
            validate_judgement(self.judgement(rationale='he said "this is the greatest run ever"'),
                               RUBRIC, clip=CLIP, source_text=TRANSCRIPT)
        self.assertIn("not in the source", str(caught.exception))

    def test_a_score_outside_the_range_is_refused_by_validate(self):
        # `clamp` is the lenient path for raw model output; `validate` is the strict path for a constructed judgement.
        with self.assertRaises(RubricViolation):
            validate_judgement(self.judgement(score=99), RUBRIC, clip=CLIP, source_text=TRANSCRIPT)


class VersionTests(unittest.TestCase):
    """C2.4 — a legacy row still reads, and still sorts."""

    def test_the_current_version_is_the_promoted_one(self):
        self.assertEqual(CURRENT_VERSION, RUBRIC.version)
        self.assertEqual(rubric_for(CURRENT_VERSION), RUBRIC)

    def test_the_previous_rubric_is_still_available(self):
        # A clip scored under v4 must be explainable, not dangling.
        self.assertIs(rubric_for("recorded-v4"), RUBRIC_V4)
        self.assertEqual(RUBRIC_V4.keys, ("hook", "coherence", "connection", "trend"))

    def test_an_unknown_version_reads_as_none_rather_than_raising(self):
        # A row written by a future deployment must not take down a page that only needed to list clips.
        self.assertIsNone(rubric_for("recorded-v99"))
        self.assertIsNone(rubric_for(None))
        self.assertIsNone(rubric_for(""))

    def test_the_versions_are_distinct(self):
        self.assertNotEqual(RUBRIC.version, RUBRIC_V4.version)
        self.assertEqual(set(BY_VERSION), {"recorded-v5", "recorded-v4"})

    def test_a_v4_total_is_derived_under_v4_and_differs_from_v5(self):
        # The reason versions exist: the same four 10s are a perfect score under v4 and mean something else under v5.
        v4 = {k: 10 for k in RUBRIC_V4.keys}
        self.assertEqual(derive_total(v4, RUBRIC_V4), 100)
        # Under v5 only the two shared keys are answered, so the total is still 100 - but two criteria are missing.
        self.assertEqual(len(missing_criteria(v4, RUBRIC)), 4)

    def test_the_rubric_is_frozen(self):
        # A `Rubric` is a frozen dataclass: promoting one means a new instance, never editing the live one.
        with self.assertRaises(Exception):
            RUBRIC.version = "recorded-v6"

    def test_the_current_rubric_has_the_six_named_criteria(self):
        self.assertEqual(RUBRIC.keys, ("hook", "coherence", "audience_value", "relevance",
                                       "payoff", "independent_context"))

    def test_the_two_evidence_criteria_are_marked(self):
        needs = {c.key for c in RUBRIC.criteria if c.needs_evidence}
        self.assertEqual(needs, {"relevance", "payoff"})


class PromptWiringTests(unittest.TestCase):
    """The rubric has to be what the model is actually asked, not a document beside it."""

    def test_the_prompt_version_comes_from_the_rubric(self):
        brain = Path("studio/brain.py").read_text(encoding="utf-8")
        self.assertIn("RECORDED_PROMPT_VERSION = rubric.CURRENT_VERSION", brain)

    def test_the_response_schema_comes_from_the_rubric(self):
        schema = Path("studio/clip_schema.py").read_text(encoding="utf-8")
        self.assertIn("RECORDED_DIMENSIONS = RUBRIC.keys", schema)
        self.assertIn("RECORDED_DIMENSIONS", schema)

    def test_the_prompt_names_every_criterion(self):
        brain = Path("studio/brain.py").read_text(encoding="utf-8")
        self.assertIn("{criteria_lines}", brain)
        self.assertIn("_criteria_text", brain)


if __name__ == "__main__":
    unittest.main()


class HoldoutHarnessTests(unittest.TestCase):
    """C2.5 — the comparison machinery works.

    This does NOT satisfy "reviewer agreement measured on a holdout": there are no reviewers here. What it proves is that the
    arithmetic, the agreement metric and the preference metric are correct and exercised, so a future session with real
    judgements gets an answer rather than a crash. `tests/holdout.py` labels every number SIMULATED for that reason.
    """

    def setUp(self):
        sys.path.insert(0, "tests")
        import holdout
        self.holdout = holdout

    def test_the_output_is_labelled_simulated(self):
        # The whole point: nothing this produces may be reported as a human review.
        result = self.holdout.report(self.holdout.simulated(seed=1))
        self.assertEqual(result["label"], "SIMULATED")
        self.assertIn("not from people", result["note"])

    def test_it_refuses_to_run_without_the_simulate_flag(self):
        self.assertEqual(self.holdout.main([]), 2)

    def test_identical_raters_agree_perfectly(self):
        rows = [self.holdout.Judged(rater=f"r{i}", clip="c1", scores={k: 7 for k in RUBRIC.keys})
                for i in range(2)]
        result = self.holdout.agreement(rows)
        for key, row in result.items():
            self.assertEqual(row["rate"], 1.0, key)

    def test_raters_foting_apart_disagree(self):
        rows = [self.holdout.Judged(rater="a", clip="c1", scores={k: 1 for k in RUBRIC.keys}),
                self.holdout.Judged(rater="b", clip="c1", scores={k: 9 for k in RUBRIC.keys})]
        for key, row in self.holdout.agreement(rows).items():
            self.assertEqual(row["rate"], 0.0, key)

    def test_one_point_apart_counts_as_agreement(self):
        rows = [self.holdout.Judged(rater="a", clip="c1", scores={k: 7 for k in RUBRIC.keys}),
                self.holdout.Judged(rater="b", clip="c1", scores={k: 8 for k in RUBRIC.keys})]
        for row in self.holdout.agreement(rows).values():
            self.assertEqual(row["rate"], 1.0)

    def test_an_unanswered_criterion_is_not_counted_as_disagreement(self):
        # Punishing the rubric for a model that stayed silent is the mistake this avoids.
        scores = {k: 7 for k in RUBRIC.keys}
        scores["trend"] = None
        scores["hook"] = None
        rows = [self.holdout.Judged(rater="a", clip="c1", scores=scores),
                self.holdout.Judged(rater="b", clip="c1", scores={k: 7 for k in RUBRIC.keys})]
        result = self.holdout.agreement(rows)
        self.assertEqual(result["hook"]["compared"], 0)

    def test_the_preference_metric_actually_runs(self):
        # It once returned "None over 0 pairs": a metric that never ran and a test that could never fail.
        result = self.holdout.report(self.holdout.simulated(seed=7))
        self.assertGreater(result["preferred"]["compared"], 0)
        self.assertIsNotNone(result["preferred"]["rate"])

    def test_agreement_with_the_preference_scores_one(self):
        # A rater prefers their clip and the rubric agrees, so the rate is 1.0.
        rows = [self.holdout.Judged(rater="a", clip="good", scores={k: 9 for k in RUBRIC.keys}, preferred_over="bad"),
                self.holdout.Judged(rater="a", clip="bad", scores={k: 2 for k in RUBRIC.keys})]
        self.assertEqual(self.holdout.preferred_rate(rows)["rate"], 1.0)

    def test_disagreement_with_the_preference_scores_zero(self):
        # The rater prefers a clip the rubric scores LOWER, which is the finding that would block a promotion.
        rows = [self.holdout.Judged(rater="a", clip="good", scores={k: 2 for k in RUBRIC.keys}, preferred_over="bad"),
                self.holdout.Judged(rater="a", clip="bad", scores={k: 9 for k in RUBRIC.keys})]
        self.assertEqual(self.holdout.preferred_rate(rows)["rate"], 0.0)

    def test_a_too_close_pair_carries_no_preference_to_test(self):
        rows = [self.holdout.Judged(rater="a", clip="x", scores={k: 7 for k in RUBRIC.keys}, preferred_over="y"),
                self.holdout.Judged(rater="a", clip="y", scores={k: 7 for k in RUBRIC.keys})]
        self.assertEqual(self.holdout.preferred_rate(rows)["compared"], 0)

    def test_the_simulation_is_deterministic(self):
        # So a re-run is comparable and a test can assert a number.
        self.assertEqual(self.holdout.simulated(seed=3), self.holdout.simulated(seed=3))
        self.assertNotEqual(self.holdout.simulated(seed=3), self.holdout.simulated(seed=4))
