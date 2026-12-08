"""G2.2: stable word IDs, an editor window, and coverage that cannot lie.

Measured on real data first (`xoclip.recorded_transcripts`): a 1200 s Twitch window stored coverage 326.83 -> 1200.16,
so a third of that source has no words at all. The old endpoint returned every word with no id and no coverage, which
made three things impossible: an edit could not reference a word, the client could not tell "no speech here" from "not
transcribed yet", and a 3-hour VOD shipped its whole transcript to paint one clip.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.transcript_doc import (
    Word, TranscriptDoc, build_doc, window_words, classify_coverage,
)


def doc(words):
    return TranscriptDoc(attempt_id="a1b2c3d4-0000-0000-0000-000000000000", words=words,
                         coverage_start=words[0].s if words else None,
                         coverage_end=words[-1].e if words else None)


class StableIdTests(unittest.TestCase):
    def test_every_word_gets_an_id(self):
        d = build_doc("a1b2c3d4-0000-0000-0000-000000000000",
                      [{"w": "hello", "s": 0.0, "e": 0.5}, {"w": "world", "s": 0.6, "e": 1.0}],
                      0.0, 1.0)
        self.assertEqual([w.id for w in d.words], ["w0", "w1"])

    def test_ids_are_stable_across_rebuilds(self):
        # The identity must come from position in the immutable attempt, not from anything time-dependent.
        raw = [{"w": "a", "s": 0.0, "e": 1.0}, {"w": "b", "s": 1.0, "e": 2.0}]
        first = build_doc("attempt-1", raw, 0.0, 2.0)
        second = build_doc("attempt-1", raw, 0.0, 2.0)
        self.assertEqual([w.id for w in first.words], [w.id for w in second.words])

    def test_an_id_must_be_resolved_against_its_attempt(self):
        # `w3` means a different word in a different attempt, so the document carries the attempt it belongs to.
        d = build_doc("attempt-xyz", [{"w": "a", "s": 0.0, "e": 1.0}], 0.0, 1.0)
        self.assertEqual(d.attempt_id, "attempt-xyz")


class WindowTests(unittest.TestCase):
    def test_only_words_inside_the_window_are_returned(self):
        words = [Word("w0", "one", 0.0, 1.0), Word("w1", "two", 10.0, 11.0), Word("w2", "three", 20.0, 21.0)]
        got = window_words(words, 9.0, 19.0)
        self.assertEqual([w.text for w in got], ["two"])

    def test_a_word_spanning_the_window_edge_is_kept(self):
        # Cutting a word at the window boundary would drop speech that is audibly inside the clip.
        words = [Word("w0", "spanning", 9.5, 12.0)]
        self.assertEqual(len(window_words(words, 10.0, 20.0)), 1)

    def test_an_empty_window_returns_nothing(self):
        words = [Word("w0", "one", 0.0, 1.0)]
        self.assertEqual(window_words(words, 100.0, 200.0), [])


class CoverageTests(unittest.TestCase):
    def test_absent_is_not_empty(self):
        # No transcript row at all is different from a transcript with no words, and different again from a window
        # that happens to contain no speech. Collapsing these made the UI promise captions it could not show.
        self.assertEqual(classify_coverage(None, None, 0, 100), "absent")

    def test_a_window_before_the_first_word_is_uncovered(self):
        self.assertEqual(classify_coverage(326.83, 1200.16, 0, 300), "uncovered")

    def test_a_window_inside_coverage_is_full(self):
        self.assertEqual(classify_coverage(326.83, 1200.16, 400, 800), "full")

    def test_a_window_straddling_the_edge_is_partial(self):
        self.assertEqual(classify_coverage(326.83, 1200.16, 300, 400), "partial")

    def test_measured_real_value_behaves_as_expected(self):
        # The exact row measured in xoclip.recorded_transcripts for job e669f393.
        self.assertEqual(classify_coverage(326.83, 1200.16, 0, 1200), "partial")

    def test_a_silent_stretch_inside_coverage_is_empty_not_full(self):
        # Measured live: this transcript has a real 246-second silence from 340.3 s to 586.3 s. A window of
        # 400-500 s sits inside the covered range and contains no words at all. Reporting `full` there told the
        # panel captions were available over pure silence, which is the "empty section" case G2.2 names.
        self.assertEqual(classify_coverage(326.83, 1200.16, 400, 500, word_count=0), "empty")

    def test_the_same_window_with_words_is_full(self):
        self.assertEqual(classify_coverage(326.83, 1200.16, 400, 500, word_count=3), "full")

    def test_empty_never_masks_being_outside_coverage(self):
        # No words AND outside coverage is `uncovered`, not `empty` - we have not looked there, so we cannot say.
        self.assertEqual(classify_coverage(326.83, 1200.16, 0, 300, word_count=0), "uncovered")


class HideVersusCutTests(unittest.TestCase):
    def test_hiding_a_word_keeps_it_in_the_timeline(self):
        # Hide omits the caption; the audio and the image stay. That is what makes it different from a cut.
        w = Word("w0", "um", 5.0, 5.2)
        self.assertEqual(w.hidden_semantics(), "caption_omitted")

    def test_a_cut_is_a_timeline_operation_not_a_caption_flag(self):
        # G2.2 states this distinction explicitly; conflating them would silently silence audio.
        self.assertEqual(Word("w0", "um", 5.0, 5.2).cut_semantics(), "timeline_operation")


class UnicodeAndCorrectionTests(unittest.TestCase):
    def test_multi_speaker_unicode_words_survive_a_round_trip(self):
        # G2.2 names "multi-speaker Unicode" as an acceptance case. Nothing in the pipeline may mangle it: the ids are
        # positional, so a non-Latin word keeps its id and its text exactly.
        raw = [{"w": "こんにちは", "s": 0.0, "e": 1.0, "spk": "S1"},
               {"w": "ça va", "s": 1.0, "e": 2.0, "spk": "S2"},
               {"w": "😀", "s": 2.0, "e": 3.0}]
        d = build_doc("att-unicode", raw, 0.0, 3.0)
        self.assertEqual([w.text for w in d.words], ["こんにちは", "ça va", "😀"])
        self.assertEqual([w.id for w in d.words], ["w0", "w1", "w2"])
        self.assertEqual([w.speaker for w in d.words], ["S1", "S2", None])

    def test_a_corrected_spelling_does_not_move_the_id(self):
        # Correcting a word is an edit, and G2.2 puts edits in the EDL. The source transcript is immutable, so the id
        # must identify the same spoken word before and after - otherwise a correction could land on a neighbour.
        before = build_doc("att-1", [{"w": "teh", "s": 0.0, "e": 1.0}], 0.0, 1.0)
        after = build_doc("att-1", [{"w": "the", "s": 0.0, "e": 1.0}], 0.0, 1.0)
        self.assertEqual(before.words[0].id, after.words[0].id)

    def test_a_malformed_word_is_skipped_not_fatal(self):
        # One bad row must not deny a creator the whole transcript with a 500.
        raw = [{"w": "ok", "s": 0.0, "e": 1.0}, {"nope": 1}, {"w": 5, "s": 0, "e": 1}]
        d = build_doc("att-1", raw, 0.0, 1.0)
        self.assertEqual([w.text for w in d.words], ["ok"])


class HideProjectionTests(unittest.TestCase):
    """Hide/unhide is an acceptance case, and it needs no database to be provable.

    Storing the flags is the edit document's job (G2.3), but the *semantics* — hidden words leave the caption and stay
    in the audio — can be exercised now as a pure projection. That keeps the acceptance case honest without pretending
    an edit was saved.
    """

    def test_a_hidden_word_leaves_the_caption(self):
        from saas.api.transcript_doc import visible_words

        words = [Word("w0", "hello", 0.0, 1.0), Word("w1", "um", 1.0, 1.2), Word("w2", "world", 1.2, 2.0)]
        self.assertEqual([w.text for w in visible_words(words, {"w1"})], ["hello", "world"])

    def test_a_hidden_word_keeps_its_place_in_time(self):
        # The audio is unchanged, so the surviving words must not be retimed - hiding is a caption operation only.
        from saas.api.transcript_doc import visible_words

        words = [Word("w0", "a", 0.0, 1.0), Word("w1", "b", 1.0, 2.0), Word("w2", "c", 2.0, 3.0)]
        kept = visible_words(words, {"w1"})
        self.assertEqual([(w.s, w.e) for w in kept], [(0.0, 1.0), (2.0, 3.0)])

    def test_unhiding_restores_the_word(self):
        from saas.api.transcript_doc import visible_words

        words = [Word("w0", "hello", 0.0, 1.0), Word("w1", "um", 1.0, 1.2)]
        self.assertEqual(len(visible_words(words, {"w1"})), 1)
        self.assertEqual(len(visible_words(words, set())), 2)

    def test_hiding_an_unknown_id_changes_nothing(self):
        from saas.api.transcript_doc import visible_words

        words = [Word("w0", "hello", 0.0, 1.0)]
        self.assertEqual(len(visible_words(words, {"w99"})), 1)

    def test_hiding_every_word_leaves_an_empty_caption_not_an_error(self):
        from saas.api.transcript_doc import visible_words

        words = [Word("w0", "a", 0.0, 1.0)]
        self.assertEqual(visible_words(words, {"w0"}), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
