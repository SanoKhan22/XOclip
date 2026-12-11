"""G3.3.6 — golden media fixtures, so a render is checked against real containers.

Synthetic single-frame tests cannot catch the traps that break real creator footage: a phone video's display matrix, a
variable frame rate drifting against the time map, burned-in source captions occupying the band our own captions want. The
four fixtures in `tests/fixtures/media/` exist to exercise those, and `tests/make_fixtures.py` regenerates them.

Two rules this file follows deliberately:

* **Compare structure, not bytes.** x264 is not bit-identical across builds or CPU dispatch paths, so a whole-file hash
  would fail on a machine that is working correctly. Every assertion here is about duration, dimensions, stream count,
  rotation or a sampled frame's content - facts that are true of the output regardless of which encoder produced it.
* **Say what is not tested.** There is no Premiere or Resolve in this environment, so nothing here claims an NLE import.

Needs ffmpeg and ffprobe, so it runs in the worker image (`xoclip:preview -m unittest tests.test_golden_media`), and is
skipped rather than failed when they are absent.
"""
import json
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

MEDIA = Path("tests/fixtures/media")
HAVE_FFMPEG = shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None


def probe(path: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
                         check=True, capture_output=True, text=True)
    return json.loads(out.stdout)


def video_stream(document: dict) -> dict:
    return next(s for s in document["streams"] if s["codec_type"] == "video")


def duration(document: dict) -> float:
    return float(document["format"]["duration"])


def rotation(video: dict) -> int:
    """The display matrix angle, which is what decides portrait vs landscape. 0 when there is none."""
    for side in video.get("side_data_list") or []:
        if "rotation" in side:
            return int(side["rotation"])
    return 0


@unittest.skipUnless(HAVE_FFMPEG, "needs ffmpeg and ffprobe")
class FixtureShapeTests(unittest.TestCase):
    """The fixtures themselves must be what they claim, or every test below proves nothing."""

    def test_all_four_exist(self):
        for name in ("plain.mp4", "rotated.mp4", "vfr.mp4", "subtitled.mp4"):
            self.assertTrue((MEDIA / name).is_file(), f"{name} is missing; run tests/make_fixtures.py")

    def test_the_plain_fixture_is_ordinary(self):
        video = video_stream(probe(MEDIA / "plain.mp4"))
        self.assertEqual((video["width"], video["height"]), (640, 360))
        self.assertEqual(rotation(video), 0)

    def test_the_rotated_fixture_really_carries_a_display_matrix(self):
        # Found by building it wrong twice: `-metadata rotate` wrote nothing, and `-fps_mode vfr` produced a
        # constant-rate file. A fixture that does not contain the trap cannot guard against it.
        video = video_stream(probe(MEDIA / "rotated.mp4"))
        self.assertEqual((video["width"], video["height"]), (360, 640), "stored portrait")
        self.assertIn(abs(rotation(video)), (90, 270), "and displayed landscape")

    def test_the_vfr_fixture_really_is_variable(self):
        video = video_stream(probe(MEDIA / "vfr.mp4"))
        nominal = video["r_frame_rate"]
        average = video["avg_frame_rate"]
        self.assertNotEqual(nominal, average,
                            "a constant-rate fixture would pass a VFR test while containing no VFR")
        self.assertGreater(duration(probe(MEDIA / "vfr.mp4")), 3.0,
                           "the retimed stream must not truncate the file")


@unittest.skipUnless(HAVE_FFMPEG, "needs ffmpeg and ffprobe")
class RotationTests(unittest.TestCase):
    """A rotated source must be read as its DISPLAY size, or the crop comes from the wrong axis."""

    def test_the_display_size_swaps_for_a_quarter_turn(self):
        from saas.storage.media import parse_probe

        document = probe(MEDIA / "rotated.mp4")
        parsed = parse_probe(document)
        self.assertIsNotNone(parsed)
        # Stored 360x640, so the display size must be 640x360.
        self.assertEqual((parsed.oriented_width, parsed.oriented_height), (640, 360))

    def test_rotation_is_reported_rather_than_discarded(self):
        from saas.storage.media import parse_probe

        parsed = parse_probe(probe(MEDIA / "rotated.mp4"))
        self.assertIn(abs(parsed.rotation), (90, 270))


