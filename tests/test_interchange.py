"""G3.4 — downloads and interchange, tested as pure functions first.

The formats are the part that can be wrong in ways nobody notices: an SRT whose timings drift, or an XML that parses here
and not in Premiere. These tests pin the properties the goal actually asks for ("SRT timings are monotonic within output
bounds. XML parses and all relative assets resolve") plus the two hazards that come from untrusted titles: path traversal
in the zip and malformed XML.

Nothing here claims an NLE import. There is no Premiere or Resolve in this environment, so that claim stays unmade.
"""
import re
import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, ".")

from saas.workers.interchange import (
    Cue,
    cues_from_document,
    safe_name,
    srt_time,
    to_srt,
    to_xmeml,
)

US = 1_000_000


def document(segments=None, hidden=(), text=None):
    return {
        "schema_version": 1,
        "segments": segments or [{"source_start_us": 0, "source_end_us": 10_000_000, "output_start_us": 0}],
        "captions": {"hidden": list(hidden), "text": dict(text or {})},
        "geometry": {},
        "audio": {},
        "overlay": None,
        "source": {},
    }


def words(*pairs):
    return [{"id": f"w{i}", "w": w, "s": s, "e": e} for i, (w, s, e) in enumerate(pairs)]


class SrtTimeTests(unittest.TestCase):
    def test_the_comma_is_used_not_a_dot(self):
        # Some players accept a dot; many do not. The comma is the format.
        self.assertIn(",", srt_time(1_500_000))
        self.assertNotIn(".", srt_time(1_500_000))

    def test_time_is_zero_padded(self):
        self.assertEqual(srt_time(0), "00:00:00,000")
        self.assertEqual(srt_time(61_234_000), "00:01:01,234")

    def test_negative_time_clamps_rather_than_producing_a_minus(self):
        self.assertEqual(srt_time(-500), "00:00:00,000")


class CueTests(unittest.TestCase):
    def test_words_are_grouped_into_phrases_not_one_cue_each(self):
        # A word-per-cue SRT is unreadable and every editor re-flows it badly.
        source = words(("hello", 0.0, 0.4), ("there", 0.5, 0.9), ("general", 1.0, 1.5))
        cues = cues_from_document(document(), source)
        self.assertEqual(len(cues), 1)
        self.assertEqual(cues[0].text, "hello there general")

    def test_a_long_pause_starts_a_new_cue(self):
        source = words(("first", 0.0, 0.4), ("second", 3.0, 3.4))
        cues = cues_from_document(document(), source)
        self.assertEqual(len(cues), 2)

    def test_hidden_words_are_absent_from_the_subtitle(self):
        # A caption track containing words the clip does not say is a subtitle for a different video.
        source = words(("keep", 0.0, 0.4), ("drop", 0.5, 0.9))
        cues = cues_from_document(document(hidden=["w1"]), source)
        self.assertNotIn("drop", cues[0].text)

    def test_corrections_are_applied(self):
        source = words(("teh", 0.0, 0.4), ("cat", 0.5, 0.9))
        cues = cues_from_document(document(text={"w0": "the"}), source)
        self.assertEqual(cues[0].text, "the cat")

    def test_cues_are_monotonic_and_inside_the_output(self):
        # The goal's own criterion: "SRT timings are monotonic within output bounds."
        source = words(*[(f"w{i}", i * 0.5, i * 0.5 + 0.4) for i in range(20)])
        doc = document()
        cues = cues_from_document(doc, source)
        self.assertTrue(cues)
        previous_end = -1
        for cue in cues:
            self.assertGreaterEqual(cue.start_us, 0)
            self.assertLessEqual(cue.end_us, 10_000_000, "a cue cannot outlast the clip")
            self.assertGreaterEqual(cue.start_us, previous_end, "cues must not overlap or run backwards")
            previous_end = cue.end_us

    def test_a_cut_word_is_dropped_rather_than_placed_at_zero(self):
        # A word whose onset fell inside a removed gap must not jump to the start of the clip.
        doc = document([
            {"source_start_us": 0, "source_end_us": 2_000_000, "output_start_us": 0},
            {"source_start_us": 8_000_000, "source_end_us": 10_000_000, "output_start_us": 2_000_000},
        ])
        source = words(("gone", 3.0, 3.4), ("kept", 8.5, 8.9))
        cues = cues_from_document(doc, source)
        self.assertNotIn("gone", " ".join(c.text for c in cues))
        self.assertIn("kept", " ".join(c.text for c in cues))

    def test_no_words_means_no_cues(self):
        self.assertEqual(cues_from_document(document(), []), [])


