"""G3.3.1 — an export renders the revision the creator was looking at (Goals.md G3.3).

Without a pinned revision, two tabs each export their own in-memory document: tab A presses Export, tab B saves, and the
worker renders whatever the server holds by the time it claims the row. The file would then not be the one approved, and
nothing in the system would say so.

The endpoint and its store are exercised here through their own statements rather than against a live database, so this
runs with the standard library like the rest of the suite. The rules being asserted are the ones the handler enforces:
the header is required, it must equal the head revision, and revision 0 is a real answer for a clip that has never been
saved rather than "unset".
"""
import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

SOURCE = Path("saas/api/remakes.py").read_text(encoding="utf-8")


def handler_body() -> str:
    """The submit handler only, so assertions cannot be satisfied by another endpoint in the same file."""
    start = SOURCE.index("def submit(")
    end = SOURCE.index("@router.get(CLIP_REMAKES + \"/{remake_id}\"")
    return SOURCE[start:end]


class RevisionPinTests(unittest.TestCase):
    def test_the_export_requires_a_revision(self):
        body = handler_body()
        self.assertIn("If-Match-Revision", body, "the header is declared")
        self.assertIn("base_revision is None", body)
        self.assertIn("428", body, "missing is a precondition-required, not a silent default")

    def test_a_stale_revision_is_refused_rather_than_rendered(self):
        body = handler_body()
        self.assertIn("base_revision != head_revision", body)
        self.assertIn("409", body, "a stale export is a conflict")
        # The message must name both numbers, or the creator cannot tell what moved.
        self.assertRegex(body, r"revision \{head_revision\}")

    def test_the_head_revision_is_read_from_the_store(self):
        body = handler_body()
        self.assertIn("edits.head(", body, "head comes from the revision chain, not from a counter on the clip")
        self.assertIn("else 0", body, "an unsaved clip is revision 0")

    def test_revision_zero_is_accepted_for_a_never_saved_clip(self):
        # A clip derived from the render has no stored revision. Exporting it must be allowed, which is why the check is
        # `base_revision is None` (no header) rather than `not base_revision` (falsy zero).
        body = handler_body()
        self.assertNotRegex(body, r"if not base_revision",
                            "zero must not be confused with absent")

    def test_the_check_happens_before_the_row_is_created(self):
        body = handler_body()
        self.assertLess(body.index("base_revision != head_revision"),
                        body.index("remakes.create("),
                        "a refused export must not leave a remake row behind")

    def test_the_check_happens_before_quota_is_charged(self):
        body = handler_body()
        self.assertLess(body.index("base_revision != head_revision"),
                        body.index("reserve_usage("),
                        "a refused export must not consume the creator's processing time")


class ClientTests(unittest.TestCase):
    def test_the_editor_sends_its_own_revision(self):
        editor = Path("saas/web/features/projects/clip-editor.tsx").read_text(encoding="utf-8")
        self.assertIn("If-Match-Revision", Path(
            "saas/web/features/projects/project-detail.tsx").read_text(encoding="utf-8"))
        # The revision sent must be the store's, not the document's contents hashed again.
        self.assertIn("store!.revision", editor)

    def test_export_saves_before_it_sends_a_revision(self):
        editor = Path("saas/web/features/projects/clip-editor.tsx").read_text(encoding="utf-8")
        export = editor[editor.index("async function exportNow"):editor.index("async function save(")]
        self.assertLess(export.index('await save("manual")'), export.index("await onExport("))


if __name__ == "__main__":
    unittest.main()


class DedupeTests(unittest.TestCase):
    """G3.3.3 — the same document exported twice is one render.

    The idempotency key only protects a client that reuses its key. A creator who presses Export twice gets two keys, and
    without this lookup would be charged for a file they already have.
    """

    def test_the_lookup_is_semantic_not_textual(self):
        store = Path("saas/data/remakes.py").read_text(encoding="utf-8")
        body = store[store.index("def by_document"):store.index("def for_clip")]
        # `jsonb` normalises key order, so this compares meaning. Hashing the JSON text would not.
        self.assertIn("edit = %s::jsonb", body)
        self.assertNotIn("md5(", body)
        self.assertNotIn("sha256", body)

    def test_a_failed_remake_does_not_block_a_retry(self):
        store = Path("saas/data/remakes.py").read_text(encoding="utf-8")
        body = store[store.index("def by_document"):store.index("def for_clip")]
        self.assertIn("status <> 'failed'", body,
                      "pressing Export after a failure means try again, not show me the same error")

    def test_the_lookup_happens_before_a_new_row_or_a_charge(self):
        body = handler_body()
        self.assertIn("remakes.by_document(", body)
        self.assertLess(body.index("remakes.by_document("), body.index("remakes.create("))
        self.assertLess(body.index("remakes.by_document("), body.index("reserve_usage("))

    def test_a_deduped_request_answers_200_not_202(self):
        body = handler_body()
        dedupe = body[body.index("same = remakes.by_document"):body.index("settings = request.app.state.settings")]
        self.assertIn("status_code = 200", dedupe,
                      "202 means a new job was accepted; an existing one is a plain success")
        self.assertIn("return same", dedupe)

    def test_dedupe_does_not_run_before_the_revision_check(self):
        # A stale export must 409 even when the same document already rendered, or the caller would be handed a row for a
        # revision they are not looking at.
        body = handler_body()
        self.assertLess(body.index("base_revision != head_revision"), body.index("remakes.by_document("))


