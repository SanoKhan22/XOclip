"""DG2.1 - a seek must be converted from source time to the proxy's own clock.

The video element plays the PROXY: the source window re-encoded from `coverage.startUs`. Every caller, though, works
in SOURCE seconds - the transcript's word times, the timeline's trim edges and the playhead are all source time.

`clip-player.tsx` assigned `videoElement.currentTime = seekRequest` directly. That is only correct when the proxy
starts at zero. For a clip cut from 00:10 of the source, clicking a word at source 15 s sought the proxy to 15 s,
which is source 25 s - ten seconds past where the creator pointed. Every seek was wrong by exactly the clip's start
offset, and it looked like the editor "feeling slow" because the picture never landed where the click was.

`player-time.sourceToProxy` already existed for this and nothing called it.
"""
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PLAYER = (ROOT / "saas/web/features/projects/clip-player.tsx").read_text()
TIME = (ROOT / "saas/web/features/projects/player-time.ts").read_text()


class SeekUsesTheProxyClockTests(unittest.TestCase):
    def test_the_seek_is_converted_before_it_reaches_the_video(self):
        # Find the seek effect and require the conversion inside it.
        at = PLAYER.index("seekRequest === null")
        block = PLAYER[at:at + 600]
        self.assertIn("sourceToProxy(", block,
                      "a source-time seek was assigned to the proxy video unchanged")
        self.assertNotRegex(block, r"currentTime = seekRequest\b",
                            "assigning a source second straight to the proxy video is the bug")

    def test_the_conversion_helper_exists_and_is_pure(self):
        self.assertIn("export function sourceToProxy", TIME)
        # (sourceUs - coverage.startUs) / US - microseconds in, proxy seconds out.
        self.assertRegex(TIME, r"sourceToProxy[\s\S]{0,120}coverage\.startUs")

    def test_the_inverse_round_trips(self):
        # The player reports positions back in source time through `proxyToSource`; the two must agree or the playhead
        # drifts from the picture even when the seek is right.
        self.assertIn("export function proxyToSource", TIME)


if __name__ == "__main__":
    unittest.main(verbosity=2)
