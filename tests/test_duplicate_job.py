"""G2.1: duplicating a project re-runs it from the same source, with the same recipe.

A duplicate is not a copy of the clips - the source and the recipe are what define the output, so re-admitting the same
source with the same options is the honest definition. It must also be a NEW job: reusing the original's idempotency
key would return the original and silently do nothing, which looks like a duplicate that never appeared.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.jobs import duplicate_request


class DuplicateTests(unittest.TestCase):
    def test_the_same_source_and_recipe_are_carried_over(self):
        original = {"source_id": "11111111-1111-1111-1111-111111111111",
                    "clip_options": {"min_len": 15, "max_len": 60, "range_start": 0, "range_end": 1200},
                    "creator_id": "22222222-2222-2222-2222-222222222222"}
        body = duplicate_request(original)
        self.assertEqual(body["source_id"], original["source_id"])
        self.assertEqual(body["options"], original["clip_options"])
        self.assertEqual(body["creator_id"], original["creator_id"])

    def test_a_duplicate_is_a_new_job(self):
        # The idempotency key must NOT be carried: reusing it would return the original job and look like nothing
        # happened.
        original = {"source_id": "11111111-1111-1111-1111-111111111111", "clip_options": {}, "creator_id": None}
        self.assertNotIn("idempotency_key", duplicate_request(original))

    def test_missing_options_become_an_empty_recipe(self):
        body = duplicate_request({"source_id": "11111111-1111-1111-1111-111111111111", "clip_options": None})
        self.assertEqual(body["options"], {})
        self.assertIsNone(body["creator_id"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
