import { strict as assert } from "node:assert";
import { test } from "node:test";

import { retryDelay, shouldRetry } from "./upload-retry.mjs";

/**
 * A retried upload part backs off and spreads out (Goals.md G1.2).
 *
 * Two clients send parts today and they disagreed: one retried on a fixed linear delay with no spread, the
 * other did not retry at all. Both now use this one policy, so a change to retry behaviour is a change in
 * one place.
 *
 * The spread is not decoration. Without it, every client that failed at the same moment retries at the same
 * moment, so a brief storage wobble becomes a synchronised second wave.
 */

test("the first retry waits a short interval", () => {
  // The band for attempt 0 is [500ms, 1000ms]; the floor is reachable and still brief.
  assert.equal(retryDelay(0, () => 0), 500);
  assert.ok(retryDelay(0, () => 0.5) <= 1_000);
});

test("the delay grows with each attempt", () => {
  const first = retryDelay(0, () => 0.5);
  const second = retryDelay(1, () => 0.5);
  const third = retryDelay(2, () => 0.5);
  assert.ok(second > first, `${second} should exceed ${first}`);
  assert.ok(third > second, `${third} should exceed ${second}`);
});

test("the delay is capped so a long outage does not stall for minutes", () => {
  const huge = retryDelay(20, () => 1);
  assert.ok(huge <= 10_000, `capped, got ${huge}`);
});

test("the jitter actually varies the delay", () => {
  // Same attempt, different random draw: the results must differ.
  const low = retryDelay(2, () => 0);
  const high = retryDelay(2, () => 0.999);
  assert.notEqual(low, high);
});

test("the delay is never negative or zero", () => {
  for (const attempt of [0, 1, 5, 20]) {
    for (const draw of [0, 0.5, 0.999]) {
      assert.ok(retryDelay(attempt, () => draw) > 0, `attempt ${attempt} draw ${draw}`);
    }
  }
});

test("every drawn delay stays within its own band", () => {
  // Jitter must stay tied to the attempt's base, or a retry could be scheduled beyond the cap.
  for (const attempt of [0, 1, 2, 3]) {
    const low = retryDelay(attempt, () => 0);
    const high = retryDelay(attempt, () => 0.999);
    assert.ok(low <= high, `attempt ${attempt}: ${low} > ${high}`);
    assert.ok(high <= 10_000, `attempt ${attempt} exceeded the cap: ${high}`);
  }
});

test("a network failure is worth retrying", () => {
  assert.equal(shouldRetry({ status: 0 }), true);
});

test("a server error is worth retrying", () => {
  for (const status of [500, 502, 503, 504]) {
    assert.equal(shouldRetry({ status }), true, `status ${status}`);
  }
});

test("a rate limit is worth retrying", () => {
  assert.equal(shouldRetry({ status: 429 }), true);
});

test("a client error is not worth retrying", () => {
  // A rejected part will be rejected again; retrying only delays the message the creator needs.
  for (const status of [400, 401, 403, 404, 409, 422]) {
    assert.equal(shouldRetry({ status }), false, `status ${status}`);
  }
});

test("an aborted attempt is not retried", () => {
  // The creator pressed cancel; retrying would fight them.
  assert.equal(shouldRetry({ status: 0, aborted: true }), false);
});

test("the attempt count is bounded", () => {
  assert.equal(shouldRetry({ status: 503 }, 3), false);
});
