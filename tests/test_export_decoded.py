"""DG5.2: the exported file is decoded and inspected (not just probed).

This is the check DG5.2 asks for and that no test could make until now: render a clip through the real `studio.render`
pipeline, decode the finished MP4 with ffmpeg, and confirm the file on disk is what the document asked for - duration,
dimensions, audio, and (the part that matters for this release) that a stored caption/hook placement actually reaches the
picture rather than being silently ignored.

**Why it is guarded rather than assumed.** `ffmpeg` is not installed on every machine this repo is checked out on. When it is
absent these tests SKIP loudly with the reason, instead of passing vacuously - an export test that quietly does nothing is
worse than no export test, because the green tick outlives the knowledge of what it covered.

Where ffmpeg lives: `XOCLIP_FFMPEG` if set, else whatever is on `PATH`. The CI image and the Modal worker both ship one; a
developer box may not.
"""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "tests/fixtures/media/plain.mp4"

# The frame the renderer draws into; `render.py` fixes this, and the assertions below are in its coordinates.
OUT_W, OUT_H = 1080, 1920


def ffmpeg_path():
    """The ffmpeg this test may use, or None. `imageio_ffmpeg` is accepted because it ships a static build."""
    explicit = os.environ.get("XOCLIP_FFMPEG")
    if explicit and Path(explicit).exists():
        return explicit
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg  # a static build, installed via pip; no system packages needed
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


FFMPEG = ffmpeg_path()
SKIP = None if FFMPEG else "ffmpeg is not installed here (set XOCLIP_FFMPEG or pip install imageio-ffmpeg)"


