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
  // The window must span the whole handler: the resize branch (DG4.1) now sits between pointerdown and the move drag,
  // so a fixed 1400-character window no longer reaches the move call it is asking about.
  const region = live.slice(at, live.indexOf("onPointerUp", at) > -1 ? live.indexOf("onPointerUp", at) : at + 3000);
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

test("a press that hits neither a handle nor the text opens no gesture", () => {
  // There are now TWO ways to start manipulating the layer (DG4.1): grab a corner to resize, or grab the text to move. Both
  // must be gated, and the resize test must come first because a corner is inside the text box - asked the other way round,
  // every corner press would move the layer and the handles would be unreachable.
  //
  // What this pins is the gate ORDER, which is the whole difference:
  //   handle  -> gesture opens (resize)
  //   text    -> gesture opens (move)
  //   neither -> nothing opens, so a click on empty canvas records no undo step
  const at = live.indexOf("onPointerDown");
  const region = live.slice(at, at + 3000);
  const handle = region.indexOf("handleAt(");
  const hit = region.indexOf("hitOverlay(");
  assert.ok(handle > -1, "the press must be tested against a corner handle");
  assert.ok(hit > -1, "and against the text");
  assert.ok(handle < hit, "the handle test comes first, or a corner press moves instead of resizing");

  // Every gesture open sits after one of the two gates: no `onDragStart` before the first gate.
  const firstOpen = region.indexOf("onDragStart?.()");
  assert.ok(firstOpen > handle, "no gesture may open before the press is known to be on a handle or the text");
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
  const cancels = (region.match(/"pointercancel"/g) ?? []).length;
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
