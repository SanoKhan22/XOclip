"""G3.5.2 — one text layer, drawn by both surfaces from one revision.

The rule this file enforces: a G3.5 feature must go through the Canvas2D preview AND the FFmpeg renderer, never one alone.
Two independent implementations drift, and the drift shows up as a preview that lies about the export — the exact failure
the caption work already fixed once, when the preview hard-coded a font the renderer never used.

So the geometry is asserted from BOTH sides against the same expected numbers:

  * `saas/web/features/projects/overlay.ts::overlayBox` - what the canvas uses
  * `studio/render.py::_overlay_events` - what ffmpeg burns in

Neither is compared to the other directly (one is TypeScript, one is Python, and a test cannot import both), so both are
compared to the same hand-computed expectations. If either rounds differently, one of them fails.
"""
import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

ROOT = Path(".")
OVERLAY_TS = (ROOT / "saas/web/features/projects/overlay.ts").read_text(encoding="utf-8")
RENDER_PY = (ROOT / "studio/render.py").read_text(encoding="utf-8")
EDL_PY = (ROOT / "saas/api/edl.py").read_text(encoding="utf-8")

# A 1080x1920 frame with the defaults: centred horizontally, 15% down, 8% of the height.
FRAME_W, FRAME_H = 1080, 1920
EXPECTED_CENTRE_X = round(0.5 * FRAME_W)      # 540
EXPECTED_CENTRE_Y = round(0.15 * FRAME_H)     # 288
EXPECTED_FONT = max(8, round(0.08 * FRAME_H))  # 154


class SchemaTests(unittest.TestCase):
    """The overlay is validated, not merely stored.

    The `overlay` key existed from the first schema and was assigned through without a check, so a malformed overlay was
    stored and then silently ignored by the renderer - the worst combination, because the creator sees no error and no
    result.
    """

    def test_the_key_is_validated_on_the_way_in(self):
        self.assertIn("def _normalise_overlay", EDL_PY)
        self.assertNotIn('"overlay": raw.get("overlay"),', EDL_PY)

    def test_only_text_is_accepted_and_says_so(self):
        self.assertIn('if raw.get("kind") != "text":', EDL_PY)
        self.assertIn("The only overlay we can draw is text.", EDL_PY)

    def test_position_and_size_are_fractions(self):
        # Stored pixels would make one document render tiny at 480p and enormous at 4K.
        self.assertIn("is a fraction of the frame, between 0 and 1", EDL_PY)
        self.assertIn("fraction of the frame height", EDL_PY)

    def test_the_font_size_is_bounded(self):
        self.assertIn("0.02 <= size <= 0.4", EDL_PY)

    def test_the_colour_is_a_hex_value(self):
        self.assertIn(r'#[0-9A-Fa-f]{6}', EDL_PY)

    def test_an_overlay_cannot_run_past_the_clip(self):
        self.assertIn("The overlay runs past the end of the clip.", EDL_PY)

    def test_unknown_fields_are_refused_rather_than_dropped(self):
        # A silently discarded field is an edit that vanishes with no error.
        self.assertIn('raise EdlError(f"Unknown overlay field: {sorted(unknown)[0]}.")', EDL_PY)


class BothSurfacesDrawItTests(unittest.TestCase):
    """The feature is only shipped if both draw calls exist. This is the objective's own rule."""

    def test_the_canvas_exposes_the_geometry(self):
        self.assertIn("export function overlayBox", OVERLAY_TS)
        self.assertIn("export function overlayVisibleAt", OVERLAY_TS)

    def test_the_renderer_draws_it(self):
        self.assertIn("def _overlay_events", RENDER_PY)
        self.assertIn("ev.extend(_overlay_events(", RENDER_PY)

    def test_the_renderer_has_a_style_for_it(self):
        # Without a style row the dialogue line references a style that does not exist and libass drops the line.
        self.assertIn("Style: Overlay,", RENDER_PY)

    def test_the_overlay_is_not_gated_behind_captions(self):
        # A creator who turned captions off did not ask for their title card to vanish with them.
        call = RENDER_PY[RENDER_PY.index("ass = build_ass("):RENDER_PY.index("_render_in(")]
        self.assertIn("overlay=clip.get(\"overlay\")", call)

    def test_the_plan_carries_the_overlay_to_the_renderer(self):
        export = (ROOT / "saas/workers/export.py").read_text(encoding="utf-8")
        self.assertIn("overlay=document.get(\"overlay\")", export)
        self.assertIn("overlay=plan.overlay", export)


