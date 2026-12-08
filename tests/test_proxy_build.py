"""G3.1.2 (continued): building the proxy, not just naming it.

The builder must be idempotent. A creator opening a clip twice, or seeking, must not cause a second encode - the whole
point of the content-addressed key. And a build that fails must leave no half-written object that a later grant would then
serve as a broken video.
"""
import sys
import unittest
from pathlib import Path
import tempfile

sys.path.insert(0, ".")

from saas.workers.proxy import build_proxy, ProxyOutcome


class FakeStore:
    def __init__(self, existing=()):
        self.existing = set(existing)
        self.puts = []

    def head_object_size(self, key):
        return 1234 if key in self.existing else None

    def put_artifact(self, key, path):
        self.puts.append(key)
        self.existing.add(key)
        return "etag", Path(path).stat().st_size


class BuildTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.source = self.dir / "source.mp4"
        self.source.write_bytes(b"x" * 2048)
        self.calls = []

    def runner(self, cmd, **kwargs):
        # Record the invocation and write a plausible output.
        self.calls.append(cmd)
        Path(cmd[-1]).write_bytes(b"proxy" * 100)
        return ""

    def test_an_existing_proxy_is_reused_without_encoding(self):
        store = FakeStore(existing=["k"])
        outcome = build_proxy(store, "k", str(self.source), 0, 5_000_000,
                              self.dir, runner=self.runner)
        self.assertEqual(outcome, ProxyOutcome.CACHED)
        self.assertEqual(self.calls, [], "a cached proxy must not invoke ffmpeg")

    def test_a_missing_proxy_is_encoded_and_stored(self):
        store = FakeStore()
        outcome = build_proxy(store, "k", str(self.source), 0, 5_000_000,
                              self.dir, runner=self.runner)
        self.assertEqual(outcome, ProxyOutcome.BUILT)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(store.puts, ["k"])

    def test_a_failed_encode_stores_nothing(self):
        # A half-written object would be served later as a broken video.
        def failing(cmd, **kwargs):
            raise RuntimeError("ffmpeg failed")
        store = FakeStore()
        with self.assertRaises(RuntimeError):
            build_proxy(store, "k", str(self.source), 0, 5_000_000, self.dir, runner=failing)
        self.assertEqual(store.puts, [], "a failed build must not publish")

    def test_an_empty_output_is_not_stored(self):
        # ffmpeg can exit 0 and produce nothing if the window is outside the media.
        def empty(cmd, **kwargs):
            Path(cmd[-1]).write_bytes(b"")
            return ""
        store = FakeStore()
        with self.assertRaises(RuntimeError):
            build_proxy(store, "k", str(self.source), 0, 5_000_000, self.dir, runner=empty)
        self.assertEqual(store.puts, [])

    def test_the_scratch_file_is_removed(self):
        # Proxying a 40-minute source repeatedly would otherwise fill the worker's disk.
        store = FakeStore()
        build_proxy(store, "k", str(self.source), 0, 5_000_000, self.dir, runner=self.runner)
        leftovers = list(self.dir.glob("*.proxy.mp4"))
        self.assertEqual(leftovers, [], "the scratch file must not survive the build")


if __name__ == "__main__":
    unittest.main(verbosity=2)
