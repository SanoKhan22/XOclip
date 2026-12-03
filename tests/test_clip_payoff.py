"""Recorded clips preserve the end of the claimed payoff."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, ".")
from scripts.check_clip_selection_story import timed_words
from studio import brain


STORY = Path(__file__).parent / "fixtures" / "clip-selection-story.md"
WORDS = timed_words(STORY.read_text(encoding="utf-8"))
TOASTER = {"start": 90, "end": 106, "payoff_end": 111.49, "score": 85}


class ClipPayoffTests(unittest.TestCase):
    def select(self, candidate, **kwargs):
        with patch.object(brain, "ask_ai", return_value=([candidate], "fixture-model", 12)) as gateway:
            clips, info = brain.find_clips(WORDS, [], 300, **kwargs)
        return clips, info["diagnostics"], gateway.call_args

    def test_extends_early_end_to_finish_payoff(self):
        clips, _, call = self.select(TOASTER)
        self.assertEqual(len(clips), 1)
        spoken = [word["w"] for word in WORDS
                  if clips[0]["start"] <= word["s"] and word["e"] <= clips[0]["end"]]
        self.assertIn("since 1987.", " ".join(spoken))
        self.assertTrue(spoken[-1].endswith("."))
        self.assertGreaterEqual(clips[0]["end"], 111.49)
        self.assertIn("payoff_end", call.kwargs["schema"]["items"]["required"])

    def test_rejects_payoff_when_only_an_earlier_sentence_fits(self):
        clips, diagnostics, _ = self.select(TOASTER, max_len=19)
        self.assertEqual(clips, [])
        self.assertEqual(diagnostics["rejected"], {"payoff_outside_clip": 1})

    def test_missing_and_invalid_payoff_are_rejected(self):
        for candidate in ({"start": 90, "end": 106, "score": 85},
                          dict(TOASTER, payoff_end=89), dict(TOASTER, payoff_end=301)):
            with self.subTest(candidate=candidate):
                clips, diagnostics, _ = self.select(candidate)
                self.assertEqual(clips, [])
                self.assertEqual(diagnostics["rejected"], {"invalid_payoff": 1})

    def test_payoff_extension_is_checked_against_existing_clips(self):
        clips, diagnostics, _ = self.select(TOASTER, existing=[{"start": 106, "end": 116}])
        self.assertEqual(clips, [])
        self.assertEqual(diagnostics["rejected"], {"overlap": 1})

    def test_pre_roll_and_tail_fit_inside_maximum_duration(self):
        clips, _, _ = self.select(dict(TOASTER, end=120, payoff_end=119.46), max_len=29.7)
        self.assertEqual(len(clips), 1)
        self.assertEqual(round(clips[0]["end"] - clips[0]["start"], 2), 29.7)

    def test_equal_duration_settings_keep_existing_one_second_tolerance(self):
        clips, _, _ = self.select(TOASTER, min_len=22, max_len=22)
        self.assertEqual(len(clips), 1)
        duration = round(clips[0]["end"] - clips[0]["start"], 2)
        self.assertTrue(21 <= duration <= 22)


if __name__ == "__main__":
    unittest.main()