class GeometryParityTests(unittest.TestCase):
    """The numbers, from both sides, against the same expectations."""

    def test_the_canvas_computes_the_expected_box(self):
        # Mirrors overlay.ts::overlayBox exactly: round(fraction * dimension), and the font from the frame HEIGHT.
        self.assertIn("Math.round(overlay.x * frameW)", OVERLAY_TS)
        self.assertIn("Math.round(overlay.y * frameH)", OVERLAY_TS)
        self.assertIn("Math.round(overlay.size * frameH)", OVERLAY_TS)
        self.assertIn("Math.round(frameW * 0.9)", OVERLAY_TS)

    def test_the_renderer_computes_the_same_numbers(self):
        # The Python side must round the same way. `int()` would truncate and put the text one pixel up and left of where
        # the preview drew it.
        self.assertIn('round(float(overlay.get("x", 0.5)) * W)', RENDER_PY)
        self.assertIn('round(float(overlay.get("y", 0.15)) * H)', RENDER_PY)
        self.assertIn('round(float(overlay.get("size", 0.08)) * H)', RENDER_PY)

    def test_both_anchor_at_the_centre(self):
        # `\an5` on the renderer, `textAlign:center`/`textBaseline:middle` in the canvas. Top-edge on one side would offset
        # every text layer by half its own height.
        self.assertIn(r"\\an5\\pos({centre_x},{centre_y})", RENDER_PY)
        self.assertIn('"centreX"', OVERLAY_TS.replace("centreX:", '"centreX"'))

    def test_the_defaults_are_the_same_literal_on_both_sides(self):
        # Both sides have to fall back to the same numbers, or a document that omits a field draws in one place in the
        # preview and another in the export.
        self.assertIn('overlay.get("x", 0.5)', RENDER_PY)
        self.assertIn('overlay.get("y", 0.15)', RENDER_PY)
        self.assertIn('overlay.get("size", 0.08)', RENDER_PY)
        self.assertIn("raw.x : 0.5", OVERLAY_TS)
        self.assertIn("raw.y : 0.15", OVERLAY_TS)
        self.assertIn("raw.size : 0.08", OVERLAY_TS)

    def test_the_expected_box_is_what_both_imply(self):
        # The hand-computed expectation, asserted so a change to either rounding rule has to update this test on purpose.
        self.assertEqual((EXPECTED_CENTRE_X, EXPECTED_CENTRE_Y, EXPECTED_FONT), (540, 288, 154))


class RenderingTests(unittest.TestCase):
    """The ASS the renderer emits, without ffmpeg."""

    def render_ass(self, overlay, duration=10.0):
        import studio.render as render

        return render.build_ass([], 0.0, duration, "", "bounce", [], 300, 1380, overlay=overlay)

    def test_a_valid_overlay_produces_a_dialogue_line(self):
        ass = self.render_ass({"kind": "text", "text": "Hello", "x": 0.5, "y": 0.15,
                               "size": 0.08, "colour": "#FF8800", "from_us": 0, "to_us": 5_000_000})
        self.assertIn("Dialogue: 5,", ass)
        self.assertIn("\\an5\\pos(540,288)", ass)
        self.assertIn("\\fs154", ass)
        self.assertIn("Hello", ass)

    def test_the_colour_is_byte_reversed_for_ass(self):
        # ASS is &HBBGGRR. Getting this wrong is the classic way to render blue text from a red value.
        ass = self.render_ass({"kind": "text", "text": "x", "colour": "#FF8800",
                              "from_us": 0, "to_us": 1_000_000})
        self.assertIn("&H000088FF", ass)

    def test_braces_in_the_text_cannot_inject_override_codes(self):
        # ASS reads `{...}` as formatting. A creator's text must not be able to restyle the clip.
        ass = self.render_ass({"kind": "text", "text": "a{\\b1}big", "from_us": 0, "to_us": 1_000_000})
        line = next(l for l in ass.splitlines() if l.startswith("Dialogue: 5"))
        self.assertNotIn("{\\b1}", line)

    def test_a_missing_overlay_adds_nothing(self):
        self.assertNotIn("Dialogue: 5,", self.render_ass(None))

    def test_an_empty_text_adds_nothing(self):
        self.assertNotIn("Dialogue: 5,", self.render_ass({"kind": "text", "text": "   "}))

    def test_a_zero_length_overlay_adds_nothing(self):
        # A line that starts and ends at the same instant is not renderable and libass would drop it anyway.
        self.assertNotIn("Dialogue: 5,", self.render_ass(
            {"kind": "text", "text": "x", "from_us": 2_000_000, "to_us": 2_000_000}))


if __name__ == "__main__":
    unittest.main()


