"""A job response says when each stage happened and how long each took.

Goals.md G1.4: stage timestamps for acquisition, proxy/ASR, curation, first output and completion. The
previous slice recorded them; nothing could read them. Without this the recorded times are invisible work.

What this pins down:
  * the timestamps reach the client on the job response;
  * durations are derived, so a client does not re-implement the arithmetic;
  * an absent stage yields no duration rather than a zero, since zero reads as "instant";
  * a job that predates the column reports nothing rather than a fabricated timeline;
  * the existing fields are untouched.
"""

import sys
import unittest

sys.path.insert(0, ".")

from saas.api.jobs import Job, _view


def row(**overrides):
    base = {
        "id": "11111111-1111-4111-8111-111111111111",
        "source_id": "22222222-2222-4222-8222-222222222222",
        "creator_id": None,
        "clip_options": {},
        "filename": "a.mp4",
        "status": "running",
        "stage": "Curating moments",
        "progress": 0.5,
        "created_at": "2026-12-06T10:00:00Z",
        "cancel_requested_at": None,
        "queue_place": None,
        "stage_times": None,
    }
    base.update(overrides)
    return base


class ExposureTests(unittest.TestCase):
    def test_stage_times_reach_the_response(self):
        view = _view(row(stage_times={"acquisition": 100.0, "curation": 160.0}))
        job = Job.model_validate(view)
        self.assertEqual(job.stage_times["acquisition"], 100.0)

    def test_durations_are_derived_for_the_client(self):
        job = Job.model_validate(_view(row(stage_times={"acquisition": 100.0, "curation": 160.0})))
        self.assertEqual(job.stage_spans["acquisition_to_curation"], 60.0)

    def test_a_single_stage_has_no_duration_but_is_still_reported(self):
        job = Job.model_validate(_view(row(stage_times={"acquisition": 100.0})))
        self.assertEqual(job.stage_times, {"acquisition": 100.0})
        self.assertEqual(job.stage_spans, {})

    def test_a_job_from_before_the_column_reports_nothing(self):
        # Null is "unknown", not "no stages happened"; an empty dict would claim the latter.
        job = Job.model_validate(_view(row(stage_times=None)))
        self.assertIsNone(job.stage_times)
        self.assertEqual(job.stage_spans, {})

    def test_the_existing_fields_are_unchanged(self):
        job = Job.model_validate(_view(row()))
        self.assertEqual(job.status, "running")
        self.assertEqual(job.stage, "Curating moments")
        self.assertEqual(job.progress, 0.5)

    def test_a_queue_place_still_behaves(self):
        # The queue rule from an earlier slice must not be disturbed by this one.
        job = Job.model_validate(_view(row(status="queued", queue_place=3)))
        self.assertEqual(job.pos_in_queue, 3)
        job = Job.model_validate(_view(row(status="running", queue_place=3)))
        self.assertIsNone(job.pos_in_queue)


class PartialSuccessTests(unittest.TestCase):
    """A job with at least one playable clip succeeded, even if other clips failed.

    Goals.md G1.4: "Projects support partial success when at least one clip is playable." A creator who
    received three of five clips did not get a failure, and calling it one invites them to re-submit and
    pay twice.
    """

    def test_a_done_job_with_clips_is_complete(self):
        from saas.api.jobs import outcome
        self.assertEqual(outcome("done", 3), "complete")

    def test_a_done_job_with_no_clips_is_empty_not_complete(self):
        # Done with nothing playable is a real outcome and must be distinguishable, or the UI shows a
        # success screen with an empty list.
        from saas.api.jobs import outcome
        self.assertEqual(outcome("done", 0), "empty")

    def test_a_failed_job_that_still_produced_a_clip_is_partial(self):
        from saas.api.jobs import outcome
        self.assertEqual(outcome("failed", 1), "partial")

    def test_a_failed_job_with_nothing_is_failed(self):
        from saas.api.jobs import outcome
        self.assertEqual(outcome("failed", 0), "failed")

    def test_a_running_job_is_not_given_an_outcome(self):
        from saas.api.jobs import outcome
        self.assertIsNone(outcome("running", 2))

    def test_a_cancelled_job_that_produced_clips_is_partial(self):
        from saas.api.jobs import outcome
        self.assertEqual(outcome("cancelled", 2), "partial")

    def test_a_cancelled_job_with_nothing_is_cancelled(self):
        from saas.api.jobs import outcome
        self.assertEqual(outcome("cancelled", 0), "cancelled")



class DetailEndpointTests(unittest.TestCase):
    """The detail query must supply clip_count, or `outcome` is silently always None.

    This was a real defect: `for_member` selects `jobs.*`, which has no clip count, so the rule above would
    never have fired on the endpoint a caller actually reads.
    """

    def test_the_detail_query_counts_delivered_clips(self):
        import re
        from pathlib import Path
        source = Path(__file__).resolve().parents[1] / "saas" / "data" / "jobs.py"
        text = source.read_text()
        detail = text[text.index("def for_member"):text.index("_JOB_SELECT")] if "_JOB_SELECT" in text else text
        self.assertIn("AS clip_count", detail)

    def test_a_finished_job_is_not_hidden_behind_a_done_status_guard(self):
        # Counting clips only when the job is `done` makes a delivered clip invisible on a failed job, which
        # is exactly the case partial success exists for.
        from pathlib import Path
        text = (Path(__file__).resolve().parents[1] / "saas" / "data" / "jobs.py").read_text()
        self.assertNotIn("AND jobs.status = 'done'", text)

    def test_the_shared_column_list_does_not_select_clip_count(self):
        # RECENT_JOB_ROWS already adds clip_count; a second copy in JOB_CARD_COLUMNS would be a duplicate column.
        from pathlib import Path
        text = (Path(__file__).resolve().parents[1] / "saas" / "data" / "jobs.py").read_text()
        cards = text[text.index("JOB_CARD_COLUMNS ="):text.index("RECENT_JOB_ROWS")]
        self.assertNotIn("AS clip_count", cards)


if __name__ == "__main__":
    unittest.main(verbosity=2)
