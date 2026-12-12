/**
 * DG3.3 — a split the creator made has to be visible.
 *
 * `splitAt` stores a mark in the document (in edge-operations) and nothing drew it, so splitting a clip changed the
 * document and the timeline stayed identical. This pins the mapping from a stored mark to a position on the strip.
 *
 * The units are the whole difficulty, and they are worth stating once: a mark is in OUTPUT microseconds (what plays,
 * with the gaps already removed), while the strip is drawn in SOURCE seconds (what the video element seeks to). A clip
 * with a removed gap therefore maps non-linearly, and the mapping is `outputToSource`, not a subtraction.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { markPositions } from "./timeline-tracks.ts";
import { cutGap, splitAt } from "./edit-operations.ts";

const START = 10_000_000;
const END = 30_000_000;                       // 20 s of source
const STRIP = { from: 10, to: 30 };

const doc = (segments = [{ source_start_us: START, source_end_us: END, output_start_us: 0 }]) => ({
  schema_version: 1,
  segments,
  captions: { hidden: [], text: {} },
  geometry: {},
  audio: { fade_in_ms: 0, fade_out_ms: 0, gain_db: 0 },
  overlay: null,
  marks: [],
  source: {},
});

test("a mark is drawn where the output instant lands in the source", () => {
  // Split at output 5 s of a clip that begins at source 10 s: that is source 15 s, a quarter of the way across.
  const document = splitAt(doc(), 5_000_000);
  const positions = markPositions(STRIP, document);
  assert.equal(positions.length, 1);
  assert.equal(positions[0].fraction.toFixed(3), "0.250");
});

test("two marks come back in the order they play, not the order they were made", () => {
  // A creator splits at 12 s first, then goes back and splits at 3 s.
  const document = splitAt(splitAt(doc(), 12_000_000), 3_000_000);
  const positions = markPositions(STRIP, document);
  assert.equal(positions.length, 2);
  assert.ok(positions[0].fraction < positions[1].fraction);
  assert.equal(positions[0].fraction.toFixed(3), "0.150");   // output 3 s -> source 13 s
  assert.equal(positions[1].fraction.toFixed(3), "0.600");   // output 12 s -> source 22 s
});

test("a mark beyond the clip's output length is not drawn", () => {
  // Output time is continuous - a cut removes SOURCE, not output - so the only orphaned mark is one naming an instant
  // past the end. That happens honestly: split at 15 s, then trim the clip to 10 s.
  const split = splitAt(doc(), 15_000_000);
  const trimmed = { ...split, segments: [{ source_start_us: START, source_end_us: 20_000_000, output_start_us: 0 }] };
  assert.equal(markPositions(STRIP, trimmed).length, 0);
});

test("FIXED: a cut before a division moves it, so the rule stays on the moment it was placed", () => {
  // This was pinned as KNOWN GAP while writing A1 and deliberately not fixed then, because fixing it is a change to what a
  // split MEANS rather than to how it is drawn. It is fixed now (DG3.3): `cutGap` and `trim` remap `marks` through the same
  // output->output mapping that moved the segments.
  //
  // A mark is an OUTPUT instant. Cut a silence BEFORE the division and the output renumbers, so the stored instant has to move
  // down by the removed length or the rule drifts forward in the clip: split at output 10 s (source 20 s), cut source 12..14 s,
  // and without remapping the mark still read output 10 s - which is now source 22 s, two seconds past where it was put.
  const split = splitAt(doc(), 10_000_000);
  const cut = cutGap(split, 12_000_000, 14_000_000);
  // 2 s removed from output, so the division moves from output 10 s to output 8 s - which is still SOURCE 20 s.
  assert.deepEqual(cut.marks, [8_000_000]);
  const positions = markPositions(STRIP, cut);
  assert.equal(positions.length, 1);
  assert.equal(positions[0].fraction.toFixed(3), "0.500", "still on source 20 s, where it was placed");
});

test("FIXED: a cut through a division removes it, because the moment it marked is gone", () => {
  // The other half of the same rule. A mark inside the removed gap pointed at content that no longer plays, so it cannot be
  // mapped to any surviving instant and is dropped rather than silently reassigned to a neighbour.
  const split = splitAt(doc(), 10_000_000);          // output 10 s = source 20 s
  const cut = cutGap(split, 18_000_000, 22_000_000); // removes output 8..12 s, which contains 10 s
  assert.deepEqual(cut.marks, []);
  assert.equal(markPositions(STRIP, cut).length, 0);
});

test("a mark past the end of a shortened clip is not drawn", () => {
  // Split at 15 s of a 20 s clip, then trim the clip down to 10 s. The mark is now beyond the end.
  const split = splitAt(doc(), 15_000_000);
  const trimmed = { ...split, segments: [{ source_start_us: START, source_end_us: 20_000_000, output_start_us: 0 }] };
  assert.equal(markPositions(STRIP, trimmed).length, 0);
});

test("marks survive a trim that keeps them inside the clip", () => {
  // Trim to source 12..28 s. A mark is stored as an OUTPUT instant, so the mark at output 5 s now lands at source 17 s,
  // which is still inside the clip: (17-12)/16 = 0.3125.
  //
  // This pins the behaviour rather than asserting it is the only reasonable one. Trimming the start moves the content
  // under the mark, so the mark keeps its position in the OUTPUT timeline and shifts in source. Whether a trim SHOULD
  // carry a mark with its content is a product question this slice does not decide - it only has to draw what the
  // document says, and the document says output 5 s.
  const split = splitAt(doc(), 5_000_000);
  const trimmed = { ...split, segments: [{ source_start_us: 12_000_000, source_end_us: 28_000_000, output_start_us: 0 }] };
  const positions = markPositions({ from: 12, to: 28 }, trimmed);
  assert.equal(positions.length, 1);
  assert.equal(positions[0].fraction.toFixed(3), "0.313");
});

test("a mark outside the strip is clipped away rather than drawn off the end", () => {
  // The strip can be narrower than the clip while a proxy is still being prepared.
  const split = splitAt(doc(), 15_000_000);                  // source 25 s
  assert.equal(markPositions({ from: 10, to: 20 }, split).length, 0);
});

test("no marks means no positions, not a broken track", () => {
  assert.deepEqual(markPositions(STRIP, doc()), []);
  assert.deepEqual(markPositions(STRIP, { ...doc(), marks: undefined }), []);
});
