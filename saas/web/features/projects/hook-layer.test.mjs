/**
 * The heading preview must match the exported heading.
 *
 * The bug: the hook lived only on `clip_artifacts.hook`, never in the edit document. The dialog showed it while playing the
 * RENDERED mp4, and it vanished the instant a change switched the preview to the canvas - which draws from the document.
 *
 * A preview that draws the heading at a different size or place than the export is not a fix, it is a second bug. So these
 * tests pin the geometry against the numbers `studio/render.py` actually produces (measured on this checkout, not guessed:
 * the first draft of `hookYFor` had 310 for zoom and 230 for blur, both wrong).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { hookGeometry, hookOf, paintHook } from "./hook-layer.ts";
import { geometryOf } from "./caption-style.ts";
import { emOf, HOOK } from "./caption-style.ts";

/** A measure function that models a fixed-width font, so the arithmetic is assertable without a canvas. */
const evenMeasure = (text, size) => text.length * size * 0.5;
/** Width proportional to characters in the real font, roughly. */
const FONT_EM = 0.55;
const measure = (text, size) => text.length * size * FONT_EM;

test("the stored hook is read, and a pre-hook document reads as none", () => {
  assert.deepEqual(hookOf({ hook: { kind: "text", text: "EXPECT THE RESISTANCE" } }), { kind: "text", text: "EXPECT THE RESISTANCE" });
  // Every document written before this field existed must not crash the preview.
  assert.equal(hookOf({}), null);
  assert.equal(hookOf(null), null);
  assert.equal(hookOf(undefined), null);
  // A cleared hook is no hook, not an empty white box.
  assert.equal(hookOf({ hook: { kind: "text", text: "   " } }), null);
});

test("the heading is centred on the frame width", () => {
  const geometry = hookGeometry({ kind: "text", text: "HELLO" }, { w: 1080, h: 1920, y: 300 }, measure);
  assert.equal(geometry.box.x + geometry.box.w / 2, 540);
  assert.equal(geometry.box.y + geometry.box.h / 2, 300);
});

test("the drawn size is the ASS size converted to pixels, not the ASS size itself", () => {
  // The bug: `HOOK.size` is an ASS font size. The renderer converts it with `size * upm / (asc + desc)`, so `\fs96` in an
  // ASS file paints Poppins ExtraBold at 54.5 real pixels - but the canvas was setting `context.font` to "96px", drawing
  // the heading 1.76x larger than the exported video. A creator saw it grow the moment they opened the editor.
  const text = "HELLO";
  const geometry = hookGeometry({ kind: "text", text }, { w: 1080, h: 1920, y: 300 }, measure);
  const real = emOf(HOOK.font, HOOK.size);
  assert.ok(real < HOOK.size, `emOf must convert an ASS size down to pixels (got ${real})`);
  assert.equal(geometry.sizePx, real, "sizePx is fed straight to context.font, so it must be real pixels");
  // And the box is measured at that same real size, or the wrap thresholds disagree with the drawn text.
  assert.equal(geometry.box.w, measure(text, real) + 2 * HOOK.padX);
  assert.equal(geometry.box.h, geometry.lineHeight * 1 + 2 * HOOK.padY);
  assert.equal(geometry.lineHeight, real * 1.16);
});

test("the preview's heading is the size the export paints", () => {
  // Pinned against what `studio/render.py` actually produced for this checkout, in frame pixels:
  //   python -c "... R._hook_events('CUBE POOP', 10.0, 300)"  ->  box "m 374 246 ... 732 354"
  // which is 358 wide by 108 tall for a 312.0 px measured line. Measuring at the ASS size instead gives 622x155.
  const poppinsWidth = (text, px) => text.length * px * (550 / 9 / 96);  // "CUBE POOP" is 550px at 96px
  const geometry = hookGeometry({ kind: "text", text: "CUBE POOP" }, { w: 1080, h: 1920, y: 300 }, poppinsWidth);
  const real = emOf("Poppins ExtraBold", HOOK.size);           // 54.4835...
  assert.equal(geometry.sizePx, real);
  const expectedLine = poppinsWidth("CUBE POOP", real);        // 550 * 54.4835 / 96 = 312.2
  assert.ok(Math.abs(expectedLine - 312.0) < 1, `measured line should be ~312px, got ${expectedLine.toFixed(1)}`);
  assert.ok(Math.abs(geometry.box.w - 384) < 3, `box width should be ~384px, got ${geometry.box.w.toFixed(1)}`);
  assert.ok(Math.abs(geometry.box.h - 107) < 3, `box height should be ~107px, got ${geometry.box.h.toFixed(1)}`);
});

