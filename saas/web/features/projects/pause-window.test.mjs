/**
 * DG3.5 — a pause chip the clip cannot cut must not look like one that can.
 *
 * Measured on 8769 against clip03 (window 2:17–2:33) and clip05 (17:13–17:49): the transcript renders 55 pause chips
 * covering the WHOLE source video, while the clip only plays a 15–36 s window of it. Clicking a chip outside that window
 * produced `changed: false` — editor state stayed "Saved" and the timeline did not move — because `cutGap` refuses a range
 * that is not inside a segment:
 *
 *   cutGap(doc, 10_000_000, 10_460_000)   with segments 137s..153s -> throws "That pause is at the edge of the clip"
 *   cutGap(doc, 137_500_000, 137_960_000) same document           -> OK
 *
 * Both were run against this checkout. A chip that throws when pressed is worse than one that is not offered: the creator
 * cannot tell whether the click failed or the silence was already gone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cuttablePauses, transcriptFlow, PAUSE_FLOOR } from "./transcript-flow.ts";
import { cutGap } from "./edit-operations.ts";
import { readFileSync } from "node:fs";

/** clip03's real window, in source seconds. */
const WINDOW = { start: 137, end: 153 };
const DOC = {
  schema_version: 1,
  segments: [{ source_start_us: 137_000_000, source_end_us: 153_000_000, output_start_us: 0 }],
  captions: { hidden: [], text: {} }, geometry: {}, audio: {}, overlay: null, source: {},
};

/** Three pauses: one before the window, one inside it, one after. */
const WORDS = [
  { id: "a", w: "before", s: 100, e: 101 },
  { id: "b", w: "x", s: 101.5, e: 102 },      // pause 1.0s .. 101.5s (before the window)
  { id: "c", w: "inside", s: 140, e: 141 },
  { id: "d", w: "y", s: 141.6, e: 142 },      // pause 141s .. 141.6s (inside)
  { id: "e", w: "after", s: 200, e: 201 },
];

test("only pauses inside the clip window are cuttable", () => {
  const pauses = transcriptFlow(WORDS).filter((item) => item.kind === "pause");
  // Four gaps exist in the fixture: 101->101.5, 102->140, 141->141.6, 142->200.
  assert.equal(pauses.length, 4, "the flow still reports every gap");

  const cuttable = cuttablePauses(pauses, WINDOW);
  assert.equal(cuttable.length, 1, "only the middle one can be cut");
  assert.ok(cuttable[0].at >= WINDOW.start && cuttable[0].until <= WINDOW.end);
});

test("every pause offered as cuttable actually cuts", () => {
  // The contract: if it is offered, pressing it must not throw.
  const pauses = transcriptFlow(WORDS).filter((item) => item.kind === "pause");
  for (const pause of cuttablePauses(pauses, WINDOW)) {
    assert.doesNotThrow(
      () => cutGap(DOC, Math.round(pause.at * 1_000_000), Math.round(pause.until * 1_000_000)),
      `offered ${pause.at}s..${pause.until}s but it cannot be cut`);
  }
});

test("a pause straddling the window edge is not offered", () => {
  // Its far side is outside the clip, so cutting it would remove footage the clip does not contain.
  const straddling = [
    { kind: "pause", seconds: 2, at: 136, until: 138 },
  ];
  assert.equal(cuttablePauses(straddling, WINDOW).length, 0);
});

test("no window means nothing is claimed cuttable", () => {
  const pauses = transcriptFlow(WORDS).filter((item) => item.kind === "pause");
  assert.equal(cuttablePauses(pauses, null).length, 0);
});

test("pauses are offered from 0.15s up, so fast speech still shows them", () => {
  // The owner: natural silent gaps should be visible even on fast-paced clips. 0.35s hid everything on this material -
  // the largest gap across six clips measured 0.34s, so the lane showed no silence at all.
  assert.equal(PAUSE_FLOOR, 0.15);
  const tight = [
    { id: "a", w: "one", s: 10, e: 10.5 },
    { id: "b", w: "two", s: 10.7, e: 11.2 },   // a 0.2s breath
  ];
  const pauses = transcriptFlow(tight).filter((item) => item.kind === "pause");
  assert.equal(pauses.length, 1, "a 0.2s gap is now worth showing");
  assert.equal(pauses[0].seconds.toFixed(2), "0.20");
});

test("off-window pauses are not rendered at all, not struck through", () => {
  // Rendering 160 struck-through spans on a 15-second clip made the whole transcript look crossed out (DG3.6). A pause the
  // clip does not contain is not information about this clip, so it is omitted entirely.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /cuttable\.has\(/, "the editor must still distinguish cuttable pauses");
  assert.match(editor, /if \(!cuttable\.has\([^)]*\)\) return null;/,
    "a pause the clip cannot cut must render nothing");
  assert.doesNotMatch(editor, /clip-transcript-pause is-outside/,
    "the struck-through out-of-window style must be gone");
  const css = readFileSync(new URL("/home/sano/.codex/worktrees/xoclip-foundation/XOclip/saas/web/app/globals.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /is-outside/, "and its CSS removed with it");
});
