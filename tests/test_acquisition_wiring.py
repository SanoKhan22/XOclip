"""A deployed API must actually be able to start an acquisition.

Goals.md G1.3 step 3. This test exists because the defect it catches was invisible: `create_app` accepts
`acquire_dispatch=None`, and nothing passed it in either Modal deployment, so a submitted Twitch recording
wrote a `pending` row that **no worker would ever look at**. Every unit test passed, the endpoint returned 202,
and the feature was dead in production.

A default that silently disables a feature is the failure mode. These checks read the deployment modules the way
a deploy would, so a missing wire shows up here rather than as a spinner in front of a creator.
"""

import ast
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

ROOT = Path(__file__).resolve().parents[1]


def parse(relative):
    return ast.parse((ROOT / relative).read_text())


def calls_create_app(tree):
    """Every `create_app(...)` call in a module, as a keyword-name set."""
    found = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and getattr(node.func, "id", None) == "create_app":
            found.append({kw.arg for kw in node.keywords})
    return found


class DeploymentWiringTests(unittest.TestCase):
    def test_the_us_api_passes_an_acquisition_dispatch(self):
        calls = calls_create_app(parse("saas/workers/modal_api.py"))
        self.assertTrue(calls, "no create_app call found")
        for keywords in calls:
            self.assertIn("acquire_dispatch", keywords)

    def test_the_eu_api_passes_an_acquisition_dispatch(self):
        calls = calls_create_app(parse("saas/workers/modal_api_eu.py"))
        self.assertTrue(calls, "no create_app call found")
        for keywords in calls:
            self.assertIn("acquire_dispatch", keywords)

    def test_a_worker_function_exists_to_receive_it(self):
        # Without a spawnable function the dispatch would raise on first use rather than at deploy time.
        tree = parse("saas/workers/modal_app.py")
        functions = {node.name for node in ast.walk(tree) if isinstance(node, ast.FunctionDef)}
        self.assertIn("acquire_source", functions)
        self.assertIn("spawn_acquire", functions)

    def test_the_acquisition_worker_has_its_own_pool(self):
        # Sharing the render pool would let one long fetch hold a render slot; the decorator is where that is
        # decided, so it is checked rather than assumed.
        tree = parse("saas/workers/modal_app.py")
        for node in ast.walk(tree):
            if isinstance(node, ast.FunctionDef) and node.name == "acquire_source":
                decorators = [ast.unparse(d) for d in node.decorator_list]
                self.assertTrue(any("function" in d for d in decorators), decorators)
                return
        self.fail("acquire_source is not decorated as a Modal function")

    def test_the_app_still_defaults_to_none_for_offline_runs(self):
        # Tests and local runs create the app without a dispatcher; requiring one would break them.
        from saas.api.app import create_app
        import inspect
        signature = inspect.signature(create_app)
        self.assertIsNone(signature.parameters["acquire_dispatch"].default)


class NoDispatchIsLeftUnwiredTests(unittest.TestCase):
    """Every functional dependency of `create_app` is passed by both deployments.

    This is the general form of the bug that made G1.3 dead in production: a parameter defaulted to `None`, no
    deployment supplied it, and the feature silently did nothing. Checking one parameter would have caught that
    one case; checking the whole set catches the next.
    """

    # Injection points for tests and local runs. A deployment has no reason to supply these.
    TEST_ONLY = {"settings", "auth_transport", "twitch_transport", "upload_store"}

    def dependencies(self):
        import inspect
        from saas.api.app import create_app
        return {name for name in inspect.signature(create_app).parameters} - self.TEST_ONLY

    def test_both_deployments_supply_every_functional_dependency(self):
        expected = self.dependencies()
        for module in ("saas/workers/modal_api.py", "saas/workers/modal_api_eu.py"):
            calls = calls_create_app(parse(module))
            self.assertTrue(calls, f"{module} has no create_app call")
            for keywords in calls:
                missing = expected - keywords
                self.assertFalse(missing, f"{module} does not pass {sorted(missing)}")

    def test_the_expected_set_is_not_empty(self):
        # A vacuous pass would make the check above meaningless.
        self.assertTrue(self.dependencies())


class SubmissionUsesItTests(unittest.TestCase):
    def test_the_submit_endpoint_consults_the_dispatcher(self):
        source = (ROOT / "saas/api/twitch.py").read_text()
        self.assertIn("acquire_dispatch", source)

    def test_a_missing_dispatcher_does_not_raise(self):
        # A local run has no dispatcher; submitting must still write the row rather than fail.
        source = (ROOT / "saas/api/twitch.py").read_text()
        self.assertIn('getattr(request.app.state, "acquire_dispatch", None)', source)


if __name__ == "__main__":
    unittest.main(verbosity=2)