class SrtTextTests(unittest.TestCase):
    def test_cues_are_numbered_from_one(self):
        text = to_srt([Cue(0, 1_000_000, "one"), Cue(2_000_000, 3_000_000, "two")])
        self.assertTrue(text.startswith("1\n"))
        self.assertIn("\n2\n", text)

    def test_the_arrow_format_is_exact(self):
        text = to_srt([Cue(0, 1_500_000, "x")])
        self.assertIn("00:00:00,000 --> 00:00:01,500", text)

    def test_every_cue_block_is_three_lines_then_a_blank(self):
        text = to_srt([Cue(0, 1_000_000, "one"), Cue(2_000_000, 3_000_000, "two")])
        blocks = [b for b in text.split("\n\n") if b.strip()]
        self.assertEqual(len(blocks), 2)
        for block in blocks:
            self.assertEqual(len(block.strip().split("\n")), 3)


class SafeNameTests(unittest.TestCase):
    """Clip titles are untrusted text that becomes a folder name inside a zip."""

    def test_path_traversal_is_neutralised(self):
        for attempt in ("../etc/passwd", "..\\..\\windows", "a/../../b"):
            name = safe_name(attempt)
            self.assertNotIn("..", name)
            self.assertNotIn("/", name)
            self.assertNotIn("\\", name)

    def test_reserved_characters_are_replaced(self):
        self.assertNotIn(":", safe_name("a:b"))
        self.assertNotIn("*", safe_name("a*b"))
        self.assertNotIn("?", safe_name("a?b"))

    def test_an_empty_title_still_produces_a_name(self):
        for blank in ("", "   ", "...", "///"):
            self.assertTrue(safe_name(blank), f"{blank!r} must not produce an empty folder name")

    def test_a_long_title_is_truncated(self):
        self.assertLessEqual(len(safe_name("x" * 500)), 80)

    def test_an_ampersand_survives_for_the_xml_writer_to_escape(self):
        # It must reach the XML writer intact so ElementTree can escape it; stripping it here would silently drop text.
        self.assertIn("&", safe_name("cats & dogs"))


class XmemlTests(unittest.TestCase):
    def setUp(self):
        self.xml = to_xmeml(title="Cats & Dogs", width=1080, height=1920, fps=30,
                            duration_us=10_000_000, video_name="clip.mp4", audio_name="audio.m4a")

    def test_it_parses(self):
        # The goal: "XML parses and all relative assets resolve."
        root = ET.fromstring(self.xml.split("\n", 2)[2])
        self.assertEqual(root.tag, "xmeml")
        self.assertEqual(root.get("version"), "4")

    def test_an_ampersand_in_the_title_does_not_break_the_document(self):
        root = ET.fromstring(self.xml.split("\n", 2)[2])
        self.assertEqual(root.find(".//sequence/name").text, "Cats & Dogs")

    def test_the_sequence_carries_the_real_dimensions(self):
        root = ET.fromstring(self.xml.split("\n", 2)[2])
        self.assertEqual(root.find(".//samplecharacteristics/width").text, "1080")
        self.assertEqual(root.find(".//samplecharacteristics/height").text, "1920")

    def test_every_pathurl_is_relative(self):
        root = ET.fromstring(self.xml.split("\n", 2)[2])
        for path in root.iter("pathurl"):
            self.assertNotIn("://", path.text, "an absolute URL would break the moment the package moves")
            self.assertFalse(path.text.startswith("/"), "a rooted path is not portable")
            self.assertIn(path.text, ("clip.mp4", "audio.m4a"))

    def test_both_media_tracks_are_present(self):
        root = ET.fromstring(self.xml.split("\n", 2)[2])
        self.assertIsNotNone(root.find(".//media/video"))
        self.assertIsNotNone(root.find(".//media/audio"))

    def test_a_video_only_package_omits_the_audio_track(self):
        xml = to_xmeml(title="Silent", width=1080, height=1920, fps=30, duration_us=5_000_000,
                       video_name="clip.mp4", audio_name=None)
        root = ET.fromstring(xml.split("\n", 2)[2])
        self.assertIsNone(root.find(".//media/audio"))

    def test_it_does_not_claim_transforms_it_does_not_have(self):
        # Our captions are burned into the picture. A Basic Motion filter would move the video without moving its
        # captions, which looks broken - so the writer must not emit one.
        self.assertNotIn("Basic Motion", self.xml)
        self.assertNotIn("<filter>", self.xml)


