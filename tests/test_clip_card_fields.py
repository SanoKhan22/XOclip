"""Clip cards carry what a creator decides with.

G2.1 asks for duration, playback and edit status on the card. Duration is arithmetic over start/end that the server
already holds, so computing it in each client is duplicated logic that drifts. Edit status has to be honest: the EDL
does not exist yet (G2.3), so every card is `original` and nothing may imply an edit was saved.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.jobs import clip_card_extras


class ClipCardTests(unittest.TestCase):
    def test_duration_is_end_minus_start(self):
        self.assertAlmostEqual(clip_card_extras({"start": 10.0, "end": 42.5})["duration"], 32.5)

    def test_duration_never_goes_negative(self):
        # A malformed artifact should not report -5 s of video to a creator.
        self.assertEqual(clip_card_extras({"start": 50.0, "end": 45.0})["duration"], 0.0)

    def test_playback_ready_needs_a_size(self):
        self.assertTrue(clip_card_extras({"start": 0, "end": 10, "size": 1024})["playback_ready"])
        self.assertFalse(clip_card_extras({"start": 0, "end": 10, "size": 0})["playback_ready"])

    def test_edit_status_is_original_while_no_edl_exists(self):
        # G2.3 has not shipped, so claiming `edited` would be false and claiming `saved` would be worse.
        self.assertEqual(clip_card_extras({"start": 0, "end": 10, "size": 5})["edit_status"], "original")

    def test_missing_numbers_do_not_raise(self):
        extras = clip_card_extras({})
        self.assertEqual(extras["duration"], 0.0)
        self.assertFalse(extras["playback_ready"])
        self.assertEqual(extras["edit_status"], "original")


if __name__ == "__main__":
    unittest.main(verbosity=2)
