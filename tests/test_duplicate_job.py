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


class DuplicateCostGuardTests(unittest.TestCase):
    """A duplicate costs a render, so a batch of them costs a batch of renders.

    Measured cause: pressing Duplicate once created 9 jobs at the same second, because the endpoint accepted any
    selection with no cap and no confirmation. These tests pin the two guards that stop that being a surprise.
    """

    def test_a_duplicate_batch_is_capped_below_the_generic_bulk_limit(self):
        # The generic limit is 50, which for renders is a 50x cost surprise. Duplicate has its own, smaller ceiling.
        from saas.api.bulk import MAX_BULK
        from saas.api.jobs import MAX_DUPLICATES

        self.assertLess(MAX_DUPLICATES, MAX_BULK, "duplicating is far more expensive than favouriting")
        self.assertGreater(MAX_DUPLICATES, 0)

    def test_the_cap_is_enforced_with_a_message_that_names_the_cost(self):
        from saas.api.jobs import MAX_DUPLICATES, duplicate_guard

        with self.assertRaises(ValueError) as caught:
            duplicate_guard([f"id{i}" for i in range(MAX_DUPLICATES + 1)])
        self.assertIn("render", str(caught.exception).lower())

    def test_a_confirmed_batch_within_the_cap_is_allowed(self):
        # The cap and the confirmation are independent: being under the limit does not exempt a batch from confirming,
        # because two renders is already more than the one press implies.
        from saas.api.jobs import MAX_DUPLICATES, duplicate_guard

        self.assertIsNone(duplicate_guard([f"id{i}" for i in range(MAX_DUPLICATES)], confirmed=True))

    def test_a_single_duplicate_needs_no_confirmation(self):
        # Confirming one deliberate action is noise; the prompt has to be about the batch.
        from saas.api.jobs import duplicate_guard

        self.assertIsNone(duplicate_guard(["one-id"]))

    def test_a_large_batch_requires_an_explicit_confirmation(self):
        from saas.api.jobs import duplicate_guard

        with self.assertRaises(ValueError) as caught:
            duplicate_guard(["a", "b", "c"], confirmed=False)
        self.assertIn("confirm", str(caught.exception).lower())

    def test_a_confirmed_batch_is_allowed(self):
        from saas.api.jobs import duplicate_guard

        self.assertIsNone(duplicate_guard(["a", "b", "c"], confirmed=True))


if __name__ == "__main__":
    unittest.main(verbosity=2)