if __name__ == "__main__":
    unittest.main()


class BulkAuthorizationTests(unittest.TestCase):
    """G3.4.6 — every id in a bulk request is authorized on its own.

    A clip id is only unique within an attempt, so a handler that trusted the job and looped over the list would hand out
    another workspace's clip to anyone who guessed an id.
    """

    def setUp(self):
        self.api = Path("saas/api/interchange.py").read_text(encoding="utf-8")
        self.bulk = self.api[self.api.index("def bulk_download"):]

    def test_each_id_goes_through_the_membership_check(self):
        self.assertIn("_clip(conn, workspace_id, job_id, clip_id, user_id)", self.bulk,
                      "every element is looked up with the caller's own user id")

    def test_an_unauthorized_id_fails_the_whole_request(self):
        # Skipping it silently would return fewer clips than were asked for, which the caller cannot see.
        self.assertNotIn("continue", self.bulk)
        self.assertNotIn("except HTTPException", self.bulk)

    def test_the_list_is_bounded_and_deduplicated(self):
        self.assertIn("max_length=50", self.api)
        self.assertIn("min_length=1", self.api)
        self.assertIn("Ask for each clip once.", self.api)

    def test_titles_cannot_collide_or_escape(self):
        self.assertIn("safe_name(", self.bulk)
        # Two clips can share a title, so the folder is indexed rather than assumed unique.
        self.assertIn("enumerate(body.ids, start=1)", self.bulk)

    def test_the_single_clip_routes_check_membership_too(self):
        for route in ("def captions_srt", "def interchange_zip"):
            body = self.api[self.api.index(route):]
            body = body[:body.index("\n@router")] if "\n@router" in body else body
            self.assertIn("_clip(conn, workspace_id, job_id, clip_id, user_id)", body, route)


class RouteOrderTests(unittest.TestCase):
    def test_the_srt_and_zip_routes_are_not_shadowed(self):
        # `/clips/{clip_id}/links` lives in jobs.py under the same prefix; these paths are distinct, but the check is
        # cheap and catches a copy-paste that would make one of them unreachable.
        api = Path("saas/api/interchange.py").read_text(encoding="utf-8")
        self.assertIn('"/{job_id}/clips/{clip_id}/captions.srt"', api)
        self.assertIn('"/{job_id}/clips/{clip_id}/interchange.zip"', api)

    def test_the_bulk_route_is_registered(self):
        app = Path("saas/api/app.py").read_text(encoding="utf-8")
        self.assertIn("interchange_router", app)


class ProfileTests(unittest.TestCase):
    """G3.4.5 — ratios and resolution profiles as RENDER targets, not post-process scales.

    Downscaling a 1080p render afterwards would keep the caption geometry of the larger frame and produce softer text than
    rendering at the target size. The renderer lays out for whatever frame it is given, so the profile is passed down.
    """

    def test_the_profile_names_the_short_side(self):
        from saas.workers.interchange import frame_for

        # "1080p" in a 16:9 frame is 1920x1080, which is what a creator means by it.
        self.assertEqual(frame_for("16:9", "1080p"), (1920, 1080))
        self.assertEqual(frame_for("9:16", "1080p"), (1080, 1920))

    def test_every_ratio_at_every_profile_is_even(self):
        # yuv420p requires even dimensions; an odd width fails at encode time rather than here.
        from saas.workers.interchange import PROFILE_HEIGHTS, RATIOS, frame_for

        for ratio in RATIOS:
            for profile in PROFILE_HEIGHTS:
                width, height = frame_for(ratio, profile)
                self.assertEqual(width % 2, 0, f"{ratio} {profile} width")
                self.assertEqual(height % 2, 0, f"{ratio} {profile} height")

    def test_an_unknown_value_is_refused_by_name(self):
        from saas.workers.interchange import frame_for

        with self.assertRaises(ValueError) as caught:
            frame_for("21:9", "1080p")
        self.assertIn("21:9", str(caught.exception))
        self.assertIn("9:16", str(caught.exception), "the message lists what is allowed")

    def test_an_absurd_frame_is_refused(self):
        from saas.workers.interchange import RATIOS, frame_for

        # A profile far beyond 4K must not produce a request the encoder cannot serve.
        with self.assertRaises(ValueError):
            frame_for("16:9", "8k")

    def test_the_default_matches_the_current_renderer(self):
        from saas.workers.interchange import frame_for

        # studio/config.py:267 - OUT_W, OUT_H, OUT_FPS = 1080, 1920, 30.
        self.assertEqual(frame_for(), (1080, 1920))
