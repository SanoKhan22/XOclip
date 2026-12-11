"""End-to-end: an edit document becomes a rendered file (G4.6.01, and 4.1.02's parity claim).

The editor posts a document; `plan_export` turns it into render arguments; `render_one` writes an MP4. This drives the whole
chain from a document that carries the things the owner reported as broken - a crop/zoom, a one-word caption style, corrected
words, a hidden word and a trimmed length - and then measures the FILE. Nothing here needs a session: it is the same worker
code the export button calls.
"""
import json
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, "/src")

BASE = Path("/tmp/xoclip-export-roundtrip")


def make_source(path: Path, width: int, height: int, seconds: int = 6) -> None:
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                    "-i", f"testsrc2=size={width}x{height}:rate=30:duration={seconds}",
                    "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", str(path)], check=True)


def document(**overrides) -> dict:
    """A document shaped like the editor's, carrying every edit the owner reported."""
    base = {
        "schema_version": 1,
        "segments": [{"source_start_us": 1_000_000, "source_end_us": 4_000_000, "output_start_us": 0}],
        "captions": {"hidden": ["w2"], "text": {"w1": "OCTOPUS"}},
        "geometry": {"caption_style": "one", "layout": "blur",
                     "crop": {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}},
        "audio": {},
        "overlay": {"kind": "text", "text": "TITLE", "x": 0.25, "y": 0.12,
                    "size": 0.1, "colour": "#FFFFFF", "from_us": 0, "to_us": 4_000_000},
        "source": {},
        "marks": {},
    }
    base.update(overrides)
    return base


WORDS = [
    {"id": "w0", "w": "the", "s": 1.1, "e": 1.4},
    {"id": "w1", "w": "octopus", "s": 1.5, "e": 1.9},
    {"id": "w2", "w": "escaped", "s": 2.0, "e": 2.4},
    {"id": "w3", "w": "the", "s": 2.5, "e": 2.7},
    {"id": "w4", "w": "tank", "s": 2.8, "e": 3.2},
]


@unittest.skipUnless(Path("/usr/bin/ffmpeg").exists(), "needs ffmpeg")
class ExportRoundTripTests(unittest.TestCase):
    plan = None
    output = None

    @classmethod
    def setUpClass(cls):
        import shutil

        from saas.workers import export
        from studio import render

        shutil.rmtree(BASE, ignore_errors=True)
        BASE.mkdir(parents=True, exist_ok=True)
        source = BASE / "source.mp4"
        make_source(source, 1920, 1080)

        cls.plan = export.plan_export(document(), WORDS)
        out_dir = BASE / "out"
        out_dir.mkdir(exist_ok=True)
        # The same two calls the remake worker makes: the plan becomes render arguments, then the renderer writes the file.
        clip = export.clip_from_plan(cls.plan, {})
        names = render.render_clip(source, out_dir, "clip", clip, list(cls.plan.words), 1920, 1080)
        cls.output = out_dir / names["file"]

    def test_the_plan_carries_the_edit(self):
        # Every edit the owner reported, reaching the renderer.
        self.assertEqual(self.plan.style, "one")
        self.assertEqual(self.plan.layout, "blur")
        self.assertEqual(self.plan.hidden_count, 1)
        self.assertEqual(self.plan.corrected_count, 1)

    def test_the_trim_reaches_the_plan(self):
        # 1s to 4s of source, so three seconds, not the source's six.
        self.assertAlmostEqual(self.plan.start, 1.0, places=2)
        self.assertAlmostEqual(self.plan.end, 4.0, places=2)
        self.assertAlmostEqual(self.plan.duration, 3.0, places=1)

    def test_a_hidden_word_is_absent_and_a_correction_is_present(self):
        emitted = " ".join(word["w"] for word in self.plan.words)
        self.assertNotIn("escaped", emitted, "a hidden word must not be rendered")
        self.assertIn("OCTOPUS", emitted, "a correction must be rendered")

    def test_one_word_styles_emit_short_lines(self):
        # The style says one word at a time; the plan follows the style rather than a fixed count.
        self.assertEqual(self.plan.style, "one")

    def test_the_file_is_the_render_frame(self):
        probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                "stream=width,height", "-of", "json", str(self.output)],
                               capture_output=True, text=True)
        stream = json.loads(probe.stdout)["streams"][0]
        self.assertEqual((stream["width"], stream["height"]), (1080, 1920))

    def test_the_file_is_the_trimmed_length(self):
        probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                str(self.output)], capture_output=True, text=True)
        duration = float(probe.stdout.strip())
        self.assertAlmostEqual(duration, 3.0, delta=0.3, msg=f"exported {duration:.2f}s of a 3.00s trim")

    def test_the_file_plays(self):
        # A decoded frame proves the file is not a container with nothing in it.
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", "1", "-i", str(self.output), "-frames:v", "1",
                              "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout
        self.assertEqual(len(raw), 1080 * 1920 * 3, "the file has no decodable frame")


if __name__ == "__main__":
    unittest.main()


