"""G2.3.3: the source->output time map.

Goals.md gives the fixture explicitly:

    source intervals [2 s, 5 s) and [8 s, 10 s) produce a 5 s output. Source 8.5 s maps to output 3.5 s and source 6 s
    is cut. Caption and audio export use the same mapping.

One function serves captions and audio, because if they mapped independently they would drift and the captions would
slide off the speech.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.edl import EdlDocument, SCHEMA_VERSION
from saas.api.timemap import TimeMap, CutPoint

SEGMENTS = [
    {"source_start_us": 2_000_000, "source_end_us": 5_000_000, "output_start_us": 0},
    {"source_start_us": 8_000_000, "source_end_us": 10_000_000, "output_start_us": 3_000_000},
]


def map_():
    return TimeMap(EdlDocument.validate({"schema_version": SCHEMA_VERSION, "segments": SEGMENTS}))


class FixtureTests(unittest.TestCase):
    def test_the_fixture_produces_a_five_second_output(self):
        self.assertEqual(map_().output_duration_us, 5_000_000)

    def test_source_8_5s_maps_to_output_3_5s(self):
        self.assertEqual(map_().source_to_output(8_500_000), 3_500_000)

    def test_source_6s_is_cut(self):
        # Between the two segments, so it is in the source and not in the output.
        self.assertIsNone(map_().source_to_output(6_000_000))


class EdgeTests(unittest.TestCase):
    def test_the_start_of_a_segment_maps_to_its_output_start(self):
        self.assertEqual(map_().source_to_output(2_000_000), 0)
        self.assertEqual(map_().source_to_output(8_000_000), 3_000_000)

    def test_the_end_of_a_segment_is_outside_it(self):
        # Half-open [start, end): the end boundary belongs to nothing, which is what stops a frame being counted twice.
        self.assertIsNone(map_().source_to_output(5_000_000))

    def test_just_before_the_end_is_inside(self):
        self.assertEqual(map_().source_to_output(4_999_999), 2_999_999)

    def test_negative_and_absurd_times_are_cut(self):
        self.assertIsNone(map_().source_to_output(-1))
        self.assertIsNone(map_().source_to_output(10_000_000))

    def test_the_output_never_exceeds_the_output_duration(self):
        m = map_()
        for us in range(0, 11_000_000, 250_000):
            out = m.source_to_output(us)
            if out is not None:
                self.assertLess(out, m.output_duration_us)


class ReverseTests(unittest.TestCase):
    def test_output_maps_back_to_source(self):
        # Export needs both directions: a caption is timed in the output but cut from the source.
        self.assertEqual(map_().output_to_source(3_500_000), 8_500_000)

    def test_outside_the_output_is_cut(self):
        self.assertIsNone(map_().output_to_source(5_000_000))

    def test_the_map_round_trips(self):
        m = map_()
        for source in (2_000_000, 3_000_000, 4_999_999, 8_000_000, 9_500_000):
            out = m.source_to_output(source)
            self.assertEqual(m.output_to_source(out), source)


class CutTests(unittest.TestCase):
    def test_it_reports_which_ranges_were_cut(self):
        # Export needs to know what to drop, not only where things landed. The tail is deliberately NOT reported: the
        # map does not know the source duration, so inventing an open-ended cut would be a claim it cannot support.
        # Export pairs this with the probed duration to build the tail itself.
        cuts = map_().cuts()
        self.assertEqual([(c.start_us, c.end_us) for c in cuts],
                         [(0, 2_000_000), (5_000_000, 8_000_000)])

    def test_the_tail_is_not_reported_as_a_cut(self):
        self.assertNotIn(None, [c.end_us for c in map_().cuts()])

    def test_a_document_covering_everything_has_only_tail_cuts(self):
        m = TimeMap(EdlDocument.validate({"schema_version": SCHEMA_VERSION, "segments": [
            {"source_start_us": 0, "source_end_us": 5_000_000, "output_start_us": 0}]}))
        self.assertEqual(m.cuts(), [])


class SingleSegmentTests(unittest.TestCase):
    def test_a_single_segment_is_the_identity_shifted(self):
        m = TimeMap(EdlDocument.validate({"schema_version": SCHEMA_VERSION, "segments": [
            {"source_start_us": 22_730_000, "source_end_us": 34_410_000, "output_start_us": 0}]}))
        self.assertEqual(m.source_to_output(22_730_000), 0)
        self.assertEqual(m.source_to_output(30_000_000), 30_000_000 - 22_730_000)
        self.assertEqual(m.output_duration_us, 11_680_000)


if __name__ == "__main__":
    unittest.main(verbosity=2)
