/**
 * G3.2.3: applying crop and aspect to the preview.
 *
 * The crop in the edit document is FRACTIONS of the ORIENTED frame. The proxy is already rotated correctly by ffmpeg, so
 * the oriented frame is simply the video's own naturalWidth/naturalHeight - but the fractions must still be converted to
 * pixels against those, not against the coded frame, or a rotated video crops from the wrong axis.
 *
 * This is a pure calculation so the arithmetic can be checked without a video, which is where off-by-one-frame bugs live.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cropRect, scaledSize, aspectBox, cropScale } from "./player-geometry.ts";

// A portrait proxy, as a phone video produces.
const frame = { width: 406, height: 720 };

test("no crop covers the whole frame", () => {
  assert.deepEqual(cropRect(frame, null), { sx: 0, sy: 0, sw: 406, sh: 720 });
});

test("a half-width crop takes the left half", () => {
  assert.deepEqual(cropRect(frame, { x: 0, y: 0, w: 0.5, h: 1 }), { sx: 0, sy: 0, sw: 203, sh: 720 });
});

test("a centred crop is offset from both edges", () => {
  const r = cropRect(frame, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  // 0.25 x 406 = 101.5, which rounds to 102 - a half-pixel is not representable and rounding toward the middle is fine so
  // long as it is consistent.
  assert.equal(r.sx, 102);
  assert.equal(r.sy, 180);
  assert.equal(r.sw, 203);
  assert.equal(r.sh, 360);
});

test("a crop is rounded to whole pixels, never fractional", () => {
  // drawImage with fractional source rects produces a blurred edge on some drivers.
  const r = cropRect(frame, { x: 0.333, y: 0.111, w: 0.333, h: 0.555 });
  for (const v of Object.values(r)) assert.equal(Number.isInteger(v), true, `fractional ${v}`);
});

test("a crop equal to the whole frame is treated as no crop", () => {
  const r = cropRect(frame, { x: 0, y: 0, w: 1, h: 1 });
  assert.deepEqual(r, { sx: 0, sy: 0, sw: 406, sh: 720 });
});

test("an out-of-range crop is clamped rather than drawing off-canvas", () => {
  const r = cropRect(frame, { x: 0.9, y: 0, w: 0.5, h: 1 });
  assert.equal(r.sx + r.sw <= 406, true);
});

test("the destination keeps the crop's aspect, scaled to fit", () => {
  // Fit inside 320x568 without distortion: a 2:1 crop must not be stretched to fill a portrait box.
  const d = scaledSize({ sx: 0, sy: 0, sw: 200, sh: 100 }, { width: 320, height: 568 });
  assert.equal(d.width, 320);
  assert.equal(d.height, 160);
});

test("a tall crop fits by height", () => {
  const d = scaledSize({ sx: 0, sy: 0, sw: 100, sh: 400 }, { width: 320, height: 568 });
  assert.equal(d.height, 568);
  assert.ok(d.width < 320);
});

test("crop scale covers the box rather than shrinking inside it", () => {
  // With min() a crop of {w:.8,h:1} produced scale 1 and the picture did not change - the bug was caught live.
  assert.equal(cropScale({ x: 0, y: 0, w: 0.8, h: 1 }), 1.25);
  assert.equal(cropScale({ x: 0, y: 0, w: 1, h: 0.5 }), 2);
  assert.equal(cropScale({ x: 0, y: 0, w: 1, h: 1 }), 1);
});

test("a requested aspect box is applied to the destination", () => {
  const d = aspectBox({ width: 320, height: 568 }, "16:9");
  assert.ok(Math.abs(d.width / d.height - 16 / 9) < 0.01);
});

test("a 9:16 box on a portrait frame is nearly unchanged", () => {
  const d = aspectBox({ width: 320, height: 568 }, "9:16");
  assert.ok(Math.abs(d.width / d.height - 9 / 16) < 0.02);
});
