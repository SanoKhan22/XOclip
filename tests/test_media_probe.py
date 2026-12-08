"""G3.1.1: a source is probed before anything is built from it.

The two facts that silently break a compositor are rotation and variable frame rate. A 90-degree phone video crops from
the wrong axis, and a VFR source drifts against the time map - both look like "the preview is wrong" rather than "we never
read the metadata". So the probe records them explicitly instead of assuming 16:9 at 30fps.

`probe_mp4` already exists and parses ffprobe JSON; this widens what it reads and gives callers a typed result.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.storage.media import parse_probe


def ffprobe(**overrides):
    """A realistic ffprobe -show_streams -show_format payload."""
    base = {
        "format": {"duration": "15.300000", "format_name": "mov,mp4,m4a,3gp,3g2,mj2"},
        "streams": [
            {"codec_type": "video", "codec_name": "h264", "width": 1080, "height": 1920,
             "r_frame_rate": "30/1", "avg_frame_rate": "30/1", "duration": "15.3"},
            {"codec_type": "audio", "codec_name": "aac", "channels": 2, "sample_rate": "48000"},
        ],
    }
    base.update(overrides)
    return base


class ProbeParsingTests(unittest.TestCase):
    def test_a_portrait_video_reports_its_real_dimensions(self):
        result = parse_probe(ffprobe())
        self.assertEqual((result.width, result.height), (1080, 1920))

    def test_duration_comes_from_the_format_not_a_stream(self):
        # Stream durations are often absent for fragmented MP4; the container is the reliable source.
        payload = ffprobe()
        del payload["streams"][0]["duration"]
        self.assertEqual(parse_probe(payload).duration_seconds, 15.3)

    def test_a_missing_duration_is_none_rather_than_zero(self):
        # Zero would mean "instant clip" and then divide-by-zero somewhere. Unknown is honest.
        payload = ffprobe()
        del payload["format"]["duration"]
        self.assertIsNone(parse_probe(payload).duration_seconds)

    def test_rotation_is_read_from_the_display_matrix(self):
        # ffprobe reports rotation as a side_data entry; ignoring it crops from the wrong axis.
        payload = ffprobe()
        payload["streams"][0]["side_data_list"] = [{"side_data_type": "Display Matrix", "rotation": -90}]
        # Normalised modulo 360: a clockwise -90 is the same displayed orientation as 270, and both swap the axes, which
        # is the only thing orientation logic depends on.
        self.assertEqual(parse_probe(payload).rotation, 270)

    def test_no_side_data_means_no_rotation(self):
        self.assertEqual(parse_probe(ffprobe()).rotation, 0)

    def test_a_rotation_above_a_full_turn_is_normalised(self):
        payload = ffprobe()
        payload["streams"][0]["side_data_list"] = [{"side_data_type": "Display Matrix", "rotation": 450}]
        self.assertEqual(parse_probe(payload).rotation, 90)

    def test_variable_frame_rate_is_detected_by_comparing_the_two_rates(self):
        # r_frame_rate is the nominal rate; a mismatch against avg_frame_rate means the timing is not uniform.
        payload = ffprobe()
        payload["streams"][0]["r_frame_rate"] = "30000/1001"
        payload["streams"][0]["avg_frame_rate"] = "27/1"
        self.assertTrue(parse_probe(payload).variable_frame_rate)

    def test_a_constant_frame_rate_is_not_flagged(self):
        self.assertFalse(parse_probe(ffprobe()).variable_frame_rate)

    def test_audio_track_presence_is_recorded(self):
        self.assertTrue(parse_probe(ffprobe()).has_audio)

    def test_a_silent_video_is_recorded_as_having_no_audio(self):
        payload = ffprobe()
        payload["streams"] = [payload["streams"][0]]
        self.assertFalse(parse_probe(payload).has_audio)

    def test_a_video_with_no_video_stream_is_refused(self):
        # An audio-only upload cannot become a clip; failing here beats failing mid-render.
        payload = ffprobe()
        payload["streams"] = [payload["streams"][1]]
        self.assertIsNone(parse_probe(payload))


class OrientationTests(unittest.TestCase):
    def test_a_90_degree_rotation_swaps_the_effective_dimensions(self):
        # Everything downstream - crop, aspect, canvas - must reason about the ORIENTED frame.
        payload = ffprobe()
        payload["streams"][0]["side_data_list"] = [{"side_data_type": "Display Matrix", "rotation": 90}]
        result = parse_probe(payload)
        self.assertEqual((result.oriented_width, result.oriented_height), (1920, 1080))

    def test_no_rotation_leaves_the_dimensions_alone(self):
        result = parse_probe(ffprobe())
        self.assertEqual((result.oriented_width, result.oriented_height), (1080, 1920))


if __name__ == "__main__":
    unittest.main(verbosity=2)
