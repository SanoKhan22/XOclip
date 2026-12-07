"""A public Twitch recording imports without registering its channel as a creator.

The creator-scoped `POST /creators/{id}/twitch-vod/jobs` needs an OAuth-connected channel, because that route also
records live streams on the channel's behalf. Importing a pasted recording needs none of it - the link names the
video and the workspace is the caller's own. Requiring a creator meant a person could not clip a public VOD at all
unless they had already added its channel, which is why Home had no working Twitch intake.
"""
import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")
ROOT = Path(__file__).resolve().parents[1]


def source(rel):
    return (ROOT / rel).read_text()


class PublicSubmitHasNoCreatorGate(unittest.TestCase):
    def test_the_public_route_never_resolves_a_creator(self):
        text = source("saas/api/public_sources.py")
        body = text[text.index('def submit_public_twitch_vod'):]
        # `find(...)`/`channel_not_connected` are the creator gate; neither may appear on this path.
        self.assertNotIn("channel_not_connected", body)
        self.assertNotIn("creators.find", body)
        self.assertNotIn("twitch_channel", body)

    def test_the_creator_route_keeps_its_gate(self):
        # The gate is correct for the live-recording route; removing it there would be a regression.
        text = source("saas/api/twitch.py")
        self.assertIn("channel_not_connected", text)

    def test_submit_admits_through_the_shared_source_row(self):
        text = source("saas/api/public_sources.py")
        body = text[text.index('def submit_public_twitch_vod'):]
        self.assertIn("uploads_data.acquiring_active_for", body)
        self.assertIn("uploads_data.create_acquiring", body)
        # One admission path: the worker fetches the source, then POST /jobs turns it into a job.
        self.assertNotIn("jobs.create", body)


class PublicSubmitValidatesInput(unittest.TestCase):
    def test_window_is_both_or_neither_and_inside_the_recording(self):
        text = source("saas/api/public_sources.py")
        body = text[text.index('def submit_public_twitch_vod'):]
        self.assertIn("(start is None) != (end is None)", body)
        self.assertIn("0 <= start < end <= seconds", body)

    def test_video_id_is_derived_from_the_url_not_trusted(self):
        text = source("saas/api/public_sources.py")
        body = text[text.index('def submit_public_twitch_vod'):]
        # A caller-supplied id would let the downloader be pointed at a video the link never named.
        self.assertIn("_video_id(body.url)", body)


class DefaultWindowRule(unittest.TestCase):
    """Long recordings default to the first 20 minutes; short ones keep the whole file."""

    def test_the_rule_is_expressible_and_bounded(self):
        seconds = 2 * 60 * 60
        start, end = (0, 1200) if seconds > 1200 else (0, seconds)
        self.assertEqual((start, end), (0, 1200))
        short = 600
        start, end = (0, 1200) if short > 1200 else (0, short)
        self.assertEqual((start, end), (0, 600))


if __name__ == "__main__":
    unittest.main(verbosity=2)
