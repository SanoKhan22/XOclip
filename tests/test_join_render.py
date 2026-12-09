"""A clip made of more than one range of the source (Goals.md G3.2 / G3.3).

The editor can now cut a silence out: the document carries two segments, and the renderer joins them. This proves the join
with the real ffmpeg, because the filter graph is exactly the kind of thing that can look right in a unit test and fail
against the binary - the first version of this did, with "Simple and complex filtering cannot be used together" because
`loudnorm` was passed as `-af` on a stream already fed by `-filter_complex`.

Needs ffmpeg, so it runs in the container (`xoclip:preview`), not on a bare host.
"""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, ".")

HAVE_FFMPEG = shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None


def make_source(path: Path, seconds: int = 10):
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error",
         "-f", "lavfi", "-i", f"testsrc2=size=640x360:rate=30:duration={seconds}",
         "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}",
         "-c:v", "libx264", "-crf", "30", "-preset", "ultrafast", "-c:a", "aac", "-shortest", str(path)],
        check=True, capture_output=True)


def duration_of(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(path)],
                         check=True, capture_output=True, text=True)
    return float(json.loads(out.stdout)["format"]["duration"])


@unittest.skipUnless(HAVE_FFMPEG, "needs ffmpeg and ffprobe")
class JoinTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.work = Path(tempfile.mkdtemp(prefix="xoclip-join-"))
        cls.source = cls.work / "source.mp4"
        make_source(cls.source)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work, ignore_errors=True)

    def test_two_pieces_lose_exactly_the_cut_seconds(self):
        from studio import render

        out = self.work / "cut"
        clip = {"start": 0.0, "end": 6.0, "style": "clean", "layout": "crop", "captions": False,
                "pieces": [[0.0, 2.0], [4.0, 6.0]], "id": "cut", "hook": "", "highlight_words": []}
        render.render_clip(self.source, out, "cut", clip, [], 640, 360)
        # Two 2-second pieces joined: 4 seconds, with source 2-4 absent. The outer run would have been 6.
        self.assertAlmostEqual(duration_of(out / "cut.mp4"), 4.0, delta=0.4)

    def test_captions_on_a_joined_clip_use_the_output_clock(self):
        from studio import render

        out = self.work / "caps"
        words = [{"id": "a", "w": "FIRST", "s": 0.5, "e": 1.0},
                 {"id": "b", "w": "SECOND", "s": 2.5, "e": 3.0}]
        clip = {"start": 0.0, "end": 6.0, "style": "clean", "layout": "crop", "hook": "",
                "pieces": [[0.0, 2.0], [4.0, 6.0]], "id": "caps", "highlight_words": []}
        render.render_clip(self.source, out, "caps", clip, words, 640, 360)
        ass = (out / "caps.ass").read_text(encoding="utf-8")
        # The second word was mapped into output time by export.py; the renderer must not offset it again by the clip's
        # source start, which is what a single-range clip does.
        self.assertIn("SECOND", ass)
        seconds_lines = [line for line in ass.splitlines() if line.startswith("Dialogue:") and ",Cap," in line]
        self.assertTrue(any("0:00:02.5" in line for line in seconds_lines),
                        f"expected the second word around output 2.5 s, got {seconds_lines}")

    def test_the_audio_survives_the_join(self):
        from studio import render

        out = self.work / "audio"
        clip = {"start": 0.0, "end": 6.0, "style": "clean", "layout": "crop", "captions": False,
                "pieces": [[0.0, 2.0], [4.0, 6.0]], "id": "audio", "hook": "", "highlight_words": []}
        render.render_clip(self.source, out, "audio", clip, [], 640, 360)
        probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type",
                                "-of", "json", str(out / "audio.mp4")], check=True, capture_output=True, text=True)
        self.assertEqual(len(json.loads(probe.stdout)["streams"]), 1,
                         "a joined clip must still carry its audio - the graph maps [aud], not 0:a")


if __name__ == "__main__":
    unittest.main()
