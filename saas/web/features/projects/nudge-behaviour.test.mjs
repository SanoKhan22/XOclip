/**
 * DG4.1 — what the arrow keys actually do to the layer, not merely that the handler exists.
 *
 * The source-grep test above proves the wiring is present. This proves the arithmetic: a plain step is small, Shift is
 * larger, and neither can push the layer off the frame. A nudge that walks off-screen is the specific way this feature
 * fails, because the layer then renders nowhere and looks as though the text was deleted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { nudgeOverlay } from "./overlay.ts";

test("an arrow key moves the layer one step", () => {
  assert.deepEqual(nudgeOverlay(0.5, 0.5, 1, 0, 0.01), { x: 0.51, y: 0.5 });
});

test("the four directions move in the expected signs", () => {
  assert.equal(nudgeOverlay(0.5, 0.5, -1, 0, 0.01).x, 0.49);
  assert.equal(nudgeOverlay(0.5, 0.5, 0, 1, 0.01).y, 0.51);
  assert.equal(nudgeOverlay(0.5, 0.5, 0, -1, 0.01).y, 0.49);
});

test("Shift takes a bigger step", () => {
  const plain = nudgeOverlay(0.5, 0.5, 1, 0, 0.01).x;
  const shifted = nudgeOverlay(0.5, 0.5, 1, 0, 0.05).x;
  assert.ok(shifted > plain, "the shifted step must be larger, or Shift does nothing");
});

test("the layer cannot be nudged off the frame", () => {
  // Left edge: ten steps past zero must stop at zero rather than going negative.
  assert.equal(nudgeOverlay(0.02, 0.5, -1, 0, 0.05).x, 0);
  assert.equal(nudgeOverlay(0.98, 0.5, 1, 0, 0.05).x, 1);
  assert.equal(nudgeOverlay(0.5, 0.02, 0, -1, 0.05).y, 0);
  assert.equal(nudgeOverlay(0.5, 0.98, 0, 1, 0.05).y, 1);
});
