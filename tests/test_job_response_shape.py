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
from pathlib import Path

sys.path.insert(0, ".")

ROOT = Path(__file__).resolve().parents[1]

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




class EmptyOptionsTests(unittest.TestCase):
    """A job must always carry a full set of clip options.

    `submit` used `ClipDefaults(...).model_dump() if defaults or body.options else {}`, so a job created without a
    creator and without its Options panel opened - exactly what the dashboard sends when the creator presses Make
    clips straight after picking a file - stored `clip_options = {}`. The worker then ran on its own fallbacks and
    the creator's recipes and caption choice were silently discarded. Reproduced live: job `ee9064b3` held `{}`
    while an API-created job held the full defaults.
    """

    def test_an_optionless_job_still_gets_full_defaults(self):
        # This mirrors the API's resolution with neither stored creator defaults nor submitted options.
        effective = ClipDefaults.model_validate({} | {}).model_dump()
        self.assertTrue(effective, "a job with no creator and no options must still carry defaults")
        for key in ("min_len", "max_len", "max_clips", "captions", "style", "layout"):
            self.assertIn(key, effective, f"{key} is missing, so the worker falls back silently")

    def test_the_api_no_longer_short_circuits_to_an_empty_dict(self):
        import re
        text = (ROOT / "saas/api/jobs.py").read_text()
        code = "\n".join(re.sub(r"#.*$", "", line) for line in text.splitlines())
        self.assertNotIn("if defaults or body.options else {}", code,
                         "the empty-dict short circuit is back")
        self.assertIn("ClipDefaults.model_validate(defaults | body.options).model_dump()", text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
