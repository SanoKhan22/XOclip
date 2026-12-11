"""Goals.md 4.1.02, measured on a real MP4 rather than on a filter string.

Rendering a source through the engine and decoding a frame is the only way to know the FILE has the right arrangement.
`PreviewRenderParityTests` proves the chain contains the right filter, which is not the same claim as the artifact coming out
full-frame.

Which arrangement a frame has is measured as DETAIL - the mean absolute horizontal gradient in a band. A blurred fill leaves
that band far softer than the sharp foreground; a crop leaves it as sharp as anywhere else. Brightness does not distinguish
them, which is why the first version of this measurement was wrong: `testsrc2` is bright at the top either way.
"""
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, "/src")

BASE = Path("/tmp/xoclip-parity-test")


def _source(path: Path, width: int, height: int) -> None:
    # Regenerated every run. Caching it looked harmless and was not: a mutation to `geometry()` changes the RENDER, not the
    # source, so a reused source silently proved nothing - the first mutation run passed against a stale clip.
    if path.exists():
        path.unlink()
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                    "-i", f"testsrc2=size={width}x{height}:rate=30:duration=3",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", str(path)], check=True)


def _detail(raw: bytes, y0: int, y1: int, width: int = 1080) -> float:
    total = count = 0
    for y in range(y0, y1, 12):
        row = y * width
        for x in range(0, width - 8, 8):
            i = (row + x) * 3
            j = i + 12
            total += abs(raw[i] - raw[j]) + abs(raw[i + 1] - raw[j + 1]) + abs(raw[i + 2] - raw[j + 2])
            count += 1
    return total / count


@unittest.skipUnless(Path("/usr/bin/ffmpeg").exists(), "needs ffmpeg")
class RenderedCompositionTests(unittest.TestCase):
    frames: dict = {}

    @classmethod
    def setUpClass(cls):
        import shutil

        from studio import render

        # A clean directory EVERY run. A reused clip is the thing that made the first mutation run pass against a stale
        # artifact - the render's inputs changed but the file on disk did not.
        shutil.rmtree(BASE, ignore_errors=True)
        BASE.mkdir(parents=True, exist_ok=True)
        for label, (w, h) in (("square", (1080, 1080)), ("landscape", (1920, 1080))):
            source = BASE / f"{label}.mp4"
            _source(source, w, h)
            out = BASE / label
            out.mkdir(exist_ok=True)
            clip = {"start": 0.0, "end": 2.0, "layout": "blur", "style": "one", "hook": "", "title": label}
            names = render.render_clip(source, out, "clip", clip, [{"w": "one", "s": 0.1, "e": 0.8}], w, h)
            cls.frames[label] = out / names["file"]

    def _frame(self, label: str) -> bytes:
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", "1", "-i", str(self.frames[label]),
                              "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                             capture_output=True).stdout
        self.assertEqual(len(raw), 1080 * 1920 * 3, f"{label}: the frame is not 1080x1920")
        return raw

    def test_every_output_is_the_render_frame(self):
        # Whatever the source shape, the file is the 1080x1920 the editor previews into.
        for label in ("square", "landscape"):
            self._frame(label)

    def test_a_square_source_renders_full_frame(self):
        # THE discriminating case. A 9:16 source cannot show the bug: a fill of it comes out near-full-width, so the band is
        # almost the whole frame either way and the difference hides. A SQUARE source proves it - `crop` fills the frame,
        # while a fill would band the picture to the middle 1080 of 1920 and blur the top 420px. That is why the first version
        # of this test passed even with the bug reintroduced.
        raw = self._frame("square")
        top, middle = _detail(raw, 60, 300), _detail(raw, 880, 1120)
        self.assertGreater(top / middle, 0.55,
                           f"the top band is blurred ({top:.1f} vs {middle:.1f}) - the picture was composited twice")

    def test_a_landscape_source_renders_banded(self):
        raw = self._frame("landscape")
        top, middle = _detail(raw, 60, 300), _detail(raw, 880, 1120)
        self.assertLess(top / middle, 0.45,
                        f"the top band is sharp ({top:.1f} vs {middle:.1f}) - the fill is missing")


@unittest.skipUnless(Path("/usr/bin/ffmpeg").exists(), "needs ffmpeg")
class ResolutionTests(unittest.TestCase):
    """4.5.01's resolution/aspect selector: the chosen frame must reach the FILE.

    `render.render_clip` has accepted `frame_size` since G3.4.5 and nothing passed one, so every export was 1080x1920 no
    matter what the editor asked for. A selector without this path would be a control that changes nothing.
    """

    @classmethod
    def setUpClass(cls):
        import shutil

        from studio import render

        shutil.rmtree(BASE, ignore_errors=True)
        BASE.mkdir(parents=True, exist_ok=True)
        cls.source = BASE / "source.mp4"
        _source(cls.source, 1920, 1080)

    def _render(self, name: str, frame_size):
        from studio import render

        out = BASE / name
        out.mkdir(exist_ok=True)
        clip = {"start": 0.0, "end": 2.0, "layout": "blur", "style": "bounce", "hook": "", "title": name}
        names = render.render_clip(self.source, out, "clip", clip, [], 1920, 1080, frame_size=frame_size)
        path = out / names["file"]
        import json
        import subprocess

        probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                "stream=width,height", "-of", "json", str(path)], capture_output=True, text=True)
        stream = json.loads(probe.stdout)["streams"][0]
        return stream["width"], stream["height"]

    def test_a_square_profile_renders_square(self):
        self.assertEqual(self._render("square", (1080, 1080)), (1080, 1080))

    def test_a_landscape_profile_renders_landscape(self):
        self.assertEqual(self._render("wide", (1280, 720)), (1280, 720))

    def test_the_default_is_unchanged(self):
        # Every existing call site omits it, and none of them may move.
        self.assertEqual(self._render("default", None), (1080, 1920))
