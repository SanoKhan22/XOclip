"""The API must be able to validate a style WITHOUT the studio package installed.

The EU API image (`api_image` in `saas/workers/modal_api.py`) is built from `database_image`, which adds only the
`saas` package. `studio` is added to `render_image` only, because the render worker needs ffmpeg, fonts and the
speech model and the API does not.

`saas/api/remakes.py` imports `ClipEdit` from `saas.workers.remake`, and `ClipEdit._known_style` imported
`studio.render.STYLES` at VALIDATION time. So on the API, every export request raised
`ModuleNotFoundError: No module named 'studio'` and returned 500. The export endpoint was dead in production while
the local tests passed, because this checkout has `studio` importable.

This test runs the validator in a subprocess with `studio` masked, which is the only way to reproduce the image the
API actually runs in.
"""
import subprocess
import sys
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def run_without_studio(code: str) -> subprocess.CompletedProcess:
    """Run `code` with `studio` unimportable, as it is inside the API image."""
    blocker = textwrap.dedent(
        """
        import sys
        # Make `studio` unimportable the way it is in the API image.
        class _Block:
            def find_module(self, name, path=None):
                return self if name == "studio" or name.startswith("studio.") else None
            def find_spec(self, name, path=None, target=None):
                if name == "studio" or name.startswith("studio."):
                    raise ModuleNotFoundError("No module named 'studio'")
                return None
        sys.meta_path.insert(0, _Block())
        """
    )
    return subprocess.run([sys.executable, "-c", blocker + code], cwd=str(ROOT),
                          capture_output=True, text=True, timeout=120)


class StyleValidationWithoutStudioTests(unittest.TestCase):
    def test_a_known_style_validates_without_the_studio_package(self):
        # The exact call the API makes when an export request arrives.
        result = run_without_studio(textwrap.dedent(
            """
            from saas.workers.remake import ClipEdit
            edit = ClipEdit(start=0, end=4, style="clean")
            print("OK", edit.style)
            """
        ))
        self.assertEqual(result.returncode, 0,
                         "validating ClipEdit must not need `studio`; the API image does not ship it\n"
                         + result.stderr[-1500:])
        self.assertIn("OK clean", result.stdout)

    def test_an_unknown_style_is_still_refused_without_the_studio_package(self):
        # The validator exists to refuse a style the engine cannot draw. It must still do that, or moving the check
        # would have traded a 500 for a silently wrong render.
        result = run_without_studio(textwrap.dedent(
            """
            from saas.workers.remake import ClipEdit
            try:
                ClipEdit(start=0, end=4, style="not-a-style")
            except Exception as error:
                print("REFUSED", type(error).__name__)
            else:
                print("ACCEPTED")
            """
        ))
        self.assertEqual(result.returncode, 0, result.stderr[-1500:])
        self.assertIn("REFUSED", result.stdout)

    def test_the_style_table_is_reachable_without_studio(self):
        # Whatever the validator consults must be importable from the API image.
        result = run_without_studio(textwrap.dedent(
            """
            from saas.workers.remake import caption_style_names
            print("STYLES", sorted(caption_style_names())[:3], len(caption_style_names()))
            """
        ))
        self.assertEqual(result.returncode, 0, result.stderr[-1500:])
        self.assertIn("STYLES", result.stdout)


class StylesAgreeWithRendererTests(unittest.TestCase):
    """The API accepts a name here and the renderer draws from its own table.

    Those two lists drifting is the quiet half of this defect: a name the API accepts but the renderer does not know falls
    back to Bounce in `STYLES.get(style_name, STYLES["bounce"])`, so the export succeeds and looks wrong.
    """

    def test_the_accepted_names_are_exactly_the_drawable_names(self):
        import re

        from saas.caption_styles import caption_style_names

        source = (ROOT / "studio/render.py").read_text(encoding="utf-8")
        block = source[source.index("STYLES = {"):]
        drawable = set(re.findall(r'^    "([a-z]+)":', block, re.M))
        self.assertTrue(drawable, "the STYLES table was not found; this test would pass vacuously")
        self.assertEqual(caption_style_names(), drawable,
                         "saas/caption_styles.py and studio/render.py must list the same styles")

    def test_the_clip_options_endpoint_advertises_every_style(self):
        from saas.caption_styles import CAPTION_STYLES, caption_style_names

        self.assertEqual(set(CAPTION_STYLES), caption_style_names())
        self.assertEqual(len(CAPTION_STYLES), 5,
                         "the engine draws five styles; advertising fewer hides the one-word modes")


if __name__ == "__main__":
    unittest.main()
