"""G3.1.2: the proxy's identity and its ffmpeg command.

Two things decide whether this works in production:

- **The key must be content-addressed.** A creator who opens the same clip twice, or seeks around, must not trigger a
  second encode. Keying on the clip alone would also serve a stale proxy after a re-ingest of the source.
- **The command must be bounded.** 720p, a keyframe every second so seeking is cheap, and `-movflags +faststart` so the
  browser can start before the whole file arrives. Getting the faststart flag wrong makes a 15-second clip take as long
  to begin as it does to download.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.workers.proxy import proxy_key, proxy_command, PROXY_HEIGHT, KEYFRAME_SECONDS


class ProxyKeyTests(unittest.TestCase):
    def test_the_key_is_stable_for_the_same_inputs(self):
        first = proxy_key("ws-1", "att-1", "clip01", 3_930_000, 19_230_000, "etag-abc")
        second = proxy_key("ws-1", "att-1", "clip01", 3_930_000, 19_230_000, "etag-abc")
        self.assertEqual(first, second)

    def test_a_different_window_is_a_different_key(self):
        # Otherwise the first window encoded would be served for every trim.
        a = proxy_key("ws-1", "att-1", "clip01", 0, 5_000_000, "etag-abc")
        b = proxy_key("ws-1", "att-1", "clip01", 0, 9_000_000, "etag-abc")
        self.assertNotEqual(a, b)

    def test_a_different_source_etag_is_a_different_key(self):
        # A re-ingest of the same filename must not inherit the old proxy.
        a = proxy_key("ws-1", "att-1", "clip01", 0, 5_000_000, "etag-one")
        b = proxy_key("ws-1", "att-1", "clip01", 0, 5_000_000, "etag-two")
        self.assertNotEqual(a, b)

    def test_the_key_is_scoped_to_the_workspace(self):
        # The grant endpoint authorizes by prefix; a key outside the workspace prefix cannot be safely scoped.
        key = proxy_key("ws-1", "att-1", "clip01", 0, 5_000_000, "etag-abc")
        self.assertTrue(key.startswith("workspaces/ws-1/"), key)

    def test_the_key_records_the_window_so_it_can_be_debugged(self):
        key = proxy_key("ws-1", "att-1", "clip01", 3_930_000, 19_230_000, "etag-abc")
        self.assertIn("clip01", key)
        self.assertTrue(key.endswith(".mp4"), key)


class ProxyCommandTests(unittest.TestCase):
    def setUp(self):
        self.cmd = proxy_command("https://r2/source.mp4", "/tmp/out.mp4", 3_930_000, 19_230_000)

    def test_it_trims_to_the_window_rather_than_encoding_the_whole_source(self):
        joined = " ".join(self.cmd)
        self.assertIn("-ss", self.cmd)
        self.assertIn("3.930", joined)
        self.assertIn("-t", self.cmd)
        self.assertIn("15.300", joined)

    def test_it_is_capped_at_720p_and_never_upscales(self):
        joined = " ".join(self.cmd)
        self.assertIn("-vf", self.cmd)
        # The min() is what stops a 480p source being blown up to 720p and getting bigger for no detail.
        self.assertIn(f"min({PROXY_HEIGHT}", joined)

    def test_keeps_the_portrait_or_landscape_shape_it_is_given(self):
        # Forcing 1280x720 on a 9:16 clip letterboxes it, and every crop calculation afterwards would be wrong.
        joined = " ".join(self.cmd)
        # scale=-2 means "derive the width from the height, and keep it even" - an odd width with yuv420p fails.
        self.assertIn("scale=-2:", joined)
        self.assertNotIn("1280:720", joined)

    def test_it_is_web_playable(self):
        joined = " ".join(self.cmd)
        self.assertIn("+faststart", joined)
        self.assertIn("libx264", joined)
        self.assertIn("yuv420p", joined)

    def test_keyframes_are_dense_enough_to_seek(self):
        # A default 250-frame GOP means seeking drags through ten seconds of video before the first frame shows.
        joined = " ".join(self.cmd)
        self.assertIn(f"-g {KEYFRAME_SECONDS * 30}", joined)

    def test_audio_is_kept_and_compressed(self):
        joined = " ".join(self.cmd)
        self.assertIn("-c:a aac", joined)
        self.assertNotIn("-an ", joined + " ")

    def test_it_does_not_fail_on_a_source_whose_audio_is_missing(self):
        # Silence is better than a failed proxy for a screen recording with no audio track. The trailing '?' is what makes
        # the audio map optional; without it ffmpeg refuses the whole encode.
        self.assertIn("0:v:0", self.cmd)
        self.assertIn("0:a:0?", self.cmd)

    def test_overwrite_is_explicit_so_a_retry_does_not_hang_on_a_prompt(self):
        self.assertIn("-y", self.cmd)


if __name__ == "__main__":
    unittest.main(verbosity=2)
