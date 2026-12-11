/**
 * The preview and the MP4 must agree (Goals.md G3.2.1, corrected).
 *
 * The defect this file exists to prevent: the preview drew every caption in one hard-coded `system-ui` size with a white
 * fill and a black stroke, so choosing "Bounce", "Hype" or "Clean" changed nothing on screen. The rendered clip was
 * correct the whole time; the preview was a mock-up. No test caught it because the existing caption tests proved WHICH
 * WORDS appear and never WHAT THEY LOOK LIKE.
 *
 * These tests read `studio/render.py` as text and compare it with `caption-style.ts`, so the two cannot drift again. They
 * are deliberately literal: if someone changes a size, a colour or a font in the renderer and forgets the browser, this
 * fails with the exact field and both values.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  CAP_MAX_W, CAPTION_STYLES, FONT_METRICS, FRAME_H, FRAME_W, HOOK, LAYOUTS, geometryOf, styleOf,
} from "./caption-style.ts";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, "../../../..");
const renderPy = readFileSync(resolve(REPO, "studio/render.py"), "utf8");
const configPy = readFileSync(resolve(REPO, "studio/config.py"), "utf8");

/** Pull `"name": {...}` blocks out of the STYLES dict in render.py, one entry per line-pair. */
function engineStyles() {
  const block = renderPy.slice(renderPy.indexOf("STYLES = {"), renderPy.indexOf("}\nHOOK"));
  const out = {};
  // Each style spans two source lines; flatten first so the regex does not care about the wrapping.
  const flat = block.replace(/\s*\n\s*/g, " ");
  const re = /"(\w+)":\s*\{([^}]*)\}/g;
  for (const match of flat.matchAll(re)) {
    const [, key, body] = match;
    const field = (name) => {
      const found = new RegExp(`"${name}":\\s*("(?:[^"]*)"|\\d+|True|False)`).exec(body);
      return found ? found[1].replace(/^"|"$/g, "") : undefined;
    };
    out[key] = {
      label: field("label"),
      font: field("font"),
      size: Number(field("size")),
      base: field("base"),
      active: field("active"),
      strong: field("strong"),
      outline: Number(field("outline")),
      pop: Number(field("pop")),
      upper: field("upper") === "True",
      per: Number(field("per")),
    };
  }
  return out;
}

test("the renderer's STYLES dict still parses, so the comparison below is meaningful", () => {
  const parsed = engineStyles();
  // The style list is asserted explicitly so adding one on the engine side without the browser side (or the reverse) fails
  // here rather than at runtime, where it would show as a missing option in the picker.
  assert.deepEqual(Object.keys(parsed).sort(), ["bounce", "clean", "hype", "one", "onecalm"]);
});

test("every caption style exists in the browser with the engine's exact values", () => {
  const engine = engineStyles();
  for (const [key, want] of Object.entries(engine)) {
    const got = CAPTION_STYLES[key];
    assert.ok(got, `the browser has no style "${key}"`);
    for (const field of ["label", "font", "size", "base", "active", "strong", "outline", "pop", "upper", "per"]) {
      assert.deepEqual(got[field], want[field], `style "${key}" field "${field}" differs from studio/render.py`);
    }
  }
});

test("the browser adds no caption style the renderer cannot draw", () => {
  const engine = Object.keys(engineStyles());
  for (const key of Object.keys(CAPTION_STYLES)) {
    assert.ok(engine.includes(key), `the browser offers "${key}" but studio/render.py has no such style`);
  }
});

test("CAP_MAX_W matches the renderer", () => {
  const m = /CAP_MAX_W\s*=\s*(\d+)/.exec(renderPy);
  assert.ok(m, "CAP_MAX_W is not in render.py any more");
  assert.equal(CAP_MAX_W, Number(m[1]));
});

test("the frame size matches config.OUT_W / OUT_H", () => {
  const m = /OUT_W,\s*OUT_H,\s*OUT_FPS\s*=\s*(\d+),\s*(\d+)/.exec(configPy);
  assert.ok(m, "OUT_W/OUT_H are not in config.py any more");
  assert.equal(FRAME_W, Number(m[1]));
  assert.equal(FRAME_H, Number(m[2]));
});

