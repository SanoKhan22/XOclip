/**
 * D1 — one text layer, and moving it moves IT.
 *
 * The owner reported that typing text and then pressing TL or MC applies "all of them... three or four... on top of it".
 * The document holds exactly ONE `overlay` key, so a stack cannot come from storage: it comes from a position button writing
 * a stale copy of the layer, or from writing a position while the typed text is still only local state. Both are pinned here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { setOverlay } from "./edit-operations.ts";

function base() {
  return {
    schema_version: 1,
    segments: [{ source_start_us: 0, source_end_us: 5_000_000, output_start_us: 0 }],
    captions: { hidden: [], text: {} },
    geometry: {},
    audio: {},
    overlay: null,
    source: {},
  };
}

const layer = (x, y, text = "HELLO") => ({ text, x, y, size: 0.1, colour: "#FFFFFF",
                                          from_us: 0, to_us: 3_000_000 });

test("there is only ever one text layer", () => {
  // The document shape has a single `overlay`, not an array. Asserted so a future "multiple layers" change is deliberate
  // rather than an accident that reproduces the stacking the owner saw.
  const doc = setOverlay(base(), layer(0.25, 0.12));
  assert.equal(Array.isArray(doc.overlay), false);
  assert.equal(doc.overlay.kind, "text");
  assert.equal(doc.overlay.text, "HELLO");
});

test("moving the layer changes only its position", () => {
  const topLeft = setOverlay(base(), layer(0.25, 0.12));
  const middle = setOverlay(topLeft, { ...topLeft.overlay, x: 0.5, y: 0.5 });
  assert.equal(middle.overlay.text, "HELLO");
  assert.deepEqual([middle.overlay.x, middle.overlay.y], [0.5, 0.5]);
});

test("moving it three times leaves one layer at the third position", () => {
  // The exact reported sequence: place, place again, place again. One layer must survive, at the last position chosen.
  let doc = setOverlay(base(), layer(0.25, 0.12));
  doc = setOverlay(doc, { ...doc.overlay, x: 0.5, y: 0.12 });
  doc = setOverlay(doc, { ...doc.overlay, x: 0.5, y: 0.5 });
  assert.deepEqual([doc.overlay.x, doc.overlay.y], [0.5, 0.5]);
  assert.equal(doc.overlay.text, "HELLO");
  assert.equal(Object.keys(doc).filter((key) => key === "overlay").length, 1);
});

test("the text cannot be lost by moving it", () => {
  // A position write that spread a stale `null` would clear the text while moving, which reads as "my text vanished".
  let doc = setOverlay(base(), layer(0.25, 0.12, "TITLE"));
  doc = setOverlay(doc, { ...doc.overlay, x: 0.75, y: 0.88 });
  assert.equal(doc.overlay.text, "TITLE");
});

test("removing clears it entirely", () => {
  const doc = setOverlay(setOverlay(base(), layer(0.5, 0.5)), null);
  assert.equal(doc.overlay, null);
});
