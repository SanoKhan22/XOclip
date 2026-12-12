/**
 * When a signed media grant must be re-fetched (DG2.1).
 *
 * The API signs the proxy URL and reports how long it is good for (`expires_in`, `PROXY_URL_SECONDS = 300` in
 * `saas/api/proxy.py`). The editor fetched it once on mount and ignored the number, so an editing session longer than five
 * minutes kept pointing the player at a URL that had already expired — the picture stopped and nothing said why.
 *
 * These are pure questions ("is it stale?", "when do we refresh?") so they are testable without a network or a clock.
 * The caller passes the time in, which is what keeps this deterministic.
 */

export type GrantLifetime = { expires_in?: number | null };

/**
 * When this grant dies, in epoch milliseconds, or null when the server did not say.
 *
 * A missing lifetime is NOT treated as "expired": older servers and the source fallback omit it, and refetching on every
 * render would hammer the endpoint. Same for a zero or negative value - that is a nonsense answer rather than an
 * instruction, and trusting it would make every render stale.
 */
export function grantExpiry(grant: GrantLifetime, nowSeconds: number): number | null {
  const seconds = grant?.expires_in;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  return (nowSeconds + seconds) * 1000;
}

/** Has this grant expired at the given moment? */
export function grantStale(grant: GrantLifetime, nowSeconds: number, atMs: number): boolean {
  const expiry = grantExpiry(grant, nowSeconds);
  return expiry === null ? false : atMs >= expiry;
}

/**
 * When to refresh, in epoch milliseconds, or null when there is nothing to schedule.
 *
 * A minute before the URL dies, not at the moment it dies: refreshing exactly at expiry means the player is already
 * pointing at a dead URL while the new one is in flight, so a slow request becomes a visible stall. This is the same
 * reasoning as refreshing a token before it is rejected.
 */
export const REFRESH_LEAD_MS = 60_000;

export function refreshAt(grant: GrantLifetime, nowSeconds: number): number | null {
  const expiry = grantExpiry(grant, nowSeconds);
  if (expiry === null) return null;
  return expiry - REFRESH_LEAD_MS;
}

/**
 * How long to wait before re-checking a PENDING grant, or null when there is nothing to wait for.
 *
 * The API answers `fallback: true` while a proxy is still being encoded — "a fresh clip has no proxy for a few seconds and
 * the editor should still open". The editor fetched once, so an editor opened inside that window kept the SOURCE fallback
 * for the whole session even after the proxy became ready: the picture stayed on the un-cut source while the timeline
 * described the clip. That is the same class as the expiry bug, with a shorter fuse.
 *
 * A ready grant returns null so the endpoint is not polled all session. A grant with no `fallback` field at all (an older
 * server) is treated as ready: polling forever on a missing field is worse than never polling.
 */
export const PENDING_RETRY_MS = 4_000;

export function pendingRetryMs(grant: { fallback?: boolean | null }): number | null {
  return grant?.fallback === true ? PENDING_RETRY_MS : null;
}
