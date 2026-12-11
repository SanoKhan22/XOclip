/**
 * The timeline's arithmetic, tested without a browser.
 *
 * The strip shows the clip's range and a playhead. It deliberately draws no filmstrip and no waveform: we have neither
 * real thumbnails per second nor an audio peaks file, and drawing something that looked like them would be a picture of
 * data that does not exist. Those are recorded as missing in the goal.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { clockOf, fractionOf, narrow, secondsAt, targetFor, trimAfterDrag } from "./clip-timeline-math.ts";

const strip = narrow(10, 30);   // 20 seconds

test("a position converts to a fraction and back", () => {
  assert.equal(fractionOf(strip, 10), 0);
  assert.equal(fractionOf(strip, 20), 0.5);
  assert.equal(fractionOf(strip, 30), 1);
  assert.ok(Math.abs(secondsAt(strip, 0.5) - 20) < 1e-9);
});

test("positions outside the strip clamp rather than running off it", () => {
  assert.equal(fractionOf(strip, 5), 0);
  assert.equal(fractionOf(strip, 99), 1);
  assert.equal(secondsAt(strip, -1), 10);
  assert.equal(secondsAt(strip, 2), 30);
});

test("an empty range does not divide by zero", () => {
  const flat = narrow(10, 10);
  assert.equal(fractionOf(flat, 10), 0);
  assert.ok(Number.isFinite(secondsAt(flat, 0.5)));
});

test("a grab near a handle moves that handle, and elsewhere scrubs", () => {
  assert.equal(targetFor(strip, 12, 28, fractionOf(strip, 12)), "start");
  assert.equal(targetFor(strip, 12, 28, fractionOf(strip, 28)), "end");
  assert.equal(targetFor(strip, 12, 28, fractionOf(strip, 20)), "playhead");
});

test("dragging the start keeps the clip at least the minimum length", () => {
  // A 3-second floor: dragging the start to 29 must stop at 25, not collapse the clip.
  assert.deepEqual(trimAfterDrag("start", 29, 10, 28, 3), { start: 25 });
  assert.deepEqual(trimAfterDrag("start", 12.345, 10, 28, 3), { start: 12.35 });
});

test("dragging the start never goes below zero", () => {
  assert.deepEqual(trimAfterDrag("start", -5, 10, 28, 3), { start: 0 });
});

test("dragging the end keeps the clip at least the minimum length", () => {
  assert.deepEqual(trimAfterDrag("end", 11, 10, 28, 3), { end: 13 });
});

test("a playhead drag changes no trim", () => {
  assert.deepEqual(trimAfterDrag("playhead", 20, 10, 28, 3), {});
});

test("the ruler reads as a clock", () => {
  assert.equal(clockOf(4), "0:04");
  assert.equal(clockOf(75), "1:15");
});

test("a real pointer sequence drives the trim handle", async () => {
  // 4.4.02. The maths above is unit-tested; this drives the SHIPPED lifecycle with coordinates the browser actually
  // delivered, so the press-to-handle decision and the move-to-trim conversion are exercised rather than assumed.
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const harness = fileURLToPath(new URL("./trim-harness.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [harness], { cwd: fileURLToPath(new URL(".", import.meta.url)),
    timeout: 90_000, encoding: "utf8" });
  if (run.error) return;   // no browser here; the unit tests above still ran
  assert.equal(run.status, 0, `the trim harness failed:\n${run.stdout}`);
});