class PinnedRenderTests(unittest.TestCase):
    """G3.3.1, the part that matters — the pin must reach the WORKER, not just gate the request.

    Found by reading the claim: it selected the newest `clip_edits` revision regardless of what the request asked for. So a
    save in another tab between the creator pressing Export and a worker claiming the row changed the rendered file, while
    the handler had already validated a revision it then discarded.
    """

    def setUp(self):
        self.store = Path("saas/data/remakes.py").read_text(encoding="utf-8")
        self.claim = self.store[self.store.index("def claim("):self.store.index("def _change_live(")]

    def test_the_request_stores_the_revision_it_validated(self):
        body = handler_body()
        self.assertIn("edit_revision=head_revision", body,
                      "the validated revision must be persisted, not just checked")

    def test_the_claim_renders_the_pinned_revision(self):
        self.assertIn("e.revision = r.edit_revision", self.claim,
                      "the claim must select the pinned revision, not merely the newest")

    def test_the_claim_still_supports_rows_that_predate_the_column(self):
        # Rows created before 0033 have no revision. They must keep the old behaviour rather than render nothing.
        self.assertIn("r.edit_revision IS NULL", self.claim)

    def test_the_claim_reports_which_revision_it_used(self):
        self.assertIn("r.edit_revision AS edit_revision", self.claim)

    def test_a_worker_refuses_when_the_pinned_revision_vanished(self):
        runner = Path("saas/workers/remake_runner.py").read_text(encoding="utf-8")
        self.assertIn("edit_revision", runner)
        self.assertIn("no longer available", runner,
                      "falling back to the quick-dialog settings would match neither the request nor the preview")

    def test_the_column_is_nullable_so_old_rows_survive(self):
        sql = Path("saas/data/migrations/0033_remake_revision.sql").read_text(encoding="utf-8")
        self.assertIn("ADD COLUMN edit_revision integer", sql)
        self.assertNotIn("NOT NULL", sql, "an old row has no pinned revision and must not be rejected")


class HistoryTests(unittest.TestCase):
    """G3.3.4 — an older export stays reachable.

    Without a history a clip keeps only whatever the last render produced, so a creator who exported a version they
    preferred had no way back to it.
    """

    def setUp(self):
        self.api = Path("saas/api/remakes.py").read_text(encoding="utf-8")
        self.store = Path("saas/data/remakes.py").read_text(encoding="utf-8")

    def test_the_history_route_is_declared_before_the_id_route(self):
        # FastAPI matches in declaration order. If `/{remake_id}` came first it would swallow "history" and answer 422
        # for a malformed UUID instead of serving the list.
        self.assertLess(self.api.index('"/history"'), self.api.index("/{remake_id}"))

    def test_the_history_is_scoped_to_the_clip_and_the_workspace(self):
        body = self.store[self.store.index("def history_for_clip"):self.store.index("def for_clip")]
        self.assertIn("workspace_id = %s", body)
        self.assertIn("attempt_id = %s", body)
        self.assertIn("clip_id = %s", body)

    def test_the_history_is_newest_first_and_bounded(self):
        body = self.store[self.store.index("def history_for_clip"):self.store.index("def for_clip")]
        self.assertIn("ORDER BY created_at DESC", body)
        self.assertIn("LIMIT %s", body, "an unbounded list grows forever for a long-lived clip")

    def test_the_history_goes_through_membership(self):
        body = self.api[self.api.index("def history("):self.api.index('@router.get(CLIP_REMAKES + "/{remake_id}"')]
        self.assertIn("_clip_for_member(", body, "another tenant's clip must 404, not list their exports")

    def test_an_unpinned_row_reports_null_rather_than_a_guessed_zero(self):
        self.assertIn("edit_revision: int | None = None", self.api)


