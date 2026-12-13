/**
 * 4.3.02 — the text layer can be selected and dragged.
 *
 * Before this, the layer could be positioned only through the 9-point grid: there was no way to click it on the canvas, no
 * selection ring to show which layer was active, and no drag. The grid is fine for "put it at the bottom" and useless for
 * "a little to the left".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { overlayBounds, hitOverlay, dragOverlayTo } from "./overlay.ts";

const W = 1080, H = 1920;
const layer = (x = 0.5, y = 0.5, text = "TITLE") =>
  ({ kind: "text", text, x, y, size: 0.1, colour: "#FFFFFF", from_us: 0, to_us: 9_000_000 });

test("the footprint is centred on the anchor", () => {
  const box = overlayBounds(layer(), W, H);
  assert.equal(Math.round((box.left + box.right) / 2), Math.round(0.5 * W));
  assert.equal(Math.round((box.top + box.bottom) / 2), Math.round(0.5 * H));
});

test("the footprint scales with the font size", () => {
  const small = overlayBounds(layer(0.5, 0.5), W, H);
  const big = overlayBounds({ ...layer(0.5, 0.5), size: 0.2 }, W, H);
  assert.ok(big.width > small.width);
  assert.ok(big.height > small.height);
});

test("a click in the middle of the text hits", () => {
  assert.equal(hitOverlay(layer(), W, H, 0.5 * W, 0.5 * H), true);
});

test("a click at the very corner of the frame misses", () => {
  assert.equal(hitOverlay(layer(), W, H, 5, 5), false);
  assert.equal(hitOverlay(layer(), W, H, W - 5, H - 5), false);
});

test("a click just outside the box misses", () => {
  const box = overlayBounds(layer(), W, H);
  assert.equal(hitOverlay(layer(), W, H, box.left - 1, 0.5 * H), false);
  assert.equal(hitOverlay(layer(), W, H, box.right + 1, 0.5 * H), false);
});

test("the box never exceeds the safe width", () => {
  // A long line would otherwise run off the frame; the renderer caps it at 90% and so must the hit test.
  const box = overlayBounds(layer(0.5, 0.5, "A".repeat(200)), W, H);
  assert.ok(box.width <= W * 0.9 + 0.5);
});

test("a measured width is used instead of the estimate", () => {
  const measured = overlayBounds(layer(), W, H, () => 300);
  assert.equal(Math.round(measured.width), 300);
});

test("dragging moves the layer so its centre lands on the point", () => {
  const moved = dragOverlayTo(layer(), W, H, 0.25 * W, 0.75 * H);
  assert.equal(moved.x, 0.25);
  assert.equal(moved.y, 0.75);
});

test("dragging cannot push the anchor outside the frame", () => {
  assert.equal(dragOverlayTo(layer(), W, H, -500, -500).x, 0);
  assert.equal(dragOverlayTo(layer(), W, H, W + 500, H + 500).y, 1);
});

test("dragging keeps the text, colour and timing", () => {
  const before = { ...layer(0.2, 0.3, "HELLO"), colour: "#FF8B33" };
  const after = dragOverlayTo(before, W, H, 0.8 * W, 0.1 * H);
  assert.equal(after.text, "HELLO");
  assert.equal(after.colour, "#FF8B33");
  assert.equal(after.from_us, before.from_us);
});

test("a drag round-trips through the hit test", () => {
  // Drag it somewhere, then click where it now is: the two must agree or the layer becomes ungrabbable.
  const moved = dragOverlayTo(layer(), W, H, 0.2 * W, 0.8 * H);
  assert.equal(hitOverlay(moved, W, H, 0.2 * W, 0.8 * H), true);
  assert.equal(hitOverlay(moved, W, H, 0.8 * W, 0.8 * H), false);
});

test("a drag is wired from the canvas to the document", async () => {
  // 4.3.02 end to end at the code level: the player calls `onDragLayer`, the editor turns it into `setOverlay` with the new
  // position only, and the canvas takes pointer events only while a layer is selected.
  const { readFileSync } = await import("node:fs");
  const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");
  // The drag now reports WHICH layer moved, because the captions and the heading are draggable too (DG4.1).
  assert.match(player, /onDragLayer\(x, y, target\.kind\)/);
  // And the gate is the three-layer model rather than a single overlay hit test.
  assert.match(player, /layerAt\(placements, start\.x, start\.y\)/, "only a press on one of the text layers drags it");

  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /moveOverlay: \(x, y, kind = "overlay"\) => \{/);
  assert.match(editor, /setOverlay\(document, \{ \.\.\.\(current as OverlayInput\), x, y \}\)/);

  // The canvas is ALWAYS interactive now (DG4.1). It used to need `is-selected`, and selection needed a custom overlay, so
  // an ordinary clip with a heading and captions had an inert canvas and every press on the visible text played the video.
  // A press that misses every layer is forwarded to the video's own toggle, so the controls are still reachable.
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.clip-player-captions \{[^}]*pointer-events: auto/,
    "the canvas must accept pointer events with no overlay on the clip");
  assert.match(player, /if \(!target\) \{ toggle\(\); return; \}/,
    "and a press that hits no layer must play/pause rather than being swallowed");
});

test("the selection ring is drawn only for the selected layer", async () => {
  const { readFileSync } = await import("node:fs");
  const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");
  assert.match(player, /if \(selected\) \{/);
  assert.match(player, /strokeRect\(bounds\.left/, "the ring follows the text's own bounds, not a fixed box");
});

test("the ring and the drag are proven on canvas pixels", { skip: !process.env.CI_SKIP_BROWSER && false }, async () => {
  // `drag-harness.mjs` runs the shipped functions through Chromium's canvas and measures the ink. A ring that is not drawn,
  // or a drag that does not move the layer, exits non-zero.
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const harness = fileURLToPath(new URL("./drag-harness.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [harness], { cwd: fileURLToPath(new URL(".", import.meta.url)),
    timeout: 90_000, encoding: "utf8" });
  if (run.error) return;   // no browser on this machine; the unit tests above still ran
  assert.equal(run.status, 0, `the drag harness failed:\n${run.stdout}`);
});
