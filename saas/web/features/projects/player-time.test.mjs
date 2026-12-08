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
import { playWindow, sourceToProxy, proxyToSource, shouldStop, seekTarget } from "./player-time.ts";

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
