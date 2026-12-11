"""G4.1 — the four-dimension breakdown survives the whole pipeline.

The defect this closes: `delivery.upload_clips` carried an inline allowlist of fields from the worker's clip dictionary to
the artifact row, and that tuple omitted `dimensions`. So the brain computed the four sub-scores, `_tidy` put them on the
clip, the scratch metadata kept them — and delivery dropped them. The column existed from migration 0022 and nothing ever
filled it.

Two further claims the goal makes about the same area, both tested here:

* **"Missing" and "zero" are different states.** A clip the model never judged is not a clip it judged worthless.
* **A sparse breakdown is not an absent one.** Three of four dimensions is a real judgement.

These are pure functions with no storage, network or framework imports, which is why they can be tested on a plain Python
install. The bug that prompted them lived in a module that needs boto3.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

from saas.workers.clip_metadata import (
    BREAKDOWN_ABSENT,
    BREAKDOWN_COMPLETE,
    BREAKDOWN_SPARSE,
    CARRIED_FIELDS,
    breakdown_state,
    clip_metadata,
    normalise_breakdown,
    rank_key,
    score_of,
)

COMPLETE = {name: {"score": 7, "comment": f"{name} is fine"} for name in
            ("hook", "coherence", "connection", "trend")}


class CarriedFieldTests(unittest.TestCase):
    """C1.1 — the fields the worker produces are the fields the row receives."""

    def test_dimensions_are_carried(self):
        # The exact omission that made the column permanently empty.
        self.assertIn("dimensions", CARRIED_FIELDS)

    def test_a_worker_clip_keeps_its_breakdown(self):
        clip = {"id": "c1", "score": 72, "dimensions": COMPLETE, "reason": "good hook"}
        carried = clip_metadata(clip)
        self.assertEqual(carried["dimensions"], COMPLETE)
        self.assertEqual(carried["score"], 72)

    def test_a_field_the_worker_did_not_produce_is_absent_rather_than_null(self):
        # "key missing" and "key present and null" are different, and only the first survives to the API as a distinction.
        carried = clip_metadata({"id": "c1", "score": 50})
        self.assertNotIn("dimensions", carried)
        self.assertIn("score", carried)

    def test_unrelated_keys_are_not_stored(self):
        carried = clip_metadata({"id": "c1", "file": "c1.mp4", "key": "s3://x", "score": 50})
        self.assertEqual(set(carried), {"score"})

    def test_the_allowlist_is_the_documented_one(self):
        # Every carried name must be a column the artifact row can accept. A name added here without a column is a
        # runtime failure in the worker rather than a silent drop, which is the right way round.
        for name in CARRIED_FIELDS:
            self.assertIsInstance(name, str)
        self.assertIn("selection_model", CARRIED_FIELDS)
        self.assertIn("selection_prompt", CARRIED_FIELDS)


class BreakdownStateTests(unittest.TestCase):
    """C1.2 — absent, sparse and complete are three states, not two."""

    def test_no_breakdown_is_absent(self):
        for nothing in (None, {}, [], "nonsense", {"hook": "not a dict"}):
            self.assertEqual(breakdown_state(nothing), BREAKDOWN_ABSENT, repr(nothing))

    def test_one_dimension_is_sparse(self):
        self.assertEqual(breakdown_state({"hook": {"score": 8}}), BREAKDOWN_SPARSE)

    def test_three_of_four_is_sparse_not_absent(self):
        # A model that answered three dimensions said something real; reporting it as absent throws that away.
        partial = {k: v for k, v in list(COMPLETE.items())[:3]}
        self.assertEqual(breakdown_state(partial), BREAKDOWN_SPARSE)

    def test_all_four_is_complete(self):
        self.assertEqual(breakdown_state(COMPLETE), BREAKDOWN_COMPLETE)

    def test_a_zero_sub_score_is_a_real_judgement(self):
        # The distinction the goal asks for, at sub-score level: 0 means "judged badly", not "not judged".
        self.assertEqual(breakdown_state({"hook": {"score": 0}}), BREAKDOWN_SPARSE)
        self.assertEqual(normalise_breakdown({"hook": {"score": 0}}), {"hook": {"score": 0, "comment": ""}})

    def test_a_non_numeric_sub_score_is_dropped(self):
        self.assertEqual(breakdown_state({"hook": {"score": "great"}}), BREAKDOWN_ABSENT)

    def test_a_boolean_is_not_a_score(self):
        # `True` is an `int` in Python, so it would sail through a naive isinstance check.
        self.assertEqual(breakdown_state({"hook": {"score": True}}), BREAKDOWN_ABSENT)

    def test_sub_scores_are_clamped_to_their_range(self):
        self.assertEqual(normalise_breakdown({"hook": {"score": 99}})["hook"]["score"], 10)
        self.assertEqual(normalise_breakdown({"hook": {"score": -5}})["hook"]["score"], 0)

    def test_unknown_dimension_names_are_dropped(self):
        cleaned = normalise_breakdown({"hook": {"score": 5}, "vibes": {"score": 9}})
        self.assertEqual(set(cleaned), {"hook"})


class ScoreTests(unittest.TestCase):
    """C1.2 — a missing total is not a zero total."""

    def test_an_unjudged_clip_has_no_score(self):
        self.assertIsNone(score_of({}))
        self.assertIsNone(score_of({"score": None}))

    def test_a_zero_score_is_a_zero(self):
        self.assertEqual(score_of({"score": 0}), 0)

    def test_the_total_is_clamped(self):
        self.assertEqual(score_of({"score": 250}), 100)
        self.assertEqual(score_of({"score": -3}), 0)

    def test_a_non_numeric_score_is_missing_rather_than_zero(self):
        self.assertIsNone(score_of({"score": "high"}))

    def test_an_unjudged_clip_ranks_below_every_judged_one(self):
        # The consequence of the distinction: writing 0 for an unjudged clip would bury it as if it had been judged
        # terrible, which is a different claim.
        clips = [{"id": "unjudged", "start": 1.0}, {"id": "bad", "score": 0, "start": 2.0}]
        ordered = sorted(clips, key=rank_key, reverse=True)
        self.assertEqual([c["id"] for c in ordered], ["bad", "unjudged"])

    def test_ranking_is_deterministic(self):
        clips = [{"id": "b", "score": 50, "start": 1.0}, {"id": "a", "score": 50, "start": 1.0}]
        first = [c["id"] for c in sorted(clips, key=rank_key, reverse=True)]
        second = [c["id"] for c in sorted(list(reversed(clips)), key=rank_key, reverse=True)]
        self.assertEqual(first, second)

    def test_higher_scores_rank_first(self):
        clips = [{"id": "low", "score": 30, "start": 0.0}, {"id": "high", "score": 90, "start": 5.0}]
        self.assertEqual([c["id"] for c in sorted(clips, key=rank_key, reverse=True)], ["high", "low"])


class DeliveryWiringTests(unittest.TestCase):
    """The fix has to be in the module that drops the field, not only in the helper it calls."""

    def setUp(self):
        self.delivery = Path("saas/workers/delivery.py").read_text(encoding="utf-8")

    def test_delivery_uses_the_shared_allowlist(self):
        self.assertIn("clip_metadata(clip)", self.delivery)

    def test_the_inline_tuple_that_omitted_dimensions_is_gone(self):
        # Left as a regression check: the original code was an inline tuple listing ten field names.
        self.assertNotIn('"selection_prompt")}', self.delivery)


if __name__ == "__main__":
    unittest.main()


class ProvenanceTests(unittest.TestCase):
    """G4.1 — a score says which rubric produced it and when.

    `selection_model` and `selection_prompt` already recorded which model and rubric version, so a ranking could be
    explained. The missing half was WHEN: without it the two cannot be tied to a rubric revision live on a given day, and two
    scores cannot be compared with any confidence about what changed between them.
    """

    def test_the_scored_at_field_travels(self):
        self.assertIn("scored_at", CARRIED_FIELDS)

    def test_the_model_and_rubric_version_still_travel(self):
        self.assertIn("selection_model", CARRIED_FIELDS)
        self.assertIn("selection_prompt", CARRIED_FIELDS)

    def test_the_column_is_nullable_so_old_clips_are_not_rejected(self):
        sql = Path("saas/data/migrations/0035_clip_scored_at.sql").read_text(encoding="utf-8")
        self.assertIn("ADD COLUMN scored_at timestamptz", sql)
        self.assertNotIn("NOT NULL", sql)
        # No default: inventing a time from the migration run would claim precision the row never had.
        self.assertNotIn("DEFAULT", sql)

    def test_the_worker_stamps_it_when_the_judgement_arrives(self):
        # Stamped at scoring, not at delivery, so a retry or a slow upload does not move the time the score was produced.
        recorded = Path("studio/recorded.py").read_text(encoding="utf-8")
        self.assertIn("scored_at=", recorded)

    def test_the_publish_statement_writes_it(self):
        artifacts = Path("saas/data/artifacts.py").read_text(encoding="utf-8")
        self.assertIn("scored_at", artifacts)
        self.assertIn("%(scored_at)s", artifacts)

    def test_ci_runs_the_migration_on_both_paths(self):
        # Both paths now GLOB the migration directory rather than naming files, so this asserts the stronger property:
        # every migration exists on disk and both paths iterate over all of them. Naming `0035` was the weaker check that
        # let 0026-0032 go unapplied.
        ci = Path(".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.assertIn("for f in saas/data/migrations/*.sql", ci, "the clean path must discover migrations")
        self.assertGreaterEqual(ci.count("saas/data/migrations/0*.sql"), 1, "the upgrade path must discover them too")
        self.assertTrue(Path("saas/data/migrations/0035_clip_scored_at.sql").exists())
