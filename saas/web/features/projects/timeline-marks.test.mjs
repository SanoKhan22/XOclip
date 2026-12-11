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

test("KNOWN GAP: a cut does not carry existing marks with the content they were placed on", () => {
  // Found while writing A1 and deliberately NOT fixed here, because fixing it is a change to what a split MEANS rather
  // than to how it is drawn.
  //
  // A mark is an OUTPUT instant (edit-operations.ts:198). Removing a gap renumbers the output timeline, and `cutGap`
  // does not rewrite `marks`. So the mark keeps its numeric value and silently comes to mean a different moment:
  // split at output 10 s of a 10..30 s clip (source 20 s), then cut source 18..22 s, and the mark still reads output
  // 10 s - which now lands on source 24 s, four seconds later than the creator put it. `trim` has the same shape.
  //
  // Pinned as it behaves today so the next reader finds the defect instead of rediscovering it, and so the day it is
  // fixed this test fails and points at the decision.
  const split = splitAt(doc(), 10_000_000);
  const cut = cutGap(split, 18_000_000, 22_000_000);
  const positions = markPositions(STRIP, cut);
  assert.equal(positions.length, 1);
  // Source 24 s in a 10..30 s strip = 0.70. It was placed on source 20 s = 0.50.
  assert.equal(positions[0].fraction.toFixed(3), "0.700");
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
