"""A clip's score explains itself across four dimensions, and the total still orders clips the way it always did.

A single 0-100 number tells a creator nothing they can act on. OpusClip returns four named dimensions
(hook, coherence, connection, trend), each with its own critique, and they say the same thing in a way a
creator can fix. This is that idea over the score XOclip already has.

Rules this pins down:
  * the four sub-scores are 0-10 and the total stays 0-100, so existing thresholds and ordering survive;
  * the total is derived from the sub-scores, so the two can never drift apart;
  * a model that answers with only a total (or only sub-scores) is still accepted, because prompt changes roll out
    gradually and an unparseable clip is worse than an imperfect one;
  * the loudness fallback keeps its 50 sentinel and reports no dimensions, because no model judged it.
"""

import sys
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, ".")
from studio import brain

WORDS = [{"w": "fixture.", "s": float(i), "e": i + 0.5} for i in range(0, 40, 2)]
DIMENSIONS = ("hook", "coherence", "connection", "trend")


def clip(**overrides):
    base = {"start": 0, "end": 10, "payoff_end": 10, "score": 80, "category": "story",
            "hook": "THE REVEAL", "title": "A title", "description": "One line.",
            "hashtags": ["a"], "highlight_words": ["word"], "reason": "It lands."}
    base.update(overrides)
    return base


class ScoringDimensionTests(unittest.TestCase):
    def select(self, answers, *, max_clips=1):
        with patch.object(brain, "ask_ai", side_effect=answers):
            return brain.find_clips(WORDS, np.zeros(40), 40, min_len=4, max_len=12, max_clips=max_clips)

    # ---- the shape the API carries

    def test_four_sub_scores_and_critiques_are_carried(self):
        answer = clip(score=None, hook_score=8, coherence_score=7, connection_score=9, trend_score=6,
                      hook_comment="It opens on the question.",
                      coherence_comment="The setup pays off.",
                      connection_comment="A stranger follows it.",
                      trend_comment="Evergreen, not timely.")
        clips, _ = self.select([([answer], "fixture-model", 7)])
        self.assertEqual(len(clips), 1)
        got = clips[0]["dimensions"]
        self.assertEqual([got[name]["score"] for name in DIMENSIONS], [8, 7, 9, 6])
        self.assertEqual(got["hook"]["comment"], "It opens on the question.")

    def test_total_is_derived_from_the_sub_scores(self):
        answer = clip(score=None, hook_score=10, coherence_score=10, connection_score=10, trend_score=10)
        clips, _ = self.select([([answer], "fixture-model", 7)])
        self.assertEqual(clips[0]["score"], 100)

        answer = clip(score=None, hook_score=5, coherence_score=5, connection_score=5, trend_score=5)
        clips, _ = self.select([([answer], "fixture-model", 7)])
        self.assertEqual(clips[0]["score"], 50)

    def test_total_stays_in_the_documented_range(self):
        for raw in (-4, 0, 3, 8, 10, 44):
            with self.subTest(raw=raw):
                answer = clip(score=None, **{f"{name}_score": raw for name in DIMENSIONS})
                clips, _ = self.select([([answer], "fixture-model", 7)])
                self.assertTrue(0 <= clips[0]["score"] <= 100, clips[0]["score"])

    # ---- backwards compatibility: a rollout cannot break the old prompt

    def test_a_total_without_sub_scores_is_accepted(self):
        clips, _ = self.select([([clip(score=84)], "fixture-model", 7)])
        self.assertEqual(clips[0]["score"], 84)
        self.assertIsNone(clips[0]["dimensions"])

    def test_sub_scores_without_a_total_are_accepted(self):
        answer = clip(score=None, hook_score=9, coherence_score=9, connection_score=9, trend_score=9)
        clips, _ = self.select([([answer], "fixture-model", 7)])
        self.assertGreaterEqual(clips[0]["score"], 80)

    def test_nonsense_sub_scores_do_not_raise(self):
        answer = clip(score=None, hook_score="private detail", coherence_score=None,
                      connection_score="NaN", trend_score=[1, 2])
        clips, _ = self.select([([answer], "fixture-model", 7)])
        self.assertEqual(len(clips), 1)
        # G4.1: an answer with no usable sub-score AND no total was never judged, so the score is None rather than 0.
        # A 0 would rank it with the clips the model judged worthless, which is a different claim.
        self.assertIsNone(clips[0]["score"])
        self.assertIsNone(clips[0]["dimensions"])

    def test_an_explicit_zero_score_stays_zero(self):
        # The other half of the same distinction: 0 is an answer, and must not be turned into "absent".
        answer = clip(score=0)
        clips, _ = self.select([([answer], "fixture-model", 7)])
        self.assertEqual(clips[0]["score"], 0)
        self.assertIsNotNone(clips[0]["score"])

    # ---- comments are text from a model: bounded and link-free, like every other field

    def test_comments_are_shortened_and_stripped_of_links(self):
        long = "This is a very long critique. " * 40
        answer = clip(score=None, hook_score=8, coherence_score=8, connection_score=8, trend_score=8,
                      hook_comment="Visit https://example.com now " + long,
                      coherence_comment=long, connection_comment="see @someone", trend_comment=long)
        clips, _ = self.select([([answer], "fixture-model", 7)])
        for name in DIMENSIONS:
            comment = clips[0]["dimensions"][name]["comment"]
            self.assertNotIn("http", comment)
            self.assertNotIn("@", comment)
            self.assertLessEqual(len(comment), 240)

    # ---- ordering must not change

    def test_order_follows_the_derived_total(self):
        high = clip(start=0, end=6, payoff_end=6, score=None, hook_score=10, coherence_score=10,
                    connection_score=10, trend_score=10)
        low = clip(start=10, end=16, payoff_end=16, score=None, hook_score=2, coherence_score=2,
                   connection_score=2, trend_score=2)
        clips, _ = self.select([([low, high], "fixture-model", 7)], max_clips=2)
        self.assertEqual([c["score"] for c in clips], sorted([c["score"] for c in clips], reverse=True))
        self.assertEqual(clips[0]["score"], 100)

    # ---- the loudness fallback judged nothing, so it reports no dimensions

    def test_fallback_keeps_the_sentinel_and_claims_no_dimensions(self):
        db = np.zeros(40)
        db[10] = 100
        with patch.object(brain, "ask_ai", side_effect=RuntimeError("no provider")):
            clips, _ = brain.find_clips(WORDS, db, 40, min_len=4, max_len=12, max_clips=1)
        self.assertEqual([c["score"] for c in clips], [50])
        self.assertIsNone(clips[0]["dimensions"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