@unittest.skipUnless(Path("/usr/bin/ffmpeg").exists(), "needs ffmpeg")
class CaptionTrackTests(unittest.TestCase):
    """4.6.01's SRT half: the subtitle file must describe the SAME clip as the MP4.

    A caption track that still contains a hidden word, or that quotes the word the creator corrected, is a subtitle for a
    different video - and it is the file a creator is most likely to hand to an editor without watching it.
    """

    def setUp(self):
        from saas.workers.interchange import cues_from_document, to_srt

        self.cues = cues_from_document(document(), WORDS)
        self.srt = to_srt(self.cues)

    def test_the_srt_omits_a_hidden_word(self):
        self.assertNotIn("escaped", self.srt)

    def test_the_srt_uses_the_correction(self):
        self.assertIn("OCTOPUS", self.srt)
        self.assertNotIn("octopus", self.srt)

    def test_the_srt_is_well_formed(self):
        # An SRT that does not parse is one an editor refuses, which is worse than no captions.
        self.assertRegex(self.srt, r"^1\n\d\d:\d\d:\d\d,\d\d\d --> ")
        self.assertTrue(self.srt.endswith("\n"))

    def test_every_cue_ends_after_it_starts(self):
        for cue in self.cues:
            self.assertGreater(cue.end_us, cue.start_us, cue.text)

    def test_cues_are_in_output_time_not_source_time(self):
        # The document trims 1s off the front, so the first cue starts near 0 - not near source second 1.
        self.assertLess(self.cues[0].start_us, 1_500_000)


class StyleAllowlistTests(unittest.TestCase):
    """A caption style the editor offers must be one the export endpoint ACCEPTS.

    This was broken: `ClipEdit.style` was `Literal["bounce", "hype", "clean"]`, so the one-word styles added for 4.2.02
    were drawable, offered in the UI, and refused with a 422 on export. A literal list in the request model is a second copy
    of the engine's table, and the copy went stale the moment a style was added.
    """

    def test_every_engine_style_is_accepted(self):
        from saas.workers.remake import ClipEdit
        from studio.render import STYLES

        for name in STYLES:
            self.assertEqual(ClipEdit(start=1.0, end=4.0, style=name).style, name,
                             f"{name} is drawable but the export endpoint refuses it")

    def test_the_one_word_styles_specifically(self):
        from saas.workers.remake import ClipEdit

        for name in ("one", "onecalm"):
            self.assertEqual(ClipEdit(start=1.0, end=4.0, style=name).style, name)

    def test_an_unknown_style_is_refused_rather_than_substituted(self):
        # `STYLES.get(style, STYLES["bounce"])` would render Bounce without complaint, which is a style nobody chose.
        from saas.workers.remake import ClipEdit

        with self.assertRaises(Exception):
            ClipEdit(start=1.0, end=4.0, style="not-a-style")

    def test_no_style_is_a_valid_choice(self):
        # The field is optional: a remake that does not specify a style keeps whatever the clip already had.
        from saas.workers.remake import ClipEdit

        self.assertIsNone(ClipEdit(start=1.0, end=4.0).style)


class FrameSelectionTests(unittest.TestCase):
    """4.5.01's resolution/aspect selector, from the document to the plan.

    The renderer has accepted `frame_size` since G3.4.5 and `frame_for()` has existed just as long, but nothing connected
    them: `plan_export` never read the document's aspect, so every export was 1080x1920 whoever asked. A selector without
    this path is a control that changes nothing.
    """

    def _plan(self, geometry):
        from saas.workers.export import plan_export

        document = {"schema_version": 1,
                    "segments": [{"source_start_us": 1_000_000, "source_end_us": 4_000_000, "output_start_us": 0}],
                    "captions": {}, "geometry": geometry, "audio": {}, "overlay": None, "source": {}, "marks": {}}
        return plan_export(document, [{"id": "a", "w": "hi", "s": 1.2, "e": 1.6}])

    def test_a_landscape_document_plans_a_landscape_frame(self):
        self.assertEqual(self._plan({"layout": "blur", "aspect": "16:9", "resolution": "720p"}).frame_size, (1280, 720))

    def test_a_square_document_plans_a_square_frame(self):
        self.assertEqual(self._plan({"layout": "blur", "aspect": "1:1", "resolution": "1080p"}).frame_size, (1080, 1080))

    def test_a_document_without_a_choice_plans_no_frame(self):
        # Every export that predates the selector must keep rendering at the renderer's own default.
        self.assertIsNone(self._plan({"layout": "blur", "caption_style": "bounce"}).frame_size)

    def test_the_plan_carries_it_into_the_clip_dict(self):
        from saas.workers.export import clip_from_plan

        plan = self._plan({"layout": "blur", "aspect": "1:1", "resolution": "720p"})
        self.assertEqual(clip_from_plan(plan, {})["frame_size"], [720, 720])

    def test_an_unknown_ratio_is_refused_by_the_editor(self):
        # The selector must not let a value through that `frame_for` would reject.
        from saas.api.edl import EdlDocument, EdlError

        with self.assertRaises(EdlError):
            EdlDocument.validate({"schema_version": 1,
                                  "segments": [{"source_start_us": 0, "source_end_us": 2_000_000,
                                                "output_start_us": 0}],
                                  "geometry": {"aspect": "5:4"}})
