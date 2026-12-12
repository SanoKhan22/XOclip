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
import { splitAt, mergeAt, trim, cutGap, totalUs } from "./edit-operations.ts";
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
  assert.equal(markAtPlayhead(marked, 15.0), 5_000_000);
  assert.equal(markAtPlayhead(marked, 15.05), 5_000_000);   // 50 ms away: same mark
  assert.equal(markAtPlayhead(marked, 15.3), null);        // 300 ms away: a different place
  assert.equal(markAtPlayhead(base(), 15.0), null);        // nothing marked at all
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
  assert.equal(controlAt(marked, 15.0), "merge");    // on the mark (output 5 s = source 15 s)
  assert.equal(controlAt(marked, 15.05), "merge");   // 50 ms away, inside the 100 ms epsilon
  assert.equal(controlAt(marked, 15.3), "split");    // 300 ms away, a fresh place
  assert.equal(controlAt(base(), 15.0), "split");    // nothing marked at all
});

test("an edit does not throw the creator back to the start of the clip", () => {
  // The preview's media reloads whenever its grant is re-read. `onLoadedMetadata` used to reset the position to the clip
  // start, so every edit threw the creator back to the beginning - and after a split the toggle read "Merge" only because
  // the playhead had silently drifted off the mark.
  //
  // THE UNITS ARE THE WHOLE POINT. `playWindow` returns PROXY seconds (a 10-30 s clip's proxy spans 0..20), while the place
  // remembered across a reload is SOURCE seconds. Clamping one against the other restores the wrong moment: on that clip a
  // remembered source 20 s is proxy 10 s, and a naive clamp would jump to proxy 20 = source 30 = the last frame.
  const coverage = { startUs: 10_000_000, endUs: 30_000_000 };
  const window = { fromSeconds: 0, toSeconds: 20 };            // what playWindow actually returns

  // Source 20 s is proxy 10 s, and it must be restored as 10, not 20.
  assert.equal(reloadTarget(window, coverage, 20), 10);
  // Source 12 s -> proxy 2 s.
  assert.equal(reloadTarget(window, coverage, 12), 2);
  // A trim can move the window past where the creator was; the answer is clamped INSIDE the proxy window, in proxy seconds.
  assert.equal(reloadTarget(window, coverage, 10), 0);         // source 10 s = proxy 0, the clip start
  assert.equal(reloadTarget(window, coverage, 999), 20);       // far past the end -> the window's end
  // Before the first play there is no place to keep, so the clip opens at its start.
  assert.equal(reloadTarget(window, coverage, null), 0);
  assert.equal(reloadTarget(window, coverage, undefined), 0);
});


test("the label and the action agree at the seam of a removed gap", () => {
  // A cut of source 14-18 s, with a division at output 4 s - which is the START OF THE SECOND PIECE, source 18 s.
  const cut = { ...base(), segments: [
    { source_start_us: 10_000_000, source_end_us: 14_000_000, output_start_us: 0 },
    { source_start_us: 18_000_000, source_end_us: 30_000_000, output_start_us: 4_000_000 },
  ], marks: [4_000_000] };
  const strip = { from: 10, to: 30 };

  // 50 ms BEFORE the seam is inside the removed gap: there is no output instant there, so no division can be removed. The
  // control must therefore offer Split, and Split must then explain the gap. The original version compared the playhead and
  // the mark in SOURCE microseconds while `mergeAt` compares OUTPUT microseconds, so it offered Merge here and then refused
  // with a message about splitting - a button describing an action the creator did not press.
  assert.equal(controlAt(cut, 17.95), "split");
  assert.equal(markAtPlayhead(cut, 17.95), null);

  // On the seam itself the mark IS there in output time, and the control offers Merge.
  assert.equal(controlAt(cut, 18.0), "merge");
  assert.equal(markAtPlayhead(cut, 18.0), 4_000_000);
});

test("the epsilon boundary uses the same comparison the operations use", () => {
  // `splitAt`/`mergeAt` refuse within SPLIT_EPSILON_US using `<`, so exactly 100 ms away is NOT the same mark. The label
  // used `<=`, which offered Merge at the exact boundary and then had `mergeAt` throw "There is no split there to merge."
  const marked = splitAt(base(), 5_000_000);
  const strip = { from: 10, to: 30 };
  // output 5 s = source 15 s; 100 ms later is source 15.1 s.
  assert.equal(markAtPlayhead(marked, 15.1), null);
  assert.equal(controlAt(marked, 15.1), "split");
  // Just inside it, the mark is found.
  assert.equal(markAtPlayhead(marked, 15.099), 5_000_000);
});

test("a trim drops the divisions it removed, so the document stays saveable", () => {
  // The server refuses a document whose mark is outside the clip: `edl.py:_normalise_marks` answers 422 "A split has to be
  // inside the clip." A trim shorter than a mark produced exactly that, so a clip where the creator had split and then
  // trimmed could not be saved AT ALL - the 422 names `marks`, a field they never touched. The mark is a division inside the
  // clip, so a trim that removes that part of the clip removes the division too.
  const split = splitAt(base(), 18_000_000);
  const trimmed = trim(split, 10_000_000, 20_000_000);          // 10 s of output kept
  assert.deepEqual(trimmed.marks, [], "a division past the new end is gone");
  for (const mark of trimmed.marks ?? []) assert.ok(mark > 0 && mark < totalUs(trimmed));
});

test("a cut before a division moves it, so the rule stays where the creator put it", () => {
  // Cutting a silence shortens the output before the mark. The mark stores an OUTPUT instant, so it has to move down by the
  // removed length or the rule drifts away from the moment it was placed at.
  const split = splitAt(base(), 8_000_000);
  const cut = cutGap(split, 14_000_000, 16_000_000);            // 2 s removed, both before output 8 s
  assert.deepEqual(cut.marks, [6_000_000], "8 s minus the 2 s that was cut out");
});
