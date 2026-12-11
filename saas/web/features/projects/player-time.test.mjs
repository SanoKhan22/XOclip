/**
 * G3.2.2: mapping the edit document's window onto the proxy's timeline.
 *
 * The proxy is encoded from the CLIP's source window, so its t=0 is the clip start, not the source start. The edit
 * document can trim narrower than that, but never wider — the proxy does not contain those frames.
 *
 * Getting this wrong by one clip-start is invisible in the code and obvious on screen: the caption for the first second of
 * the clip shows words from the whole video.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { playWindow, sourceToProxy, proxyToSource, shouldStop, seekTarget,
         outputToSource, sourceToOutput, outputDurationUs, skipToAfterGap } from "./player-time.ts";
import { captionLines } from "./caption-painter.ts";
import { trim } from "./edit-operations.ts";

const doc = (startUs, endUs) => ({
  schema_version: 1,
  segments: [{ source_start_us: startUs, source_end_us: endUs, output_start_us: 0 }],
  captions: { hidden: [], text: {} },
  geometry: {}, audio: {}, overlay: null, source: {},
});

// The proxy covers the clip artifact's window: 3.93s -> 19.23s of the source.
const CLIP = { startUs: 3_930_000, endUs: 19_230_000 };

test("an untrimmed clip plays the whole proxy", () => {
  const w = playWindow(doc(CLIP.startUs, CLIP.endUs), CLIP);
  assert.equal(w.fromSeconds, 0);
  assert.equal(w.toSeconds, 15.3);
});

test("a trim inside the clip maps to proxy time, not source time", () => {
  // Source 5.93s is 2.00s into the proxy.
  const w = playWindow(doc(5_930_000, 12_230_000), CLIP);
  assert.equal(w.fromSeconds, 2);
  assert.equal(w.toSeconds, 8.3);
});

test("a trim narrower than the clip still starts at its own offset", () => {
  const w = playWindow(doc(4_000_000, 6_000_000), CLIP);
  assert.equal(w.fromSeconds, 0.07);
  assert.ok(Math.abs(w.toSeconds - 2.07) < 0.001);
});

test("a window wider than the proxy is clamped to what actually exists", () => {
  // The edit document cannot extend the clip, but a stale revision could name a wider range. Playing past the end of the
  // proxy would stall on a buffering spinner rather than fail, which is worse than clamping.
  const w = playWindow(doc(0, 60_000_000), CLIP);
  assert.equal(w.fromSeconds, 0);
  assert.equal(w.toSeconds, 15.3);
});

test("a window entirely outside the proxy is empty rather than negative", () => {
  const w = playWindow(doc(30_000_000, 40_000_000), CLIP);
  assert.equal(w.toSeconds, w.fromSeconds);
});

test("proxy time converts back to source time by adding the clip start", () => {
  assert.equal(sourceToProxy(5_930_000, CLIP), 2);
  assert.equal(proxyToSource(2, CLIP), 5_930_000);
});

test("the stop test is half-open, so the last frame is not shown twice", () => {
  const w = playWindow(doc(5_930_000, 12_230_000), CLIP);
  assert.equal(shouldStop(8.29, w), false);
  assert.equal(shouldStop(8.3, w), true, "at the end bound the clip is over");
});

test("the stop test does not fire before the window has started", () => {
  const w = playWindow(doc(5_930_000, 12_230_000), CLIP);
  assert.equal(shouldStop(0, w), false);
});

test("seeking into an untrimmed clip targets the proxy start", () => {
  assert.equal(seekTarget(doc(CLIP.startUs, CLIP.endUs), CLIP), 0);
});

test("seeking into a trimmed clip targets its own offset", () => {
  assert.equal(seekTarget(doc(5_930_000, 12_230_000), CLIP), 2);
});

test("a zero-length window is refused rather than producing an instant stop", () => {
  assert.throws(() => playWindow(doc(5_000_000, 5_000_000), CLIP));
});

// G3.2.2 corrected. The bug this covers: `documentRange` treated a multi-segment document as ONE continuous range from the
// first segment's start to the last segment's end. A clip with a removed gap therefore PLAYED the gap, while the export
// (studio/render.py::_join) correctly cut it. The preview showed footage the file would not contain, and captions appeared
// over words the creator had deliberately removed.
const GAPPED = {
  segments: [
    { source_start_us: 0, source_end_us: 3_000_000, output_start_us: 0 },
    { source_start_us: 8_000_000, source_end_us: 10_000_000, output_start_us: 3_000_000 },
  ],
};

test("the output timeline has no gap: segments are contiguous in output time", () => {
  // Worth stating because the wrong fix is tempting. Output time is continuous BY CONSTRUCTION - the gap exists in the
  // SOURCE, not in what the creator sees. Output 4.0s is inside the second piece and maps past the cut.
  assert.equal(outputToSource(GAPPED, 4_000_000), 9_000_000);
  // And nothing ever maps back into the removed source range.
  assert.equal(sourceToOutput(GAPPED, 5_000_000), null);
});

test("an output instant past the end maps to nothing", () => {
  assert.equal(outputToSource(GAPPED, 5_000_000), null, "the clip is 5s long, so 5.0s is its end");
});

test("an instant inside the first piece maps to itself", () => {
  assert.equal(outputToSource(GAPPED, 1_000_000), 1_000_000);
});

test("an instant in the second piece maps PAST the removed gap", () => {
  // Output 3.0s is the start of the second piece, which is source 8.0s - not source 3.0s. This is the mapping that was
  // broken: the old code treated the document as one range from 0 to 10.
  assert.equal(outputToSource(GAPPED, 3_000_000), 8_000_000);
  assert.equal(outputToSource(GAPPED, 3_500_000), 8_500_000);
});

test("the output is shorter than the source span when a gap is cut", () => {
  // 3s + 2s = 5s, not the 10s span from 0 to 10.
  assert.equal(outputDurationUs(GAPPED), 5_000_000);
});

test("source to output is the inverse, and null for cut footage", () => {
  assert.equal(sourceToOutput(GAPPED, 8_500_000), 3_500_000);
  assert.equal(sourceToOutput(GAPPED, 5_000_000), null, "source 5s was cut away");
});

test("a caption does not show over a removed gap", () => {
  // The words at source 4s and 6s were removed. They must not appear at any output instant.
  const words = [{ id: "a", w: "kept", s: 1.0, e: 1.4 }, { id: "b", w: "cut", s: 4.0, e: 4.4 }];
  const doc = { ...GAPPED, captions: { hidden: [], text: {} } };
  assert.equal(captionLines(doc, words, 4.0).length, 0, "nothing is said at source 4s");
  assert.equal(captionLines(doc, words, 1.0).length, 1, "but source 1s is in the clip");
});

test("a single-segment document is unchanged", () => {
  const one = { segments: [{ source_start_us: 0, source_end_us: 10_000_000, output_start_us: 0 }] };
  assert.equal(outputToSource(one, 2_000_000), 2_000_000);
  assert.equal(outputDurationUs(one), 10_000_000);
});

test("the player skips a removed gap instead of playing it", () => {
  // The proxy plays continuously and knows nothing about the cut. Without this the preview runs through the gap while the
  // export does not, because _join builds one trim per segment.
  assert.equal(skipToAfterGap(GAPPED, 4_000_000), 8_000_000, "source 4s was cut; jump to the next piece");
  assert.equal(skipToAfterGap(GAPPED, 1_000_000), null, "source 1s is inside the first piece");
  assert.equal(skipToAfterGap(GAPPED, 8_500_000), null, "source 8.5s is inside the second piece");
});

test("skipping lands on the next piece, not on the previous one's last frame", () => {
  // Landing on the boundary would show the last frame twice.
  assert.equal(skipToAfterGap(GAPPED, 3_000_000), 8_000_000);
});

test("a source before the first piece jumps to its start", () => {
  const doc = { segments: [{ source_start_us: 5_000_000, source_end_us: 10_000_000, output_start_us: 0 }] };
  assert.equal(skipToAfterGap(doc, 1_000_000), 5_000_000);
});

test("past the last piece there is nowhere to jump", () => {
  assert.equal(skipToAfterGap(GAPPED, 15_000_000), null);
});

test("trimming a gapped document keeps its parts", () => {
  // The bug this guards: the length control drove `trim()` with `segments[0]`'s far edge as the end. On a document with a
  // removed gap that rebuilt it as ONE segment spanning both pieces - silently undoing the creator's cut.
  const trimmed = trim(GAPPED, 0, 10_000_000);
  assert.equal(trimmed.segments.length, 2, "the cut must survive a trim that touches neither piece");
  assert.deepEqual(trimmed.segments.map((s) => s.output_start_us), [0, 3_000_000]);
});

test("a trim that narrows both pieces keeps them both", () => {
  const trimmed = trim(GAPPED, 500_000, 9_000_000);
  assert.equal(trimmed.segments.length, 2);
  // Output offsets are re-derived, so they stay contiguous after the first piece shrank.
  assert.equal(trimmed.segments[0].output_start_us, 0);
  assert.equal(trimmed.segments[1].output_start_us, trimmed.segments[0].source_end_us - trimmed.segments[0].source_start_us);
});

test("a trim that removes one piece entirely leaves the other", () => {
  // Cutting the second piece away must leave a one-segment document, not two with an empty one.
  const trimmed = trim(GAPPED, 0, 3_000_000);
  assert.equal(trimmed.segments.length, 1);
  assert.equal(trimmed.segments[0].source_start_us, 0);
  assert.equal(trimmed.segments[0].source_end_us, 3_000_000);
});

test("the clip's displayed length is the played length, not the span", () => {
  // 3s + 2s = 5s, not the 10s from the first start to the last end - which is what the old control showed.
  assert.equal(outputDurationUs(GAPPED), 5_000_000);
  const span = GAPPED.segments[1].source_end_us - GAPPED.segments[0].source_start_us;
  assert.equal(span, 10_000_000, "and the span is deliberately different, so the two cannot be confused");
});
