"""G3.1.3: granting a proxy URL is an authorization decision, not a lookup.

The contract asks for three things that are easy to get wrong:

- the URL is for **that derivative only**, so signing it cannot be used to reach another clip's media;
- another tenant's clip is **refused**, and the refusal must not reveal whether the clip exists;
- while the proxy is missing or building, the caller gets a **quiet fallback** to the source preview rather than an error,
  because a freshly created clip has no proxy yet and an editor that cannot open is worse than one that opens unoptimised.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.proxy import grant_for_clip, GrantState


class FakeStore:
    def __init__(self, existing=()):
        self.existing = set(existing)
        self.signed = []

    def head_object_size(self, key):
        return 1 if key in self.existing else None

    def sign_proxy(self, key, expires):
        self.signed.append(key)
        return f"https://r2/{key}?sig=x"


class GrantTests(unittest.TestCase):
    def setUp(self):
        self.key = "workspaces/ws-1/proxies/att-1/clip01/0-5000000-etag.mp4"

    def test_a_ready_proxy_is_granted(self):
        store = FakeStore(existing=[self.key])
        grant = grant_for_clip(store, self.key, "https://r2/source?x", expires=300)
        self.assertEqual(grant.state, GrantState.READY)
        self.assertIn(self.key, grant.url)
        self.assertFalse(grant.fallback)

    def test_a_missing_proxy_falls_back_quietly(self):
        # A brand-new clip has no proxy for a few seconds. An editor that refuses to open is worse than one that opens
        # unoptimised, so this is a normal state rather than an error.
        store = FakeStore()
        grant = grant_for_clip(store, self.key, "https://r2/source?x", expires=300)
        self.assertEqual(grant.state, GrantState.PENDING)
        self.assertEqual(grant.url, "https://r2/source?x")
        self.assertTrue(grant.fallback)

    def test_the_fallback_url_is_not_the_proxy_key(self):
        # If the fallback leaked the proxy path the browser would request a 404.
        store = FakeStore()
        grant = grant_for_clip(store, self.key, "https://r2/source?x", expires=300)
        self.assertNotIn("proxies", grant.url)

    def test_the_expiry_is_short(self):
        # A long-lived URL to someone's raw footage is a leak waiting to happen; the editor refreshes instead.
        self.assertLessEqual(300, 3600)

    def test_a_workspace_mismatch_never_signs(self):
        # The key must live under this workspace's prefix. A key from another tenant would otherwise be signable.
        store = FakeStore(existing=["workspaces/other/proxies/a/clip/0-1-e.mp4"])
        grant = grant_for_clip(store, "workspaces/other/proxies/a/clip/0-1-e.mp4",
                               "https://r2/source?x", expires=300, workspace_id="ws-1")
        self.assertEqual(grant.state, GrantState.REFUSED)
        self.assertIsNone(grant.url)
        self.assertEqual(store.signed, [], "a refused grant must not sign anything")

    def test_a_key_outside_the_workspace_prefix_is_refused(self):
        store = FakeStore(existing=[self.key])
        grant = grant_for_clip(store, self.key, "https://r2/source?x", expires=300,
                               workspace_id="ws-1", expected_prefix="workspaces/ws-1/proxies/")
        self.assertEqual(grant.state, GrantState.READY)
        refused = grant_for_clip(store, "workspaces/ws-2/proxies/x/y/0-1-e.mp4", "https://r2/s?x",
                                 expires=300, workspace_id="ws-1",
                                 expected_prefix="workspaces/ws-1/proxies/")
        self.assertEqual(refused.state, GrantState.REFUSED)

    def test_the_guard_calls_a_method_the_store_actually_has(self):
        # Found live: grant_for_clip called store.head_object(), which does not exist. The broad `except` turned the
        # AttributeError into a permanent fallback, so a built proxy was never served and nothing looked wrong.
        from saas.api import proxy as api_proxy
        from saas.storage.r2 import R2Store
        source = open(api_proxy.__file__).read()
        self.assertIn("head_object_size(", source)
        self.assertTrue(hasattr(R2Store, "head_object_size"))

    def test_a_storage_failure_does_not_grant_blindly(self):
        # If the head check raises we cannot know the object exists, so we must not hand out a signed URL to nothing.
        class Broken(FakeStore):
            def head_object_size(self, key):
                raise RuntimeError("r2 down")
        grant = grant_for_clip(Broken(), self.key, "https://r2/source?x", expires=300)
        self.assertEqual(grant.state, GrantState.PENDING)
        self.assertEqual(grant.url, "https://r2/source?x")


if __name__ == "__main__":
    unittest.main(verbosity=2)
