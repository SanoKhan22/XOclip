"""`build.agree` makes the G0.1 identity check answerable from one request.

`build.matches()` existed since G0.1 and nothing called it, so a client could read `X-XOclip-Build` and still had no
way to know whether the export it was running agreed with the API answering it — which is the mismatch G0.1 exists to
expose. `/healthz` now reports it when the caller says which build it is.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api import build


def _settings():
    """Settings for a route that never opens a connection."""
    from saas.api.settings import Settings
    return Settings(database_url="postgresql://unused/unused",
                    supabase_url="https://supabase.example.test",
                    supabase_publishable_key="sb_publishable_test")


class MatchesTests(unittest.TestCase):
    def test_a_matching_build_agrees(self):
        self.assertTrue(build.matches("abc1234", {"revision": "abc1234"}))

    def test_a_different_build_disagrees(self):
        self.assertFalse(build.matches("abc1234", {"revision": "def5678"}))

    def test_an_unknown_side_is_not_a_match_and_not_a_mismatch(self):
        # None is deliberate: claiming either would be a statement the evidence does not support.
        self.assertIsNone(build.matches(None, {"revision": "abc1234"}))
        self.assertIsNone(build.matches("abc1234", {"revision": build.UNKNOWN}))


class HealthzShapeTests(unittest.TestCase):
    def setUp(self):
        # The identity is read from the environment when the app is built, so pin it for every case here.
        import os
        self._prior = os.environ.get("XOCLIP_REVISION")
        os.environ["XOCLIP_REVISION"] = "testrev1"

    def tearDown(self):
        import os
        if self._prior is None:
            os.environ.pop("XOCLIP_REVISION", None)
        else:
            os.environ["XOCLIP_REVISION"] = self._prior

    def test_healthz_reports_agree_when_a_build_is_named(self):
        from fastapi.testclient import TestClient
        from saas.api.app import create_app
        from saas.api.settings import Settings

        app = create_app(_settings())
        client = TestClient(app)
        body = client.get("/healthz?build=testrev1").json()
        self.assertIn("build", body)
        self.assertEqual(body["build"]["agree"], True)
        self.assertEqual(body["build"]["revision"], "testrev1")

    def test_a_mismatch_is_reported_as_false(self):
        from fastapi.testclient import TestClient
        from saas.api.app import create_app
        from saas.api.settings import Settings

        app = create_app(_settings())
        body = TestClient(app).get("/healthz?build=somethingelse").json()
        self.assertEqual(body["build"]["agree"], False)

    def test_no_build_named_still_answers(self):
        # The plain health check must keep working for probes that know nothing about builds.
        from fastapi.testclient import TestClient
        from saas.api.app import create_app
        from saas.api.settings import Settings

        body = TestClient(create_app(_settings())).get("/healthz").json()
        self.assertTrue(body["ok"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
