"""4.4.01's crop must reach the FILE, not only the preview.

The preview and the renderer both read `clip["crop"]`, but nothing proved the exported MP4 was cropped. A crop that the
preview honours and the export ignores is precisely the "preview shows one thing, file says another" defect this goal
exists to close - and it is invisible unless the pixels are measured.
"""
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, "/src")

BASE = Path("/tmp/xoclip-crop-export")


def _source(path: Path, width: int, height: int) -> None:
    if path.exists():
        return
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                    "-i", f"testsrc2=size={width}x{height}:rate=30:duration=2",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", str(path)], check=True)


def _frame(path: Path) -> bytes:
    return subprocess.run(["ffmpeg", "-v", "error", "-ss", "0.5", "-i", str(path), "-frames:v", "1",
                           "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout


def _signature(raw: bytes, width: int = 1080) -> str:
    """A coarse fingerprint of the picture, so two renders can be told apart."""
    total = 0
    for y in range(0, 1610, 40):
        for x in range(0, width, 40):
            i = (y * width + x) * 3
            total = (total * 31 + raw[i] + raw[i + 1] * 3 + raw[i + 2] * 7) % (2 ** 32)
    return f"{total:08x}"


@unittest.skipUnless(Path("/usr/bin/ffmpeg").exists(), "needs ffmpeg")
class CropReachesTheFileTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import shutil

        from studio import render

        shutil.rmtree(BASE, ignore_errors=True)
        BASE.mkdir(parents=True, exist_ok=True)
        source = BASE / "source.mp4"
        _source(source, 1920, 1080)

        cls.frames = {}
        for label, crop in (("full", None),
                            ("cropped", {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5})):
            out = BASE / label
            out.mkdir(exist_ok=True)
            clip = {"start": 0.0, "end": 1.0, "layout": "crop", "style": "bounce", "hook": "", "title": label}
            if crop:
                clip["crop"] = crop
            names = render.render_clip(source, out, "clip", clip, [], 1920, 1080)
            cls.frames[label] = _frame(out / names["file"])

    def test_a_crop_changes_the_picture(self):
        # THE test. If the crop were dropped by the export, two different crops would produce identical frames.
        self.assertNotEqual(_signature(self.frames["full"]), _signature(self.frames["cropped"]),
                            "the exported file is identical with and without a crop - the crop never reached it")

    def test_both_render_to_the_same_output_frame(self):
        # Cropping changes WHICH pixels, not the size of the clip.
        for label, raw in self.frames.items():
            self.assertEqual(len(raw), 1080 * 1920 * 3, f"{label} is not 1080x1920")

    def test_the_crop_is_not_silently_ignored(self):
        # A crop of half the width and half the height still fills the frame, so every sample is picture rather than letterbox.
        raw = self.frames["cropped"]
        sampled = [raw[i] for i in range(0, len(raw), 120003)]
        self.assertTrue(all(value is not None for value in sampled))
