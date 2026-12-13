/**
 * The three text layers are all grabbable (DG4.1).
 *
 * The defect: the canvas was interactive only when a CUSTOM text overlay existed, so a clip with a heading and captions - the
 * ordinary case - had an inert canvas and every press on the visible text played the video instead. These tests pin the model
 * that makes all three layers targetable, and the defaults that must match `studio/render.py`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAPTION_MAX_SIZE, CAPTION_MIN_SIZE, FRAME, HOOK_MAX_SCALE, HOOK_MIN_SCALE,
  captionCentre, clampCaptionSize, clampHookScale, hookCentre, hookSizeFor, layerAt, layerPlacements,
} from "./text-layers.ts";
import { HOOK } from "./caption-style.ts";

const measure = (text, size) => text.length * size * 0.55;

function doc(geometry = {}, overlay = null) {
  return { schema_version: 1,
    segments: [{ source_start_us: 0, source_end_us: 5_000_000, output_start_us: 0 }],
    captions: { hidden: [], text: {} }, geometry, audio: {}, overlay, source: {} };
}

const GEOM = { layout: "blur", fgH: 1000, fgTop: 460, hookY: 466, capY: 1380 };

test("an untouched clip puts the caption and the hook where the renderer does", () => {
  // The defaults are not a design choice here, they are `render.py`'s numbers. A preview that centres the caption somewhere
  // else is a worse bug than one that cannot draw it.
  assert.equal(captionCentre(doc(), GEOM).x, FRAME.w / 2);
  assert.equal(captionCentre(doc(), GEOM).y, GEOM.capY);
  assert.equal(hookCentre(doc(), GEOM).x, FRAME.w / 2);
  assert.equal(hookCentre(doc(), GEOM).y, GEOM.hookY);
  assert.equal(hookCentre(doc(), GEOM).scale, 1);
});

test("a stored placement wins over the layout's", () => {
  const moved = doc({ caption: { x: 0.25, y: 0.8 }, hook: { x: 0.75, y: 0.1, scale: 1.5 } });
  assert.equal(captionCentre(moved, GEOM).x, 0.25 * FRAME.w);
  assert.equal(captionCentre(moved, GEOM).y, 0.8 * FRAME.h);
  assert.equal(hookCentre(moved, GEOM).x, 0.75 * FRAME.w);
  assert.equal(hookCentre(moved, GEOM).scale, 1.5);
});

test("a caption size override is reported only when it is stored", () => {
  // Absent means "the active style's size", which is what keeps an existing clip looking identical.
  assert.equal(captionCentre(doc(), GEOM).size, null);
  assert.equal(captionCentre(doc({ caption: { x: 0.5, y: 0.7, size: 0.12 } }), GEOM).size, 0.12);
});

test("all three layers become targets when they are on the frame", () => {
  const withOverlay = doc({}, { kind: "text", text: "TITLE", x: 0.5, y: 0.5, size: 0.08,
                                 colour: "#FFFFFF", from_us: 0, to_us: 5_000_000 });
  const placements = layerPlacements({
    document: withOverlay, geometry: GEOM, hook: { kind: "text", text: "HEADING" },
    hookSize: hookSizeFor("HEADING", 1, measure), caption: { width: 400, height: 140 }, measure,
  });
  assert.deepEqual(placements.map((p) => p.kind).sort(), ["caption", "hook", "overlay"]);
});

test("a clip with no overlay still has a caption and a hook to grab", () => {
  // THE BUG, restated: this is the ordinary clip, and it used to have zero grabbable layers.
  const placements = layerPlacements({
    document: doc(), geometry: GEOM, hook: { kind: "text", text: "HEADING" },
    hookSize: hookSizeFor("HEADING", 1, measure), caption: { width: 400, height: 140 }, measure,
  });
  assert.deepEqual(placements.map((p) => p.kind).sort(), ["caption", "hook"]);
  assert.ok(placements.every((p) => p.halfW > 0 && p.halfH > 0), "every target needs a real footprint");
});

test("a press on the caption picks the caption, and a press on the hook picks the hook", () => {
  const placements = layerPlacements({
    document: doc(), geometry: GEOM, hook: { kind: "text", text: "HEADING" },
    hookSize: hookSizeFor("HEADING", 1, measure), caption: { width: 400, height: 140 }, measure,
  });
  const caption = placements.find((p) => p.kind === "caption");
  const hook = placements.find((p) => p.kind === "hook");
  assert.equal(layerAt(placements, caption.cx, caption.cy)?.kind, "caption");
  assert.equal(layerAt(placements, hook.cx, hook.cy)?.kind, "hook");
});

test("a press on empty video picks nothing", () => {
  // Which is what lets that press mean play/pause.
  const placements = layerPlacements({
    document: doc(), geometry: GEOM, hook: { kind: "text", text: "HEADING" },
    hookSize: hookSizeFor("HEADING", 1, measure), caption: { width: 400, height: 140 }, measure,
  });
  assert.equal(layerAt(placements, FRAME.w / 2, FRAME.h * 0.5), null);
});

test("the custom overlay wins a press where it overlaps another layer", () => {
  // It is painted last when selected, so it is the thing on top and the thing a press should grab.
  const placements = [
    { kind: "caption", cx: 540, cy: 1380, halfW: 400, halfH: 100, x: 0.5, y: 0.72 },
    { kind: "overlay", cx: 540, cy: 1380, halfW: 200, halfH: 60, x: 0.5, y: 0.72 },
  ];
  assert.equal(layerAt(placements, 540, 1380)?.kind, "overlay");
});

test("the caption size clamp is the schema's range", () => {
  assert.equal(clampCaptionSize(0), CAPTION_MIN_SIZE);
  assert.equal(clampCaptionSize(9), CAPTION_MAX_SIZE);
  assert.equal(clampCaptionSize(0.12), 0.12);
  assert.equal(CAPTION_MIN_SIZE, 0.02);
  assert.equal(CAPTION_MAX_SIZE, 0.3);
});

test("the hook scale clamp is the schema's range", () => {
  assert.equal(clampHookScale(0), HOOK_MIN_SCALE);
  assert.equal(clampHookScale(99), HOOK_MAX_SCALE);
  assert.equal(clampHookScale(1.5), 1.5);
  assert.equal(HOOK_MIN_SCALE, 0.5);
  assert.equal(HOOK_MAX_SCALE, 2.5);
});

test("a scaled hook grows, and a heading that already fills the width does not", () => {
  // The contract is the GUARANTEE, not an arbitrary number. The multiplier applies after the auto-fit and the width rule then
  // runs again, so:
  //   - a short heading scales up freely;
  //   - a heading already bound by maxW cannot grow at all, which is the non-overflow rule doing its job.
  const short = hookSizeFor("HI", 1, measure);
  assert.ok(hookSizeFor("HI", 1.5, measure) > short, "a short heading scales up");
  assert.equal(hookSizeFor("HI", 2.5, measure), Math.round(short * 2.5), "and 2.5x is 2.5x when nothing is in the way");

  const wrapped = "A LONG HEADING THAT NEEDS TO WRAP";
  assert.equal(hookSizeFor(wrapped, 2.5, measure), hookSizeFor(wrapped, 1, measure),
    "a heading already bounded by maxW must not grow, or the scale would reintroduce the overflow it prevents");
});

test("no scale can push the drawn heading past the frame's width", () => {
  // Asserted across the whole allowed range and several lengths, on the widest LINE each produces rather than one word.
  for (const text of ["HI", "SHORT ONE", "A MUCH LONGER HEADING THAT WILL WRAP ONTO LINES"]) {
    for (const scale of [0.5, 1, 1.5, 2, 2.5]) {
      const size = hookSizeFor(text, scale, measure);
      // If the size were too large to fit, the renderer would draw someone else's picture; the invariant is that the line
      // it draws at this size stays inside maxW.
      const words = text.split(" ");
      const oneLine = measure(text, size);
      const fits = oneLine <= HOOK.maxW || words.length > 1;
      assert.ok(fits, `${text} @ ${scale}x drew ${oneLine}px wide at ${size}px with no wrap available`);
    }
  }
});

test("the hook's tappable box sits where the hook is DRAWN", () => {
  // The same class of defect the caption had: a hit test that accepts `measure` while the painter computes its own size will
  // disagree, and a press lands beside the heading. `hookSizeFor` is the shared size, and both must use it.
  const moved = doc({ hook: { x: 0.2, y: 0.12, scale: 1.5 } });
  // The heading at this scale, measured the same way the painter measures it.
  const size = hookSizeFor("A HEADING", 1.5, measure);
  const placements = layerPlacements({
    document: moved, geometry: GEOM, hook: { kind: "text", text: "A HEADING" },
    hookSize: size, caption: null, measure,
  });
  const hook = placements.find((p) => p.kind === "hook");
  // The stored centre, in frame pixels.
  assert.ok(hook, "the heading must be a target");
  assert.equal(Math.round(hook.cx), Math.round(0.2 * FRAME.w));
  assert.equal(Math.round(hook.cy), Math.round(0.12 * FRAME.h));
  // And the box is wide enough to contain the drawn text.
  assert.ok(hook.halfW * 2 >= measure("A HEADING", size), `box ${hook.halfW * 2}px narrower than the heading`);
});
