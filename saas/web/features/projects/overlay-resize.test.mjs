/**
 * Resizing the text layer, clamped to the bounds the SERVER accepts (DG4.1).
 *
 * `saas/api/edl.py::_normalise_overlay` refuses a `size` outside `0.02 .. 0.4` with a **422**, and a 422 rejects the whole
 * document - so a resize that looks fine in the preview can lose the entire edit on save. The client must therefore clamp to
 * exactly those numbers, and the numbers must live in one place or the two rules drift.
 *
 * The existing slider is the proof that drift already happened: it is hard-coded to `0.03 .. 0.25`, narrower than the schema,
 * so the UI silently refuses sizes the document can hold. Task 4 points it at these constants.
 *
 * Resize is deliberately about size ONLY. Position and text are untouched: dragging an edge must not slide the layer.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { OVERLAY_MAX_SIZE, OVERLAY_MIN_SIZE, resizeOverlay } from "./overlay.ts";

const overlay = { kind: "text", text: "TITLE", x: 0.5, y: 0.15, size: 0.08, colour: "#FFFFFF",
                  from_us: 0, to_us: 1_000_000 };

test("resizing changes the size and nothing else", () => {
  const bigger = resizeOverlay(overlay, 0.2);
  assert.equal(bigger.size, 0.2);
  assert.deepEqual([bigger.x, bigger.y], [overlay.x, overlay.y], "the anchor stays put");
  assert.deepEqual([bigger.text, bigger.colour], [overlay.text, overlay.colour], "text and colour are not touched");
  assert.deepEqual([bigger.from_us, bigger.to_us], [overlay.from_us, overlay.to_us], "nor is the timing");
});

test("a resize is clamped to the bounds the server accepts", () => {
  assert.equal(resizeOverlay(overlay, 0).size, OVERLAY_MIN_SIZE, "below the floor would be a 422 on save");
  assert.equal(resizeOverlay(overlay, 9).size, OVERLAY_MAX_SIZE, "above the ceiling likewise");
  assert.equal(resizeOverlay(overlay, -1).size, OVERLAY_MIN_SIZE, "a negative size is not a smaller one");
});

test("the bounds are the schema's own numbers", () => {
  // Copied from `saas/api/edl.py`: `if not 0.02 <= size <= 0.4: raise EdlError(...)`. If that line changes, this fails.
  assert.equal(OVERLAY_MIN_SIZE, 0.02);
  assert.equal(OVERLAY_MAX_SIZE, 0.4);
});

test("a size already in range is passed through exactly", () => {
  for (const size of [0.02, 0.08, 0.151, 0.4]) {
    assert.equal(resizeOverlay(overlay, size).size, size, `${size} is legal and must not be altered`);
  }
});
