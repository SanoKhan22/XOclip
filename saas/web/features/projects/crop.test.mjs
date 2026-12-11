/**
 * 4.4.01 — crop and zoom are adjustable, and Reset returns to 100%.
 *
 * The owner: "crop to 80%... when I reset, it is already 80% again. So there is no flexibility." There was one fixed button
 * and a Reset that deleted the crop, so a creator could not choose anything in between.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cropForZoom, zoomOf, panCrop, resetCrop, setCrop, CROP_MAX_ZOOM } from "./edit-operations.ts";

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

test("reset returns the WHOLE frame, not 80%", () => {
  // The reported bug, exactly.
  const cropped = setCrop(base(), { x: 0, y: 0, w: 0.8, h: 1 });
  const reset = resetCrop(cropped);
  assert.equal(reset.geometry.crop, undefined, "a reset removes the crop");
  assert.equal(zoomOf(reset.geometry.crop), 1, "and the frame is whole");
});

test("reset removes the key rather than storing a full-frame crop", () => {
  // Same picture, different document: only absence is a clip the creator never cropped.
  assert.equal("crop" in resetCrop(setCrop(base(), { x: 0.1, y: 0.1, w: 0.5, h: 0.5 })).geometry, false);
});

test("reset after reset is still whole", () => {
  // The "when I reset, it is already 80% again" loop.
  let doc = setCrop(base(), { x: 0, y: 0, w: 0.8, h: 1 });
  doc = resetCrop(doc);
  doc = resetCrop(doc);
  assert.equal(zoomOf(doc.geometry.crop), 1);
});

test("a zoom of 1 crops nothing", () => {
  assert.deepEqual(cropForZoom(1), { x: 0, y: 0, w: 1, h: 1 });
});

test("zooming in makes the window smaller around the centre", () => {
  const two = cropForZoom(2);
  assert.equal(two.w, 0.5);
  assert.equal(two.x, 0.25, "a 2x zoom is centred, not anchored to a corner");
});

test("zoom is capped so a creator cannot ask for more than the frame", () => {
  assert.equal(cropForZoom(99).w, 1 / CROP_MAX_ZOOM);
});

test("zooming out past 1 does not show nothing", () => {
  assert.equal(cropForZoom(0.1).w, 1);
});

test("the zoom round-trips through the document", () => {
  for (const zoom of [1, 1.25, 1.5, 2]) {
    const doc = setCrop(base(), cropForZoom(zoom));
    assert.equal(zoomOf(doc.geometry.crop), zoom, String(zoom));
  }
});

test("panning stays inside the source", () => {
  const doc = setCrop(base(), cropForZoom(2));
  assert.equal(panCrop(doc, -5, 0).geometry.crop.x, 0);
  assert.equal(panCrop(doc, 5, 0).geometry.crop.x, 0.5);
});

test("panning a whole frame changes nothing", () => {
  assert.equal(setCrop(base(), cropForZoom(1)).geometry.crop.x, 0);
});

test("panning with no crop is a no-op rather than an error", () => {
  assert.equal(panCrop(base(), 0.2, 0.2).geometry.crop, undefined);
});
