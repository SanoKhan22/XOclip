/**
 * One setting, one control - and only where a replacement actually exists.
 *
 * The owner: "in this layout we have caption style and style both does the same thing... caption style does not work for
 * now." Then, after a first attempt: "we made a mistake, you actually remove the caption style from both from quick edit
 * dialog as well as edit. but what i actually said to remove it from edit view."
 *
 * That correction is the whole point of this file. The two view types own DIFFERENT settings:
 *
 *   quick edit dialog   QuickLayout provides a Layout control, and nothing for caption style
 *                       -> hide the panel's Layout, KEEP the panel's Caption style
 *
 *   full editor         the Captions tab owns style, the Layout tab owns Fill
 *                       -> hide both in the panel
 *
 * A single boolean "is the editor open" cannot express that, and encoding it as one hid a control with no replacement.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { panelShows } from "./inspector-ownership.ts";

const QUICK_DIALOG = { layout: true, caption_style: true };
const FULL_EDITOR = { layout: true, caption_style: true };

test("the quick edit dialog hides both, because QuickLayout now owns both", () => {
  // The first version of this rule had the quick dialog keep the caption-style control, because QuickLayout had no such
  // control. It had a control and no working WRITER, though: the panel posted the flat remake field and the render read
  // the document. Moving the control into QuickLayout - which owns the document and already saves revisions - is what
  // made the setting work, and it makes the panel's copy a duplicate again.
  assert.equal(panelShows(QUICK_DIALOG, "caption_style"), false);
  assert.equal(panelShows(QUICK_DIALOG, "layout"), false);
});

test("the full editor hides both, because its tabs own both", () => {
  assert.equal(panelShows(FULL_EDITOR, "caption_style"), false);
  assert.equal(panelShows(FULL_EDITOR, "layout"), false);
});

test("a view that owns neither keeps both panel controls", () => {
  // A clip with no document and no quick layout has nowhere else to set these.
  assert.equal(panelShows({}, "caption_style"), true);
  assert.equal(panelShows({}, "layout"), true);
});

test("the two settings are judged independently, not as one switch", () => {
  // Any combination must be expressible. A single boolean cannot represent "layout owned, style not" - which is exactly
  // the case that the quick edit dialog is.
  const cases = [
    [{}, true, true],
    [QUICK_DIALOG, false, false],  // both owned by QuickLayout
    [FULL_EDITOR, false, false],
    [{ caption_style: true }, false, true],
  ];
  for (const [owned, styleExpected, layoutExpected] of cases) {
    assert.equal(panelShows(owned, "caption_style"), styleExpected, JSON.stringify(owned) + " style");
    assert.equal(panelShows(owned, "layout"), layoutExpected, JSON.stringify(owned) + " layout");
  }
});

// --- Facecam ownership (found by audit, 2026-12-12) ---
//
// FOUND LIVE: with the gameplay layout selected, the dialog contained 6 facecam controls and NONE of them was visible
// (`facecamVisible: [false,false,...]`), while the editor rail offered only Aspect / Quality / Fill. So the facecam
// arrangement, corner, panel side and ratio could not be set ANYWHERE - the creator was stuck with the defaults.
//
// CAUSE: the block was hidden by `panelShows(owned, "layout") === false || layout !== "gameplay"`. No surface owns
// "layout" in the sense the facecam needs, and nothing else owns facecam, so hiding it because the surface owns the
// layout hid it everywhere. The same "two things share one flag" mistake as the caption-style duplicate, one layer down.

test("facecam has its own ownership key, separate from layout", () => {
  // Sharing `layout` meant "who owns the fill mode" also decided "who owns the webcam options". They are different
  // settings and only one of them has a second control.
  assert.equal(panelShows(QUICK_DIALOG, "facecam"), true,
    "nothing else offers the facecam controls, so the panel must keep them");
  assert.equal(panelShows(FULL_EDITOR, "facecam"), true,
    "the editor rail has no facecam control, so the panel must keep them there too");
});

test("facecam controls are still gated on the gameplay layout", () => {
  // They only mean anything for that layout; showing them for a blurred fill would offer a control that does nothing.
  const source = readFileSync(new URL("./local-clip-controls.tsx", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("Facecam arrangement") - 400, source.indexOf("Facecam arrangement"));
  assert.match(block, /owned, "facecam"/, "the visibility must consult the FACE CAM key, not the layout key");
  assert.match(block, /layout !== "gameplay"/, "and still require the gameplay layout");
});
