import { strict as assert } from "node:assert";
import { test } from "node:test";

import { verdict } from "./load-verdict.mjs";

/**
 * A load run must produce a verdict, not just numbers.
 *
 * Goals.md G0.4. The generator already emits target, profile, auth mode, offered rate, completions and
 * whether the run finished — but nothing consumes them, so a run with a dead token or a preflight-heavy
 * sample can be read as a passing result. These cases pin the rule that decides pass from fail.
 *
 * The dangerous case is the middle one: an authenticated run that returns 401 is not a passing run with
 * a few errors, it is a run that never measured the authenticated path at all.
 */

const base = (overrides = {}) => ({
  base: "http://127.0.0.1:8769",
  profile: "prefetch-off",
  authenticated: true,
  expectedStatuses: ["2xx", "3xx"],
  offeredRatePerSecond: 300,
  achievedRatePerSecond: 298.5,
  complete: true,
  incompleteReason: null,
  measuredRequests: 5000,
  successfulRequests: 5000,
  failedRequests: 0,
  errorRate: 0,
  overrides: null,
  ...overrides,
});


test("a clean authenticated run passes", () => {
  const result = verdict(base());
  assert.equal(result.pass, true);
  assert.deepEqual(result.reasons, []);
});


test("an authenticated run with no 2xx never measured the authenticated path", () => {
  // The token was rejected: every request answered 401. The generator counts these as failures, but a
  // reader can still mistake a high achieved rate for a healthy run. It must not pass.
  const result = verdict(base({
    expectedStatuses: ["401"], successfulRequests: 5000, failedRequests: 0, errorRate: 0,
  }));
  assert.equal(result.pass, false);
  assert.ok(result.reasons.some((r) => r.includes("authenticated")), result.reasons.join("; "));
});


test("a run that did not finish cannot pass, whatever its numbers", () => {
  const result = verdict(base({ complete: false, incompleteReason: "1,058 queued at drain" }));
  assert.equal(result.pass, false);
  assert.ok(result.reasons.some((r) => r.includes("did not complete")), result.reasons.join("; "));
});


test("an unknown reason for not finishing is still a failure", () => {
  const result = verdict(base({ complete: false, incompleteReason: null }));
  assert.equal(result.pass, false);
});


test("falling short of the offered rate is a failure", () => {
  // Accepting 200 of 300 offered while reporting 0 errors is the exact reading that produced the earlier
  // "300 req/s" observation.
  const result = verdict(base({ offeredRatePerSecond: 300, achievedRatePerSecond: 199 }));
  assert.equal(result.pass, false);
  assert.ok(result.reasons.some((r) => r.includes("achieved")), result.reasons.join("; "));
});


test("a run within scheduling jitter of the offered rate passes", () => {
  // 98.85 of 100 was measured on a healthy run; timer drift alone must not fail a run.
  const result = verdict(base({ offeredRatePerSecond: 100, achievedRatePerSecond: 98.85 }));
  assert.equal(result.pass, true, result.reasons.join("; "));
});

test("a run just inside the tolerance passes and just outside fails", () => {
  const inside = verdict(base({ offeredRatePerSecond: 300, achievedRatePerSecond: 286 }));
  assert.equal(inside.pass, true, inside.reasons.join("; "));
  const outside = verdict(base({ offeredRatePerSecond: 300, achievedRatePerSecond: 280 }));
  assert.equal(outside.pass, false);
});


test("any failed request fails the run", () => {
  const result = verdict(base({ failedRequests: 3, successfulRequests: 4997, errorRate: 0.0006 }));
  assert.equal(result.pass, false);
  assert.ok(result.reasons.some((r) => r.includes("failed")), result.reasons.join("; "));
});


test("an anonymous run is reported as anonymous and cannot claim an authenticated profile", () => {
  const result = verdict(base({ authenticated: false, expectedStatuses: ["401"] }));
  assert.equal(result.pass, false);
  assert.ok(result.reasons.some((r) => r.includes("anonymous")), result.reasons.join("; "));
});


test("a report naming neither a target nor a profile is not evidence", () => {
  for (const missing of [{ base: "" }, { profile: "" }]) {
    const result = verdict(base(missing));
    assert.equal(result.pass, false, JSON.stringify(missing));
    assert.ok(result.reasons.some((r) => r.includes("identif")), result.reasons.join("; "));
  }
});


test("the verdict names what was measured, so a report is self-describing", () => {
  const result = verdict(base());
  assert.equal(result.measured.target, "http://127.0.0.1:8769");
  assert.equal(result.measured.profile, "prefetch-off");
  assert.equal(result.measured.authMode, "authenticated");
  assert.equal(result.measured.offeredRate, 300);
  assert.equal(result.measured.achievedRate, 298.5);
  assert.equal(result.measured.completed, true);
});


test("a run with a zero offered rate cannot divide by itself into a pass", () => {
  const result = verdict(base({ offeredRatePerSecond: 0, achievedRatePerSecond: 0 }));
  assert.equal(result.pass, false);
});
