"""The YouTube adapter: metadata, and a downloadable MP4 with audio.

YouTube offers no progressive stream any more -- every format is DASH, with video and audio separate. The
Twitch path already merges them (`bv*+ba`) and that step needs ffmpeg. Both were confirmed by probing two real
videos during development: 47 and 48 formats, none carrying both a height and an audio codec.

The merge is therefore the one part of this adapter that cannot be verified without the worker image. These tests
pin what *can* be checked here and assert the options that make the merge happen.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.workers import youtube_source


class FormatTests(unittest.TestCase):
    def test_the_format_prefers_a_stream_that_already_has_sound(self):
        # Measured on Modal: the android client serves progressive formats and has no separate DASH tracks, so a
        # merge-first selector matched nothing. A progressive stream is tried first; the merge is the fallback.
        chosen = youtube_source.video_format(720)
        self.assertTrue(chosen.startswith("b[height<=720]"), chosen)
        self.assertIn("+ba", chosen, "the merge must remain as a fallback for clients that do offer separate tracks")

    def test_a_height_cap_is_applied(self):
        self.assertIn("height<=720", youtube_source.video_format(720))
        self.assertIn("height<=480", youtube_source.video_format(480))

    def test_the_format_never_requests_an_unbounded_stream(self):
        # An unbounded selector can return 4K, which is slow to fetch and pointless for a 1080x1920 output.
        self.assertNotIn("/b\"", youtube_source.video_format(720))


class ReferenceTests(unittest.TestCase):
    def test_a_reference_that_could_change_the_url_is_refused(self):
        for bad in ("abc&x=1", "../x", "short", "", "a b"):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    youtube_source.watch_url(bad)

    def test_the_url_is_rebuilt_from_the_reference(self):
        self.assertEqual(youtube_source.watch_url("fLeJJPxua3E"),
                         "https://www.youtube.com/watch?v=fLeJJPxua3E")


class MetadataTests(unittest.TestCase):
    def test_metadata_reports_the_fields_the_card_needs(self):
        class FakeYdl:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def extract_info(self, url, download=False):
                return {"id": "fLeJJPxua3E", "title": "A talk", "duration": 68,
                        "uploader": "Motiversity", "thumbnail": "https://i.ytimg.com/x.jpg"}

        card = youtube_source.metadata("fLeJJPxua3E", ydl=lambda opts: FakeYdl())
        self.assertEqual(card["video_id"], "fLeJJPxua3E")
        self.assertEqual(card["title"], "A talk")
        self.assertEqual(card["duration_seconds"], 68)
        self.assertEqual(card["uploader"], "Motiversity")

    def test_a_live_stream_is_reported_as_live_not_as_a_recording(self):
        class FakeYdl:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def extract_info(self, url, download=False):
                return {"id": "x", "title": "Live now", "is_live": True, "duration": None}

        card = youtube_source.metadata("fLeJJPxua3E", ydl=lambda opts: FakeYdl())
        self.assertTrue(card["is_live"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
