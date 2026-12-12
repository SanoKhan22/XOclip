/**
 * The canvas drag must OPEN and CLOSE a history gesture (DG4.2).
 *
 * Task 1 gave `EditStore` a `beginGesture`/`endGesture` pair. That is worthless unless the pointer uses it: a gesture that is
 * opened but never closed records its entry only when `undo` is pressed, and one that is never opened records nothing at all.
 *
 * Two failure modes this pins, both cheap to introduce and invisible to a unit test of `EditStore` alone:
 *   - the gesture is opened but `pointerup` never closes it, so the drag is not a step until something else ends it;
 *   - the gesture is opened AFTER the first move, which loses the position the drag started from - undo then returns to
 *     one pixel along rather than to where the layer was.
 *
 * Pinned structurally against the component source, the same way the existing wiring tests are, because a missing callback
 * is exactly the kind of prop TypeScript cannot catch.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");

/** Comments stripped, so these assertions pin CODE and never prose - the comments here discuss the bug at length. */
function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const live = code(player);

test("the player accepts a drag start and a drag end", () => {
  assert.match(live, /onDragStart\?/, "a drag must be able to announce that it began");
  assert.match(live, /onDragEnd\?/, "and that it ended");
});

test("pointerdown opens the gesture before the first move is applied", () => {
  const at = live.indexOf("onPointerDown");
  assert.ok(at > -1, "the canvas drag must exist");
  const region = live.slice(at, at + 1400);
  const opens = region.indexOf("onDragStart?.()");
  const moves = region.indexOf("onDragLayer(");
  assert.ok(opens > -1, "pointerdown must open the gesture");
  assert.ok(moves > -1, "the drag must move the layer");
  assert.ok(opens < moves, "the gesture must open BEFORE the first move, or undo loses the starting position");
});

test("pointerup closes the gesture", () => {
  // The `up` handler in the pointerdown effect. Without this the entry is never recorded at drag time.
  const at = live.indexOf("const up = () =>");
  assert.ok(at > -1, "the drag must have a pointerup handler");
  const body = live.slice(at, at + 260);
  assert.match(body, /onDragEnd\?\.\(\)/, "pointerup must close the gesture");
});

test("a press that misses the text does not open a gesture", () => {
  // `hitOverlay` gates the drag. Opening the gesture before that check would record an undo entry for a click on empty
  // canvas - an undo step that corresponds to nothing the creator did.
  const at = live.indexOf("onPointerDown");
  const region = live.slice(at, at + 1400);
  const hit = region.indexOf("hitOverlay(");
  const opens = region.indexOf("onDragStart?.()");
  assert.ok(hit > -1, "the press must be tested against the text first");
  assert.ok(hit < opens, "the gesture opens only after the press is known to be on the layer");
});

test("the editor exposes the pair and the dialog connects both ends", () => {
  // The player half is useless if nothing supplies the callbacks: `onDragStart?.(...)` is optional, so a missing wiring is
  // silent at runtime and clean under tsc.
  const editor = code(readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8"));
  assert.match(editor, /beginOverlayGesture/, "ClipEditor must start the gesture");
  assert.match(editor, /endOverlayGesture/, "and end it");
  assert.match(editor, /store\.beginGesture\(\)/, "against the store's own pair, not a second copy of the logic");
  assert.match(editor, /store\.endGesture\(\)/, "including the end");

  const detail = code(readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8"));
  assert.match(detail, /onDragStart=\{\(\) => editorActions\?\.beginOverlayGesture\(\)\}/,
    "the dialog must pass the start callback to the player");
  assert.match(detail, /onDragEnd=\{\(\) => editorActions\?\.endOverlayGesture\(\)\}/,
    "and the end callback");
});
