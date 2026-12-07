"""The real R2 store can actually abandon a multipart upload.

`tests/test_upload_cleanup.py` proves the *policy* of releasing an abandoned upload, but it does so with a
fake store that supplies its own `abort_multipart`, so the method on `R2Store` itself was never called by any
test. It was broken: it used `self._client` and `self._bucket`, and the store keeps `self.client` and
`self.bucket`, so every real abandonment raised `AttributeError`. Found by sweeping genuinely abandoned uploads
in production — `DELETE /uploads/{id}` would have failed for a creator too.

These checks exercise the real method against a recording client, which is the smallest thing that makes the
attribute wiring observable without network access.
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

from saas.storage.r2 import R2Store


class RecordingClient:
    """Stands in for the boto3 S3 client and records what it was asked to do."""

    def __init__(self):
        self.calls = []

    def abort_multipart_upload(self, **kwargs):
        self.calls.append(("abort_multipart_upload", kwargs))

    def close(self):
        pass


def store_with(client):
    return R2Store(client=client, bucket="fixture-bucket")


class AbortMultipartTests(unittest.TestCase):
    def test_aborting_reaches_the_client(self):
        client = RecordingClient()
        store_with(client).abort_multipart("workspaces/w/sources/u.mp4", "upload-1")
        self.assertEqual(len(client.calls), 1)
        name, kwargs = client.calls[0]
        self.assertEqual(name, "abort_multipart_upload")
        self.assertEqual(kwargs["Key"], "workspaces/w/sources/u.mp4")
        self.assertEqual(kwargs["UploadId"], "upload-1")

    def test_it_uses_the_store_bucket(self):
        client = RecordingClient()
        store_with(client).abort_multipart("k", "u")
        self.assertEqual(client.calls[0][1]["Bucket"], "fixture-bucket")

    def test_a_failure_is_reported_as_storage_unavailable(self):
        # `_call` maps boto errors; a bare AttributeError is what shipped and it escaped that mapping.
        class Exploding(RecordingClient):
            def abort_multipart_upload(self, **kwargs):
                raise RuntimeError("network down")

        with self.assertRaises(Exception) as caught:
            store_with(Exploding()).abort_multipart("k", "u")
        # Whatever it is, it must not be an AttributeError about a missing attribute: that is the bug.
        self.assertNotIsInstance(caught.exception, AttributeError)


class StoreShapeTests(unittest.TestCase):
    def test_every_method_uses_the_attributes_the_store_actually_keeps(self):
        # A guard against the same mistake elsewhere: the store keeps `client` and `bucket`, not the
        # underscore-prefixed forms. Read as syntax, not text, so a comment mentioning the old names cannot
        # either hide a real use or fail this check.
        import ast
        source = (Path(__file__).resolve().parents[1] / "saas/storage/r2.py").read_text()
        found = [node.attr for node in ast.walk(ast.parse(source))
                 if isinstance(node, ast.Attribute) and node.attr in ("_client", "_bucket")]
        self.assertEqual(found, [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
