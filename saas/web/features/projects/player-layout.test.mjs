/**
 * 4.1.01 — the preview must compose the SAME arrangement the renderer does.
 *
 * The owner: "we made a clip of full frame plus blurred fill, which is the layout. And then what we did, we again did full
 * frame plus blurred fill. So it is making it more smaller."
 *
 * The cause was a split between two answers to one question. `geometryOf` resolves a requested layout - a vertical source
 * asked for "blur" is drawn as `crop`, because filling a frame with the same picture gains nothing, and `render.py` makes
 * the same decision. But `isFill` read the RAW layout, so the preview drew a blurred band over a video the renderer had
 * already filled. Two arrangements, one clip.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { geometryOf } from "./caption-style.ts";

const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");

test("a vertical source asked for blur resolves to crop", () => {
  // The renderer's rule, and the reason the raw value cannot decide the fill.
  assert.equal(geometryOf(1080, 1920, "blur").layout, "crop");
  assert.equal(geometryOf(1920, 1080, "blur").layout, "blur");
});

test("isFill reads the RESOLVED layout, not the raw one", () => {
  assert.match(player, /const isFill = resolved !== null && \(resolved\.layout === "blur" \|\| resolved\.layout === "zoom"\)/);
  // And must not be reintroduced from the raw value.
  assert.doesNotMatch(player, /const isFill = layout === "blur"/);
});

test("a vertical source gets no fill band", () => {
  // End to end: for the vertical case the band is the whole frame, so `bandTop` is 0 and `bandH` is the full height -
  // drawing a fill behind it would be a second composition of the same picture.
  const g = geometryOf(1080, 1920, "blur");
  assert.equal(g.fgTop, 0);
  assert.equal(g.fgH, 1920);
});

test("a landscape source still gets its centred band", () => {
  // The fix must not disable the fill where it belongs.
  const g = geometryOf(1920, 1080, "blur");
  assert.equal(g.layout, "blur");
  assert.ok(g.fgH < 1920, "the foreground is a band, not the whole frame");
  assert.ok(g.fgTop > 0);
});

test("the reason is recorded where the rule is", () => {
  const at = player.indexOf("resolved.layout === \"blur\"");
  assert.ok(at > 0);
  assert.match(player.slice(at - 600, at + 200), /more smaller|composed an arrangement/);
});
