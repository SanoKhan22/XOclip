"""A job the API can create is a job the API can return.

`ClipDefaults` carries `range_start`/`range_end` as optional, so `model_dump()` emits them as `None` whenever a
creator has not chosen a window. The response model declared `clip_options` as `dict[str, bool | str | int]`,
which forbids `None`, so **every job created without an explicit range failed response validation with a 500**
after the row had already been inserted. That is why Make clips stopped working for ordinary uploads on
2026-12-07 when it had worked on 2026-12-05: commit 81e5411 added the two nullable fields and nothing widened
the type that has to carry them.

The check builds options exactly the way `submit` does and validates them against the response model, so the two
cannot drift again without failing here.
"""
import sys
import unittest

sys.path.insert(0, ".")

from pydantic import ValidationError

from saas.api.creators import ClipDefaults
from saas.api.jobs import Job


def submitted(options: dict) -> dict:
    """The `clip_options` value `submit` hands to the response model."""
    return ClipDefaults.model_validate(options).model_dump()


class ClipOptionsTests(unittest.TestCase):
    def test_defaults_are_acceptable_to_the_response_model(self):
        # No options at all: the case that failed. `{}` produced a dict full of Nones.
        effective = submitted({})
        self.assertIn("range_start", effective)
        self.assertIsNone(effective["range_start"])
        Job.model_validate({
            "id": "11111111-1111-4111-8111-111111111111",
            "source_id": "22222222-2222-4222-8222-222222222222",
            "status": "queued", "stage": "Queued", "progress": 0,
            "created_at": "2026-12-07T00:00:00Z", "cancel_requested": False, "clip_options": effective,
        })

    def test_a_selected_range_is_acceptable(self):
        effective = submitted({"range_start": 0, "range_end": 120})
        self.assertEqual(effective["range_end"], 120)
        Job.model_validate({
            "id": "11111111-1111-4111-8111-111111111111",
            "source_id": "22222222-2222-4222-8222-222222222222",
            "status": "queued", "stage": "Queued", "progress": 0,
            "created_at": "2026-12-07T00:00:00Z", "cancel_requested": False, "clip_options": effective,
        })

    def test_every_default_is_carried(self):
        # A wholesale check: whatever ClipDefaults invents later must survive the response type.
        effective = submitted({})
        for key, value in effective.items():
            self.assertIsInstance(
                value, (bool, str, int, type(None)),
                f"{key}={value!r} would be rejected by the Job response model")


if __name__ == "__main__":
    unittest.main(verbosity=2)
