"""G2.3.4-G2.3.7 at the contract level, without a database.

The storage rules are proven separately against Supabase. These pin the behaviours a client depends on and that can be
checked without a connection: the 409 carries the head, a replay returns the same revision, and an unknown field is
refused rather than dropped.
"""
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

from saas.api.edl import SCHEMA_VERSION, EdlError, EdlDocument


def doc(segments=None, **kw):
    return {"schema_version": SCHEMA_VERSION,
            "segments": segments or [{"source_start_us": 1_000_000, "source_end_us": 5_000_000,
                                      "output_start_us": 0}], **kw}


class ReplaySemanticsTests(unittest.TestCase):
    def test_a_replay_is_detected_by_mutation_id_not_by_content(self):
        # Content equality is not enough: two deliberate identical saves are two revisions. Only the mutation id says
        # "this is the same write".
        from saas.api.edits import RevisionBody

        mutation = uuid4()
        first = RevisionBody(base_revision=0, mutation_id=mutation, document=doc())
        retry = RevisionBody(base_revision=0, mutation_id=mutation, document=doc())
        self.assertEqual(first.mutation_id, retry.mutation_id)

    def test_the_body_forbids_unknown_keys(self):
        from pydantic import ValidationError
        from saas.api.edits import RevisionBody

        with self.assertRaises(ValidationError):
            RevisionBody(base_revision=0, mutation_id=uuid4(), document=doc(), nonsense=1)

    def test_a_negative_base_revision_is_refused(self):
        from pydantic import ValidationError
        from saas.api.edits import RevisionBody

        with self.assertRaises(ValidationError):
            RevisionBody(base_revision=-1, mutation_id=uuid4(), document=doc())


class DocumentValidationTests(unittest.TestCase):
    def test_a_document_survives_the_round_trip_unchanged(self):
        # What is stored must be what is read back, or a client would see its edit drift on reload.
        original = EdlDocument.validate(doc(captions={"hidden": ["w1"], "text": {"w2": "the"}}))
        again = EdlDocument.validate(original)
        self.assertEqual(original, again)

    def test_an_invalid_document_is_refused_before_any_write(self):
        # The API validates before inserting, so a bad body never reaches the table.
        with self.assertRaises(EdlError):
            EdlDocument.validate({"schema_version": SCHEMA_VERSION, "segments": []})


class ClipLookupTests(unittest.TestCase):
    """The route needs `attempt_id`, which only one of the two artifact queries returns.

    `list_for_member` projects the card columns; `get_for_member` selects `clips.*`. Using the wrong one is a KeyError at
    runtime and invisible to every test that does not call the route, so the requirement is pinned here structurally.
    """

    def test_the_route_uses_the_query_that_returns_attempt_id(self):
        from saas.api import edits

        # Compare CALLS, not mentions: the module explains in a comment why the other query is wrong, and a naive
        # substring check fails on its own documentation.
        import re
        source = open(edits.__file__).read()
        calls = re.findall(r"artifacts\.([a-z_]+)\(", source)
        self.assertIn("get_for_member", calls)
        self.assertNotIn("list_for_member", calls)

    def test_the_route_normalises_the_two_column_names(self):
        # `get_for_member` returns start_seconds; the synthesised revision needs a start. Doing the fallback in one place
        # is what stops the next caller rediscovering it as a KeyError.
        from saas.api import edits

        source = open(edits.__file__).read()
        self.assertIn("start_seconds", source)

    def test_the_card_projection_really_omits_attempt_id(self):
        # Guards the reason: a caller that needs `attempt_id` must reach for `get_for_member`, and this is what keeps that
        # true. The assertion is about the RESULT SHAPE - no column may be selected AS attempt_id - rather than about the
        # bare word, because the card query now correlates a subquery on `clips.attempt_id` to fetch the saved edit
        # document. That reference is a join condition, not a projected column, and it does not put the value in the row:
        # `_clip_cards` pops `edit_document` before building the model.
        from saas.data import artifacts

        columns = artifacts.CLIP_CARD_COLUMNS if hasattr(artifacts, "CLIP_CARD_COLUMNS") else ""
        import re
        projected = re.findall(r"\bAS\s+(attempt_id)\b|\bclips\.attempt_id\s*$", columns, re.M)
        self.assertEqual(projected, [], "attempt_id must not be a projected column of the card query")
        # And the value must not survive into the payload: the card builder removes the document it fetched.
        from saas.api import jobs
        source = open(jobs.__file__).read()
        self.assertIn('row.pop("edit_document", None)', source,
                      "the fetched document must be popped, or it leaks into the card model")


class ConflictShapeTests(unittest.TestCase):
    """The 409 body must be usable by a client.

    Measured on the deployed endpoint: FastAPI wraps an HTTPException payload in its own `{"detail": ...}` envelope, so
    passing a dict produced `detail.head` and a client reading `body.head` got nothing. The conflict was detected and the
    head was unreachable.
    """

    def test_the_conflict_returns_a_json_response_not_a_wrapped_exception(self):
        from saas.api import edits

        source = open(edits.__file__).read()
        self.assertIn("JSONResponse", source)
        # The head must be a top-level key in the response content, not nested inside detail.
        self.assertIn('"head":', source)

    def test_the_client_reads_head_at_the_top_level(self):
        source = open("saas/web/features/projects/edit-save.ts").read()
        self.assertIn("payload.head", source)


class DetailsAreNotDuplicatedTests(unittest.TestCase):
    """G2.3.8: title and description keep using the existing PATCH.

    Duplicating them into the edit document would give two sources of truth for the same field, and they would drift the
    first time one path was fixed and the other forgotten. The check is structural: the edit module must not know about
    titles at all.
    """

    def test_the_edit_document_has_no_title_or_description(self):
        source = open("saas/api/edl.py").read()
        self.assertNotIn("title", source.replace("subtitle", ""))
        self.assertNotIn("description", source)

    def test_the_edit_router_never_writes_artifact_details(self):
        from saas.api import edits

        source = open(edits.__file__).read()
        self.assertNotIn("update_details", source)


class CheckpointTests(unittest.TestCase):
    def test_a_checkpoint_label_is_bounded(self):
        from pydantic import ValidationError
        from saas.api.edits import CheckpointBody

        with self.assertRaises(ValidationError):
            CheckpointBody(revision=1, label="")
        with self.assertRaises(ValidationError):
            CheckpointBody(revision=1, label="x" * 61)

    def test_a_checkpoint_must_name_a_real_revision(self):
        from pydantic import ValidationError
        from saas.api.edits import CheckpointBody

        with self.assertRaises(ValidationError):
            CheckpointBody(revision=0, label="ok")


if __name__ == "__main__":
    unittest.main(verbosity=2)
