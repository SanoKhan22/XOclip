"""Setting only ONE of aspect/resolution must not break the export.

Reported by the owner: "sometimes the export fails" with a message shown in the editor. The worker log said:

    ValueError: Unknown profile None. Try one of 480p, 720p, 1080p, 4k.

`plan_export` reads `geometry.aspect` and `geometry.resolution`, then:

    frame_size = frame_for(ratio, profile) if ratio or profile else None

A document that sets the aspect but not the resolution - which the editor does, because the Layout tab writes `aspect`
and the profile defaults in the UI - passes that guard and calls `frame_for("9:16", None)`. `frame_for`'s parameters
have defaults, but a default does not apply to an EXPLICIT None, so it fell through to the allowlist check with
`profile is None` and raised.

The same shape exists for the other half: setting a resolution and no aspect.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.workers.export import plan_export


def document(**geometry):
    return {
        "schema_version": 1,
        "segments": [{"source_start_us": 0, "source_end_us": 4_000_000, "output_start_us": 0}],
        "captions": {"hidden": [], "text": {}},
        "geometry": geometry,
        "audio": {}, "overlay": None, "source": {}, "marks": [],
    }


WORDS = [{"id": "w1", "w": "hello", "s": 1.0, "e": 1.5}]


class HalfSpecifiedFrameTests(unittest.TestCase):
    def test_aspect_without_resolution_uses_the_default_profile(self):
        # Exactly the stored shape that failed: {"aspect": "9:16", "layout": "zoom", "caption_style": "hype"}.
        plan = plan_export(document(aspect="9:16", layout="zoom"), WORDS)
        self.assertEqual(plan.frame_size, (1080, 1920), "9:16 at the default 1080p profile is 1080x1920")

    def test_resolution_without_aspect_uses_the_default_ratio(self):
        plan = plan_export(document(resolution="720p"), WORDS)
        self.assertEqual(plan.frame_size, (720, 1280))

    def test_neither_means_no_frame_override(self):
        # Absent both, the renderer keeps its own default - which is what every clip before the frame control did.
        self.assertIsNone(plan_export(document(caption_style="bounce"), WORDS).frame_size)

    def test_both_still_names_the_profile_exactly(self):
        self.assertEqual(plan_export(document(aspect="1:1", resolution="720p"), WORDS).frame_size, (720, 720))
        self.assertEqual(plan_export(document(aspect="16:9", resolution="1080p"), WORDS).frame_size, (1920, 1080))

    def test_a_bad_ratio_is_still_refused(self):
        # The defaults must not turn a typo into a silent 9:16 render.
        with self.assertRaises(ValueError):
            plan_export(document(aspect="9:17"), WORDS)

    def test_a_bad_profile_is_still_refused(self):
        with self.assertRaises(ValueError):
            plan_export(document(resolution="8k"), WORDS)


if __name__ == "__main__":
    unittest.main(verbosity=2)
