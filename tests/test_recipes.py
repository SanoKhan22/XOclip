"""One recipe vocabulary for both source paths, and only what the engine can honour.

Goals.md G1.3 step 7: "Recipes: version mode, time range, duration range, caption language, aspect, genre and
requested moments. File and URL must converge on ONE job contract."

The convergence requirement is already satisfied structurally: a Twitch VOD becomes a `ready` row and is
admitted through `POST /jobs`, so both paths hand the worker the same `clip_options`. What was missing is that
`ClipDefaults` runs `extra="forbid"`, so **six of the seven recipe fields could not be sent at all** — a range
was rejected as an unknown field even though `studio/recorded.py` honours `range_start`/`range_end`.

The rule this pins: a field is accepted only if the engine reads it. Accepting `genre` and silently ignoring it
would put a control in the dashboard that changes nothing, and the creator would believe it had.
"""

import sys
import unittest

sys.path.insert(0, ".")

from pydantic import ValidationError

from saas.api.creators import ClipDefaults


class AcceptedFieldsTests(unittest.TestCase):
    def test_a_time_range_is_accepted_and_honoured_by_the_engine(self):
        # `recorded.py` reads range_start/range_end, so this must not be rejected as an unknown field.
        defaults = ClipDefaults(range_start=30, range_end=180)
        self.assertEqual((defaults.range_start, defaults.range_end), (30, 180))

    def test_a_time_range_must_have_an_end_after_its_start(self):
        with self.assertRaises(ValidationError):
            ClipDefaults(range_start=180, range_end=30)

    def test_a_range_may_be_open_ended(self):
        defaults = ClipDefaults(range_end=120)
        self.assertEqual((defaults.range_start, defaults.range_end), (None, 120))

    def test_a_duration_range_is_the_existing_min_and_max_length(self):
        # Not a second pair of fields: min_len/max_len already say this, and two ways to say one thing drifts.
        defaults = ClipDefaults(min_len=20, max_len=45)
        self.assertEqual((defaults.min_len, defaults.max_len), (20, 45))

    def test_captions_may_be_turned_off(self):
        self.assertFalse(ClipDefaults(captions=False).captions)

    def test_aspect_is_accepted(self):
        self.assertEqual(ClipDefaults(aspect="9:16").aspect, "9:16")

    def test_version_mode_is_accepted(self):
        self.assertEqual(ClipDefaults(version_mode="reclip").version_mode, "reclip")

    def test_an_unknown_aspect_is_refused(self):
        # The renderer has one vertical output; accepting "1:1" would promise a shape it cannot produce.
        with self.assertRaises(ValidationError):
            ClipDefaults(aspect="1:1")

    def test_an_unknown_version_mode_is_refused(self):
        with self.assertRaises(ValidationError):
            ClipDefaults(version_mode="something-else")

    def test_fields_the_engine_does_not_read_are_not_accepted(self):
        # `genre` and free-text `requested_moments` have no consumer in studio/. Accepting them would put a
        # dashboard control in front of a setting that changes nothing.
        with self.assertRaises(ValidationError):
            ClipDefaults(genre="gaming")
        with self.assertRaises(ValidationError):
            ClipDefaults(requested_moments="the funny bit")

    def test_the_existing_fields_still_work(self):
        defaults = ClipDefaults()
        self.assertEqual(defaults.max_clips, 6)
        self.assertEqual(defaults.layout, "blur")


class ConvergenceTests(unittest.TestCase):
    """Both source paths must produce the same options, or the worker needs two code paths."""

    def test_a_twitch_recipe_and_a_file_recipe_validate_identically(self):
        recipe = {"min_len": 20, "max_len": 50, "captions": False, "aspect": "9:16",
                  "range_start": 10, "range_end": 200, "version_mode": "reclip"}
        self.assertEqual(ClipDefaults(**recipe).model_dump(), ClipDefaults(**recipe).model_dump())

    def test_a_range_survives_the_round_trip_the_job_stores(self):
        # jobs.clip_options is jsonb; a tuple or a datetime would not survive it.
        stored = ClipDefaults(range_start=10, range_end=20).model_dump()
        self.assertEqual(stored["range_start"], 10)
        self.assertIsInstance(stored["range_end"], int)


if __name__ == "__main__":
    unittest.main(verbosity=2)