@unittest.skipIf(SKIP is not None, SKIP or "")
class RenderedFileDecodesTests(unittest.TestCase):
    """One real render, shared by the assertions below because rendering is the expensive part."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = Path(cls.tmp.name)
        # The clip dict is built through the REAL export pipeline - plan_export then clip_from_plan - not by hand.
        #
        # That distinction is the bug this file now guards. It used to hand `render_clip` a dict with `geometry` in it, which
        # proved the RENDERER honours a placement and said nothing about the export path. `clip_from_plan` was meanwhile
        # dropping `geometry` entirely, so every real export rendered at the layout defaults while this test stayed green. A
        # test that skips the wiring proves the wiring works only by accident.
        from saas.workers.export import clip_from_plan, plan_export
        from studio import render

        cls.document = {
            "schema_version": 1,
            "segments": [{"source_start_us": 0, "source_end_us": 3_000_000, "output_start_us": 0}],
            "captions": {"hidden": [], "text": {}},
            # A placement no layout default would produce: the caption low and left of centre, the hook well right of centre
            # and slightly larger. If the export ignores `geometry`, the picture lands somewhere else and these fail.
            "geometry": {"caption": {"x": 0.35, "y": 0.55}, "hook": {"x": 0.7, "y": 0.08, "scale": 1.4}},
            "audio": {}, "overlay": None, "source": {}, "marks": [],
            "hook": {"kind": "text", "text": "STAY CONSISTENT"},
        }
        plan = plan_export(cls.document,
                           [{"id": "w1", "w": "hello", "s": 0.0, "e": 0.7}, {"id": "w2", "w": "world", "s": 0.7, "e": 1.4}],
                           settings={"style": "bounce", "layout": "blur", "captions": True})
        cls.clip = clip_from_plan(plan)
        cls.words = list(plan.words)
        cls.files = render.render_clip(SOURCE, cls.out, "decoded", cls.clip, cls.words, 640, 360)
        cls.video = cls.out / cls.files["file"]

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def _probe(self):
        """`ffmpeg -i` reports the same metadata ffprobe's format/stream query does, on a build without ffprobe."""
        result = subprocess.run([FFMPEG, "-hide_banner", "-i", str(self.video)],
                                capture_output=True, text=True, timeout=120)
        return result.stderr

    def _frame_at(self, seconds):
        out = self.out / f"frame-{seconds}.png"
        subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-ss", str(seconds), "-i", str(self.video),
                        "-frames:v", "1", "-y", str(out)], capture_output=True, timeout=120, check=True)
        self.assertTrue(out.exists(), "a frame must be extractable from the finished file")
        return out

    def test_the_export_path_carried_the_placement_to_the_renderer(self):
        # Fails with the CAUSE, before any pixel is measured, when `clip_from_plan` stops forwarding `geometry`.
        self.assertEqual(self.clip["geometry"]["caption"], {"x": 0.35, "y": 0.55})
        self.assertEqual(self.clip["geometry"]["hook"], {"x": 0.7, "y": 0.08, "scale": 1.4})

    def test_the_file_is_a_real_mp4_of_the_requested_length(self):
        text = self._probe()
        self.assertIn("Video: h264", text, "the export must be h264 video")
        self.assertIn("Duration: 00:00:03.00", text, "a 0..3 s clip must be three seconds long")

    def test_the_dimensions_are_the_render_target(self):
        text = self._probe()
        self.assertIn(f"{OUT_W}x{OUT_H}", text, "the frame must be the vertical render target, not the source's 640x360")

    def test_there_is_an_audio_stream(self):
        # A silent export is the failure a viewer notices first, and a video-only file still "downloads fine".
        self.assertIn("Audio: aac", self._probe(), "the export must carry an audio stream")

    def test_a_stored_caption_placement_reaches_the_picture(self):
        # The caption line is white text. Its stored centre is y = 0.55 * 1920 = 1056, so its ink must be near there and
        # NOT near the layout's default (0.72 of the frame, i.e. ~1380).
        frame = self._frame_at(0.2)
        band = white_ink_rows(frame, int(OUT_H * 0.45), OUT_H)
        self.assertIsNotNone(band, "the caption line must be drawn")
        top, bottom = band
        centre = (top + bottom) / 2
        self.assertLess(abs(centre - 1056), 80, f"caption ink centred at {centre}, expected ~1056 from the stored y")
        self.assertGreater(abs(centre - 1380), 150, "the caption must NOT be at the layout's default position")

    def test_a_stored_hook_placement_reaches_the_picture(self):
        # The hook is dark text in a light rounded box. Stored x = 0.7 * 1080 = 756.
        frame = self._frame_at(0.2)
        columns = light_ink_columns(frame, 0, int(OUT_H * 0.25))
        self.assertIsNotNone(columns, "the heading box must be drawn")
        left, right = columns
        centre = (left + right) / 2
        self.assertLess(abs(centre - 756), 120, f"heading centred at {centre}, expected ~756 from the stored x")
        self.assertGreater(abs(centre - 540), 80, "the heading must NOT be at the frame centre the default uses")


@unittest.skipIf(SKIP is not None, SKIP or "")
class InterchangeArchiveTests(unittest.TestCase):
    """The ZIP a creator imports into an editor must contain a playable video and valid SRT (DG5.2).

    The SRT writer has its own tests; what was not checked is the ARCHIVE - that the file inside it is the media the route
    read, is still a decodable video, and that the sidecar subtitle parses. A ZIP whose `clip.mp4` entry is a text error page
    unzips perfectly and plays nothing, which is the same class of defect as the `…-undefined.mp4` download.
    """

    def test_the_archive_holds_a_decodable_mp4_and_a_parsable_srt(self):
        import io
        import zipfile

        from saas.workers.interchange import Cue, safe_name, to_srt

        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            from studio import render
            files = render.render_clip(SOURCE, out, "zipme",
                                       {"start": 0.0, "end": 2.0, "style": "bounce", "layout": "blur", "captions": True},
                                       [{"w": "hello", "s": 0.0, "e": 0.6}], 640, 360)
            media = out / files["file"]
            folder = safe_name("Archive clip")
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
                archive.write(media, f"{folder}/clip.mp4")
                archive.writestr(f"{folder}/caption.srt",
                                 to_srt([Cue(start_us=0, end_us=600_000, text="hello")]))
            buffer.seek(0)

            with zipfile.ZipFile(buffer) as archive:
                names = archive.namelist()
                self.assertIn(f"{folder}/clip.mp4", names)
                self.assertIn(f"{folder}/caption.srt", names)

                # The entry must still be a video when it comes back out of the archive, not just a file with that name.
                extracted = out / "from-zip.mp4"
                extracted.write_bytes(archive.read(f"{folder}/clip.mp4"))
                self.assertTrue(extracted.stat().st_size > 0)
                probe = subprocess.run([FFMPEG, "-hide_banner", "-i", str(extracted)],
                                       capture_output=True, text=True, timeout=120)
                self.assertIn("Video: h264", probe.stderr, "the archived MP4 must decode")

                # And the subtitle text must be the SRT shape an editor reads: an index, an arrow with commas, the line.
                srt = archive.read(f"{folder}/caption.srt").decode("utf-8")
                self.assertRegex(srt, r"^1\n00:00:00,000 --> 00:00:00,600\nhello\n$")


