"""Recorded clips are compared after snapping, with the strongest clips kept first."""
import sys
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, ".")
from studio import brain


WORDS = [{"w": "hello", "s": float(i), "e": i + 0.5} for i in range(0, 40, 2)]


def candidate(title, start, end, score):
    return {"title": title, "start": start, "end": end, "payoff_end": start + 0.25, "score": score}


def select(answers, **kwargs):
    with (patch.object(brain, "ask_ai", side_effect=[(answer, "test-model", 1) for answer in answers]),
          patch.object(brain, "_snap", side_effect=lambda c, *_, **_options: (c["start"], c["end"]))):
        clips, _ = brain.find_clips(WORDS, np.zeros(40), 40, min_len=1, **kwargs)
    return [c["title"] for c in clips]


class ClipOverlapTests(unittest.TestCase):
    def test_cutoff_checked_in_both_ranking_orders(self):
        for other, redundant in (((22, 32), False), ((11, 21), False), ((1, 11), True),
                                 ((3, 5), True), ((7.5, 17.5), False), ((7.49, 17.49), True)):
            for first_score, second_score in ((90, 60), (60, 90)):
                with self.subTest(other=other, scores=(first_score, second_score)):
                    first = candidate("first", 1, 11, first_score)
                    second = candidate("second", *other, second_score)
                    winner = "first" if first_score > second_score else "second"
                    expected = [winner] if redundant else ["first", "second"]
                    self.assertEqual(select([[second, first]]), expected)
        print("PASS the cutoff applies in both ranking orders")

    def test_invalid_spans_leave_room_for_a_valid_clip(self):
        self.assertEqual(select([[candidate("zero", 4, 4, 100), candidate("backwards", 4, 3, 90),
                                  candidate("valid", 4, 6, 70)]], max_clips=1), ["valid"])
        print("PASS invalid spans leave room for a valid clip")

    def test_equal_cutoff_with_decimal_timestamps(self):
        self.assertEqual(select([[candidate("earlier", 0.01, 10.01, 60),
                                  candidate("later", 6.51, 16.51, 90)]]), ["earlier", "later"])
        print("PASS exactly 35 percent overlap survives with decimal timestamps")

    def test_stronger_nested_clip_wins_across_selection_windows(self):
        with patch.multiple(brain, WINDOW_SEC=24, OVERLAP_SEC=8):
            self.assertEqual(select([[candidate("weaker", 10, 26, 60)],
                                     [candidate("stronger", 17, 21, 90)],
                                     [candidate("other moment", 34, 39, 70)]]),
                             ["stronger", "other moment"])
        print("PASS the stronger nested clip wins across selection windows")

    def test_selection_fills_quota_without_repeating_a_checkpointed_clip(self):
        saved = candidate("already queued", 0, 10, 80)
        self.assertEqual(select([[candidate("again", 0, 10, 90),
                                  candidate("fresh", 16, 24, 80)]], max_clips=1, existing=[saved]), ["fresh"])
        print("PASS a checkpointed clip does not take a slot from a fresh moment")

    def test_loudness_uses_same_cutoff_and_keeps_loudest_candidate(self):
        db = np.zeros(30)
        db[6], db[12], db[13], db[23] = 100, 90, 80, 70
        with (patch.object(brain, "ask_ai", side_effect=RuntimeError("AI unavailable")),
              patch.object(brain, "_snap", side_effect=lambda c, *_, **_options: (c["start"], c["end"]))):
            clips, _ = brain.find_clips(WORDS, db, 30, max_clips=2, min_len=1, max_len=10, log=lambda _: None)
        self.assertEqual([(c["start"], c["end"]) for c in clips], [(0, 10), (7, 17)])
        print("PASS loudness selection applies the same cutoff in peak order")

    def test_snap_keeps_candidates_on_their_side_of_block_boundary(self):
        block_words = [{"w": "hello", "s": float(i), "e": i + 0.5} for i in range(0, 20, 2)]
        block_words.append({"w": "finished.", "s": 19.5, "e": 20.0})
        answers = [[candidate("end of first block", 16, 25, 90)],
                   [candidate("start of next block", 0, 6, 90)]]
        with patch.object(brain, "ask_ai", side_effect=[(a, "test-model", 1) for a in answers]):
            first, _ = brain.find_clips(block_words, np.zeros(20), 20, min_len=4, max_len=10)
            second, _ = brain.find_clips(block_words, np.zeros(20), 20, min_len=4, max_len=10)
        self.assertEqual((len(first), len(second)), (1, 1))
        self.assertEqual((first[0]["end"], 20 + second[0]["start"]), (20, 20))
        print("PASS snapped clips stop at their recorded block boundary")


if __name__ == "__main__":
    unittest.main()
