"""G3.1.2: the proxy queue - enqueue, claim, complete, fail.

The queue exists so a proxy build is a record rather than a fire-and-forget spawn. Three behaviours matter:

- **Enqueue is idempotent.** Two editors opening the same clip must produce one row, not two encodes racing to write the
  same key. The primary key does this, so a duplicate insert has to be a no-op rather than an error.
- **A claim is exclusive.** Two workers must not build the same proxy; the lease is what enforces it.
- **A failed build is recorded.** Without it, a clip whose proxy keeps failing looks identical to one still building, and
  nothing surfaces.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.data.proxies import ProxyClaim


class ProxyClaimShapeTests(unittest.TestCase):
    def test_a_claim_carries_what_the_worker_needs(self):
        claim = ProxyClaim(workspace_id="w", attempt_id="a", clip_id="c", proxy_key="k",
                           start_us=0, end_us=1_000_000, source_key="s", source_etag="e",
                           source_size=10, lease_token="t")
        self.assertEqual(claim.window_seconds, 1.0)

    def test_an_empty_window_is_rejected_by_the_data_class(self):
        # The database has the same CHECK; failing here gives a readable error instead of an IntegrityError.
        with self.assertRaises(ValueError):
            ProxyClaim(workspace_id="w", attempt_id="a", clip_id="c", proxy_key="k",
                       start_us=1_000_000, end_us=1_000_000, source_key="s", source_etag="e",
                       source_size=10, lease_token="t")


class SourceSqlTests(unittest.TestCase):
    """The SQL is asserted structurally. A live run needs Postgres, and these statements are the kind that silently do
    the wrong thing: an ON CONFLICT that updates a ready proxy back to queued would re-encode the same window forever.
    """

    def setUp(self):
        from saas.data import proxies
        self.source = open(proxies.__file__).read()

    def test_enqueue_conflicts_do_nothing(self):
        self.assertIn("ON CONFLICT", self.source)
        self.assertIn("DO NOTHING", self.source,
                      "re-queuing a ready proxy would rebuild it on every editor open")

    def test_claim_takes_only_one_row_and_locks_it(self):
        # "FOR UPDATE SKIP LOCKED" with a table qualifier, so the assertion normalises the whitespace.
        self.assertIn("SKIP LOCKED", " ".join(self.source.split()))
        self.assertIn("FOR UPDATE", self.source)
        self.assertIn("LIMIT 1", self.source)

    def test_claim_only_takes_queued_or_expired_rows(self):
        # A row leased by a live worker must not be stolen, or two workers write the same key.
        self.assertIn("lease_expires_at", self.source)
        self.assertIn("'running'", self.source)

    def test_completion_records_the_size_and_clears_the_lease(self):
        self.assertIn("size_bytes", self.source)
        self.assertIn("lease_token = NULL", self.source)

    def test_failure_records_an_error_code(self):
        self.assertIn("error_code", self.source)

    def test_claim_can_be_told_which_row_to_take(self):
        # Found live: a worker spawned for the new key claimed and built the STALE row, because claim() ignored the key
        # and took the oldest queued row. The proxy it produced was for a key the grant endpoint would never ask for.
        self.assertIn("proxy_key", self.source)
        self.assertIn("%s::text IS NULL OR p.proxy_key = %s::text", self.source)

    def test_the_runner_claims_by_key(self):
        from saas.workers import proxy_runner
        source = open(proxy_runner.__file__).read()
        self.assertIn("proxy_key=proxy_key", source,
                      "claiming any queued row builds the wrong proxy")


if __name__ == "__main__":
    unittest.main(verbosity=2)
