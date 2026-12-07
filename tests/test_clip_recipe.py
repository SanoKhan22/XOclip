"""The recipe a job carries, and the three paths G1.3 asks to be explicit.

G1.3: "Version recipe values for mode, time range, clip duration range, caption language, aspect, genre and
requested moments. Offer basic, visual/multimodal, and edit-only paths as explicit settings."

Measured against the code before writing this, so the tests describe the gap rather than this author's hopes:
  - range, duration, captions, aspect, style and layout exist and reach the worker.
  - `version_mode` is accepted by the API ("new" | "reclip") and appears in DEFAULTS, but `studio/recorded.py`
    never reads it, so asking for a reclip silently produces the same selection as a first cut.
  - `language` is *detected* from YouTube captions and never accepted as a setting.
  - no mode, no genre and no recipe version exist at all.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.creators import ClipDefaults


class ExistingVocabularyTests(unittest.TestCase):
    """These must keep working; the new fields are additive."""

    def test_the_recipe_still_defaults_to_the_current_behaviour(self):
        recipe = ClipDefaults()
        self.assertEqual(recipe.style, "bounce")
        self.assertEqual(recipe.layout, "blur")
        self.assertEqual(recipe.aspect, "9:16")
        self.assertIsNone(recipe.range_start)

    def test_a_range_must_ascend(self):
        with self.assertRaises(ValueError):
            ClipDefaults(range_start=100, range_end=50)

    def test_min_must_be_shorter_than_max(self):
        with self.assertRaises(ValueError):
            ClipDefaults(min_len=60, max_len=30)


class ModeTests(unittest.TestCase):
    def test_the_three_paths_are_explicit_and_default_to_the_current_behaviour(self):
        # "basic" is what XOclip does today: transcribe, ask the model, cut. The other two are the ones the
        # OpusClip audit describes (visual/multimodal selection, and edit-only with no new selection).
        self.assertEqual(ClipDefaults().mode, "basic")
        for mode in ("basic", "visual", "edit_only"):
            with self.subTest(mode=mode):
                self.assertEqual(ClipDefaults(mode=mode).mode, mode)

    def test_an_unknown_mode_is_refused_rather_than_ignored(self):
        with self.assertRaises(ValueError):
            ClipDefaults(mode="cinematic")


class RecipeVersionTests(unittest.TestCase):
    def test_a_recipe_carries_a_version(self):
        # Without one, a saved recipe cannot be distinguished from the same fields after a default changes.
        self.assertGreaterEqual(ClipDefaults().recipe_version, 1)

    def test_caption_language_is_a_setting_not_only_a_detection(self):
        # Today the worker only ever *detects* the language. Accepting it as a setting lets a creator say
        # "this is Dutch" when detection is wrong or absent.
        self.assertIsNone(ClipDefaults().caption_language)
        self.assertEqual(ClipDefaults(caption_language="nl").caption_language, "nl")


class HonouredTests(unittest.TestCase):
    """A field the API accepts but the worker ignores is worse than no field: it looks like it works."""

    def test_edit_only_skips_the_curation_call(self):
        import re
        from pathlib import Path
        source = Path(__file__).resolve().parents[1] / "studio" / "recorded.py"
        text = source.read_text()
        # The branch must exist and must not fall through to find_clips when the mode is edit_only.
        self.assertIn('o.get("mode") == "edit_only"', text)
        block = text[text.index('o.get("mode") == "edit_only"'):]
        head = block[:block.index("else:")]
        self.assertNotIn("find_clips", head, "edit_only must not call the model")

    def test_the_worker_receives_the_mode(self):
        # The merge is `{**DEFAULTS, **clip_options}`; DEFAULTS must carry the new keys or a job without them
        # would raise KeyError inside the engine.
        from studio import recorded
        for key in ("mode", "recipe_version", "caption_language"):
            with self.subTest(key=key):
                self.assertIn(key, recorded.DEFAULTS)


if __name__ == "__main__":
    unittest.main(verbosity=2)
