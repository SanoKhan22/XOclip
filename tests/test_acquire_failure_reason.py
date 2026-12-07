"""A failure tells the creator which service failed, and why.

Before this, every provider's failure said "could not be fetched from Twitch" - including a YouTube video and a
Drive file. A person whose Drive link was private was told Twitch had failed.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.workers.acquire import _failed_reason


class FailureReasonTests(unittest.TestCase):
    def test_each_provider_names_itself(self):
        self.assertIn("Twitch", _failed_reason("twitch_vod", ValueError("x")))
        self.assertIn("YouTube", _failed_reason("youtube", ValueError("x")))
        self.assertIn("Drive", _failed_reason("google_drive", ValueError("x")))

    def test_a_bot_check_is_reported_as_temporary_not_as_a_bad_link(self):
        # Observed live: the worker was told to verify it was not a bot. That is a provider condition, and saying
        # "check your link" would send the person to fix something that is not broken.
        sentence = _failed_reason("youtube", ValueError("YouTube asked this server to verify it is not a bot. Try again later."))
        self.assertIn("bot", sentence)
        self.assertIn("Try again", sentence)

    def test_an_unknown_kind_still_gets_a_sentence(self):
        self.assertTrue(_failed_reason("something_new", ValueError("x")))


if __name__ == "__main__":
    unittest.main(verbosity=2)
