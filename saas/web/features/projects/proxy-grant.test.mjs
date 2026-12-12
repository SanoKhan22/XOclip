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
import { grantExpiry, grantStale, refreshAt } from "./proxy-grant.ts";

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
