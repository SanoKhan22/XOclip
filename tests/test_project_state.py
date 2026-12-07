"""G2.1: a project card says what happened, and does not promise retention we do not enforce.

`outcome` already exists and is good - it separates `empty` (finished, nothing playable) from `failed` (never
finished), which is the distinction G1.4 was written for. The card still needs one field a creator reads at a glance,
and it must not invent a deletion date: there is **no** retention mechanism in this codebase, so a "kept until"
timestamp would be a promise nothing keeps.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.jobs import project_state, retention_hint


class ProjectStateTests(unittest.TestCase):
    def test_a_running_job_is_in_progress_not_ready(self):
        self.assertEqual(project_state("running", None, 0), "in_progress")

    def test_queued_is_in_progress(self):
        self.assertEqual(project_state("queued", None, 0), "in_progress")

    def test_a_finished_job_with_clips_is_ready(self):
        self.assertEqual(project_state("done", "complete", 3), "ready")

    def test_a_finished_job_without_clips_is_empty_not_failed(self):
        # The creator got a result; it simply had nothing. Calling this failed invites a re-submit and a second charge.
        self.assertEqual(project_state("done", "empty", 0), "empty")

    def test_a_job_that_delivered_some_clips_before_failing_is_partial(self):
        self.assertEqual(project_state("failed", "partial", 2), "partial")

    def test_a_job_that_failed_with_nothing_is_failed(self):
        self.assertEqual(project_state("failed", "failed", 0), "failed")

    def test_cancelled_with_nothing_is_cancelled(self):
        self.assertEqual(project_state("cancelled", "cancelled", 0), "cancelled")


class RetentionTests(unittest.TestCase):
    def test_there_is_no_retention_date_because_none_is_enforced(self):
        # Returning a timestamp here would tell a creator their clips vanish on a date that nothing enforces.
        self.assertIsNone(retention_hint())

    def test_the_hint_says_why_when_asked(self):
        self.assertEqual(retention_hint(detail=True), "no_retention_enforced")


if __name__ == "__main__":
    unittest.main(verbosity=2)
