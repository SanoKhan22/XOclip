/**
 * DG2.1 — the proxy grant has a lifetime, and the editor has to know it.
 *
 * The API signs the proxy URL for 300 seconds (`PROXY_URL_SECONDS` in `saas/api/proxy.py`) and reports that number as
 * `expires_in`. The editor fetched the proxy ONCE on mount and never refreshed it, so an editing session longer than five
 * minutes kept pointing the player at an expired URL: the picture froze or failed, and nothing in the UI said why.
 *
 * The decision worth testing is "when must this be re-fetched?", not the fetch itself.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { grantExpiry, grantStale, pendingRetryMs, refreshAt } from "./proxy-grant.ts";

const NOW = 1_000_000;

test("a grant is stale once the URL has expired", () => {
  assert.equal(grantExpiry({ expires_in: 300 }, NOW), (NOW + 300) * 1000);
  // `nowSeconds` is in SECONDS; the comparison moment is in MILLISECONDS.
  assert.equal(grantStale({ expires_in: 300 }, NOW, NOW * 1000 + 299_000), false);
  assert.equal(grantStale({ expires_in: 300 }, NOW, NOW * 1000 + 301_000), true);
});

test("a grant is refreshed BEFORE it expires, not after", () => {
  // Refreshing only once the URL is dead means the player is already pointing at a 403. The refresh happens while the
  // current URL is still valid, so a slow re-fetch cannot leave a gap.
  const at = refreshAt({ expires_in: 300 }, NOW);
  assert.ok(at < grantExpiry({ expires_in: 300 }, NOW), "refresh must happen strictly before expiry");
  assert.equal(at, (NOW + 300) * 1000 - 60_000);
});

test("a grant with no expiry is never treated as stale", () => {
  // The source fallback and older servers may omit the number. Treating a missing lifetime as "expired" would refetch in a
  // loop, which is worse than using a URL that may be long-lived.
  assert.equal(grantExpiry({}, NOW), null);
  assert.equal(grantStale({}, NOW, NOW * 1000 + 10_000_000), false);
  assert.equal(refreshAt({}, NOW), null);
});

test("a nonsensical lifetime is refused rather than trusted", () => {
  // A zero or negative lifetime would make every render stale and hammer the endpoint.
  assert.equal(grantExpiry({ expires_in: 0 }, NOW), null);
  assert.equal(grantExpiry({ expires_in: -5 }, NOW), null);
  assert.equal(grantExpiry({ expires_in: Number.NaN }, NOW), null);
});

test("a PENDING grant is re-checked soon, because the proxy is expected to appear", () => {
  // The API answers `fallback: true` while a proxy is being built ("a fresh clip has no proxy for a few seconds and the
  // editor should still open"). The client fetched once, so an editor opened during that window kept the source fallback
  // for the whole session even after the proxy became ready - the picture stayed on the un-cut source while the timeline
  // described the clip. A pending grant therefore needs its own, much shorter, re-check interval.
  assert.equal(pendingRetryMs({ fallback: true, expires_in: 300 }), 4_000);
  // A ready grant is not re-checked on that interval, or the endpoint would be polled for the whole session.
  assert.equal(pendingRetryMs({ fallback: false, expires_in: 300 }), null);
  // No `fallback` field at all (an older server) is treated as ready, not as pending - polling forever on a missing field
  // would be worse than never polling.
  assert.equal(pendingRetryMs({ expires_in: 300 }), null);
  // A pending grant with no lifetime still needs the short retry; the two questions are independent.
  assert.equal(pendingRetryMs({ fallback: true }), 4_000);
});
