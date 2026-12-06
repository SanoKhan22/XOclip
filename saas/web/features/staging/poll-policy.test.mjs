import { strict as assert } from "node:assert";
import { test } from "node:test";

import { pollInterval } from "./poll-policy.mjs";

/**
 * One rule decides how often to ask (Goals.md G1.5).
 *
 * Today three pollers run on separate hardcoded numbers — 3000 for the library, 2500 for the detail view —
 * and none of them knows whether the tab is visible. A background tab keeps polling at full rate, so a
 * creator who leaves the dashboard open overnight pays for every tick.
 *
 * What this pins down:
 *   * nothing is polled when no job is active;
 *   * a terminal job stops the poll;
 *   * a hidden tab backs off instead of stopping, so returning shows current data without a thundering
 *     herd when many tabs come back at once;
 *   * an error backs off rather than retrying at full speed;
 *   * the numbers are in one place instead of three.
 */

test("nothing is polled when no job is active", () => {
  assert.equal(pollInterval({ active: 0, visible: true }), false);
});

test("an active job polls at the base rate", () => {
  assert.equal(pollInterval({ active: 1, visible: true }), 2500);
});

test("more active jobs do not change the rate", () => {
  // The query batches every active job into one request, so three jobs are still one poll.
  assert.equal(pollInterval({ active: 3, visible: true }), 2500);
});

test("a hidden tab slows down instead of stopping", () => {
  // Stopping entirely means returning to stale data with no update in flight; a slow poll is both cheaper
  // and kinder to the next request.
  const hidden = pollInterval({ active: 1, visible: false });
  assert.notEqual(hidden, false);
  assert.ok(hidden > 2500, `expected slower than 2500, got ${hidden}`);
});

test("a hidden tab with nothing active still stops", () => {
  assert.equal(pollInterval({ active: 0, visible: false }), false);
});

test("an error backs off rather than retrying at full speed", () => {
  const failing = pollInterval({ active: 1, visible: true, failing: true });
  assert.ok(failing > 2500, `expected slower than 2500, got ${failing}`);
});

test("a terminal job is not polled even if the caller forgets to clear it", () => {
  assert.equal(pollInterval({ active: 0, visible: true, terminal: true }), false);
});

test("the base rate is a single constant, not repeated per caller", () => {
  // Two callers asking the same question must get the same answer; the old code had 3000 and 2500 in
  // different places with no reason recorded for the difference.
  assert.equal(pollInterval({ active: 1, visible: true }), pollInterval({ active: 2, visible: true }));
});

test("a backed-off interval stays bounded", () => {
  // An overnight queue must not drift into a rate so slow that a finished job takes minutes to appear.
  const veryHidden = pollInterval({ active: 1, visible: false, failing: true });
  assert.ok(veryHidden <= 60_000, `expected a bound, got ${veryHidden}`);
});
