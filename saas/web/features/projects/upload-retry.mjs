/**
 * One retry policy for every upload part (Goals.md G1.2).
 *
 * Two clients send parts — `local-upload.ts` and `staging-client.ts` — and they disagreed: one retried on a
 * fixed linear delay with no spread, the other did not retry at all. A creator who happened to use the
 * other screen got a worse experience for no reason. This module is now the single place either one asks.
 *
 * The spread matters. Without it, every client that failed at the same instant retries at the same instant,
 * turning a brief storage wobble into a synchronised second wave.
 */

/** How many times a single part is retried before the creator is asked to act. */
export const MAX_ATTEMPTS = 3;

const BASE_MS = 1_000;
const CAP_MS = 10_000;

/**
 * The wait before retrying `attempt` (0-based), in milliseconds.
 *
 * Exponential with a cap, then spread across a band below that base. `draw` is injectable so a test can
 * pin the band rather than hope the random number generator cooperates.
 */
export function retryDelay(attempt, draw = Math.random) {
  const base = Math.min(CAP_MS, BASE_MS * 2 ** Math.max(0, attempt));
  // Full jitter across [half, full] of the base: the delay still grows with the attempt, and two clients
  // failing together do not retry together.
  const spread = 0.5 + 0.5 * Math.min(0.999, Math.max(0, draw()));
  return Math.round(Math.min(CAP_MS, base * spread));
}

/** Whether a rejected part is worth sending again. */
export function shouldRetry({ status = 0, aborted = false } = {}, attempt = 0) {
  // The creator pressed cancel; retrying would fight them.
  if (aborted) return false;
  if (attempt >= MAX_ATTEMPTS) return false;
  // 0 means the request never reached the server, which is exactly what a retry is for.
  if (status === 0) return true;
  if (status === 429) return true;
  if (status >= 500) return true;
  // A 4xx will be a 4xx again; retrying only delays the message the creator needs to see.
  return false;
}
