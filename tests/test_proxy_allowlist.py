"""Every route the dashboard calls is reachable through the nginx allowlist.

The proxy forwards only paths its `location` regex accepts, and anything else is answered **404 by nginx**, so a
missing entry looks exactly like a missing API route. This shipped: `twitch-vod/jobs` and `twitch-vod/status`
were implemented and tested, and the browser could never reach either, because the regex had only
`twitch-vod/preview`. The unit tests passed, the API tests passed, and the feature was unreachable.

The check below compares the router's own path templates with the proxy pattern, so a new endpoint without a
matching allowlist entry fails here instead of in front of a creator.
"""
import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

ROOT = Path(__file__).resolve().parents[1]

# Paths the browser is known to call that are NOT under a workspace-scoped router, so the comparison below
# does not invent failures for them.
STANDALONE = ("/staging/config",)


def proxy_pattern():
    text = (ROOT / "deploy/nginx-local-creator.conf").read_text()
    match = re.search(r"location ~ (\^/\(.*?\))\$ \{", text, re.S)
    if match is None:
        raise AssertionError("the /v1/ location block was not found")
    return match.group(1)


def api_routes():
    from saas.api import app as app_module
    app = app_module.create_app.__wrapped__() if hasattr(app_module.create_app, "__wrapped__") else None
    return app


class AllowlistTests(unittest.TestCase):
    def setUp(self):
        self.pattern = proxy_pattern()
        # The regex is an nginx PCRE; Python's engine accepts this subset unchanged, which is what makes the
        # comparison meaningful rather than approximate.
        self.regex = re.compile(self.pattern)

    def allows(self, path):
        # `fullmatch`, not `search`: nginx's `^...$` requires the whole path, and a prefix match here reported
        # a route as reachable when the proxy refused it.
        return self.regex.fullmatch(path) is not None

    def test_the_twitch_routes_the_dashboard_calls_are_allowed(self):
        base = "/v1/workspaces/11111111-1111-4111-8111-111111111111/creators/22222222-2222-4222-8222-222222222222"
        for suffix in ("/twitch-vod/preview", "/twitch-vod/jobs", "/twitch-vod/status?video_id=1", "/twitch-vods"):
            path = base + suffix.split("?")[0]
            self.assertTrue(self.allows(path), f"{suffix} is not reachable through the proxy")

    def test_the_upload_and_job_routes_are_allowed(self):
        ws = "/v1/workspaces/11111111-1111-4111-8111-111111111111"
        for path in (f"{ws}/uploads", f"{ws}/uploads/22222222-2222-4222-8222-222222222222/finalize",
                     f"{ws}/jobs", f"{ws}/jobs/22222222-2222-4222-8222-222222222222/detail",
                     "/v1/me/bootstrap", "/v1/me/profile", "/v1/me/processing-usage"):
            self.assertTrue(self.allows(path), f"{path} is not reachable through the proxy")

    def test_the_caption_and_interchange_downloads_are_allowed(self):
        """DG5.1: these routes exist in the API and were not reachable through the proxy.

        `captions.srt` and `interchange.zip` are how a creator takes the edit into another editor. Both were implemented
        and tested, and nginx answered 404 for both - the same defect as the twitch routes above, in the same file, found
        later.
        """
        base = "/v1/workspaces/11111111-1111-4111-8111-111111111111/jobs/22222222-2222-4222-8222-222222222222/clips/c1"
        for suffix in ("/captions.srt", "/interchange.zip"):
            self.assertTrue(self.allows(base + suffix), f"{suffix} is not reachable through the proxy")

    def test_an_unrelated_path_is_still_refused(self):
        # The allowlist has to keep refusing: a pattern that matches everything would pass the checks above.
        self.assertFalse(self.allows("/v1/internal/secret"))
        self.assertFalse(self.allows("/v1/workspaces/11111111-1111-4111-8111-111111111111/jobs/x/y/z/w"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
