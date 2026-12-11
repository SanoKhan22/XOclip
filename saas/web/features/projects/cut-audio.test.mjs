/**
 * DG3.6 — cutting a silence must not silence the clip.
 *
 * The owner, live: after clicking a silence cut "the entire video became muted/silent during playback (even though the
 * spoken words are still there)".
 *
 * What this file pins is the half of that which is checkable without a speaker: after ONE short cut inside a 15 s clip,
 * the document must still describe almost all of the original audio, every remaining segment must be non-empty, and the
 * output timeline must stay contiguous so the player never seeks into a hole it did not create.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cutGap } from "./edit-operations.ts";
import { outputDurationUs, piecesOf, skipToAfterGap } from "./player-time.ts";

const START = 137_220_000;
const END = 152_610_000;              // 15.39 s of source
const DOC = {
  schema_version: 1,
  segments: [{ source_start_us: START, source_end_us: END, output_start_us: 0 }],
  captions: { hidden: [], text: {} },
  geometry: {},
  audio: { fade_in_ms: 1500, fade_out_ms: 1000, gain_db: 0 },
  overlay: null,
  source: {},
};
const seconds = (us) => us / 1_000_000;

test("a 0.3 s cut inside a 15 s clip keeps ~15.09 s of playable audio", () => {
  // A 0.2-0.4 s pause, exactly as the owner described.
  const cut = cutGap(DOC, 140_000_000, 140_300_000);
  assert.equal(seconds(outputDurationUs(cut)).toFixed(2), "15.09",
    "cutting 0.3 s from 15.39 s must leave 15.09 s, not silence");
  assert.equal(cut.segments.length, 2);
});

test("every surviving segment is non-empty and they are contiguous in output", () => {
  // An empty or overlapping segment is how a player ends up seeking forever, which sounds like silence.
  const cut = cutGap(DOC, 140_000_000, 140_300_000);
  let expectedOutputStart = 0;
  for (const [index, piece] of piecesOf(cut).entries()) {
    assert.ok(piece.endUs > piece.startUs, `segment ${index} is empty`);
    assert.equal(piece.outputStartUs, expectedOutputStart,
      `segment ${index} must start where the previous one ended`);
    expectedOutputStart = piece.outputEndUs;
  }
});

test("the cut removes only the gap, not any of the speech around it", () => {
  const cut = cutGap(DOC, 140_000_000, 140_300_000);
  const covered = cut.segments.map((s) => [s.source_start_us, s.source_end_us]);
  assert.deepEqual(covered, [[START, 140_000_000], [140_300_000, END]]);
  // Every microsecond outside the gap is still described by some segment.
  const kept = cut.segments.reduce((t, s) => t + (s.source_end_us - s.source_start_us), 0);
  assert.equal(kept, (END - START) - 300_000);
});

test("the audio settings survive the cut, so the clip is not left without a level", () => {
  const cut = cutGap(DOC, 140_000_000, 140_300_000);
  assert.deepEqual(cut.audio, DOC.audio);
  // gain_db absent means 0 dB, never a mute. A `-30` would be the mute floor.
  assert.notEqual(cut.audio.gain_db, -30);
});

test("the player skips the removed gap once and then stays inside a segment", () => {
  // `skipToAfterGap` must return a jump for the hole and null either side of it. If it kept returning a jump the player
  // would seek every frame and the audio would restart forever - which is what "silent" looks like.
  const cut = cutGap(DOC, 140_000_000, 140_300_000);
  assert.equal(skipToAfterGap(cut, 139_000_000), null, "before the gap: nothing to skip");
  const jump = skipToAfterGap(cut, 140_150_000);
  assert.equal(jump, 140_300_000, "inside the gap: jump to the far side");
  assert.equal(skipToAfterGap(cut, 145_000_000), null, "after the gap: nothing to skip");
});
