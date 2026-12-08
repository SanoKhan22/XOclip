"""G2.1: bulk actions touch exactly the ids given, and say what happened to each."""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.bulk import BulkError, MAX_BULK, run, validate


class ValidateTests(unittest.TestCase):
    def test_an_explicit_list_is_accepted(self):
        self.assertEqual(validate(["a", "b"]), ["a", "b"])

    def test_an_empty_list_is_refused(self):
        # An empty selection that succeeds is indistinguishable from "delete everything".
        with self.assertRaises(BulkError):
            validate([])

    def test_a_non_list_is_refused(self):
        # A string is the most likely accident: it would iterate into one id per character.
        with self.assertRaises(BulkError):
            validate("*")

    def test_a_sentinel_is_refused(self):
        for sentinel in ("all", "everything", "null", "*"):
            with self.assertRaises(BulkError):
                validate([sentinel, "ok"]) if sentinel == "" else validate(sentinel)

    def test_duplicates_are_refused_not_collapsed(self):
        # Collapsing silently changes the count the caller asked about and hides a client bug.
        with self.assertRaises(BulkError):
            validate(["a", "a"])

    def test_the_batch_is_bounded(self):
        with self.assertRaises(BulkError):
            validate([f"id{i}" for i in range(MAX_BULK + 1)])

    def test_blank_ids_are_refused(self):
        with self.assertRaises(BulkError):
            validate(["ok", "   "])

    def test_non_string_ids_are_refused(self):
        with self.assertRaises(BulkError):
            validate([123])


class RunTests(unittest.TestCase):
    def test_each_id_is_attempted(self):
        touched = []
        result = run(["a", "b", "c"], touched.append)
        self.assertEqual(touched, ["a", "b", "c"])
        self.assertEqual(result["succeeded"], 3)

    def test_one_failure_does_not_stop_the_batch(self):
        # One protected clip in a selection should not prevent the rest being deleted.
        def action(item):
            if item == "protected":
                raise RuntimeError("still processing")
        result = run(["a", "protected", "c"], action)
        self.assertEqual(result["succeeded"], 2)
        self.assertEqual(result["failed"], 1)

    def test_a_failure_is_reported_per_id(self):
        def action(item):
            if item == "bad":
                raise RuntimeError("not yours")
        result = run(["good", "bad"], action)
        by_id = {r["id"]: r for r in result["results"]}
        self.assertTrue(by_id["good"]["ok"])
        self.assertFalse(by_id["bad"]["ok"])
        self.assertIn("not yours", by_id["bad"]["reason"])

    def test_nothing_runs_when_validation_fails(self):
        touched = []
        with self.assertRaises(BulkError):
            run(["a", "a"], touched.append)
        self.assertEqual(touched, [], "a rejected batch must not have touched anything")


class DeletedResourceTests(unittest.TestCase):
    """G2.1 names protected and deleted resources as acceptance cases."""

    def test_a_second_delete_is_reported_rather_than_silently_succeeding(self):
        # Measured live: deleting an already-deleted job answered `ok: true`, so a bulk UI that optimistically hid it
        # could not tell "this was removed" from "this was never there". The caller is told instead.
        from saas.api.jobs import delete_refusal

        self.assertEqual(delete_refusal({"deleted_at": "2026-12-08T00:00:00Z", "status": "done"}),
                         "Already deleted.")

    def test_a_running_job_is_refused_with_a_wait_message(self):
        from saas.api.jobs import delete_refusal

        self.assertIn("Wait for processing", delete_refusal({"deleted_at": None, "status": "running"}))

    def test_a_queued_job_is_refused(self):
        from saas.api.jobs import delete_refusal

        self.assertIn("Wait for processing", delete_refusal({"deleted_at": None, "status": "queued"}))

    def test_a_finished_live_job_may_be_deleted(self):
        from saas.api.jobs import delete_refusal

        self.assertIsNone(delete_refusal({"deleted_at": None, "status": "done"}))


class EndpointMappingTests(unittest.TestCase):
    def test_a_rejected_batch_is_a_client_error_not_a_500(self):
        # Measured live: an empty list and a duplicate both answered 500. A request the caller can fix must not look
        # like a server fault, because the caller then retries the one thing that can never work.
        from fastapi import HTTPException
        from saas.api.library import _run_bulk

        for bad in ([], ["job:a", "job:a"], ["x"] * 51):
            with self.assertRaises(HTTPException) as caught:
                _run_bulk(bad, lambda item: None)
            self.assertEqual(caught.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main(verbosity=2)
