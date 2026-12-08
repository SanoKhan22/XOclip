"""G3.1.4: the CORS policy must allow what the compositor needs, and nothing more.

A policy that omits Range lets a video play but not seek. A policy that omits ExposeHeaders hides Content-Range, so the
browser cannot tell how large the file is and seeking stalls. Both failures look like playback bugs rather than policy.
"""
import sys
import unittest

sys.path.insert(0, ".")

from scripts.configure_r2_cors import policy


class CorsPolicyTests(unittest.TestCase):
    def setUp(self):
        self.rule = policy(["http://127.0.0.1:8769"])["CORSRules"][0]

    def test_reading_a_pixel_needs_the_origin_allowed(self):
        self.assertIn("http://127.0.0.1:8769", self.rule["AllowedOrigins"])

    def test_range_is_allowed_so_seeking_works(self):
        self.assertIn("Range", self.rule["AllowedHeaders"])

    def test_content_range_is_exposed_so_the_browser_knows_the_length(self):
        self.assertIn("Content-Range", self.rule["ExposeHeaders"])

    def test_only_read_methods_are_allowed(self):
        # A write method here would let any allowed origin overwrite a creator's footage.
        self.assertEqual(sorted(self.rule["AllowedMethods"]), ["GET", "HEAD"])

    def test_a_preflight_can_be_cached(self):
        # OpusClip sends no Max-Age and 49% of their API calls are preflights. This is the one place we can beat them.
        self.assertGreater(self.rule["MaxAgeSeconds"], 0)

    def test_the_policy_is_not_wildcarded(self):
        self.assertNotIn("*", self.rule["AllowedOrigins"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
