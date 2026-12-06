"""A response says which build and which upstream answered it.

Four separate times during the Tier 1 work, a result could not be attributed: a stale exported
bundle served an old build, an unchanged `out/` directory made a fix look absent, and a mock stood
in for the real API. Each time the question "did my change actually run?" had no answer from the
response itself. Goals.md G0.1 exists to close that.

What this pins down:
  * every response carries the build it came from and a request id, so a report can name both;
  * the build marker is honest: unset means "unknown", never a guessed value or an empty string;
  * the request id is per-request and is echoed back, so a client can quote it;
  * a mismatched frontend build against a known backend is detectable, which is the case that
    caused the confusion.
"""

import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, ".")
from fastapi import FastAPI
from fastapi.testclient import TestClient

from saas.api import build as build_info
from saas.api.timing import RequestTiming


def make_app():
    app = FastAPI()
    app.add_middleware(RequestTiming)

    @app.get("/v1/probe")
    def probe():
        return {"ok": True}

    return app


class BuildIdentityTests(unittest.TestCase):
    # ---- the build marker

    def test_revision_is_unknown_when_nothing_is_set(self):
        with patch.dict("os.environ", {}, clear=True):
            self.assertEqual(build_info.revision(), "unknown")

    def test_revision_is_the_value_the_deploy_provided(self):
        with patch.dict("os.environ", {"XOCLIP_REVISION": "abc1234"}, clear=True):
            self.assertEqual(build_info.revision(), "abc1234")

    def test_an_empty_variable_is_unknown_not_blank(self):
        # An empty string in a report reads as "there is no build", which is worse than "unknown".
        for blank in ("", "   "):
            with self.subTest(blank=repr(blank)):
                with patch.dict("os.environ", {"XOCLIP_REVISION": blank}, clear=True):
                    self.assertEqual(build_info.revision(), "unknown")

    def test_the_source_region_is_reported_when_set(self):
        with patch.dict("os.environ", {"XOCLIP_REVISION": "abc1234", "XOCLIP_REGION": "eu-west"}, clear=True):
            identity = build_info.identity()
            self.assertEqual(identity["revision"], "abc1234")
            self.assertEqual(identity["region"], "eu-west")

    def test_identity_never_claims_more_than_it_knows(self):
        with patch.dict("os.environ", {}, clear=True):
            identity = build_info.identity()
            self.assertEqual(identity["revision"], "unknown")
            # The region is unknown too, and stays absent rather than becoming a misleading default.
            self.assertNotIn("region", identity)

    # ---- the response headers

    def test_every_response_names_its_build_and_a_request_id(self):
        with patch.dict("os.environ", {"XOCLIP_REVISION": "abc1234"}, clear=True):
            with TestClient(make_app()) as client:
                response = client.get("/v1/probe")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers.get("x-xoclip-build"), "abc1234")
        self.assertTrue(response.headers.get("x-request-id"), "a request id is present")

    def test_the_request_id_differs_between_requests(self):
        with TestClient(make_app()) as client:
            first = client.get("/v1/probe").headers["x-request-id"]
            second = client.get("/v1/probe").headers["x-request-id"]
        self.assertNotEqual(first, second)

    def test_a_client_can_pass_a_request_id_and_have_it_echoed(self):
        # A report that quotes its own id is only useful if the server uses the same one.
        with TestClient(make_app()) as client:
            response = client.get("/v1/probe", headers={"X-Request-ID": "trace-me-123"})
        self.assertEqual(response.headers.get("x-request-id"), "trace-me-123")

    def test_an_unsafe_client_id_is_not_echoed_verbatim(self):
        # The header is client-controlled text that ends up in logs; keep it to a safe shape.
        with TestClient(make_app()) as client:
            response = client.get("/v1/probe", headers={"X-Request-ID": "bad id<script>"})
        echoed = response.headers.get("x-request-id", "")
        self.assertNotIn("<script>", echoed)
        self.assertNotIn(" ", echoed)

    # ---- the mismatch that caused this work

    def test_a_frontend_build_can_be_compared_with_the_backend(self):
        with patch.dict("os.environ", {"XOCLIP_REVISION": "backend-aaa"}, clear=True):
            identity = build_info.identity()
        self.assertEqual(build_info.matches("backend-aaa", identity), True)
        self.assertEqual(build_info.matches("frontend-bbb", identity), False)
        # An unknown build cannot be confirmed as matching, and must not claim to.
        self.assertEqual(build_info.matches("anything", {"revision": "unknown"}), None)

    # ---- the timing header that already exists

    def test_server_timing_still_reports_the_request_cost(self):
        with TestClient(make_app()) as client:
            response = client.get("/v1/probe")
        self.assertIn("api", response.headers.get("server-timing", ""))


if __name__ == "__main__":
    unittest.main(verbosity=2)
