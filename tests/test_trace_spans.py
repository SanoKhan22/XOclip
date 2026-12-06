"""A request can be traced from the visit to the work it caused, without recording anything private.

Goals.md G0.2. The existing Server-Timing already reported `api`, `sql`, `auth` and signing totals. What it
did not do was tell a reader which SQL statement was slow, how much of the request was serialization, or how a
visit relates to the job it started. Those are the things that turn a timing number into a diagnosis.

What this pins down:
  * SQL phases are named by a normalized statement label, never by query text or its parameters;
  * serialization is measured, because on a bootstrap response it is not negligible;
  * every event carries the request id of the visit that caused it, so a visit and a job can be joined;
  * an error is recorded as a bounded family, not as a message that could carry user content or a URL.
"""

import json
import logging
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, ".")

from saas.api import trace
from saas.api.timing import RequestTiming, measure


class StatementLabelTests(unittest.TestCase):
    """A statement is reported as a label, never as the statement."""

    def test_a_select_is_labelled_by_shape(self):
        label = trace.statement_label("SELECT id, status FROM xoclip.jobs WHERE workspace_id = %s")
        self.assertEqual(label, "select:jobs")

    def test_labels_collapse_the_same_shape(self):
        # Two queries of the same shape must not create two series.
        first = trace.statement_label("SELECT id FROM xoclip.jobs WHERE workspace_id = %s")
        second = trace.statement_label("SELECT id FROM xoclip.jobs WHERE workspace_id = %s AND status = %s")
        self.assertEqual(first, second)

    def test_an_insert_update_delete_is_labelled_by_verb_and_table(self):
        self.assertEqual(trace.statement_label("INSERT INTO xoclip.jobs (id) VALUES (%s)"), "insert:jobs")
        self.assertEqual(trace.statement_label("UPDATE xoclip.jobs SET status = %s"), "update:jobs")
        self.assertEqual(trace.statement_label("DELETE FROM xoclip.job_attempts"), "delete:job_attempts")

    def test_parameter_values_never_reach_the_label(self):
        secret = "SELECT * FROM xoclip.upload_sessions WHERE object_key = 'private/path/video.mp4'"
        label = trace.statement_label(secret)
        self.assertNotIn("private", label)
        self.assertNotIn("video.mp4", label)
        self.assertEqual(label, "select:upload_sessions")

    def test_a_statement_without_a_table_does_not_raise(self):
        for raw in ("", "SELECT 1", "SELECT now()", "with x as (select 1) select * from x"):
            with self.subTest(raw=raw):
                self.assertTrue(trace.statement_label(raw))

    def test_a_long_or_odd_statement_is_bounded(self):
        label = trace.statement_label("SELECT " + "a," * 5000 + " FROM xoclip.jobs")
        self.assertLessEqual(len(label), 64)

    def test_the_label_is_always_lower_kebab_or_colon_shaped(self):
        # It becomes a header field name fragment and a log key, so it must be a safe token.
        label = trace.statement_label("SELECT * FROM xoclip.Some_Table")
        self.assertRegex(label, r"^[a-z0-9_:-]+$")


class ErrorFamilyTests(unittest.TestCase):
    """An error is recorded as a family, so counts stay bounded and nothing private is written."""

    def test_known_errors_map_to_families(self):
        from psycopg.errors import UniqueViolation
        self.assertEqual(trace.error_family(UniqueViolation("dup")), "db:integrity")

    def test_a_validation_error_is_its_own_family(self):
        self.assertEqual(trace.error_family(ValueError("bad input")), "invalid")

    def test_an_unknown_error_still_yields_a_bounded_family(self):
        self.assertEqual(trace.error_family(RuntimeError("boom")), "runtime")

    def test_a_message_cannot_leak_into_the_family(self):
        exc = RuntimeError("token=secret-value https://private.example.com/media?v=abc")
        family = trace.error_family(exc)
        for leak in ("secret", "http", "private", "token"):
            self.assertNotIn(leak, family)


class RouteTests(unittest.TestCase):
    """A route is logged by template, so ids do not become a series each."""

    def test_identifiers_collapse_to_a_placeholder(self):
        # Real identifiers here are UUIDs; that is what must collapse.
        path = ("/v1/workspaces/11111111-2222-4333-8444-555555555555"
                "/jobs/66666666-7777-4888-9999-aaaaaaaaaaaa")
        self.assertEqual(trace.route(path), "/v1/workspaces/{}/jobs/{}")

    def test_two_projects_share_one_route_label(self):
        a = trace.route("/v1/workspaces/11111111-1111-4111-8111-111111111111/jobs/"
                        "22222222-2222-4222-8222-222222222222/detail")
        b = trace.route("/v1/workspaces/33333333-3333-4333-8333-333333333333/jobs/"
                        "44444444-4444-4444-8444-444444444444/detail")
        self.assertEqual(a, b)

    def test_a_static_route_is_unchanged(self):
        self.assertEqual(trace.route("/v1/me/bootstrap"), "/v1/me/bootstrap")


class RequestScopeTests(unittest.TestCase):
    """The request id is visible to anything that needs to correlate, for the life of the request."""

    def test_the_request_id_is_available_inside_the_request(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        app = FastAPI()
        app.add_middleware(RequestTiming)
        seen = {}

        @app.get("/v1/probe")
        def probe():
            seen["id"] = trace.request_id()
            return {"ok": True}

        with TestClient(app) as client:
            response = client.get("/v1/probe")
        self.assertEqual(seen["id"], response.headers["x-request-id"])

    def test_there_is_no_request_id_outside_a_request(self):
        self.assertIsNone(trace.request_id())


class SerializationTests(unittest.TestCase):
    """Serialization is measured, so a slow response body is not attributed to the query."""

    def test_serialization_appears_in_server_timing(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        app = FastAPI()
        app.add_middleware(RequestTiming)

        @app.get("/v1/probe")
        def probe():
            with trace.serializing():
                return {"ok": True}

        with TestClient(app) as client:
            response = client.get("/v1/probe")
        timing = response.headers["server-timing"]
        self.assertIn("serialize", timing)


class EventCorrelationTests(unittest.TestCase):
    """An event carries the request that caused it, so a visit and a job can be joined."""

    def test_emit_includes_the_request_id_when_one_is_in_scope(self):
        captured = []

        class Capture(logging.Handler):
            def emit(self, record):
                captured.append(json.loads(record.getMessage()))

        from saas import events
        handler = Capture()
        events.log.addHandler(handler)
        try:
            from fastapi import FastAPI
            from fastapi.testclient import TestClient

            app = FastAPI()
            app.add_middleware(RequestTiming)

            @app.get("/v1/probe")
            def probe():
                from uuid import uuid4
                events.emit("probe.event", job_id=uuid4(), attempt_id=uuid4(), component="api")
                return {"ok": True}

            with TestClient(app) as client:
                response = client.get("/v1/probe")
        finally:
            events.log.removeHandler(handler)

        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["request_id"], response.headers["x-request-id"])
        self.assertIn("revision", captured[0])

    def test_an_event_outside_a_request_omits_the_request_id(self):
        captured = []

        class Capture(logging.Handler):
            def emit(self, record):
                captured.append(json.loads(record.getMessage()))

        from saas import events
        handler = Capture()
        events.log.addHandler(handler)
        try:
            from uuid import uuid4
            events.emit("worker.event", job_id=uuid4(), attempt_id=uuid4(), component="worker")
        finally:
            events.log.removeHandler(handler)

        self.assertEqual(len(captured), 1)
        # A worker event has no visit; it must not invent one.
        self.assertNotIn("request_id", captured[0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