test("the heading box matches the renderer's HOOK", () => {
  const block = renderPy.slice(renderPy.indexOf("HOOK = {"), renderPy.indexOf("FONT_FILES"));
  const num = (name) => Number(new RegExp(`"${name}":\\s*(\\d+)`).exec(block)?.[1]);
  const str = (name) => new RegExp(`"${name}":\\s*"([^"]*)"`).exec(block)?.[1];
  assert.equal(HOOK.font, str("font"));
  assert.equal(HOOK.size, num("size"));
  assert.equal(HOOK.ink, str("ink"));
  assert.equal(HOOK.box, str("box"));
  assert.equal(HOOK.padX, num("pad_x"));
  assert.equal(HOOK.padY, num("pad_y"));
  assert.equal(HOOK.radius, num("radius"));
  assert.equal(HOOK.maxW, num("max_w"));
});

test("every bundled font is known to the browser with real metrics", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const fonts = readdirSync(resolve(REPO, "studio/fonts")).filter((f) => f.endsWith(".ttf"));
  const known = Object.values(FONT_METRICS).map((m) => m.file);
  for (const file of fonts) {
    assert.ok(known.includes(file), `studio/fonts/${file} has no entry in FONT_METRICS, so it cannot be loaded`);
    assert.ok(statSync(resolve(REPO, "studio/fonts", file)).size > 1000);
  }
});

test("the layout labels match the renderer's LAYOUTS", () => {
  const block = renderPy.slice(renderPy.indexOf("LAYOUTS = {"), renderPy.indexOf("def _ts"));
  for (const [key, label] of Object.entries(LAYOUTS)) {
    assert.ok(block.includes(`"${key}": "${label}"`), `layout "${key}" label differs from render.py`);
  }
});

test("an unknown style falls back to the renderer's fallback, not to nothing", () => {
  assert.equal(styleOf("nonsense").key, "bounce");
  assert.equal(styleOf(undefined).key, "bounce");
  assert.equal(styleOf("hype").key, "hype");
});

test("geometry matches the renderer: a vertical source is cropped whatever was asked", () => {
  // 1080x1920 is already vertical, so even "blur" is drawn as a crop (render.py line "if src_h >= src_w and layout != crop").
  const vertical = geometryOf(1080, 1920, "blur");
  assert.equal(vertical.layout, "crop");
  assert.equal(vertical.fgH, FRAME_H);
  assert.equal(vertical.capY, 1380);
  assert.equal(vertical.hookY, 300);
});

test("geometry gives a landscape source a centred foreground band, and captions below it", () => {
  const wide = geometryOf(1920, 1080, "blur");
  assert.equal(wide.layout, "blur");
  // fgH = round(1080 * 1080/1920 / 2) * 2 = round(607.5/2)*2 -> 608
  assert.equal(wide.fgH, 608);
  assert.equal(wide.fgTop, Math.floor((FRAME_H - 608) / 2));
  assert.equal(wide.capY, Math.min(1640, wide.fgTop + wide.fgH + 180));
  assert.equal(wide.hookY, Math.max(230, wide.fgTop - 190));
});

test("zoom uses the renderer's fixed 1000px foreground, not a computed one", () => {
  assert.equal(geometryOf(1920, 1080, "zoom").fgH, 1000);
});

test("gameplay without a webcam is drawn as a crop, as the renderer does", () => {
  // render.py, after geometry(): `if layout == "gameplay" and not (face and len(face) == 4): layout = "crop"`.
  // The preview had no such rule, so it would have drawn a layout the export would not produce.
  assert.equal(geometryOf(1920, 1080, "gameplay", false).layout, "crop");
  assert.equal(geometryOf(1920, 1080, "gameplay", true).layout, "gameplay");
});

test("the crop geometry a gameplay fallback lands on is the crop geometry", () => {
  const fell = geometryOf(1920, 1080, "gameplay", false);
  const cropped = geometryOf(1920, 1080, "crop");
  assert.deepEqual(fell, cropped);
});
