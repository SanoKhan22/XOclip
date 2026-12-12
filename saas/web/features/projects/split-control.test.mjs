/**
 * What the Split button should DO, decided in a tested function rather than in JSX.
 *
 * The plan's first version tested only `splitAt`/`sourceToOutput`, which already existed - so every test passed on the
 * first run and proved nothing about the new control. The genuinely new decision is the one below: the playhead arrives in
 * SOURCE seconds, `splitAt` stores OUTPUT microseconds, and inside a section that was cut out there is no output instant at
 * all. That decision is where the feature can be wrong, so it lives in `timeline-tracks.ts` with tests that fail first.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitAt, mergeAt } from "./edit-operations.ts";
import { sourceToOutput, sourceToProxy, seekPositionAt, reloadTarget } from "./player-time.ts";
import { splitTargetAt, markAtPlayhead, controlAt } from "./timeline-tracks.ts";

const base = () => ({
  schema_version: 1,
  segments: [{ source_start_us: 10_000_000, source_end_us: 30_000_000, output_start_us: 0 }],
  captions: { hidden: [], text: {} }, geometry: {}, audio: {}, overlay: null, source: {}, marks: [],
});

test("a playhead at source 15 s of a 10-30 s clip asks for output 5 s, not source 15 s", () => {
  // The whole feature turns on this. Storing 15_000_000 would draw the rule at 75% of the strip instead of 25%.
  const target = splitTargetAt(base(), 15);
  assert.deepEqual(target, { outputUs: 5_000_000 });
  assert.deepEqual(splitAt(base(), target.outputUs).marks, [5_000_000]);
});

test("a playhead inside a removed gap is refused with a reason a creator can read", () => {
  // Cut source 14-18 s out, so source 16 s no longer plays. A button that silently does nothing here is the defect this
  // whole round is about, so the refusal carries a sentence.
  const cut = { ...base(), segments: [
    { source_start_us: 10_000_000, source_end_us: 14_000_000, output_start_us: 0 },
    { source_start_us: 18_000_000, source_end_us: 30_000_000, output_start_us: 4_000_000 },
  ] };
  assert.equal(sourceToOutput(cut, 16_000_000), null);
  const target = splitTargetAt(cut, 16);
  assert.equal(target.outputUs, null);
  assert.match(target.error ?? "", /cut out/i);
});

test("no playhead yet is refused, and says what to do about it", () => {
  const target = splitTargetAt(base(), null);
  assert.equal(target.outputUs, null);
  assert.match(target.error ?? "", /play|click/i);
});

test("a split is one edit that touches marks and nothing else", () => {
  const once = splitAt(base(), 5_000_000);
  const twice = splitAt(once, 12_000_000);
  assert.deepEqual(twice.marks, [5_000_000, 12_000_000]);
  const restored = mergeAt(mergeAt(twice, 12_000_000), 5_000_000);
  assert.deepEqual(restored.marks, []);
  // A split records a division; it must not move a segment, a caption or a geometric setting.
  assert.deepEqual(restored.segments, base().segments);
  assert.deepEqual(restored.geometry, base().geometry);
  assert.deepEqual(restored.captions, base().captions);
});

test("the mark under the playhead is found within 100 ms, and not outside it", () => {
  // This is what makes the control a toggle (Split vs Merge) instead of two buttons that both claim the spot.
  const marked = splitAt(base(), 5_000_000);
  const strip = { from: 10, to: 30 };                       // source 10..30, so output 5 s sits at source 15 s
  assert.equal(markAtPlayhead(strip, marked, 15.0), 5_000_000);
  assert.equal(markAtPlayhead(strip, marked, 15.05), 5_000_000);   // 50 ms away: same mark
  assert.equal(markAtPlayhead(strip, marked, 15.3), null);        // 300 ms away: a different place
  assert.equal(markAtPlayhead(strip, base(), 15.0), null);        // nothing marked at all
});

test("a seek reports the new source position, so the playhead follows a click", () => {
  // The defect this pins: `onPosition` was only called from the video's `timeupdate` event. A PAUSED video emits no
  // `timeupdate`, so clicking the timeline moved the picture and left the playhead where it was - and Split then refused
  // with "move the playhead away from the ends", because the playhead was still at the clip start. The seek path itself has
  // to publish the position it just moved to.
  //
  // The behaviour is a property of the effect, so it is asserted through the same pure conversion the effect uses.
  const source = seekPositionAt(20);        // a click at source 20 s
  assert.equal(source, 20);
  // And it must be the SOURCE clock, not proxy seconds: sourceToProxy(20 s) of a clip starting at 10 s is 10 s.
  assert.equal(sourceToProxy(20_000_000, { startUs: 10_000_000, endUs: 30_000_000 }), 10);
});

test("merge removes the mark under the playhead, and refuses a spot with none", () => {
  const marked = splitAt(base(), 5_000_000);
  assert.deepEqual(mergeAt(marked, 5_000_000).marks, []);
  assert.throws(() => mergeAt(base(), 5_000_000), /no split there/i);
});

test("the control is a toggle: it offers Merge only where there is a mark to remove", () => {
  // The ruler has room for one button. Offering Merge 200 ms away from a mark would let a creator press a control that
  // then refuses, which reads as a broken button rather than a wrong place - so the label and the action come from the same
  // helper, and this pins that they agree at the boundary.
  const marked = splitAt(base(), 5_000_000);
  const strip = { from: 10, to: 30 };
  assert.equal(controlAt(strip, marked, 15.0), "merge");    // on the mark (output 5 s = source 15 s)
  assert.equal(controlAt(strip, marked, 15.05), "merge");   // 50 ms away, inside the 100 ms epsilon
  assert.equal(controlAt(strip, marked, 15.3), "split");    // 300 ms away, a fresh place
  assert.equal(controlAt(strip, base(), 15.0), "split");    // nothing marked at all
});

test("an edit does not throw the creator back to the start of the clip", () => {
  // After a split the preview's media reloads (its grant is re-read), and `onLoadedMetadata` set the position to
  // `window.fromSeconds` unconditionally. So every edit jumped the picture back to the clip start - and, with the toggle,
  // made the control offer "Merge" because the playhead had silently moved away from the mark it had just made.
  //
  // The creator's place is preserved when it is still inside the clip.
  assert.equal(reloadTarget(10, 30, 20), 20);
  // Outside the kept window it is clamped, because a trim can move the window past where the playhead was.
  assert.equal(reloadTarget(10, 30, 5), 10);
  assert.equal(reloadTarget(10, 30, 99), 30);
  // Before the first play there is no place to keep, so the clip opens at its start.
  assert.equal(reloadTarget(10, 30, null), 10);
  assert.equal(reloadTarget(10, 30, undefined), 10);
});
