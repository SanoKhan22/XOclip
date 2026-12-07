// The default window rule, kept as arithmetic so it can be checked without a browser.
// A long recording cannot be clipped whole, so it defaults to the first 20 minutes; a short one keeps everything.
import { test } from "node:test";
import assert from "node:assert/strict";

const DEFAULT_WINDOW_SECONDS = 20 * 60;
const clipRangeFor = (duration) => {
  if (!Number.isFinite(duration) || duration <= 0) return { start_seconds: 0, end_seconds: 0 };
  return duration > DEFAULT_WINDOW_SECONDS
    ? { start_seconds: 0, end_seconds: DEFAULT_WINDOW_SECONDS }
    : { start_seconds: 0, end_seconds: Math.floor(duration) };
};

test("a two-hour recording defaults to the first 20 minutes", () => {
  assert.deepEqual(clipRangeFor(7200), { start_seconds: 0, end_seconds: 1200 });
});

test("a 6.5-hour broadcast defaults to the first 20 minutes", () => {
  assert.deepEqual(clipRangeFor(23584), { start_seconds: 0, end_seconds: 1200 });
});

test("exactly 20 minutes keeps the whole recording", () => {
  // The rule is "> 20:00", so the boundary itself is not trimmed.
  assert.deepEqual(clipRangeFor(1200), { start_seconds: 0, end_seconds: 1200 });
});

test("a short clip keeps the whole file", () => {
  assert.deepEqual(clipRangeFor(128), { start_seconds: 0, end_seconds: 128 });
});

test("a one-second recording does not produce an empty range", () => {
  assert.deepEqual(clipRangeFor(1), { start_seconds: 0, end_seconds: 1 });
});

test("an unknown duration yields no range rather than a guess", () => {
  assert.deepEqual(clipRangeFor(0), { start_seconds: 0, end_seconds: 0 });
  assert.deepEqual(clipRangeFor(NaN), { start_seconds: 0, end_seconds: 0 });
});
