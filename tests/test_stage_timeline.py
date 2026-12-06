"""When each stage of a job happened, in a vocabulary a client can rely on.

Goals.md G1.4 asks for "stage timestamps for acquisition, proxy/ASR, curation, first output and completion",
and says "eleven Projects support partial success when at least one clip is playable" while warning that a
UI must describe progress "without inventing phase estimates".

Today a stage is whatever sentence the worker last sent — "Rendering complete", "Source could not be
prepared", "Render failed". Those are good copy and bad data: a client cannot ask "how long did curation
take" from them, and the set is open, so nothing can be counted or charted.

What this pins down:
  * a closed vocabulary of stages, so every job reports the same names;
  * when each stage first began, recorded once, so a later duplicate does not move the clock;
  * acquisition is a stage even though no worker has run yet, because a Twitch source is fetched before
    processing starts;
  * the human sentence is still carried, unchanged.
"""

import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

from saas.data import stages
from saas.data.stages import Stage


class VocabularyTests(unittest.TestCase):
    def test_the_named_stages_exist(self):
        # Goals.md G1.4 names these five.
        names = {s.value for s in Stage}
        for wanted in ("acquisition", "transcription", "curation", "first_output", "done"):
            self.assertIn(wanted, names)

    def test_the_vocabulary_is_closed(self):
        with self.assertRaises(ValueError):
            Stage("not_a_stage")

    def test_an_unknown_worker_sentence_maps_to_unknown_rather_than_raising(self):
        # The worker is free to write new prose; that must not crash the request that reports it.
        self.assertEqual(stages.classify("Something new the worker invented"), Stage.unknown)

    def test_known_sentences_map_to_their_stage(self):
        self.assertEqual(stages.classify("Rendering complete"), Stage.done)
        self.assertEqual(stages.classify("Source could not be prepared"), Stage.failed)
        self.assertEqual(stages.classify("Render failed"), Stage.failed)

    def test_the_human_sentence_survives_alongside_the_stage(self):
        # The sentence is the product copy; the stage is the data. Both are kept.
        entry = stages.record(Stage.curation, "Finding the best moments")
        self.assertEqual(entry["stage"], "curation")
        self.assertEqual(entry["label"], "Finding the best moments")


class TimestampTests(unittest.TestCase):
    def test_the_first_time_a_stage_is_seen_is_kept(self):
        timeline = {}
        stages.add(timeline, Stage.curation, at=100.0)
        stages.add(timeline, Stage.curation, at=250.0)
        self.assertEqual(timeline["curation"], 100.0)

    def test_a_later_stage_does_not_disturb_an_earlier_one(self):
        timeline = {}
        stages.add(timeline, Stage.curation, at=100.0)
        stages.add(timeline, Stage.first_output, at=300.0)
        self.assertEqual(timeline["curation"], 100.0)
        self.assertEqual(timeline["first_output"], 300.0)

    def test_durations_are_derived_from_the_recorded_times(self):
        timeline = {}
        stages.add(timeline, Stage.acquisition, at=10.0)
        stages.add(timeline, Stage.curation, at=70.0)
        spans = stages.spans(timeline)
        self.assertEqual(spans["acquisition_to_curation"], 60.0)

    def test_a_missing_stage_yields_no_duration_rather_than_a_zero(self):
        # A zero would read as "instant", which is a claim; absent is the truth.
        timeline = {}
        stages.add(timeline, Stage.acquisition, at=10.0)
        self.assertNotIn("curation", timeline)
        spans = stages.spans(timeline)
        self.assertNotIn("acquisition_to_curation", spans)

    def test_an_empty_timeline_reports_nothing(self):
        self.assertEqual(stages.spans({}), {})

    def test_a_negative_span_is_impossible(self):
        # Times are supplied by callers; a clock that goes backwards must not produce a negative duration.
        timeline = {"acquisition": 100.0, "curation": 50.0}
        spans = stages.spans(timeline)
        self.assertNotIn("acquisition_to_curation", spans)


if __name__ == "__main__":
    unittest.main(verbosity=2)
