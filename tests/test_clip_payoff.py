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

    def test_library_card_cut_preserves_the_door_opening(self):
        candidate = {"start": 45, "end": 59.46, "payoff_end": 70.26, "score": 80}
        clips, _, _ = self.select(candidate, max_len=30)
        self.assertEqual(len(clips), 1)
        clip = clips[0]
        spoken = " ".join(word["w"] for word in WORDS if clip["start"] <= word["s"] and word["e"] <= clip["end"])
        self.assertIn("A child in line asked whether a library card could open it.", spoken)
        self.assertIn("He found the note and opened the door.", spoken)
        self.assertLessEqual(round(clip["end"] - clip["start"], 2), 30)

    def test_corrected_topic_opening_keeps_its_payoff_and_clean_clip(self):
        sentences = [
            (22.8, 26.5, "The octopus has blue blood."),
            (27.8, 31.9, "Wombats leave cube shaped droppings."),
            (32.4, 37.6, "Their intestines have stiff and stretchy sections."),
            (38.2, 43.8, "The stiff sections form the corners."),
            (102.5, 105.5, "This shrimp stuns prey with a bubble."),
            (106.2, 111.5, "Its claw closes fast enough to make one."),
            (112.0, 119.4, "The bubble collapses and sends out a shock wave."),
        ]
        words = [{"s": start, "e": end, "w": sentence} for start, end, sentence in sentences]
        proposals = [
            {"start": 27.8, "end": 43.8, "payoff_end": 43.8, "score": 88},
            {"start": 102.5, "end": 119.4, "payoff_end": 119.4, "score": 90},
        ]
        with patch.object(brain, "ask_ai", return_value=(proposals, "fixture-model", 0)):
            clips, _ = brain.find_clips(words, [], 125, max_clips=3, min_len=15, max_len=30)
        self.assertEqual(len(clips), 2)
        wombat, shrimp = clips
        self.assertGreaterEqual(wombat["start"], 26.5)
        self.assertLessEqual(wombat["start"], 27.8)
        self.assertGreaterEqual(wombat["end"], 43.8)
        self.assertEqual((shrimp["start"], shrimp["end"]), (102.35, 119.75))
        for clip in clips:
            self.assertTrue(15 <= clip["end"] - clip["start"] <= 30)

    def test_invalid_payoffs_are_counted_by_reason(self):
        cases = [
            ({"start": 90, "end": 106, "score": 85}, "payoff_missing"),
            (dict(TOASTER, payoff_end="unknown"), "payoff_invalid_number"),
            (dict(TOASTER, payoff_end=True), "payoff_invalid_number"),
            (dict(TOASTER, payoff_end=89), "payoff_before_start"),
            (dict(TOASTER, payoff_end=301), "payoff_after_window"),
        ]
        for candidate, reason in cases:
            with self.subTest(candidate=candidate):
                clips, diagnostics, _ = self.select(candidate)
                self.assertEqual(clips, [])
                self.assertEqual(diagnostics["rejected"], {reason: 1})

    def test_model_can_copy_a_payoff_from_the_last_transcript_line(self):
        # The local transcript for the 41.935 s smoke audio ended at 41.96 s.
        words = [
            {"w": "The library owed him a repair fee.", "s": 22, "e": 23},
            {"w": "The child borrowed the cookbook.", "s": 26.2, "e": 29.4},
            {"w": "I asked what he wanted to make.", "s": 29.6, "e": 31.88},
            {"w": "He already knew how to make toast.", "s": 36.1, "e": 38.84},
            {"w": "He liked the way the book popped out.", "s": 39, "e": 41.96},
        ]
        prompts = []

        def echo_payoff(prompt, **kwargs):
            prompts.append(prompt)
            line = next(line for line in prompt.splitlines() if "the book popped out." in line)
            end = float(line.split("[end=")[1].split("]")[0])
            return [{"start": 26.2, "end": end, "payoff_end": end, "score": 82}], "fixture-model", 12

        with patch.object(brain, "ask_ai", side_effect=echo_payoff):
            clips, info = brain.find_clips(words, [], 41.935, min_len=15, max_len=30)
        self.assertIn("[end=41.93]", prompts[0])
        self.assertEqual(info["diagnostics"]["rejected"], {})
        self.assertEqual(clips[0]["end"], 41.93)
        self.assertEqual(words[-1]["e"], 41.96)

    def test_overlapping_windows_only_offer_complete_in_range_lines(self):
        words = [
            {"w": "first", "s": 1, "e": 1.5},
            {"w": "second", "s": 5, "e": 5.5},
            {"w": "third", "s": 10, "e": 10.5},
            {"w": "crossing", "s": 23, "e": 24.5},
            {"w": "next", "s": 26, "e": 26.5},
            {"w": "last", "s": 32, "e": 32.5},
        ]
        with (patch.multiple(brain, WINDOW_SEC=24, OVERLAP_SEC=8),
              patch.object(brain, "ask_ai", return_value=([], "fixture-model", 5)) as gateway):
            brain.find_clips(words, [], 40)
        first, second = [call.args[0] for call in gateway.call_args_list]
        self.assertNotIn("crossing", first)
        self.assertIn("[end=24.50] crossing", second)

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

    def test_clip_cap_and_duration_limits_preserve_payoffs(self):
        words, proposals = [], []
        for index, (length, score) in enumerate([(35, 99), (16, 86), (14, 80), (50, 95), (22, 90)]):
            start = index * 60
            end = start + length
            words.extend([
                {"w": "Setup.", "s": start, "e": start + 1},
                {"w": "Payoff.", "s": end - 1, "e": end},
            ])
            proposals.append({"start": start, "end": end, "payoff_end": end, "score": score})

        cases = [
            (3, 15, 30, [(86, 16.50), (80, 14.50), (90, 22.50)], 2, 0),
            (1, 15, 30, [(90, 22.50)], 2, 2),
            (3, 30, 60, [(99, 35.35), (95, 50.50)], 3, 0),
        ]
        for cap, minimum, maximum, expected, rejected, unevaluated in cases:
            with self.subTest(cap=cap, minimum=minimum, maximum=maximum):
                with patch.object(brain, "ask_ai", return_value=(proposals, "fixture-model", 12)) as gateway:
                    clips, info = brain.find_clips(words, [], 300, max_clips=cap, min_len=minimum, max_len=maximum)
                self.assertIn(f"Each clip is {minimum} to {maximum} seconds.", gateway.call_args.args[0])
                self.assertEqual([(clip["score"], round(clip["end"] - clip["start"], 2)) for clip in clips], expected)
                self.assertEqual(info["diagnostics"]["rejected"], {"payoff_outside_clip": rejected})
                self.assertEqual(info["diagnostics"]["ai_not_evaluated"], unevaluated)
                payoffs = {proposal["score"]: proposal["payoff_end"] for proposal in proposals}
                for clip in clips:
                    self.assertLessEqual(payoffs[clip["score"]], clip["end"])


if __name__ == "__main__":
    unittest.main()
