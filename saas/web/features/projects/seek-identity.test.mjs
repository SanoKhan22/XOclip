/**
 * A seek must be applied once, when it is requested — not again on every repaint.
 *
 * The owner: "when I click in the timeline ... I then play a video, it is buffering. The frame is stuck and the voice does
 * the same." That is not buffering. It is the picture being seeked BACK to the clicked second over and over, so playback
 * never gets further than where the click landed.
 *
 * The mechanism, which is identity rather than logic:
 *
 *   1. `geometryOf` returns a NEW object every call, so `const resolved = geometryOf(...)` has a new identity on every
 *      render even when its inputs are unchanged.
 *   2. `draw` is a `useCallback` that lists `resolved`, so `draw` is also new on every render.
 *   3. The seek effect depends on `draw`, and its only guard is `|currentTime - target| < 0.05`.
 *
 * Once the creator clicks the timeline, `seekRequest` is set and never cleared (only `openEditor` resets it). Play, and
 * `currentTime` advances away from the target; the resulting re-render gives `draw` a new identity, the effect re-runs, the
 * guard now fails, and the video is dragged back. Repeatedly.
 *
 * These tests pin the two properties that keep it from coming back: a stable `resolved`, and a seek effect that reacts to
 * the REQUEST rather than to the repaint function.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { geometryOf } from "./caption-style.ts";

const source = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");

/** Comments stripped, so these assertions pin CODE and never prose. The comments here discuss the bug at length. */
function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const live = code(source);

test("geometryOf gives a fresh object each call, which is why `resolved` cannot be left unmemoised", () => {
  // Not a defect in `geometryOf` - it is a pure value constructor, and returning a new object is correct. The consequence is
  // what matters: `useMemo` is the only thing that can give `resolved` a stable identity across renders.
  const first = geometryOf(1920, 1080, "crop");
  const second = geometryOf(1920, 1080, "crop");
  assert.deepEqual(first, second, "the same inputs must give the same numbers");
  assert.notEqual(first, second, "but a different object - so `resolved` changes identity on every render unless memoised");
});

test("the geometry is memoised on its real inputs", () => {
  // THE FIX. Without the memo, `resolved` is new per render -> `draw` is new per render -> the seek effect re-runs.
  const at = live.indexOf("const resolved");
  assert.ok(at > -1, "the component must compute `resolved`");
  const region = live.slice(at, at + 400);
  assert.match(region, /useMemo\(/, "`resolved` must be memoised, or every render invalidates the paint callback");
  assert.match(region, /\[intrinsic, layout\]/, "the memo must depend on the things geometryOf actually reads");
});

test("the seek effect reacts to the request, not to the paint callback", () => {
  // An effect keyed on `draw` re-applies an old request whenever a repaint is merely *possible*. The request is a value
  // from the timeline; it should be applied when the value arrives and at no other time.
  const at = live.indexOf("seekRequest === null");
  assert.ok(at > -1, "the seek effect must exist");
  const effectEnd = live.indexOf("}, [", at);
  assert.ok(effectEnd > -1, "the effect must have a dependency array");
  const deps = live.slice(effectEnd, live.indexOf(");", effectEnd));
  assert.doesNotMatch(deps, /\bdraw\b/, "`draw` in the seek effect's deps drags playback back to the clicked second");
  assert.match(deps, /seekRequest/, "the effect must still run when a new seek arrives");
});

test("the paint callback reads the current draw through a ref, so it is never stale", () => {
  // The flip side of removing `draw` from the deps: the effect must still call the LATEST paint, not the one captured when
  // it was created. A ref is the only way to do both.
  assert.match(live, /const drawRef = useRef\(draw\)/, "the latest `draw` must be reachable without being a dependency");
  assert.match(live, /drawRef\.current\s*=\s*draw/, "and it must be kept current on every render");
  const at = live.indexOf("seekRequest === null");
  const body = live.slice(at, live.indexOf("}, [", at));
  assert.match(body, /drawRef\.current\(/, "the seek effect must paint through the ref");
});

test("playing is not interrupted by the frame loop being rebuilt every render", () => {
  // The same stale-identity problem reaches the play loop: it listed `draw`, so every render cancelled the
  // `requestVideoFrameCallback` loop and re-registered it mid-playback. Reading through the ref keeps the loop stable.
  const at = live.indexOf("requestVideoFrameCallback(paint)");
  assert.ok(at > -1, "the play loop must exist");
  const loopStart = live.indexOf("const paint = () => {", at - 4000);
  assert.ok(loopStart > -1);
  const effectEnd = live.indexOf("}, [", loopStart);
  const deps = live.slice(effectEnd, live.indexOf(");", effectEnd));
  assert.doesNotMatch(deps, /\bdraw\b/, "`draw` in the play loop's deps tears down the frame callback on every render");
  assert.match(deps, /ready/, "the loop must still restart when the media becomes ready");
});

test("the play loop does not restart for state it only reads", () => {
  // `position` is set by `onTimeUpdate` about four times a second and was listed as a dependency, so the frame callback was
  // destroyed and re-registered on every tick - during playback, which is the one time it must not be. The loop never reads
  // `position`; it is the scrubber's value, so it had no business in the list.
  //
  // `draw` is out for the same reason and reads through `drawRef`. The loop's remaining dependencies are the values the
  // frame genuinely needs, which change only when the media or the edit window does.
  const at = live.indexOf("requestVideoFrameCallback(paint)");
  const loopStart = live.indexOf("const paint = () => {", at - 4000);
  const effectEnd = live.indexOf("}, [", loopStart);
  const deps = live.slice(effectEnd, live.indexOf(");", effectEnd));
  for (const forbidden of ["position", "draw"]) {
    assert.doesNotMatch(deps, new RegExp(`\\b${forbidden}\\b`),
      `\`${forbidden}\` in the play loop's deps restarts the frame callback while the clip is playing`);
  }
  // `playing` IS allowed - and required. It is not like `position` or `draw`: it changes only on a play/pause TRANSITION, not
  // several times a second, so restarting the loop on it costs one teardown per press rather than one per tick.
  //
  // It is also the fix for the reported freeze. The loop only registers a frame callback while frames are being presented, so a
  // pause and resume has to re-run the effect that starts it. Without `playing` in this list the guard was evaluated once, and
  // a press that paused the canvas left the caption stuck on its last word for the rest of the clip.
  const allowed = deps.replace(/^\}, \s*/, "").replace(/\s+/g, " ").trim();
  assert.equal(allowed, "[playing, ready, coverage, bounds, onEnded]",
    "the loop restarts when playback starts or stops, when the media becomes ready, or when the edit window changes");
});
