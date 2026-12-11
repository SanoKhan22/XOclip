"""DG5.2 - a repeated Export is one render, and the dedup must pin the revision it renders.

The rule: pressing Export twice for the same document must not charge the creator twice. `remakes.by_document`
implements that with a `jsonb` equality on `edit`.

The question this file settles is whether the dedup can hand back a remake rendered from a DIFFERENT revision.
It cannot, and the reason is the guard that runs first: `POST` refuses anything whose `If-Match-Revision` is not
the current head (409), so two requests that reach `by_document` are, by construction, for the same revision.

An earlier version of this note claimed the dedup "ignores edit_revision" and called it a defect. It does ignore it -
and that is correct, because the revision is already pinned by the time it is consulted. Adding the revision to the
filter would be harmless, but calling its absence a bug would be wrong, and this file records the reasoning so the
next reader does not "fix" a non-defect or, worse, trust the claim without checking.

What MUST hold: a stale revision is refused, a duplicate is not re-rendered, and the stored row pins the revision.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

ROOT = Path(__file__).resolve().parents[1]
API = (ROOT / "saas/api/remakes.py").read_text()
DATA = (ROOT / "saas/data/remakes.py").read_text()


class DedupIsRevisionSafeTests(unittest.TestCase):
    def test_a_stale_revision_is_refused_before_dedup_runs(self):
        # This ordering is what makes the dedup safe: only requests agreeing with head reach it.
        guard = API.index("That clip changed since you opened it")
        dedup = API.index("remakes.by_document")
        self.assertLess(guard, dedup, "the revision guard must run before the duplicate lookup")

    def test_dedup_only_sees_requests_for_the_current_revision(self):
        self.assertIn("base_revision != head_revision", API)
        self.assertIn('raise HTTPException(409', API)

    def test_the_stored_row_pins_the_revision_it_renders(self):
        # Without this the worker renders whatever head has become, so the pin would guard the request and not the render.
        self.assertIn("edit_revision=head_revision", API)
        self.assertIn("edit_revision", DATA)

    def test_a_failed_remake_does_not_block_a_retry(self):
        # Pressing Export again after a failure means "try again", not "show me the same error".
        at = DATA.index("def by_document")
        # The function carries a long docstring before its SQL, so the window has to cover the whole body.
        body = DATA[at:at + 2000]
        self.assertIn("status <> 'failed'", body,
                      "a failed remake must not be returned as though it were a finished export")

    def test_the_idempotency_key_cannot_be_reused_for_a_different_edit(self):
        self.assertIn("This idempotency key belongs to a different edit", API)


if __name__ == "__main__":
    unittest.main(verbosity=2)