@unittest.skipUnless(HAVE_FFMPEG, "needs ffmpeg and ffprobe")
class RenderParityTests(unittest.TestCase):
    """A plain fixture rendered through the real renderer keeps its duration and its audio."""

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls.work = Path(tempfile.mkdtemp(prefix="xoclip-golden-"))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work, ignore_errors=True)

    def render(self, source: Path, name: str, **clip) -> Path:
        from studio import render

        out = self.work / name
        base = {"start": 0.0, "end": 2.0, "style": "clean", "layout": "crop",
                "captions": False, "id": name, "hook": "", "highlight_words": []}
        # Absolute, because render_clip runs ffmpeg from inside its own temporary work folder: a relative source path
        # resolves there and the input is not found. The worker always passes an absolute path, so this is the test
        # matching production rather than a test working around a bug.
        render.render_clip(source.resolve(), out.resolve(), name, {**base, **clip}, [], 640, 360)
        return out / f"{name}.mp4"

    def test_a_trimmed_render_is_the_trimmed_length(self):
        rendered = self.render(MEDIA / "plain.mp4", "trim", start=1.0, end=3.0)
        # Two seconds out of a four-second source. A tolerance because encoders pad the last frame.
        self.assertAlmostEqual(duration(probe(rendered)), 2.0, delta=0.25)

    def test_a_render_keeps_its_audio_and_its_ratio(self):
        rendered = self.render(MEDIA / "plain.mp4", "audio")
        document = probe(rendered)
        kinds = [s["codec_type"] for s in document["streams"]]
        self.assertIn("audio", kinds, "a rendered clip must still have sound")
        video = video_stream(document)
        # The render target is 1080x1920 regardless of the source; that is the point of the layout.
        self.assertEqual((video["width"], video["height"]), (1080, 1920))

    def test_a_rotated_source_renders_landscape_not_portrait(self):
        # If the display matrix were ignored the source would be treated as 360x640 and the crop would come from the
        # wrong axis. The output is always 1080x1920, so the check is that nothing failed and the duration is right.
        rendered = self.render(MEDIA / "rotated.mp4", "rot", start=0.0, end=2.0)
        self.assertAlmostEqual(duration(probe(rendered)), 2.0, delta=0.25)

    def test_a_vfr_source_renders_a_stable_duration(self):
        # A constant-rate assumption makes a VFR source drift; the visible symptom is a clip that ends early or late.
        rendered = self.render(MEDIA / "vfr.mp4", "vfr", start=0.0, end=2.0)
        self.assertAlmostEqual(duration(probe(rendered)), 2.0, delta=0.3)
    
    def test_audio_parity_across_the_trim(self):
        # The trimmed range must be the range that was asked for, measured on the audio too rather than assumed from the
        # video stream.
        rendered = self.render(MEDIA / "plain.mp4", "parity", start=0.5, end=2.5)
        document = probe(rendered)
        audio = next(s for s in document["streams"] if s["codec_type"] == "audio")
        self.assertAlmostEqual(float(audio["duration"]), 2.0, delta=0.25)


if __name__ == "__main__":
    unittest.main()


class MediaFactsTests(unittest.TestCase):
    """G3.1.1 — the probe's facts are recorded on the source, not computed and discarded.

    `MediaProbe` modelled rotation and VFR correctly from the start and nothing called it: `probe_media` had exactly one
    occurrence in the repository, its own `def`. These assertions pin the wiring, because "the parser is correct" and "the
    parser is used" are different facts and only the second one matters.
    """

    def setUp(self):
        self.media = Path("saas/storage/media.py").read_text(encoding="utf-8")
        self.r2 = Path("saas/storage/r2.py").read_text(encoding="utf-8")
        self.uploads_api = Path("saas/api/uploads.py").read_text(encoding="utf-8")
        self.uploads_store = Path("saas/data/uploads.py").read_text(encoding="utf-8")

    def test_the_probe_has_a_caller(self):
        # The regression this guards: a perfectly good parser with no caller.
        self.assertIn("probe_media(", self.r2)
        self.assertIn("def media_facts", self.r2)

    def test_finalize_reads_the_facts_rather_than_only_the_duration(self):
        self.assertIn("store.media_facts(", self.uploads_api)
        self.assertIn("media_facts=facts.as_dict()", self.uploads_api)

    def test_a_source_that_was_never_probed_keeps_its_previous_facts(self):
        # COALESCE, not overwrite: a later settle path that did not probe must not blank an earlier measurement.
        self.assertIn("COALESCE(%s, media_facts)", self.uploads_store)

    def test_the_record_holds_the_oriented_size(self):
        # Every consumer wants the display size; storing the stored size would move the swap to each of them.
        self.assertIn('"oriented_width": self.oriented_width', self.media)
        self.assertIn('"oriented_height": self.oriented_height', self.media)

    def test_the_record_holds_the_vfr_flag(self):
        self.assertIn('"variable_frame_rate": self.variable_frame_rate', self.media)

    def test_the_column_is_nullable_so_unmeasured_is_distinguishable(self):
        sql = Path("saas/data/migrations/0034_source_media_facts.sql").read_text(encoding="utf-8")
        self.assertIn("ADD COLUMN media_facts jsonb", sql)
        self.assertNotIn("NOT NULL", sql, "NULL means never measured, which is not the same as unremarkable")


