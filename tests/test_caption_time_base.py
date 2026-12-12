"""Caption times from an edit document must land on the OUTPUT clock.

The owner's report: "when I export, the video is not actually changed - it is still the same". Part of that turned out to be
the opposite of unchanged: a document-derived export had NO captions in it at all.

The cause was a time-base mismatch. `plan_export` maps every word onto OUTPUT seconds (a 35 s clip taken from 17:13 of a
20-minute recording produces word times like 7.14, not 1040.14). `render_clip` captions `start..end` in SOURCE seconds
unless `pieces` says otherwise, and `clip_from_plan` only set `pieces` for multi-segment clips. So a one-segment document
was captioned against a source window of 1032.86..1068.34 and **every single word was filtered out**.

These tests pin the contract at the two places that can get it wrong.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from saas.workers.export import clip_from_plan, plan_export
from studio.render import build_ass


def document(segments=None):
    return {
        "schema_version": 1,
        "segments": segments or [{"source_start_us": 1_032_860_000, "source_end_us": 1_068_340_000,
                                  "output_start_us": 0}],
        "captions": {"hidden": [], "text": {}},
        "geometry": {"caption_style": "clean"},
        "audio": {}, "overlay": None, "source": {}, "marks": [],
    }


WORDS = [{"id": "w1", "w": "HELLO", "s": 1_040.0, "e": 1_040.5},
         {"id": "w2", "w": "WORLD", "s": 1_050.0, "e": 1_050.5}]


class CaptionClockTests(unittest.TestCase):
    def test_a_document_clip_declares_the_output_caption_clock(self):
        # The flag, not `pieces`, is what tells the renderer "these words are already on the output clock". `pieces` stays
        # absent for one segment on purpose: that path renders through a plain seek and must not become a join.
        clip = clip_from_plan(plan_export(document(), WORDS), {})
        self.assertTrue(clip.get("captions_on_output_clock"))
        self.assertNotIn("pieces", clip, "a one-segment clip must keep the plain seek path")

    def test_the_words_are_in_output_seconds_not_source_seconds(self):
        plan = plan_export(document(), WORDS)
        # 1040 s of source is 7.14 s into a clip that starts at 1032.86.
        self.assertAlmostEqual(plan.words[0]["s"], 7.14, places=2)
        self.assertLess(max(w["s"] for w in plan.words), 60, "words must be clip-relative, not recording-absolute")

    def test_captions_actually_render_for_a_late_clip(self):
        # The end-to-end assertion: build the ASS from the plan and require dialogue events at output times.
        plan = plan_export(document(), WORDS)
        clip = clip_from_plan(plan, {})
        pieces = clip.get("pieces")
        on_output = bool(clip.get("captions_on_output_clock")) or (bool(pieces) and len(pieces) > 1)
        cap_from = 0.0 if on_output else clip["start"]
        cap_to = (sum(b - a for a, b in pieces) if pieces else (clip["end"] - clip["start"])) if on_output else clip["end"]
        ass = build_ass(list(plan.words), cap_from, cap_to, "", "clean", [], 0.5, 0.8)
        dialogue = [line for line in ass.splitlines() if line.startswith("Dialogue")]
        self.assertEqual(len(dialogue), 2, f"both words must appear; got {len(dialogue)}: {ass[-400:]}")
        self.assertIn("0:00:07.14", dialogue[0])
        self.assertIn("HELLO", ass)

    def test_a_removed_gap_still_captions_on_the_output_clock(self):
        # Two segments joined: output 0..4, and the words must be relative to that, not to either source range.
        segs = [{"source_start_us": 100_000_000, "source_end_us": 102_000_000, "output_start_us": 0},
                {"source_start_us": 104_000_000, "source_end_us": 106_000_000, "output_start_us": 2_000_000}]
        words = [{"id": "w1", "w": "ONE", "s": 100.5, "e": 101.0},
                 {"id": "w2", "w": "TWO", "s": 104.5, "e": 105.0}]
        plan = plan_export(document(segs), words)
        clip = clip_from_plan(plan, {})
        self.assertEqual(len(clip["pieces"]), 2)
        cap_to = sum(b - a for a, b in clip["pieces"])
        self.assertAlmostEqual(cap_to, 4.0, places=2)
        ass = build_ass(list(plan.words), 0.0, cap_to, "", "clean", [], 0.5, 0.8)
        dialogue = [line for line in ass.splitlines() if line.startswith("Dialogue")]
        self.assertEqual(len(dialogue), 2, ass[-400:])


class FlatPathUnchangedTests(unittest.TestCase):
    """The flat (non-document) path must keep its SOURCE-time caption window.

    An account that never opened the editor exports through the flat path, where words ARE in source seconds. Changing
    that would break the case that had always worked.
    """

    def test_no_pieces_means_the_source_window(self):
        import inspect

        from studio import render

        source = inspect.getsource(render.render_clip)
        self.assertIn('caption_on_output_clock = bool(clip.get("captions_on_output_clock"))', source,
                      "the output clock must be an explicit flag, not inferred from `pieces`")
        # And the flat path must not set it: `clip_from_plan` is the only thing that does.
        import inspect as _inspect

        from saas.workers import remake

        self.assertNotIn("captions_on_output_clock", _inspect.getsource(remake.render_edit),
                         "the flat path must keep its source-time caption window")


if __name__ == "__main__":
    unittest.main()


class PreFilterClockTests(unittest.TestCase):
    """`_caption_words` filters BEFORE `build_ass`, so it needs the same clock.

    Fixing `build_ass` alone was not enough, and an exported file with zero captions is what caught it. This is the
    filter that runs first, and it was still comparing output-time words against a source-time window.
    """

    def test_output_clock_words_survive_the_pre_filter(self):
        from unittest.mock import patch

        from studio import recorded

        plan = plan_export(document(), WORDS)
        clip = clip_from_plan(plan, {})
        # The shape the worker actually renders: a 35 s clip out of a 17-minute recording.
        clip.update(start=1032.86, end=1068.34)

        captured = {}

        def fake_english(words, *args, **kwargs):
            captured["words"] = list(words)
            return list(words)

        with patch.object(recorded.brain, "english_captions", side_effect=fake_english), \
             patch.object(recorded.usage, "set_context", lambda *a, **k: None), \
             patch.object(recorded, "roman", create=True) as roman_mod:
            roman_mod.needs_roman.return_value = False
            roman_mod.words.side_effect = lambda ws: list(ws)
            out = recorded._caption_words({"creator": None, "title": ""}, clip, list(plan.words), 0.0)

        self.assertEqual(len(captured.get("words", [])), 2,
                         "both output-clock words must survive the pre-filter; a source-time window drops them all")
        self.assertEqual(len(out), 2)
