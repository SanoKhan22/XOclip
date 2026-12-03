"""A recorded selection explains the outcome without returning private content."""
import sys
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, ".")
from studio import ai, brain


WORDS = [{"w": "fixture.", "s": float(i), "e": i + 0.5} for i in range(0, 40, 2)]


class ClipSelectionDiagnosticsTests(unittest.TestCase):
    def select(self, answers, *, words=WORDS, db=None, max_clips=1):
        with patch.object(brain, "ask_ai", side_effect=answers) as gateway:
            clips, selection = brain.find_clips(words, np.zeros(40) if db is None else db, 40,
                                                min_len=4, max_len=12, max_clips=max_clips,
                                                log=lambda message: self.assertNotIn("private detail", message))
        return clips, selection["diagnostics"], gateway.call_count

    def test_no_speech_and_short_transcript_skip_provider(self):
        for words in ([], WORDS[:2]):
            with self.subTest(words=len(words)):
                _, diagnostics, calls = self.select([], words=words)
                self.assertEqual(calls, 0)
                self.assertEqual(diagnostics["word_count"], len(words))
                self.assertEqual(diagnostics["windows_attempted"], 0)

    def test_empty_success_is_distinct_from_malformed_response(self):
        clips, counts, _ = self.select([([], "fixture-model", 7)])
        self.assertEqual(clips, [])
        self.assertEqual(counts["method"], "ai")
        self.assertEqual(counts["windows_empty"], 1)
        self.assertEqual(counts["ai_proposed"], 0)
        _, counts, _ = self.select([({"unexpected": "private detail"}, "fixture-model", 7)])
        self.assertEqual(counts["windows_malformed"], 1)
        self.assertEqual(counts["windows_empty"], 0)

    def test_invalid_json_and_provider_failure_are_distinct(self):
        db = np.zeros(40)
        db[10] = 100
        for error, field in ((ai.InvalidAIResponse, "windows_malformed"), (RuntimeError, "windows_failed")):
            with self.subTest(error=error):
                clips, counts, _ = self.select([error("private detail")], db=db)
                self.assertEqual(counts[field], 1)
                self.assertEqual(counts["method"], "loudness")
                self.assertEqual(counts["fallback_evaluated"], 1)
                self.assertEqual([clip["score"] for clip in clips], [50])

    def test_rejections_include_bad_timestamps_duration_and_overlap(self):
        answers = [[{"start": "private detail", "end": 10, "score": 99},
                    {"start": 80, "end": 90, "payoff_end": 85, "score": 98},
                    {"start": 12, "end": 11, "payoff_end": 12.25, "score": 97},
                    {"start": 0, "end": 8, "payoff_end": 0.25, "score": 95},
                    {"start": 2, "end": 9, "payoff_end": 2.25, "score": 90},
                    {"start": 22, "end": 28, "payoff_end": 22.25, "score": 80}]]
        clips, counts, _ = self.select([(answer, "fixture-model", 12) for answer in answers], max_clips=2)
        self.assertEqual(counts["ai_proposed"], 6)
        self.assertEqual(counts["accepted"], 2)
        self.assertEqual(counts["rejected"], {"invalid_timestamp": 1, "outside_window": 1,
                                             "bounds_or_duration": 1, "overlap": 1})
        self.assertEqual([(clip["start"], clip["end"], clip["score"]) for clip in clips],
                         [(0, 8.85, 95), (21.85, 28.85, 80)])
        self.assertNotIn("private detail", str(counts))

    def test_clip_limit_leaves_other_proposals_unevaluated(self):
        clips, counts, _ = self.select([([{"start": 0, "end": 8, "payoff_end": 0.25, "score": 80},
                                           {"start": 22, "end": 28, "payoff_end": 22.25, "score": 90}], "fixture-model", 12)])
        self.assertEqual([clip["score"] for clip in clips], [90])
        self.assertEqual(counts["ai_not_evaluated"], 1)
        self.assertEqual(counts["rejected"], {})

    def test_one_empty_window_does_not_hide_another_windows_candidates(self):
        with patch.multiple(brain, WINDOW_SEC=24, OVERLAP_SEC=8):
            clips, counts, calls = self.select([([], "fixture-model", 7),
                                                ([{"start": 24, "end": 30, "payoff_end": 24.25, "score": 90}], "fixture-model", 12),
                                                ([], "fixture-model", 7)])
        self.assertEqual(calls, 3)
        self.assertEqual(counts["windows_empty"], 2)
        self.assertEqual(counts["windows_succeeded"], 3)
        self.assertEqual(counts["accepted"], len(clips))


if __name__ == "__main__":
    unittest.main()
