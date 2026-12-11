/**
 * The arithmetic behind dragging the text bar. Pure, so it can be pinned exactly.
 *
 * What matters: the bar keeps its LENGTH, it does not jump to the cursor when grabbed mid-way, and it cannot be dragged
 * outside the clip. A title that starts before zero renders partly nowhere, which looks like a renderer bug rather than a
 * mistake in the drag.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spanAfterDrag } from "./clip-timeline-math.ts";

const US = 1_000_000;
const TOTAL = 30 * US;

test("a drag keeps the bar's length", () => {
  // A 2-second title that is moved is still a 2-second title.
  const next = spanAfterDrag(4 * US, 6 * US, 0, 10, TOTAL);
  assert.equal(next.to_us - next.from_us, 2 * US);
});

test("grabbing mid-bar does not make it jump", () => {
  // Grab 1 second into a 2-second bar, drop at 10s: the bar starts at 9s, not at 10s.
  const next = spanAfterDrag(4 * US, 6 * US, 1 * US, 10, TOTAL);
  assert.equal(next.from_us, 9 * US);
});

test("a drag cannot push the bar before the start of the clip", () => {
  const next = spanAfterDrag(4 * US, 6 * US, 0, -5, TOTAL);
  assert.equal(next.from_us, 0);
  assert.equal(next.to_us, 2 * US);
});

test("a drag cannot push the bar past the end of the clip", () => {
  const next = spanAfterDrag(4 * US, 6 * US, 0, 999, TOTAL);
  assert.equal(next.to_us, TOTAL);
  assert.equal(next.from_us, TOTAL - 2 * US);
});

test("a bar longer than the clip is clamped to the clip", () => {
  // Without this the span would be placed at a negative start, or end past the footage.
  const next = spanAfterDrag(0, 60 * US, 0, 0, TOTAL);
  assert.equal(next.from_us, 0);
  assert.equal(next.to_us, TOTAL);
});
