/**
 * Corner handles: where they are, and what a grab means (DG4.1).
 *
 * A handle is four pixels of geometry plus one decision. Both are easy to get subtly wrong in a component and hard to see
 * afterwards, so they live here as pure functions with tests:
 *
 *   - `handleBoxes` puts four squares on the corners of the layer's footprint, in FRAME pixels, so a handle is the same
 *     relative size at every preview scale. Pixels would make it tiny on a phone and enormous at 4K.
 *   - `handleAt` decides whether a press landed on one. It is asked BEFORE the move hit test, because a press on a corner is
 *     a resize; the corner is also inside the text box, so the order decides which gesture the creator gets.
 *   - `sizeFromHandleDrag` turns a pointer position into a new `size`. The layer is stored as a CENTRE, so the distance that
 *     matters is from the anchor to the pointer, doubled - the box is symmetrical about the anchor.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleAt, handleBoxes, sizeFromHandleDrag } from "./overlay-handles.ts";

const overlay = { kind: "text", text: "TITLE", x: 0.5, y: 0.15, size: 0.08, colour: "#FFFFFF",
                  from_us: 0, to_us: 1_000_000 };

test("four handles sit on the corners of the footprint", () => {
  const boxes = handleBoxes(overlay, 1080, 1920);
  assert.equal(boxes.length, 4, "one per corner");
  const corners = boxes.map((b) => [b.cx, b.cy]);
  const xs = [...new Set(corners.map(([x]) => Math.round(x)))].sort((a, b) => a - b);
  const ys = [...new Set(corners.map(([, y]) => Math.round(y)))].sort((a, b) => a - b);
  assert.equal(xs.length, 2, "two distinct x positions");
  assert.equal(ys.length, 2, "two distinct y positions");
  // The footprint is centred on the anchor, so the two x values straddle it.
  assert.ok(xs[0] < 540 && xs[1] > 540, `handles must straddle the anchor x, got ${xs}`);
});

test("a handle is the same size at every preview scale", () => {
  // The handle is sized in FRAME pixels, so at 2160x3840 its fraction of the frame is the same as at 1080x1920.
  const small = handleBoxes(overlay, 1080, 1920)[0];
  assert.ok(small.size > 0);
  // The caller converts frame pixels to CSS pixels; the stored size is what must not change with device size.
  assert.equal(small.size, handleBoxes(overlay, 2160, 3840)[0].size, "the handle size is a frame constant");
});

test("a press on a corner is a handle press", () => {
  const boxes = handleBoxes(overlay, 1080, 1920);
  for (const box of boxes) {
    assert.notEqual(handleAt(overlay, 1080, 1920, box.cx, box.cy), null, `the centre of a handle must hit it`);
  }
});

test("a press on the middle of the text is not a handle press", () => {
  // The centre is inside the text box, which is exactly why `handleAt` is asked first. If it answered here, the layer could
  // never be moved - every press would be a resize.
  assert.equal(handleAt(overlay, 1080, 1920, 540, 1920 * 0.15), null);
});

test("a press just outside the corner square is not a handle press", () => {
  const box = handleBoxes(overlay, 1080, 1920)[0];
  assert.equal(handleAt(overlay, 1080, 1920, box.cx + box.size, box.cy + box.size), null, "outside the square");
});

test("dragging a corner away from the anchor grows the text", () => {
  // Doubled distance from the anchor, because the box is symmetrical: the pointer is on one corner, the anchor is the middle.
  const bigger = sizeFromHandleDrag(1080, 1920, 540, 0.15 * 1920, 540 + 200, 0.15 * 1920 + 200, 0.08);
  assert.ok(bigger > 0.08, `dragging outwards must grow it, got ${bigger}`);
});

test("dragging a corner towards the anchor shrinks the text", () => {
  const smaller = sizeFromHandleDrag(1080, 1920, 540, 0.15 * 1920, 540 + 20, 0.15 * 1920 + 20, 0.2);
  assert.ok(smaller < 0.2, `dragging inwards must shrink it, got ${smaller}`);
});

test("the drag result is already inside the schema's range", () => {
  // Clamped here rather than only at save time, so the preview never shows a size the server would refuse.
  const tiny = sizeFromHandleDrag(1080, 1920, 540, 0.15 * 1920, 540, 0.15 * 1920, 0.08);
  assert.ok(tiny >= 0.02, `got ${tiny}`);
  const huge = sizeFromHandleDrag(1080, 1920, 540, 0.15 * 1920, 540 + 5000, 0.15 * 1920 + 5000, 0.08);
  assert.ok(huge <= 0.4, `got ${huge}`);
});

test("the player draws the handles and tests them before the move", () => {
  // A handle that is drawn but never hit-tested is the exact defect class this goal exists to remove: a control that looks
  // present and does nothing. The ORDER matters too - a corner is inside the text box, so a move test asked first would make
  // every corner press a move.
  const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.match(player, /handleBoxes\(/, "the handles must be drawn");
  const at = player.indexOf("onPointerDown");
  const region = player.slice(at, at + 5200);
  // The target is resolved through the three-layer model first, then a corner on the SELECTED overlay resizes. The order
  // that matters is still handle-before-move for that layer.
  const handle = region.indexOf("handleAt(");
  const hit = region.indexOf("layerAt(");
  const opens = region.indexOf("onDragStart?.()", handle);
  assert.ok(handle > -1, "the press must be tested against a handle");
  assert.ok(hit > -1, "and against the three text layers");
  // A handle sits OUTSIDE the text box, so testing the layer first made every corner press answer "no layer here" and fall
  // through to play/pause - visible handles that could not be grabbed.
  assert.ok(handle < hit, "the handle test must come BEFORE the layer test, or a corner press misses the layer and toggles");
  assert.ok(opens > handle, "and the resize branch opens its own gesture");
});

test("the size slider reads the schema's bounds, not a narrower second copy", () => {
  // The slider was 0.03..0.25 while the schema accepts 0.02..0.4. A second, narrower range is how the UI came to refuse
  // sizes the document holds.
  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.match(detail, /min=\{OVERLAY_MIN_SIZE\}/, "the floor comes from the shared constant");
  assert.match(detail, /max=\{OVERLAY_MAX_SIZE\}/, "so does the ceiling");
  assert.doesNotMatch(detail, /min=\{0\.03\}|max=\{0\.25\}/, "the hard-coded narrower range must be gone");
});
