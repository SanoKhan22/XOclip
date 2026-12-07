"""YouTube cookie support: present, optional, and never required.

YouTube refuses a datacenter IP with "Sign in to confirm you're not a bot" on every download attempt, measured
over repeated probes. The durable fix is cookies from a signed-in account. This test pins the two properties that
matter for a feature that depends on an optional secret:

1. With no cookie file configured, the adapter behaves exactly as it does today. A missing secret must never break
   the other two providers or make the import path raise at startup.
2. With a cookie file, yt-dlp is told to use it. The path is passed as `cookiefile`, which is the option yt-dlp
   documents, rather than being smuggled in some other way.
"""
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, ".")

from saas.workers import youtube_source


class CookieOptionTests(unittest.TestCase):
    def test_no_cookie_file_means_no_cookiefile_option(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("XOCLIP_YOUTUBE_COOKIES", None)
            options = youtube_source.cookie_options()
        self.assertNotIn("cookiefile", options)

    def test_a_missing_file_is_ignored_rather_than_crashing(self):
        # A secret pointing at a path that does not exist is a misconfiguration, not a reason to fail every
        # import. Falling back to a plain attempt is the honest behaviour.
        with patch.dict(os.environ, {"XOCLIP_YOUTUBE_COOKIES": "/nonexistent/cookies.txt"}):
            options = youtube_source.cookie_options()
        self.assertNotIn("cookiefile", options)

    def test_an_existing_file_is_passed_to_ytdlp(self):
        import tempfile
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as handle:
            handle.write("# Netscape HTTP Cookie File\n")
            path = handle.name
        try:
            with patch.dict(os.environ, {"XOCLIP_YOUTUBE_COOKIES": path}):
                options = youtube_source.cookie_options()
            self.assertEqual(options.get("cookiefile"), path)
        finally:
            os.unlink(path)


if __name__ == "__main__":
    unittest.main(verbosity=2)