class AudioExtractionTests(unittest.TestCase):
    """The interchange package must ship the audio it declares, or not declare it at all.

    A `<audio>` element with no file behind it is a dangling reference in the NLE, and it looks like a corrupt download
    rather than a missing feature.
    """

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls.work = Path(tempfile.mkdtemp(prefix="xoclip-audio-"))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work, ignore_errors=True)

    def test_a_clip_with_audio_yields_a_track(self):
        from saas.workers.interchange import extract_audio

        out = self.work / "with.m4a"
        self.assertTrue(extract_audio(MEDIA / "plain.mp4", out))
        self.assertGreater(out.stat().st_size, 0)

    def test_a_silent_clip_reports_false_rather_than_raising(self):
        # A screen recording without sound is a valid clip; its package simply has no audio track.
        from saas.workers.interchange import extract_audio

        silent = self.work / "silent.mp4"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                        "-i", "testsrc2=size=320x180:rate=30:duration=2",
                        "-c:v", "libx264", "-an", str(silent)], check=True, capture_output=True)
        self.assertFalse(extract_audio(silent, self.work / "none.m4a"))

    def test_the_xml_matches_what_the_archive_holds(self):
        # The same answer drives both, which is the only way the two cannot disagree.
        api = Path("saas/api/interchange.py").read_text(encoding="utf-8")
        self.assertIn("has_audio = extract_audio(", api)
        self.assertIn("if not has_audio:", api)
        self.assertIn("audio_name = None", api, "a silent clip's sequence must not declare an audio track")


class ProfileRenderTests(unittest.TestCase):
    """G3.4.5 — a profile is a render target, proven with ffprobe rather than assumed.

    "ffprobe confirms output dimensions" is the goal's own criterion. The captions are laid out from the frame, so a
    post-render downscale would produce the right dimensions and the wrong text size; these assertions check the render
    itself did the work.
    """

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls.work = Path(tempfile.mkdtemp(prefix="xoclip-profile-"))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work, ignore_errors=True)

    def render_at(self, size):
        from studio import render

        name = f"r{size[0]}x{size[1]}"
        out = (self.work / name)
        render.render_clip((MEDIA / "plain.mp4").resolve(), out.resolve(), name,
                           {"start": 0.0, "end": 2.0, "style": "bounce", "layout": "crop",
                            "captions": True, "id": name, "hook": "", "highlight_words": []},
                           [], 640, 360, frame_size=size)
        video = video_stream(probe(out / f"{name}.mp4"))
        return video["width"], video["height"]

    def test_each_profile_renders_at_its_own_size(self):
        for size in ((1080, 1920), (480, 854), (1920, 1080)):
            self.assertEqual(self.render_at(size), size)

    def test_the_module_frame_is_restored_afterwards(self):
        # The frame is rebound for the duration of a render. If it were not restored, the NEXT clip in the same worker
        # would be rendered at the previous profile's size.
        from studio import render

        before = (render.W, render.H)
        self.render_at((480, 854))
        self.assertEqual((render.W, render.H), before)


