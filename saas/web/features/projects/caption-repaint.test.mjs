/**
 * DG3.1 — a caption style change must reach the canvas, not only the <select>.
 *
 * The owner: "choosing a caption style appears to do nothing."
 *
 * Reproduced on 8769 against clip02 with the preview PAUSED:
 *   document caption_style "bounce" -> canvas hash 464217103 (1177 painted px)
 *   set the select to "clean"       -> select reads "clean", canvas hash STILL 464217103
 * A frozen control (two reads with no change between them) returned 464217103 both times, so the
 * measurement is sound: the canvas really did not repaint.
 *
 * Cause: the paint loop is guarded by `if (!videoEl.paused) schedule()`, and every other draw is
 * triggered by a seek, a load, or a resize. Nothing redrew when the DOCUMENT changed.
 * requestVideoFrameCallback fires only for PRESENTED frames, and a paused video presents none -
 * exactly how an editor sits while a creator picks a style.
 *
 * The tests below pin the ONE effect that closes this, by its dependency signature. An earlier
 * version of this file asserted only "some effect redraws and depends on draw", which four other
 * effects already satisfied - so deleting the fix left the suite green. That mutant survived, which
 * is why the assertion is now specific: a repaint driven by `revision` (the document version), and
 * not by `seekRequest`, `position` or `fontsReady`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");

/** Every `useEffect(() => {...}, [deps])` as { body, deps }. */
const effects = [...player.matchAll(/useEffect\(\(\) => \{([\s\S]*?)\n  \}, \[([^\]]*)\]\);/g)]
  .map(([, body, deps]) => ({ body, deps: deps.split(",").map((d) => d.trim()).filter(Boolean) }));

/** The effect that exists solely to repaint when the document version changes. */
const documentRepaint = effects.filter(({ body, deps }) =>
  /scheduler\.current\.reset\(\)/.test(body)
  && deps.includes("draw")
  && deps.includes("revision")
  && !deps.includes("seekRequest")
  && !deps.includes("position")
  && !deps.includes("fontsReady"));

test("draw is memoised on the inputs the painter reads", () => {
  // If `draw` kept a stable identity across a style change, no effect keyed on it could re-run.
  const draw = /const draw = useCallback\([\s\S]*?\n  \}, \[([^\]]*)\]\);/.exec(player);
  assert.ok(draw, "expected a memoised draw callback");
  for (const input of ["document", "words", "layout", "style"]) {
    assert.match(draw[1], new RegExp(`\\b${input}\\b`),
      `draw must depend on ${input}, or a change to it cannot trigger a repaint`);
  }
});

test("a document-version repaint effect exists", () => {
  assert.equal(documentRepaint.length, 1,
    "expected exactly one effect that repaints when the document revision changes");
});

test("that repaint is not gated on playback", () => {
  // It must not sit inside the `if (!videoEl.paused) schedule()` loop, which does not run while paused.
  for (const { body } of documentRepaint) {
    assert.doesNotMatch(body, /if \(!videoEl\.paused\)/,
      "the document repaint must not require the video to be playing");
  }
});
