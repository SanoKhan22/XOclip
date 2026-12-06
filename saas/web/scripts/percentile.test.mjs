import { strict as assert } from "node:assert";
import { test } from "node:test";

import { p95, percentile } from "./percentile.mjs";

/** The gate reports a "p95 API" figure (Goals.md A1), so the arithmetic behind it is checked. */

test("an empty list has no percentile", () => {
  // Not 0: "no requests" and "instant answers" are different facts.
  assert.equal(p95([]), null);
});

test("p95 of a hundred points is the ninety-fifth by rank", () => {
  const values = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(p95(values), 95);
});

test("a single sample is its own p95", () => {
  assert.equal(p95([42]), 42);
});

test("the answer is a value that actually occurred", () => {
  // Nearest-rank: an interpolated figure is a number no request took.
  const values = [10, 20, 30, 40];
  assert.ok(values.includes(p95(values)), String(p95(values)));
});

test("order does not matter", () => {
  const shuffled = [400, 100, 300, 200];
  assert.equal(p95(shuffled), p95([100, 200, 300, 400]));
});

test("a non-numeric entry is ignored rather than breaking the run", () => {
  // `duration` comes from a browser API; one undefined must not turn the figure into NaN.
  assert.equal(p95([10, undefined, 20, null, 30]), 30);
});

test("an all-invalid list has no percentile", () => {
  assert.equal(p95([undefined, null]), null);
});

test("the median is the middle value", () => {
  assert.equal(percentile([1, 2, 3, 4, 5], 0.5), 3);
});

test("a fraction of 1 is the maximum", () => {
  assert.equal(percentile([5, 1, 9], 1), 9);
});
