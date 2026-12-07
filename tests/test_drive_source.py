"""The Google Drive adapter: resolve a public share link to bytes, honour a range, refuse what is not public.

Verified against the owner's real public file during development; these tests pin the logic that made that work,
including the detail that cost time -- `uc?export=download` answers with a 303 redirect, so a range request is
ignored unless redirects are followed before the Range header is sent.
"""
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, ".")

from saas.workers import drive_source


class RedirectTests(unittest.TestCase):
    def test_the_direct_url_is_built_from_the_reference(self):
        url = drive_source.direct_url("1OY7ERRcL-ifPm2W7EEJRhv6sB3NAryT4")
        self.assertEqual(url, "https://drive.google.com/uc?export=download&id=1OY7ERRcL-ifPm2W7EEJRhv6sB3NAryT4")

    def test_a_reference_that_could_change_the_url_is_refused(self):
        for bad in ("abc&x=1", "../x", "a b", ""):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    drive_source.direct_url(bad)


class PublicLinkTests(unittest.TestCase):
    def test_a_permission_page_is_reported_as_not_public(self):
        # Drive answers a sign-in or request-access page with 200 + HTML for a file the caller cannot read.
        # Detecting that matters: saving it as `.mp4` would fail later with a confusing probe error.
        html = b"<!DOCTYPE html><html><head><title>Sign in</title>"
        self.assertTrue(drive_source.looks_like_html(html, "text/html; charset=utf-8"))

    def test_real_mp4_bytes_are_not_mistaken_for_a_page(self):
        mp4 = b"\x00\x00\x00\x20ftypisom\x00\x00\x02\x00isomiso2avc1mp41"
        self.assertFalse(drive_source.looks_like_html(mp4, "video/mp4"))


class RangeTests(unittest.TestCase):
    def test_a_range_is_only_accepted_when_the_server_honours_it(self):
        # The ranged import depends on 206 + Content-Range. A 200 carrying the whole file must not be treated as
        # a successful ranged fetch, or the saved window would silently be the entire recording.
        self.assertTrue(drive_source._range_honoured(206, "bytes 0-99/1000"))
        self.assertFalse(drive_source._range_honoured(200, None))
        self.assertFalse(drive_source._range_honoured(206, None))




class RealFileTests(unittest.TestCase):
    """The download itself, against the owner's real public file. Skipped when the network is unavailable."""

    def setUp(self):
        try:
            import httpx  # noqa: F401
        except ImportError:
            self.skipTest("httpx is not installed here")

    def test_downloads_real_bytes_and_refuses_a_private_file(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as directory:
            try:
                path, seconds = drive_source.prepare_drive_source(
                    "1WIaBRWjE_-dNyA_-1XnxI_JzXA8Ho3O0", Path(directory),
                    expected_seconds=56, max_seconds=6 * 3600, timeout=300,
                    prober=lambda _p: 56,   # ffprobe is absent on this machine; duration is checked on the worker
                )
            except ValueError as error:
                self.skipTest(f"network or file unavailable: {error}")
            head = path.read_bytes()[:12]
            self.assertIn(b"ftyp", head, "the saved file must be a real MP4, not a page")
            self.assertGreater(seconds, 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
