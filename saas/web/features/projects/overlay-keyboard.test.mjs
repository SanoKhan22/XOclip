/**
 * DG4.1: the text layer must be movable from the keyboard, not only by dragging.
 *
 * A layer you can only position by dragging is unusable for anyone who cannot hold a mouse steady, and it makes precise
 * placement impossible - a 1px nudge is not something a hand can do reliably. The arrow keys are the standard answer, and
 * they need the same clamping the drag path has, or the layer walks off the frame and appears lost.
 *
 * Shift makes the step larger, which is the conventional accelerator for "move it a visible amount".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const overlay = readFileSync(new URL("./overlay.ts", import.meta.url), "utf8");
const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");

test("there is a pure function that moves the layer by a step", () => {
  assert.match(overlay, /export function nudgeOverlay\(/, "overlay.ts must export nudgeOverlay");
});

test("the arrow keys are handled on the selected layer", () => {
  assert.match(player, /ArrowLeft/, "ArrowLeft must move the layer");
  assert.match(player, /ArrowRight/);
  assert.match(player, /ArrowUp/);
  assert.match(player, /ArrowDown/);
});

test("shift gives a bigger step", () => {
  // Without this the keyboard path is only useful for pixel-perfect nudges, which is the minority case.
  assert.match(player, /shiftKey/, "shift must enlarge the step");
});

test("the canvas can receive focus, or the key handler never fires", () => {
  // This is the wiring failure that would make the whole feature dead on arrival.
  assert.match(player, /tabIndex=\{/, "a canvas without tabIndex cannot hold focus");
});