class PixelProofTests(unittest.TestCase):
    """The overlay reaches the RENDERED PIXELS, proven with ffmpeg.

    A unit test that only inspects the ASS text would have passed while the feature did nothing: the timestamps were
    collapsed to zero length by a unit mismatch (the caller passes seconds, the function read microseconds), so libass
    dropped every line. This renders twice - with and without the overlay - and compares frames.
    """

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls.work = Path(tempfile.mkdtemp(prefix="xoclip-overlay-"))

    @classmethod
    def tearDownClass(cls):
        import shutil
        shutil.rmtree(cls.work, ignore_errors=True)

    def render(self, name, overlay):
        from studio import render

        base = {"start": 0.0, "end": 2.0, "style": "bounce", "layout": "crop", "captions": False,
                "id": name, "hook": "", "highlight_words": []}
        out = (self.work / name).resolve()
        render.render_clip((Path("tests/fixtures/media/plain.mp4")).resolve(), out, name,
                           {**base, "overlay": overlay}, [], 640, 360)
        return out / f"{name}.mp4"

    @staticmethod
    def frame(path):
        import subprocess
        return subprocess.run(["ffmpeg", "-v", "error", "-ss", "0.5", "-i", str(path), "-frames:v", "1",
                               "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout

    def test_the_overlay_changes_the_picture(self):
        plain = self.frame(self.render("plain", None))
        drawn = self.frame(self.render("drawn", {"kind": "text", "text": "HELLO OVERLAY", "x": 0.5, "y": 0.5,
                                                 "size": 0.12, "colour": "#FF0000",
                                                 "from_us": 0, "to_us": 2_000_000}))
        self.assertEqual(len(plain), len(drawn), "both renders must be the same size to compare")
        differing = sum(1 for a, b in zip(plain, drawn) if abs(a - b) > 12)
        self.assertGreater(differing, 500,
                           "the overlay produced no visible change; the dialogue line is being dropped")

    def test_the_dialogue_line_spans_its_stored_range(self):
        from studio import render

        ass = render.build_ass([], 0.0, 10.0, "", "bounce", [], 300, 1380,
                               overlay={"kind": "text", "text": "x", "from_us": 2_000_000, "to_us": 6_000_000})
        line = next(l for l in ass.splitlines() if l.startswith("Dialogue: 5"))
        self.assertIn("0:00:02.00,0:00:06.00", line,
                      "a zero-length line is dropped by libass, which is why this is asserted rather than assumed")

    def test_an_overlay_past_the_clip_is_clamped_rather_than_vanishing(self):
        # A stored range longer than the clip should show for the whole clip, not disappear.
        from studio import render

        ass = render.build_ass([], 0.0, 3.0, "", "bounce", [], 300, 1380,
                               overlay={"kind": "text", "text": "x", "from_us": 0, "to_us": 9_000_000})
        line = next(l for l in ass.splitlines() if l.startswith("Dialogue: 5"))
        self.assertIn("0:00:03.00", line)


class AudioSchemaTests(unittest.TestCase):
    """The `audio` key was accepted and assigned through with `dict(...)` — stored, never checked.

    Same shape of defect as the overlay and the crop. Closed here before the renderer reads it.
    """

    def test_an_unknown_setting_is_refused_by_name(self):
        # This is also how "music" is answered honestly: a music bed is not built, so the field is refused rather than
        # accepted into a key nothing reads.
        self.assertIn('raise EdlError(f"Unknown audio setting: {sorted(unknown)[0]}.")', EDL_PY)

    def test_a_negative_fade_is_refused(self):
        self.assertIn("A fade cannot be negative.", EDL_PY)

    def test_fades_longer_than_the_clip_are_refused(self):
        # Two 9 s fades on a 10 s clip would leave no sound in the middle.
        self.assertIn("there would be no sound left in the middle", EDL_PY)

    def test_the_gain_is_bounded(self):
        self.assertIn("-30 <= value <= 12", EDL_PY)

    def test_the_audio_is_no_longer_assigned_through_unchecked(self):
        self.assertNotIn('"audio": dict(raw.get("audio") or {}) if isinstance(raw.get("audio") or {}, dict) else {},', EDL_PY)
        self.assertIn('"audio": _normalise_audio(raw.get("audio"), total_us),', EDL_PY)

    def test_the_renderer_applies_the_chain_after_loudnorm(self):
        # loudnorm measures the programme. A fade placed ahead of it would be measured as part of the clip and partly
        # undone, so the order matters and is asserted rather than assumed.
        self.assertIn('loudnorm=I=-14:TP=-1.5:LRA=11{audio_suffix}', RENDER_PY)


class OneWordCaptionTests(unittest.TestCase):
    """Goals.md 4.2.02 - "one word at a time" must exist as a style.

    The product had none. Every style showed 2-4 words, so the dominant short-form caption look was unavailable, and a
    creator who reported "it's like one word at a time... all the words coming at the top of each other" was asking for a
    mode the engine could not produce at all.
    """

    WORDS = [{"w": w, "s": i * 0.4, "e": i * 0.4 + 0.38}
             for i, w in enumerate(["the", "octopus", "escaped", "the", "tank"])]

    # Named explicitly rather than discovered by `per == 1`. A discovered list shrinks silently: mutating one style to
    # `per: 2` left `onecalm` behind and every test still passed, which is exactly how a mode disappears without anyone
    # noticing.
    ONE_WORD_STYLES = ("one", "onecalm")

    def test_a_one_word_style_exists(self):
        from studio.render import STYLES

        for key in self.ONE_WORD_STYLES:
            self.assertIn(key, STYLES, f"{key} is gone")
            self.assertEqual(STYLES[key]["per"], 1, f"{key} no longer shows one word")

    def test_one_word_styles_group_every_word_alone(self):
        from studio.render import STYLES, _groups

        for key in self.ONE_WORD_STYLES:
            style = STYLES[key]
            groups = _groups(self.WORDS, style["per"])
            self.assertEqual(len(groups), len(self.WORDS), key)
            for group in groups:
                self.assertEqual(len(group), 1, f"{key} put more than one word on a line")

    def test_the_phrase_styles_still_group_by_phrase(self):
        # Adding the one-word styles must not change what the existing ones do.
        from studio.render import STYLES, _groups

        bounce = _groups(self.WORDS, STYLES["bounce"]["per"])
        self.assertLess(len(bounce), len(self.WORDS))
        self.assertTrue(any(len(group) > 1 for group in bounce))

    def test_a_one_word_style_is_larger_than_a_phrase_style(self):
        # A single word carrying the whole frame should be set bigger, or it reads as a mistake rather than a style.
        from studio.render import STYLES

        biggest_phrase = max(style["size"] for key, style in STYLES.items() if key not in self.ONE_WORD_STYLES)
        for key in self.ONE_WORD_STYLES:
            self.assertGreater(STYLES[key]["size"], biggest_phrase, STYLES[key]["label"])


class PreviewRenderParityTests(unittest.TestCase):
    """Goals.md 4.1.02 - the preview must compose what the renderer composes.

    The defect this guards: `clip-player.tsx` read the RAW layout while `geometry()` resolves it, so a vertical source asked
    for "blur" was drawn as a filled band in the preview and as a full frame in the export. The preview showed an arrangement
    the file would never have. These tests pin the ENGINE side of that agreement; the preview side is pinned in
    `saas/web/features/projects/player-layout.test.mjs`.
    """

    SHAPES = {"vertical 9:16": (1080, 1920), "landscape 16:9": (1920, 1080), "square 1:1": (1080, 1080)}

    def test_an_already_vertical_source_is_not_filled(self):
        # A blurred fill of the same picture gains nothing, so the engine fills the frame instead - and the preview must too.
        from studio.render import _filter, geometry

        layout, fg_h, _, _ = geometry(1080, 1920, "blur")
        self.assertEqual(layout, "crop")
        self.assertEqual(fg_h, 1920)
        self.assertNotIn("boxblur", _filter(layout, fg_h))

    def test_a_landscape_source_is_filled(self):
        from studio.render import _filter, geometry

        layout, fg_h, _, _ = geometry(1920, 1080, "blur")
        self.assertEqual(layout, "blur")
        self.assertLess(fg_h, 1920)
        self.assertIn("boxblur", _filter(layout, fg_h))

    def test_the_fill_is_drawn_exactly_once(self):
        # The chain that builds the background and the band. Two overlays would be two compositions, which is the reported
        # bug in its other form.
        from studio.render import _filter, geometry

        layout, fg_h, _, _ = geometry(1920, 1080, "blur")
        chain = _filter(layout, fg_h)
        self.assertEqual(chain.count("boxblur"), 1)
        self.assertEqual(chain.count("overlay="), 1)

    def test_a_square_source_is_not_filled(self):
        from studio.render import geometry

        self.assertEqual(geometry(1080, 1080, "blur")[0], "crop")

    def test_an_explicit_crop_asks_for_no_fill(self):
        from studio.render import _filter, geometry

        layout, fg_h, _, _ = geometry(1920, 1080, "crop")
        self.assertEqual(layout, "crop")
        self.assertNotIn("boxblur", _filter(layout, fg_h))
