"""Every supported link is identified by one provider-neutral entry point.

G1.3 asks for YouTube, Drive, Zoom and Vimeo beside Twitch. Before any of them can be fetched they have to be
recognised, and the recognition has to be strict: the downloader must never be handed a URL a browser supplied.
Today `twitch.py` builds `https://www.twitch.tv/videos/<id>` itself and `twitch_source.py` refuses anything that
is not a bare numeric id. These tests pin the same discipline for the whole set.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.data.sources import MediaSource, SourceKind, identify, media_url


class IdentifyTests(unittest.TestCase):
    def test_twitch_video_forms(self):
        for link in (
            "https://www.twitch.tv/videos/2950262189",
            "https://twitch.tv/videos/2950262189?t=30s",
            "https://www.twitch.tv/videos/2950262189/",
            "2950262189",
        ):
            with self.subTest(link=link):
                got = identify(link)
                self.assertIsNotNone(got, link)
                self.assertIs(got.kind, SourceKind.twitch_vod)
                self.assertEqual(got.ref, "2950262189")

    def test_youtube_forms(self):
        for link in (
            "https://www.youtube.com/watch?v=fLeJJPxua3E",
            "https://youtu.be/fLeJJPxua3E",
            "https://youtu.be/fLeJJPxua3E?si=uB8fzAVbWRJBDTtp",
            "https://www.youtube.com/shorts/fLeJJPxua3E",
            "https://m.youtube.com/watch?v=fLeJJPxua3E",
        ):
            with self.subTest(link=link):
                got = identify(link)
                self.assertIsNotNone(got, link)
                self.assertIs(got.kind, SourceKind.youtube)
                self.assertEqual(got.ref, "fLeJJPxua3E")

    def test_drive_forms(self):
        for link in (
            "https://drive.google.com/file/d/1OY7ERRcL-ifPm2W7EEJRhv6sB3NAryT4/view?usp=sharing",
            "https://drive.google.com/file/d/1OY7ERRcL-ifPm2W7EEJRhv6sB3NAryT4/view",
            "https://drive.google.com/open?id=1OY7ERRcL-ifPm2W7EEJRhv6sB3NAryT4",
        ):
            with self.subTest(link=link):
                got = identify(link)
                self.assertIsNotNone(got, link)
                self.assertIs(got.kind, SourceKind.google_drive)
                self.assertEqual(got.ref, "1OY7ERRcL-ifPm2W7EEJRhv6sB3NAryT4")

    def test_unknown_links_are_refused_not_guessed(self):
        for link in (
            "https://example.com/video.mp4",
            "https://www.youtube.com/playlist?list=PL123",
            "https://drive.google.com/drive/folders/abc",
            "https://vimeo.com/123456789",
            "not a url",
            "",
        ):
            with self.subTest(link=link):
                self.assertIsNone(identify(link), link)

    def test_a_live_channel_is_not_a_recording(self):
        # Goals 03a: a channel link is a live page, not a recording to clip.
        for link in ("https://www.twitch.tv/shroud", "https://www.youtube.com/@Motiversity"):
            with self.subTest(link=link):
                self.assertIsNone(identify(link), link)


class MediaUrlTests(unittest.TestCase):
    """The URL given to the downloader is built here, never taken from the browser."""

    def test_urls_are_reconstructed_from_the_reference(self):
        cases = {
            MediaSource(SourceKind.twitch_vod, "2950262189"): "https://www.twitch.tv/videos/2950262189",
            MediaSource(SourceKind.youtube, "fLeJJPxua3E"): "https://www.youtube.com/watch?v=fLeJJPxua3E",
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                self.assertEqual(media_url(source), expected)

    def test_a_malicious_reference_cannot_escape_the_built_url(self):
        # The ref is inserted into the URL, so anything that could break out of it must be refused at construction.
        for bad in ("../../evil", "2950262189?x=1", "a b", "2950262189#frag"):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    MediaSource(SourceKind.twitch_vod, bad)


if __name__ == "__main__":
    unittest.main(verbosity=2)
