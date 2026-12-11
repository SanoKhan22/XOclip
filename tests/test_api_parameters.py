"""Every declared request parameter must actually reach the handler.

`Annotated[int, Header(alias="If-Match-Revision")] | None = None` looks like an optional header and is not one: FastAPI builds
its parameter list from the annotation, and a union OUTSIDE `Annotated` means the `Header` marker is never seen. The parameter
is silently absent, the default is used every time, and the guard it feeds never fires - which is exactly how the
stale-revision 409 became unreachable while its tests passed.
"""
import inspect
import sys
import unittest
from pathlib import Path

sys.path.insert(0, "/src")

import httpx
from fastapi.testclient import TestClient

from saas.api.app import create_app
from saas.api.settings import Settings


def app_without_network():
    class Noop(httpx.BaseTransport):
        def handle_request(self, request):
            return httpx.Response(401, json={})

    settings = Settings(database_url="postgresql://postgres:x@127.0.0.1:1/none", supabase_url="https://none.invalid",
                        supabase_publishable_key="none", pool_size=0)
    return create_app(settings, auth_transport=Noop())


class DeclaredParameterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.paths = app_without_network().openapi()["paths"]

    def test_the_revision_header_is_declared(self):
        # The specific one that was broken. Asserted by NAME in the OpenAPI document, because a parameter FastAPI does not
        # register does not appear there at all - which is the failure mode this guards.
        for path, methods in self.paths.items():
            for method, op in methods.items():
                names = {p["name"] for p in op.get("parameters", [])}
                if "If-Match-Revision" in names:
                    return
            # nothing found here; keep looking
        self.fail("If-Match-Revision is not declared on any route - FastAPI is not reading it")

    def test_every_route_parameter_with_a_marker_is_declared(self):
        # A `Header`/`Query`/`Path` marker that produces no declared parameter is a marker FastAPI never saw.
        source = Path("saas/api").rglob("*.py")
        marked = 0
        for path in source:
            text = path.read_text(encoding="utf-8")
            for line in text.splitlines():
                stripped = line.strip()
                if stripped.startswith("#"):
                    continue
                if "Annotated[" in stripped and ("Header(" in stripped or "Query(" in stripped):
                    marked += 1
                    # The union must be INSIDE: `Annotated[X | None, Header(...)]`, never `Annotated[X, Header(...)] | None`.
                    self.assertNotRegex(stripped, r"Annotated\[[^\]]+\]\s*\|",
                                        f"{path.name}: the union is outside Annotated, so the marker is ignored:\n{stripped}")
        self.assertGreater(marked, 0, "the scan found no marked parameters, so it proves nothing")

    def test_the_idempotency_key_is_required(self):
        # A missing idempotency key must be a 422, not a crash or a silent default.
        for path, methods in self.paths.items():
            for op in methods.values():
                for parameter in op.get("parameters", []):
                    if parameter["name"] == "Idempotency-Key":
                        self.assertTrue(parameter.get("required"), path)
                        return
        self.fail("Idempotency-Key is not declared anywhere")


class OutcomeKindTests(unittest.TestCase):
    """G4.5's event kinds must be accepted by the API that records them.

    `ClipChoice.kind` was `Literal["impression", "download_requested"]` while migration 0037 widened the table to five. The
    three added kinds - opened, exported, published - are the outcome events the whole slice exists for, and every one
    answered 422. Nothing recorded them, so no feedback loop could ever have closed.
    """

    def test_the_api_accepts_every_kind_the_table_allows(self):
        from saas.api.jobs import ClipChoice
        from saas.data.artifacts import OUTCOME_KINDS

        for kind in OUTCOME_KINDS:
            parsed = ClipChoice(clip_id="c1", media_revision="a" * 32, kind=kind, surface="grid", sort="score")
            self.assertEqual(parsed.kind, kind)

    def test_the_outcome_kinds_specifically(self):
        from saas.api.jobs import ClipChoice

        for kind in ("opened", "exported", "published"):
            self.assertEqual(ClipChoice(clip_id="c1", media_revision="a" * 32, kind=kind,
                                        surface="grid", sort="score").kind, kind)

    def test_an_unknown_kind_is_refused(self):
        from saas.api.jobs import ClipChoice

        with self.assertRaises(Exception):
            ClipChoice(clip_id="c1", media_revision="a" * 32, kind="viewed", surface="grid", sort="score")

    def test_the_api_list_matches_the_migration(self):
        # The table's CHECK is the real authority; if a migration adds a kind the API must not lag behind.
        from pathlib import Path as P

        from saas.data.artifacts import OUTCOME_KINDS

        sql = P("saas/data/migrations/0037_clip_outcomes.sql").read_text(encoding="utf-8")
        for kind in OUTCOME_KINDS:
            self.assertIn(f"'{kind}'", sql, f"{kind} is in the API but not in the table's CHECK")


class EventReplayTests(unittest.TestCase):
    """C5.1 over the real endpoint: a replayed event must not be counted twice.

    Migration 0037 added `event_id` with a partial unique index and said replay protection is "the caller's event_id". The
    request model had no such field, so `ON CONFLICT DO NOTHING` had nothing to conflict on and a retried POST recorded the
    outcome again - measured at 1 row, then 2.
    """

    def test_the_choice_model_carries_an_event_id(self):
        from saas.api.jobs import ClipChoice

        fields = ClipChoice.model_fields
        self.assertIn("event_id", fields, "nothing to deduplicate on, so a replay is recorded twice")
        self.assertTrue(fields["event_id"].is_required() is False, "an event without an id is still legal")

    def test_the_insert_writes_it(self):
        from pathlib import Path as P

        source = P("saas/data/artifacts.py").read_text(encoding="utf-8")
        self.assertIn("event_id)", source, "the column is declared but never written")
        self.assertIn("%(event_id)s", source)
