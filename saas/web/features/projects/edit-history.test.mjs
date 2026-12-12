/**
 * One gesture is one undo step (DG4.2).
 *
 * The defect this pins: `apply()` pushes an undo entry on every call, and the canvas calls it on every pointer move. A single
 * drag across the frame therefore produced one undo entry PER PIXEL. Undo looked like it worked - the layer stepped back a
 * pixel at a time - which is why it survived review. The owner asked to "select and drag caption/text layers and then undo",
 * and that gesture could not be undone in one press.
 *
 * The fix is a boundary the CALLER declares, not a timer or a distance heuristic: the pointer already knows when a gesture
 * starts and ends, so `beginGesture`/`endGesture` let it say so and `EditStore` records exactly one entry for the span.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EditStore } from "./edit-document.ts";

const overlay = { kind: "text", text: "TITLE", x: 0.5, y: 0.15, size: 0.08, colour: "#FFFFFF",
                  from_us: 0, to_us: 1_000_000 };

function doc(over = {}) {
  return {
    schema_version: 1,
    segments: [{ source_start_us: 0, source_end_us: 5_000_000, output_start_us: 0 }],
    captions: { hidden: [], text: {} },
    geometry: {},
    audio: {},
    overlay: { ...overlay },
    source: {},
    ...over,
  };
}

test("a gesture is one undo step however many changes it contains", () => {
  const store = new EditStore(doc(), 1);
  store.beginGesture();
  for (let px = 0; px < 50; px += 1) store.apply({ overlay: { ...overlay, x: 0.5 + px / 1000 } });
  store.endGesture();

  assert.equal(store.undoDepth, 1, "fifty moves inside one gesture are one undo entry");
  store.undo();
  assert.equal(store.document.overlay.x, 0.5, "undo returns to the position before the gesture, not the previous pixel");
});

test("a gesture with no change in it records nothing", () => {
  const store = new EditStore(doc(), 1);
  store.beginGesture();
  store.endGesture();
  assert.equal(store.undoDepth, 0, "pressing and releasing without moving must not add an undo step");
});

test("apply outside a gesture still records one step per change", () => {
  const store = new EditStore(doc(), 1);
  store.apply({ overlay: { ...overlay, x: 0.2 } });
  store.apply({ overlay: { ...overlay, x: 0.3 } });
  assert.equal(store.undoDepth, 2, "the non-gesture path is unchanged, so a slider keeps one step per press");
});

test("two gestures in a row are two undo steps", () => {
  const store = new EditStore(doc(), 1);
  store.beginGesture();
  store.apply({ overlay: { ...overlay, x: 0.6 } });
  store.endGesture();
  store.beginGesture();
  store.apply({ overlay: { ...overlay, x: 0.7 } });
  store.endGesture();

  assert.equal(store.undoDepth, 2);
  store.undo();
  assert.equal(store.document.overlay.x, 0.6, "the first undo steps back one gesture, not to the very beginning");
});

test("a gesture left open by an unmount cannot swallow the next edit", () => {
  // The unmount case: a dialog closed while the pointer is down, so `pointerup` never arrives and `endGesture` is never
  // called. An open gesture must not stay open forever, or every LATER edit folds into its single undo entry - a worse
  // defect than the one coalescing fixes. `undo`, `redo` and `markSaved` close it, because those are the moments where an
  // open gesture makes the result wrong rather than merely incomplete.
  const store = new EditStore(doc(), 1);
  store.beginGesture();
  store.apply({ overlay: { ...overlay, x: 0.6 } });
  // No endGesture - the editor was closed mid-drag.

  // Pressing undo is the first thing a creator would try; it must close the gesture and step back the whole drag.
  store.undo();
  assert.equal(store.document.overlay.x, 0.5, "the abandoned drag is still undoable in one press");

  // And the edit after it starts a fresh, separate step.
  store.apply({ overlay: { ...overlay, x: 0.9 } });
  assert.equal(store.undoDepth, 1, "the later edit is its own step, not part of the abandoned gesture");
  store.undo();
  assert.equal(store.document.overlay.x, 0.5, "undoing the later edit returns to the state before it");
});
