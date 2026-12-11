/**
 * DG3.4 — which layer is on top, decided rather than stumbled into.
 *
 * The order was implicit: `clip-player.tsx` drew the text layer at one point and the caption line at another, so captions
 * always landed on top of a title card. Nobody chose that. It followed from a real constraint - a clip with no captions on
 * screen can still have a title, so the text has to be drawn before the early return - but the consequence, that a caption
 * can cover the title the creator is positioning, was never a decision.
 *
 * This pins the rule: an unselected layer stays under the captions (the export draws them that way, so the preview must
 * agree), and a SELECTED layer is drawn last so the creator can see what they are dragging. Selection is a preview-only
 * affordance and never reaches the file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { drawOrder } from "./overlay.ts";

test("by default the title is under the captions, as in the export", () => {
  // `studio/render.py` draws the caption band over the overlay row in that order. A preview that disagreed would be
  // showing a composition the file does not contain - the D6 class of defect.
  assert.deepEqual(drawOrder(false), ["overlay", "captions"]);
});

test("a selected title is drawn last so the creator can see what they are moving", () => {
  // Selection exists only in the editor. Drawing the selected layer under a caption line would hide the thing whose
  // position the arrow keys are changing.
  assert.deepEqual(drawOrder(true), ["captions", "overlay"]);
});

test("the title is always drawn, whether or not any caption is", () => {
  // The constraint the original comment protected: the text must not be behind the `visible.length === 0` early return,
  // or a title card disappears between caption groups and during silence.
  for (const selected of [false, true]) {
    assert.ok(drawOrder(selected).includes("overlay"));
  }
});

test("there are exactly two layers, and neither is drawn twice", () => {
  for (const selected of [false, true]) {
    const order = drawOrder(selected);
    assert.equal(order.length, 2);
    assert.equal(new Set(order).size, 2);
  }
});