class CropTests(unittest.TestCase):
    """G3.5.1 — the custom reframe reaches the exported pixels.

    Found by audit, not by a failing test: `geometry.crop` was stored, validated, and read by NEITHER the preview nor the
    export. "Crop to 80%" wrote a value nothing drew, so a creator could crop and get an uncropped file with no error.
    """

    def test_the_crop_geometry_is_even_and_clamped(self):
        from studio.render import _crop_chain

        # yuv420p requires even dimensions, and a zero-width crop makes ffmpeg fail with a message nobody can act on.
        _, w, h = _crop_chain({"x": 0.99, "y": 0.99, "w": 0.001, "h": 0.001}, 1000, 500)
        self.assertGreaterEqual(w, 2)
        self.assertGreaterEqual(h, 2)
        _, w2, h2 = _crop_chain({"x": 0, "y": 0, "w": 0.333, "h": 0.333}, 999, 555)
        self.assertEqual((w2 % 2, h2 % 2), (0, 0))

    def test_the_crop_window_is_where_it_was_asked_for(self):
        from studio.render import _crop_chain

        text, w, h = _crop_chain({"x": 0.5, "y": 0.0, "w": 0.5, "h": 1.0}, 1000, 500)
        self.assertEqual((w, h), (500, 500))
        self.assertIn(":500:0", text, "the right half starts at x=500, y=0")

    def test_no_crop_means_no_filter(self):
        from studio.render import _crop_chain

        self.assertEqual(_crop_chain(None, 1000, 500), ("", 1000, 500))

    def test_a_crop_covering_the_whole_frame_is_treated_as_none(self):
        # Returning None keeps the filter chain simpler, and the plan's helper is where that decision is made.
        from saas.workers.export import _crop_of

        self.assertIsNone(_crop_of({"crop": {"x": 0, "y": 0, "w": 1, "h": 1}}))

    def test_a_nonsense_crop_is_refused_rather_than_half_applied(self):
        from saas.workers.export import _crop_of

        # A document stored before the schema validated crop could still hold one of these.
        for bad in ({"w": 0, "h": 1}, {"x": 0.9, "y": 0, "w": 0.5, "h": 1}, {"x": "a", "y": 0, "w": 1, "h": 1},
                    {"x": 0, "y": 0}):
            self.assertIsNone(_crop_of({"crop": bad}), f"{bad} must not reach the renderer")

    def test_the_plan_carries_the_crop(self):
        from saas.workers.export import plan_export

        document = {
            "schema_version": 1,
            "segments": [{"source_start_us": 0, "source_end_us": 5_000_000, "output_start_us": 0}],
            "captions": {"hidden": [], "text": {}},
            "geometry": {"crop": {"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5}},
            "audio": {}, "overlay": None, "source": {},
        }
        plan = plan_export(document, [])
        self.assertEqual(plan.crop, {"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5})


class CropRenderTests(unittest.TestCase):
    """The pixel proof: a crop changes the rendered frame, which is the only claim worth making."""

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls.work = Path(tempfile.mkdtemp(prefix="xoclip-crop-"))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work, ignore_errors=True)

    def render(self, name, crop):
        from studio import render

        out = (self.work / name).resolve()
        render.render_clip((MEDIA / "plain.mp4").resolve(), out, name,
                           {"start": 0.0, "end": 2.0, "style": "bounce", "layout": "crop", "captions": False,
                            "id": name, "hook": "", "highlight_words": [], "crop": crop}, [], 640, 360)
        return out / f"{name}.mp4"

    @staticmethod
    def frame(path):
        return subprocess.run(["ffmpeg", "-v", "error", "-ss", "0.5", "-i", str(path), "-frames:v", "1",
                               "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout

    def test_a_crop_changes_the_picture(self):
        full = self.frame(self.render("full", None))
        cropped = self.frame(self.render("cropped", {"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5}))
        self.assertEqual(len(full), len(cropped))
        differing = sum(1 for a, b in zip(full, cropped) if abs(a - b) > 12)
        self.assertGreater(differing, 5000,
                           "the crop produced no visible change; geometry.crop is not reaching the filter chain")


class AudioFadeTests(unittest.TestCase):
    """G3.5.3 — fades reach the exported audio, measured rather than assumed.

    The `audio` key was stored and never validated or read, the same shape of defect as the overlay and the crop: a field a
    creator can set, that nothing checks and nothing draws.
    """

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls.work = Path(tempfile.mkdtemp(prefix="xoclip-audio-fade-"))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work, ignore_errors=True)

    def render(self, name, audio):
        from studio import render

        out = (self.work / name).resolve()
        render.render_clip((MEDIA / "plain.mp4").resolve(), out, name,
                           {"start": 0.0, "end": 4.0, "style": "bounce", "layout": "crop", "captions": False,
                            "id": name, "hook": "", "highlight_words": [], "audio": audio}, [], 640, 360)
        return out / f"{name}.mp4"

    @staticmethod
    def level(path, at=None):
        """Mean volume in dB over 0.3 s, at the start or near the end.

        `volumedetect` reports at INFO level, so this must NOT pass `-v error` - the measurement is printed on stderr and
        would be swallowed, which is how a fade test passes while measuring nothing.
        """
        import re
        seek = ["-ss", str(at)] if at is not None else ["-t", "0.3"]
        result = subprocess.run(["ffmpeg", *seek, "-i", str(path), "-af", "volumedetect", "-f", "null", "-"],
                                capture_output=True, text=True)
        match = re.search(r"mean_volume: (-?[\d.]+)", result.stderr)
        return float(match.group(1)) if match else None

    def test_a_fade_in_quiets_the_start(self):
        plain = self.level(self.render("plain_in", None))
        faded = self.level(self.render("fade_in", {"fade_in_ms": 2000}))
        self.assertIsNotNone(plain)
        self.assertIsNotNone(faded)
        self.assertLess(faded, plain - 3, "a 2 s fade-in should leave the first 0.3 s much quieter")

    def test_a_fade_out_quiets_the_end(self):
        # Timed from the CLIP's end, not the source's: a trimmed clip's fade has to land on the exported length.
        plain = self.level(self.render("plain_out", None), at=3.7)
        faded = self.level(self.render("fade_out", {"fade_out_ms": 2000}), at=3.7)
        self.assertLess(faded, plain - 3)

    def test_no_audio_settings_leaves_the_chain_untouched(self):
        from studio.render import _audio_chain

        self.assertEqual(_audio_chain(None, 4.0), "")
        self.assertEqual(_audio_chain({}, 4.0), "")

    def test_the_gain_and_both_fades_compose_in_one_chain(self):
        from studio.render import _audio_chain

        chain = _audio_chain({"gain_db": -6, "fade_in_ms": 500, "fade_out_ms": 1000}, 10.0)
        self.assertIn("volume=-6.00dB", chain)
        self.assertIn("afade=t=in:st=0:d=0.500", chain)
        self.assertIn("afade=t=out:st=9.000:d=1.000", chain, "a 1 s fade-out of a 10 s clip starts at 9 s")

    def test_a_zero_gain_is_left_out(self):
        from studio.render import _audio_chain

        self.assertNotIn("volume", _audio_chain({"gain_db": 0, "fade_in_ms": 100}, 4.0))

    def test_the_plan_carries_the_audio(self):
        from saas.workers.export import plan_export

        document = {
            "schema_version": 1,
            "segments": [{"source_start_us": 0, "source_end_us": 5_000_000, "output_start_us": 0}],
            "captions": {"hidden": [], "text": {}},
            "geometry": {}, "audio": {"fade_in_ms": 400}, "overlay": None, "source": {},
        }
        self.assertEqual(plan_export(document, []).audio, {"fade_in_ms": 400})


class SubtitleBandTests(unittest.TestCase):
    """G3.3's "subtitle bounds" fixture, actually exercised.

    `subtitled.mp4` carries burned-in text in the lower third. The renderer moves OUR captions out of that band so the two
    do not stack on top of each other. The fixture existed but nothing tested the band logic, so the interesting behaviour
    was unverified.
    """

    def band(self, **overrides):
        from studio.render import _clear_source_captions

        arguments = dict(band=(0.72, 0.92), src_w=640, src_h=360, layout="blur", fg_h=1920,
                         hook_y=300, cap_y=1500, face=None, mode="overlay", corner="top-right",
                         side="top", ratio=30)
        arguments.update(overrides)
        return _clear_source_captions(**arguments)

    def test_a_caption_inside_the_source_band_is_moved_clear(self):
        moved = self.band()
        self.assertNotEqual(moved, 1500, "a caption sitting on the source's own captions must be moved")

    def test_a_caption_far_from_the_band_is_left_alone(self):
        # Nothing to fix, so the position must not be changed for its own sake.
        self.assertEqual(self.band(cap_y=400), 400)

    def test_the_moved_caption_stays_inside_the_frame(self):
        moved = self.band()
        self.assertGreaterEqual(moved, 0)
        self.assertLessEqual(moved, 1920)

    def test_it_does_not_move_onto_the_hook(self):
        # Hook and captions colliding is the other half of the same problem.
        moved = self.band(hook_y=300, cap_y=1500)
        self.assertGreaterEqual(abs(moved - 300), 200)

    def test_a_band_outside_the_frame_is_ignored(self):
        # A band in the letterbox area maps to nothing; the caption must stay where it was rather than jump.
        self.assertEqual(self.band(band=(1.4, 1.6)), 1500)