class LastGoodOutputTests(unittest.TestCase):
    """G3.3.5 — a failed attempt must not take the working clip away with it.

    Reading `finish`: the artifact row is repointed only when `artifact is not None`. A failure passes None, so the previous
    object_key, etag and thumbnail stay exactly as they were. That is the correct behaviour and it was never asserted, so a
    future edit could break it silently.
    """

    def setUp(self):
        store = Path("saas/data/remakes.py").read_text(encoding="utf-8")
        self.finish = store[store.index("def finish("):store.index("return status", store.index("def finish("))]

    def test_a_failure_does_not_repoint_the_clip(self):
        self.assertIn("if artifact is not None:", self.finish,
                      "the clip must keep pointing at the last file that worked")

    def test_the_row_is_still_marked_failed(self):
        self.assertIn('status = "failed" if artifact is None else "done"', self.finish)

    def test_the_lease_is_released_on_both_paths(self):
        # A failure that kept its lease would block the clip until expiry, which reads as a stuck export.
        self.assertIn("lease_token = NULL", self.finish)

    def test_nothing_deletes_the_previous_object(self):
        # A new attempt writes a new key, so the old object is still addressable. Deleting it would make "keep the last
        # good output" impossible even though the row still pointed at it.
        self.assertNotIn("DELETE", self.finish)


class StaleWorkerTests(unittest.TestCase):
    """G3.3.7 — two workers cannot render the same export, and an expired lease is recoverable."""

    def setUp(self):
        self.store = Path("saas/data/remakes.py").read_text(encoding="utf-8")

    def test_a_write_requires_a_live_lease(self):
        live = self.store[self.store.index("def _change_live"):self.store.index("def finish(")]
        self.assertIn("lease_token = %s", live)
        self.assertIn("lease_expires_at > clock_timestamp()", live,
                      "an expired lease must not be able to commit over a newer attempt")

    def test_a_lease_is_only_claimable_while_it_is_live_or_expired(self):
        claim = self.store[self.store.index("def claim("):self.store.index("def _change_live(")]
        self.assertIn("attempts", claim, "the claim counts attempts so a poisoned row cannot spin forever")

    def test_the_claim_is_bounded(self):
        sql = Path("saas/data/migrations/0010_clip_remakes.sql").read_text(encoding="utf-8")
        self.assertIn("render_attempts BETWEEN 0 AND 3", sql, "an unbounded retry loop is a stuck clip")


class SavedBeforeExportTests(unittest.TestCase):
    """G3.3.2 — an export renders a saved document, not the one still in the editor.

    Found by reading `save`: a failed save set an error message and then returned normally, so `exportNow` carried on and
    sent the revision it held BEFORE the edit. The server accepted it and rendered an older document; the file was wrong
    and nothing reported a failure.
    """

    def setUp(self):
        self.editor = Path("saas/web/features/projects/clip-editor.tsx").read_text(encoding="utf-8")

    def test_save_reports_whether_it_saved(self):
        self.assertIn("async function save(mode: \"manual\" | \"auto\" = \"manual\"): Promise<boolean>", self.editor)

    def test_every_save_branch_returns_an_answer(self):
        body = self.editor[self.editor.index("async function save("):self.editor.index("async function reloadHead")]
        self.assertIn("return true;", body)
        # The conflict path, the refused path and the network-failure path must all say "not saved".
        self.assertGreaterEqual(body.count("return false;"), 3,
                                "a save that could not complete must not look like one that did")

    def test_export_stops_when_the_save_failed(self):
        # The save is CONDITIONAL now (a clean document skips it entirely, so an unchanged export does not pay for a new
        # revision or a new render), so this pins the guarantee rather than the literal call: a document that HAS changed
        # is saved before the export, and a failed save stops the export instead of rendering an older revision.
        export = self.editor[self.editor.index("async function exportNow"):self.editor.index("async function save(")]
        self.assertIn("store?.dirty ? await save(", export,
                      "a changed document must still be saved before it is exported")
        self.assertLess(export.index("await save("), export.index("await onExport("))
        self.assertIn("if (!saved)", export)
        self.assertIn("older version", export, "the message must say what would otherwise happen")

    def test_the_document_exported_comes_from_the_saved_revision(self):
        # The claim reads `clip_edits`; there is no path that renders an unsaved document. Asserted because "we save
        # first" is a client convention and a claim that read the request body instead would silently defeat it.
        store = Path("saas/data/remakes.py").read_text(encoding="utf-8")
        claim = store[store.index("def claim("):store.index("def _change_live(")]
        self.assertIn("FROM xoclip.clip_edits", claim)
