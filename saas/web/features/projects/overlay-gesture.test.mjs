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
  // The layer is now resolved through the three-layer model, so the ORDER to protect is: resolve the target, open the
  // gesture, then move. Opening after the first move would lose the position the drag started from.
  const at = live.indexOf("onPointerDown");
  assert.ok(at > -1, "the canvas drag must exist");
  const region = live.slice(at, at + 5000);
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

test("a press on empty video opens no gesture", () => {
  // Three layers can be grabbed now (DG4.1), so the gate is `layerAt` rather than a single overlay hit test. What must stay
  // true is the consequence: a press that lands on nothing plays/pauses and records no undo step, so undo never includes a
  // click that moved nothing.
  const at = live.indexOf("onPointerDown");
  const region = live.slice(at, at + 5000);
  assert.match(region, /const target = layerAt\(/, "the press must be resolved against the three layers");
  assert.match(region, /if \(!target\) \{ toggle\(\); return; \}/,
    "a press that hits no layer must toggle playback and stop there");
  // The handle branch opens its own gesture BEFORE the layer is resolved, and must: a corner sits outside the text box, so
  // a handle press has no layer under it. The rule to protect is that the MOVE gesture opens only after a layer is found.
  const gate = region.indexOf("if (!target)");
  const moveOpen = region.indexOf("onDragStart?.()", gate);
  assert.ok(gate > -1, "the press must be gated on finding a layer");
  assert.ok(moveOpen > gate, "the move gesture must not open before the press is known to be on a layer");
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

test("an interrupted drag closes the gesture too", () => {
  // `pointerup` is not the only way a drag ends. The browser fires `pointercancel` when the gesture is taken away - a
  // touch turning into a scroll, the OS reclaiming the pointer, a tab being backgrounded - and `pointerup` never arrives.
  // A gesture left open folds every LATER edit into its single undo step, which is worse than the defect coalescing fixes.
  // The component unmounting is the same case from the other side: its cleanup must close the gesture as well.
  const at = live.indexOf("onPointerDown");
  const region = live.slice(at, at + 3600);
  assert.match(region, /"pointercancel"/, "a cancelled drag must be handled");
  assert.match(region, /onDragEnd\?\.\(\)/, "and must end the gesture");

  // Both branches (move and resize) need it: a resize interrupted by a scroll is exactly as likely as a move.
  const cancels = (live.slice(live.indexOf("onPointerDown"), live.indexOf("onPointerDown") + 5000)
    .match(/"pointercancel"/g) ?? []).length;
  assert.ok(cancels >= 2, `both the move and the resize drag must listen for pointercancel, found ${cancels}`);
});

test("an unmount mid-drag closes the gesture", () => {
  // The other way a drag ends without `pointerup`: the dialog is closed, the clip is switched, the tool is changed. React runs
  // the effect cleanup, the window listeners go away, and a gesture opened on pointerdown is never closed. The store's own
  // `undo`/`redo`/`markSaved` guard covers the consequences, but the component should not rely on that - it knows when it is
  // going away, so it can end its own gesture.
  const at = live.indexOf("onDragStart?.()");
  assert.ok(at > -1);
  const cleanup = live.indexOf("onDragEnd?.()", at);
  assert.ok(cleanup > -1, "the drag must be able to end");
  // The editor's unmount path is where this belongs, since it owns the store.
  const editor = code(readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8"));
  assert.match(editor, /endOverlayGesture/, "the editor exposes the gesture end");
  assert.match(editor, /store\.beginGesture\(\)/, "and owns the store it must close");
  // The unmount branch itself, not just the existence of a method: a cleanup that never calls it leaves the gesture open.
  const effect = editor.slice(editor.indexOf("new Autosaver("));
  const unmountCleanup = effect.slice(effect.indexOf("return () =>"), effect.indexOf("}, []);"));
  assert.match(unmountCleanup, /endGesture\(\)/, "the unmount cleanup must close an open gesture");
});
