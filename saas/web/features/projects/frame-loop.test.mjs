/**
 * G3.2.4: deciding when to repaint a caption.
 *
 * Repainting every frame is the obvious implementation and the wrong one: the caption changes a few times a second, so
 * ~57 of every 60 paints are identical work. On a laptop that is the fan; on a phone it is battery.
 *
 * The rule is: repaint when what would be DRAWN changes, not when the clock ticks. That means the word set, the line text,
 * the style, or the geometry - not the current time.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { paintKey, needsPaint, FrameScheduler } from "./frame-loop.ts";

function doc(over = {}) {
  return { schema_version: 1,
    segments: [{ source_start_us: 0, source_end_us: 15_000_000, output_start_us: 0 }],
    captions: { hidden: [], text: {} }, geometry: {}, audio: {}, overlay: null, source: {}, ...over };
}

const words = [
  { id: "w1", w: "An", s: 0.0, e: 0.5 },
  { id: "w2", w: "octopus", s: 0.5, e: 1.2 },
  { id: "w3", w: "has", s: 1.2, e: 1.5 },
];

test("two moments inside the same word set have the same key", () => {
  // This is the whole optimisation: the paint is identical, so it must not happen twice.
  assert.equal(paintKey(doc(), words, 0.6), paintKey(doc(), words, 1.1));
});

test("a new word starting changes the key", () => {
  assert.notEqual(paintKey(doc(), words, 1.1), paintKey(doc(), words, 1.25));
});

test("hiding a word changes the key", () => {
  // Otherwise the caption would keep drawing a word the creator just hid.
  assert.notEqual(paintKey(doc(), words, 0.6), paintKey(doc({ captions: { hidden: ["w1"], text: {} } }), words, 0.6));
});

test("a correction changes the key", () => {
  assert.notEqual(paintKey(doc(), words, 0.6), paintKey(doc({ captions: { hidden: [], text: { w2: "octopuses" } } }), words, 0.6));
});

test("a caption style change changes the key", () => {
  assert.notEqual(paintKey(doc(), words, 0.6),
                  paintKey(doc({ geometry: { caption_style: "hype" } }), words, 0.6));
});

test("the first paint always happens", () => {
  assert.equal(needsPaint(null, "k1"), true);
});

test("an unchanged key does not paint", () => {
  assert.equal(needsPaint("k1", "k1"), false);
});

test("a changed key paints", () => {
  assert.equal(needsPaint("k1", "k2"), true);
});

test("the scheduler paints once for a burst of identical frames", () => {
  let paints = 0;
  const s = new FrameScheduler();
  for (let i = 0; i < 20; i += 1) {
    if (s.due("same")) paints += 1;
  }
  assert.equal(paints, 1);
});

test("the scheduler paints again when the key changes", () => {
  let paints = 0;
  const s = new FrameScheduler();
  if (s.due("a")) paints += 1;
  if (s.due("a")) paints += 1;
  if (s.due("b")) paints += 1;
  assert.equal(paints, 2);
});

test("a forced repaint overrides the key check", () => {
  // Resizing the canvas or changing the style must redraw even if the caption text is identical.
  const s = new FrameScheduler();
  s.due("a");
  assert.equal(s.due("a", true), true);
});

test("moving the caption changes the key, so a drag repaints", () => {
  // THE FREEZE. `paintKey` listed the style and the crop but not the caption's or the heading's stored PLACEMENT, so dragging
  // either one produced the same key and `FrameScheduler.due` skipped the repaint. The caption stayed drawn where it was
  // while the video kept playing - the owner's "captions freeze on a single word" report. The paint genuinely changes, so the
  // key must change with it.
  const moved = doc({ geometry: { caption: { x: 0.35, y: 0.55 } } });
  assert.notEqual(paintKey(doc(), words, 0.6), paintKey(moved, words, 0.6),
                  "a moved caption is a different picture and must be repainted");
});

test("resizing the caption changes the key", () => {
  const bigger = doc({ geometry: { caption: { x: 0.5, y: 0.7, size: 0.2 } } });
  const plain = doc({ geometry: { caption: { x: 0.5, y: 0.7 } } });
  assert.notEqual(paintKey(plain, words, 0.6), paintKey(bigger, words, 0.6));
});

test("moving or scaling the heading changes the key", () => {
  const moved = doc({ geometry: { hook: { x: 0.7, y: 0.1 } } });
  const scaled = doc({ geometry: { hook: { x: 0.5, y: 0.1, scale: 1.4 } } });
  assert.notEqual(paintKey(doc(), words, 0.6), paintKey(moved, words, 0.6),
                  "a moved heading is a different picture");
  assert.notEqual(paintKey(moved, words, 0.6), paintKey(scaled, words, 0.6),
                  "a resized heading is a different picture");
});

test("a heading that cannot be drawn is still part of the key", () => {
  // The heading is drawn even in a stretch with no words, so its change must force a repaint there too.
  const withHook = doc({ hook: { kind: "text", text: "A HEADING" } });
  const moved = doc({ hook: { kind: "text", text: "A HEADING" }, geometry: { hook: { x: 0.2, y: 0.1 } } });
  assert.notEqual(paintKey(withHook, words, 0.6), paintKey(moved, words, 0.6));
});