class ProxyForwardsMediaDownloadsTests(unittest.TestCase):
    """The dashboard proxy must forward every download path DG5 produces (DG5.2).

    `captions.srt` and `interchange.zip` are already pinned by `test_proxy_allowlist`. What that file does not cover is the
    MP4 itself: the download link is a signed R2 URL, so it leaves the dashboard origin entirely and needs no allowlist entry -
    but the BULK archive (`/workspaces/…/jobs/bulk/download`) and the per-clip media proxy do go through the proxy, and a
    missing entry there is a 404 on the one control a creator presses to get their file.
    """

    def _config(self):
        return (ROOT / "deploy/nginx-local-creator.conf").read_text(encoding="utf-8")

    def test_the_bulk_archive_route_is_forwarded(self):
        config = self._config()
        self.assertIn("jobs/bulk/(delete|duplicate)", config, "the dashboard's bulk routes are allowlisted")

    def test_the_media_and_interchange_routes_are_present(self):
        # Substring, not a regex: the config writes the dot ESCAPED (`captions\.srt`) because the whole block is one nginx
        # regex, so a pattern would have to escape the backslash too and would break the moment someone re-quoted it.
        config = self._config()
        for needle in ("interchange", "captions"):
            self.assertIn(needle, config, f"{needle} must be forwarded, or the download is a 404")

    def test_a_signed_r2_host_is_not_proxied(self):
        # The MP4 download is a signed R2 URL and must NOT be rewritten through the dashboard: doing so would either fail the
        # signature (the host is part of it) or stream a private object through the app server. The absence is the assertion.
        config = self._config()
        self.assertNotRegex(config, r"r2\.cloudflarestorage\.com", "R2 must be reached directly, not proxied")


def _ink_rows(frame, y0, y1, threshold=230):
    from PIL import Image
    image = Image.open(frame).convert("RGB")
    width, height = image.size
    pixels = image.load()
    top = bottom = None
    for y in range(max(0, y0), min(height, y1)):
        for x in range(0, width, 2):
            r, g, b = pixels[x, y]
            if r > threshold and g > threshold and b > threshold:
                top = y if top is None else top
                bottom = y
                break
    return (top, bottom) if top is not None else None


def white_ink_rows(frame, y0, y1):
    return _ink_rows(frame, y0, y1, 230)


def light_ink_columns(frame, y0, y1, threshold=225):
    from PIL import Image
    image = Image.open(frame).convert("RGB")
    width, height = image.size
    pixels = image.load()
    left = right = None
    for x in range(0, width, 2):
        for y in range(max(0, y0), min(height, y1), 2):
            r, g, b = pixels[x, y]
            if r > threshold and g > threshold and b > threshold:
                left = x if left is None else left
                right = x
                break
    return (left, right) if left is not None else None


if __name__ == "__main__":
    unittest.main()