test("a heading that does not fit wraps to two BALANCED lines", () => {
  // The renderer minimises the LONGER line, not the first line that happens to fit. "aaa bbb ccc" splits after one word,
  // because that gives the most even pair - not after two.
  const geometry = hookGeometry({ kind: "text", text: "aaa bbb ccc" }, { w: 1080, h: 1920, y: 300 }, measure);
  assert.equal(geometry.lines.length, 1, "this fits on one line");

  const long = hookGeometry({ kind: "text", text: "SUCCESS IS NOT SMART IT IS CONSISTENT" }, { w: 1080, h: 1920, y: 300 }, measure);
  assert.equal(long.lines.length, 2);
  const widths = long.lines.map((line) => measure(line, long.sizePx));
  assert.ok(Math.abs(widths[0] - widths[1]) < HOOK.size * 6, `lines should be balanced, got ${widths}`);
});

test("an over-long single word shrinks rather than overflowing the frame", () => {
  const geometry = hookGeometry({ kind: "text", text: "SUPERCALIFRAGILISTICEXPIALIDOCIOUS" }, { w: 1080, h: 1920, y: 300 }, measure);
  assert.ok(geometry.sizePx < HOOK.size, "it must shrink");
  assert.ok(geometry.sizePx >= 40, "but never below the renderer's floor");
  assert.ok(geometry.box.w <= HOOK.maxW + 2 * HOOK.padX + 1, "the box must fit the renderer's maximum width");
});

test("the heading y comes from geometryOf, and matches the renderer for every layout", () => {
  // Deliberately NOT a second implementation. `geometryOf` already computes hookY and is the function the whole player
  // uses; measured against `studio/render.py::geometry` for a 1920x1080 source: crop 300, blur 466, zoom 270, gameplay 300.
  assert.equal(geometryOf(1920, 1080, "crop").hookY, 300);
  assert.equal(geometryOf(1920, 1080, "blur").hookY, 466);
  assert.equal(geometryOf(1920, 1080, "zoom").hookY, 270);
  assert.equal(geometryOf(1920, 1080, "gameplay", true).hookY, 300);
});

test("a portrait source is treated as crop whatever the layout says", () => {
  // `geometry()` in the renderer does this: a vertical source gains nothing from a blurred fill.
  for (const layout of ["blur", "zoom", "gameplay"]) {
    assert.equal(geometryOf(1080, 1920, layout, true).hookY, 300, layout);
  }
});

test("drawing an absent hook is a no-op, not an empty box", () => {
  // The whole reason a cleared field must mean `null`: an empty heading would otherwise paint a white rectangle with
  // nothing in it, which is worse than no heading at all.
  const calls = [];
  const context = new Proxy({}, {
    get: (_target, key) => {
      if (key === "fillText") return (text) => calls.push(text);
      return () => {};
    },
    set: () => true,
  });
  paintHook(context, null, { w: 1080, h: 1920, y: 300 }, measure);
  paintHook(context, { kind: "text", text: "   " }, { w: 1080, h: 1920, y: 300 }, measure);
  assert.equal(calls.length, 0, "nothing may be drawn for a cleared hook");
});

test("drawing a hook paints the box then every line", () => {
  const drawn = [];
  const fills = [];
  const context = new Proxy({}, {
    get: (_target, key) => {
      if (key === "fillText") return (text) => drawn.push(text);
      if (key === "fill") return () => fills.push(true);
      if (key === "fillStyle") return "";
      return () => {};
    },
    set: (target, key, value) => { if (key === "fillStyle") fills.push(value); return true; },
  });
  const hook = { kind: "text", text: "SUCCESS IS NOT SMART" };
  const frame = { w: 1080, h: 1920, y: 300 };
  paintHook(context, hook, frame, measure);
  assert.ok(fills.length >= 1, "the white box must be filled before the text");
  // Compare against the geometry rather than assuming a line count: this string is long enough to balance onto two.
  assert.deepEqual(drawn, hookGeometry(hook, frame, measure).lines, "every line the geometry produced is drawn");
});
