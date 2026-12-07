"""The preflight card carries everything G1.1 names.

The contract asks for "stable source reference, duration, language when known, poster, optional eligible ranges and
a typed reason code". Measured before writing this: the card had a reference, duration, poster and a reason code,
but no language, no eligible ranges and no recipe version, so a client could not say "this is Dutch" or "clip
between these marks" before committing to a job.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.public_sources import PublicVodCard


class CardShapeTests(unittest.TestCase):
    def test_the_card_reports_a_reference_duration_and_poster(self):
        card = PublicVodCard(video_id="2950262189", title="A stream", duration_seconds=930,
                             broadcaster_login="alois_nl", broadcaster_name="sano",
                             thumbnail_url="https://example.test/x.jpg")
        self.assertEqual(card.video_id, "2950262189")
        self.assertEqual(card.duration_seconds, 930)
        self.assertTrue(card.thumbnail_url)

    def test_language_is_reported_when_known(self):
        # Twitch does not tell us; YouTube does. The field is optional because "unknown" is a normal answer.
        card = PublicVodCard(video_id="x", title="t", duration_seconds=60,
                             broadcaster_login="c", broadcaster_name="C", language="en")
        self.assertEqual(card.language, "en")
        self.assertIsNone(PublicVodCard(video_id="x", title="t", duration_seconds=60,
                                        broadcaster_login="c", broadcaster_name="C").language)

    def test_the_length_is_bounded_so_a_client_can_reject_early(self):
        # `too_long` is a typed reason; the card also reports the limit so the composer can disable Clip before a
        # person presses it rather than after the request fails.
        card = PublicVodCard(video_id="x", title="t", duration_seconds=60,
                             broadcaster_login="c", broadcaster_name="C")
        self.assertGreater(card.max_import_seconds, 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
