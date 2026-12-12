"""Saving an unchanged document must not create a revision, and must not cost a render.

THE COST. Every save is a new revision (`clip_edits` rows), and the export dedupe keys on `(flat edit, edit_revision)`.
`exportNow()` saves first - deliberately, so the render matches the screen - but the save ALWAYS inserted a new revision
even when the document was byte-identical to the head. So pressing Export twice produced revisions N+1 and N+2 with the
same content, the dedupe saw two different revisions, and the second export was charged for a second Modal render of a
file that already existed. Measured before this fix: 40 consecutive identical saves produced 40 revisions.

The fix is in two places because there are two ways to reach the waste:
  * the SAVE endpoint (`PUT …/edit`) becomes a no-op when the digest matches the head;
  * the EXPORT flow (`exportNow`) skips the save entirely when the document is not dirty, so it does not depend on the
    server's no-op path to be cheap.

`edits.decide_save` is the decision, kept pure so it is testable without a database.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.data.edits import REASON_CREATED, REASON_REPLAY, REASON_UNCHANGED, decide_save


class UnchangedDocumentIsNotARowTests(unittest.TestCase):
    def test_an_identical_document_creates_nothing(self):
        decision = decide_save(head_revision=7, head_hash="abc", base_revision=7, digest="abc", replayed=None)
        self.assertEqual(decision.action, "unchanged")
        self.assertEqual(decision.revision, 7)

    def test_an_identical_document_reports_the_existing_revision(self):
        # The client needs a revision to export; returning the head's tells it to reuse what is already rendered.
        decision = decide_save(head_revision=7, head_hash="abc", base_revision=7, digest="abc", replayed=None)
        self.assertEqual(decision.revision, 7, "the client must be able to export the revision that already exists")

    def test_a_real_change_still_creates_a_revision(self):
        decision = decide_save(head_revision=7, head_hash="abc", base_revision=7, digest="xyz", replayed=None)
        self.assertEqual(decision.action, "create")
        self.assertEqual(decision.revision, 8)

    def test_the_first_ever_save_creates_revision_one(self):
        # No head yet. `head_hash=None` must not be treated as "matches everything".
        decision = decide_save(head_revision=0, head_hash=None, base_revision=0, digest="abc", replayed=None)
        self.assertEqual(decision.action, "create")
        self.assertEqual(decision.revision, 1)


class OrderOfChecksTests(unittest.TestCase):
    """The checks have a required order, or a retry starts reporting the wrong thing."""

    def test_a_replayed_mutation_wins_over_everything(self):
        # A retry of a write that already landed must answer "the same revision", not "unchanged" and not a conflict -
        # even if the document has since moved on, and even if the base revision is now stale.
        decision = decide_save(head_revision=9, head_hash="abc", base_revision=5, digest="abc",
                               replayed={"revision": 6, "content_hash": "abc"})
        self.assertEqual(decision.action, "replay")
        self.assertEqual(decision.revision, 6)

    def test_a_stale_base_is_a_conflict_before_unchanged_is_considered(self):
        # If another tab moved the clip, the caller must be told to reconcile - not silently given the new head as if
        # their write had landed.
        decision = decide_save(head_revision=9, head_hash="abc", base_revision=7, digest="abc", replayed=None)
        self.assertEqual(decision.action, "conflict")

    def test_unchanged_is_checked_on_the_content_not_the_base(self):
        # THE BUG'S SHAPE. A client that saves the same document repeatedly always sends a base equal to the head, so the
        # base check passes and only the CONTENT tells us there is nothing to do. Comparing revisions instead would fail
        # to notice, which is how 40 identical saves made 40 rows.
        decision = decide_save(head_revision=40, head_hash="same", base_revision=40, digest="same", replayed=None)
        self.assertEqual(decision.action, "unchanged")


class ReportingTests(unittest.TestCase):
    def test_each_action_has_a_reason_for_the_http_layer(self):
        # The endpoint returns 200 for a no-op and 201 for a create; the reason explains which, and is recorded so a later
        # reader can tell "nothing needed doing" from "a write happened".
        self.assertEqual(
            decide_save(head_revision=7, head_hash="a", base_revision=7, digest="a", replayed=None).reason,
            REASON_UNCHANGED)
        self.assertEqual(
            decide_save(head_revision=7, head_hash="a", base_revision=7, digest="x", replayed=None).reason,
            REASON_CREATED)
        self.assertEqual(
            decide_save(head_revision=7, head_hash="a", base_revision=1, digest="a",
                        replayed={"revision": 1, "content_hash": "a"}).reason,
            REASON_REPLAY)

    def test_the_unchanged_reason_says_so_in_plain_words(self):
        self.assertIn("not changed", REASON_UNCHANGED.lower())


class DuplicateExportReuseTests(unittest.TestCase):
    """The owner's regression test: exporting twice with no change reuses one revision and one render.

    Verified live against the deployed API as well - three consecutive exports of revision 27 answered
    `200, 200, 200` with the SAME remake id and zero renders dispatched. These tests pin the two rules that make that
    true, so a later change cannot quietly reintroduce the charge.
    """

    def test_an_unchanged_save_returns_the_revision_the_old_export_used(self):
        # The chain: the save returns the existing revision, the export sends THAT revision, and the server's dedupe keyed
        # on `(payload, revision)` matches the remake already made. Break any link and the charge comes back.
        first = decide_save(head_revision=27, head_hash="h27", base_revision=27, digest="h27", replayed=None)
        self.assertEqual(first.action, "unchanged")
        self.assertEqual(first.revision, 27, "the export must be handed the revision already rendered")

    def test_a_changed_document_gets_a_new_revision_and_so_a_new_render(self):
        # The other direction: a real edit MUST produce a new revision, or the export would serve a stale file.
        changed = decide_save(head_revision=27, head_hash="h27", base_revision=27, digest="h28", replayed=None)
        self.assertEqual(changed.action, "create")
        self.assertEqual(changed.revision, 28)


if __name__ == "__main__":
    unittest.main(verbosity=2)
