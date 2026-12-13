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
import { readFileSync } from "node:fs";
import { paintKey, needsPaint, FrameScheduler, shouldRunLoop } from "./frame-loop.ts";
import { layoutLine } from "./caption-layout.ts";
import { CAPTION_STYLES } from "./caption-style.ts";

const STYLE = CAPTION_STYLES.bounce;
/** A fixed-width measure, so the assertion is about the anchor and not about font metrics. */
const MEASURE = (text, font, size) => text.length * size * 0.55;
const word = (text) => ({ id: text, w: text, s: 0, e: 1 });
const group = (words) => words;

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

test("the preview draws the caption at its stored x, not always centred", () => {
  // THE DRAG BUG, and the reason a press on the caption missed it. `layoutLine` laid every line out with
  // `x = (FRAME_W - total) / 2` - the frame centre - regardless of the stored `geometry.caption.x`. So a caption the creator
  // had moved to 0.35 was still DRAWN at 0.5, while the hit test looked for it at 0.35. Pressing the words hit nothing, the
  // press fell through to play/pause, and the layer could not be grabbed at all.
  const centred = layoutLine(group([word("An"), word("octopus")]), { style: STYLE, measure: MEASURE, capY: 1056, strong: new Set(), at: 0.6 });
  const moved = layoutLine(group([word("An"), word("octopus")]), { style: STYLE, measure: MEASURE, capY: 1056, strong: new Set(), at: 0.6, capX: 0.35 * 1080 });
  // Compare the SAME word in both layouts. Averaging the first and last word centres would be skewed by unequal word widths
  // ("An" is two characters, "octopus" seven), which is a property of the font rather than of the placement.
  const firstOf = (line) => line.words[0].x;
  const shift = firstOf(moved) - firstOf(centred);
  assert.ok(Math.abs(shift - (0.35 * 1080 - 540)) < 40,
            `the line must move by the stored offset (-162 px), measured ${shift.toFixed(1)}`);
  // And the default is genuinely centred: the line's own midpoint sits on 540.
  const lineMid = (line) => {
    const widths = line.words.map((w) => MEASURE(w.text, STYLE.font, w.em));
    return (line.words[0].x - widths[0] / 2 + line.words.at(-1).x + widths.at(-1) / 2) / 2;
  };
  assert.ok(Math.abs(lineMid(centred) - 540) < 40, `default line midpoint ${lineMid(centred).toFixed(1)}, expected 540`);
});

/**
 * THE PAINT LOOP MUST SURVIVE A PAUSE/RESUME CYCLE.
 *
 * The reported symptom: touch (or nudge) a caption while it is playing, and from then on the caption is stuck on one word
 * while the person keeps talking. The video is not frozen; only the caption is.
 *
 * The cause is in `clip-player.tsx`. The frame loop is one effect that ends with:
 *
 *     if (!videoEl.paused) schedule();
 *
 * so it starts only if the video happens to be playing when the effect runs. Its dependency list does NOT include `playing`,
 * so resuming later never re-runs it. A press on the canvas that lands on no layer calls `toggle()` - a pause - and the click
 * that resumes playback sets React state but nothing restarts the callback. The video element plays on; the caption stops.
 *
 * These tests pin the decision as a pure rule so the wiring can be asserted without a browser, and the second test pins the
 * wiring itself: the loop effect must depend on the playing state it is gated by.
 */

test("the loop runs whenever the video is playing", () => {
  assert.equal(shouldRunLoop({ playing: true, ready: true }), true);
});

test("the loop does not run while paused", () => {
  // Correct on its own: a paused video presents no frames, so a frame callback would never fire.
  assert.equal(shouldRunLoop({ playing: false, ready: true }), false);
});

test("the loop does not run before the media is ready", () => {
  assert.equal(shouldRunLoop({ playing: true, ready: false }), false);
});

test("resuming after a pause starts the loop again, and the effect is keyed on it", () => {
  // The regression that matters: pausing must not permanently kill the loop. Because the frame callback only fires while
  // frames are being PRESENTED, the loop has to be (re)started by an effect that runs again when playback resumes - which
  // means `playing` has to be in that effect's dependency list. Pinned as source text because that is the actual defect.
  const source = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");
  const loop = source.slice(source.indexOf("Paint on every presented frame"));
  const effect = loop.slice(0, loop.indexOf("}, ["));
  const deps = loop.slice(loop.indexOf("}, ["), loop.indexOf(");", loop.indexOf("}, [")) + 2);
  assert.match(effect, /if \(!videoEl\.paused\) schedule\(\)/,
    "the guard is expected to remain; it is the dependency list that was wrong");
  assert.match(deps, /playing/,
    "the paint-loop effect must depend on `playing`, or resuming playback never restarts it and the caption freezes");
});
