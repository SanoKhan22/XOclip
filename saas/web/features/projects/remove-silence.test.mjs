/**
 * DG3.4 — clicking a silence on the timeline must be the SAME edit as clicking its chip in the transcript.
 *
 * The lane now draws where the silence is (DG3.3), but its blocks were `disabled` for every lane except captions and the
 * only handler was `onWord`, so the picture advertised a control that did not exist. `cutGap` was reachable only from the
 * transcript's pause chip.
 *
 * The trap this file exists to catch: `cutGap` takes SOURCE microseconds, not output microseconds. Measured on this
 * checkout, with one segment 10s..30s:
 *
 *   cutGap(doc, 15_000_000, 17_000_000) -> [[10,15],[17,30]]      correct
 *   cutGap(doc,  5_000_000,  7_000_000) -> throws, because that range is before the segment starts
 *
 * So a block's strip fraction must be turned back into SOURCE time, never into an output instant first: output time is
 * shifted by every earlier cut, and the two disagree exactly once a creator has already removed one silence.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cutGap } from "./edit-operations.ts";
import { transcriptFlow } from "./transcript-flow.ts";
import { trackBlocksFor, sourceRangeOf } from "./timeline-tracks.ts";
import { readFileSync } from "node:fs";

/** One clip cut from source 10s..30s, so source and output time differ by 10s from the very start. */
const TRIM = { start: 10, end: 30 };
const STRIP = { from: 10, to: 30 };
const DOC = {
  schema_version: 1,
  segments: [{ source_start_us: 10_000_000, source_end_us: 30_000_000, output_start_us: 0 }],
  captions: { hidden: [], text: {} }, geometry: {}, audio: {}, overlay: null, source: {},
};

/** w0 12-13, then a 5 s hole, then w1 18-19. */
const WORDS = [
  { id: "w0", w: "hello", s: 12, e: 13 },
  { id: "w1", w: "again", s: 18, e: 19 },
];

const silencesOf = (doc, words = WORDS) =>
  trackBlocksFor(STRIP, doc, words, TRIM.start, TRIM.end, "audio").filter((b) => b.kind === "silence");

/** The silence between the two words, picked by where it sits rather than by index. */
const holeOf = (doc, words = WORDS) =>
  silencesOf(doc, words).find((b) => {
    const r = sourceRangeOf(STRIP, b);
    return r.fromUs >= 13_000_000 && r.toUs <= 18_000_000;
  });

test("the lane draws the hole between the words, plus the silent head and tail", () => {
  // Sanity on the fixture itself: if this drifts, the conversion tests below are aiming at the wrong block.
  const ranges = silencesOf(DOC).map((b) => sourceRangeOf(STRIP, b)).map((r) => [r.fromUs / 1e6, r.toUs / 1e6]);
  assert.deepEqual(ranges, [[10, 12], [13, 18], [19, 30]]);
});

test("a silence block maps back to SOURCE microseconds, not output", () => {
  const hole = holeOf(DOC);
  assert.ok(hole, "the 5 s hole must be drawn");
  const range = sourceRangeOf(STRIP, hole);
  // The hole is 13s..18s of the SOURCE. Read as OUTPUT time it would come back as 3s..8s, because this clip starts at
  // source 10s and its output starts at 0.
  assert.equal(range.fromUs, 13_000_000, `expected source 13s, got ${range.fromUs / 1e6}s`);
  assert.equal(range.toUs, 18_000_000, `expected source 18s, got ${range.toUs / 1e6}s`);
});

test("clicking the lane's silence produces the SAME document as the transcript chip", () => {
  const chip = transcriptFlow(WORDS).find((item) => item.kind === "pause");
  assert.ok(chip, "the transcript must show the pause too");
  const fromChip = cutGap(DOC, Math.round(chip.at * 1_000_000), Math.round(chip.until * 1_000_000));

  const range = sourceRangeOf(STRIP, holeOf(DOC));
  const fromLane = cutGap(DOC, range.fromUs, range.toUs);

  assert.deepEqual(fromLane, fromChip, "the two surfaces must agree exactly");
  assert.deepEqual(fromLane.segments.map((s) => [s.source_start_us, s.source_end_us]),
    [[10_000_000, 13_000_000], [18_000_000, 30_000_000]]);
});

test("after an earlier cut, the lane still reads SOURCE time and removes the drawn gap", () => {
  // The risk the conversion guards against. The first cut removes 1 s, so if the conversion went through OUTPUT time the
  // next reading would be short by exactly that second (13s of source reads as 12s of output).
  const first = cutGap(DOC, 13_000_000, 14_000_000);
  assert.deepEqual(first.segments.map((s) => [s.source_start_us, s.source_end_us]),
    [[10_000_000, 13_000_000], [14_000_000, 30_000_000]]);

  // The words have not moved, but 13s..14s is now gone, so the drawn silence starts where surviving audio resumes.
  // This is the point: the lane reads SOURCE time, and 14s of source is 4s of OUTPUT, so a conversion through output
  // time would be short by exactly the 10s the clip was trimmed from the start of the video.
  const range = sourceRangeOf(STRIP, holeOf(first));
  assert.equal(range.fromUs, 14_000_000, "the silence starts where surviving source resumes, not at the words");
  assert.equal(range.toUs, 18_000_000);

  // Cutting it joins what survives on either side: 10-13 and 18-30.
  const second = cutGap(first, range.fromUs, range.toUs);
  assert.deepEqual(second.segments.map((s) => [s.source_start_us, s.source_end_us]),
    [[10_000_000, 13_000_000], [18_000_000, 30_000_000]]);
});

/**
 * The components, wired. A tested helper that nothing calls is the defect this repository keeps re-shipping, so the
 * thread from the lane to `cutGap` is asserted directly on the source that carries it.
 */
test("the audio lane renders a cuttable silence and stops the click reaching the seek", () => {
  const timeline = readFileSync(new URL("./clip-timeline.tsx", import.meta.url), "utf8");
  assert.match(timeline, /block\.kind === "silence"/, "only a silence may be cuttable");
  assert.match(timeline, /onRemoveSilence\?\.\(range\.fromUs, range\.toUs\)/, "the lane must hand SOURCE microseconds on");
  // Without this the strip's own pointerdown handler seeks, and the picture jumps away from the edit.
  assert.match(timeline, /event\.stopPropagation\(\)/, "cutting must not also seek");
  assert.match(timeline, /sourceRangeOf\(strip, block\)/, "and must convert through the tested helper");
});

test("every layer between the lane and cutGap passes the call through", () => {
  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(detail, /onRemoveSilence=\{[^}]*editorActions\?\.removeSilence/, "project-detail must forward it");
  assert.match(editor, /removeSilence: \(fromUs, toUs\) => \{\s*([\s\S]*?)cutGap\(document, fromUs, toUs\)/,
    "and editorActions must reach the SAME cutGap the pause chip uses");
});

test("after the cut, the lane stops drawing the gap it just removed", () => {
  // Found live on 8769: clicking the silence flipped the editor to "Unsaved changes" and enabled Undo, but the audio lane
  // kept drawing the same 53 blocks. `audioBlocks` reads the words and the trim and never the document's segments, so the
  // picture went on advertising a silence that no longer plays - and a second click would try to cut it twice.
  const cut = cutGap(DOC, 13_000_000, 18_000_000);
  assert.deepEqual(cut.segments.map((s) => [s.source_start_us, s.source_end_us]),
    [[10_000_000, 13_000_000], [18_000_000, 30_000_000]]);

  const lane = trackBlocksFor(STRIP, cut, WORDS, TRIM.start, TRIM.end, "audio");
  const covers = (block, us) => {
    const r = sourceRangeOf(STRIP, block);
    return us >= r.fromUs && us < r.toUs;
  };
  // 13s-18s was cut out. Nothing in the lane may claim it any more, of any kind.
  for (const at of [13_500_000, 15_000_000, 17_500_000]) {
    const covering = lane.filter((b) => covers(b, at));
    assert.equal(covering.length, 0,
      `source ${at / 1e6}s was removed but the lane still draws ${covering.map((b) => b.kind).join(",")} over it`);
  }
  // What survives is still described.
  assert.ok(lane.some((b) => covers(b, 11_000_000)), "10-13s survives and must still be drawn");
  assert.ok(lane.some((b) => covers(b, 20_000_000)), "18-30s survives and must still be drawn");
});
