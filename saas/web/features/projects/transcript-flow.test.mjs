/**
 * The transcript's shape, tested without a DOM.
 *
 * The reference draws running text with a grey chip wherever the speaker paused (`0.59s`). The chip is information, not a
 * button: removing a gap from the middle of a clip needs the export to join two pieces of source, and the export refuses
 * that today. A chip that looked pressable and did nothing would be worse than one that reports the gap.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAUSE_FLOOR, clipTranscript, isSpoken, pauseLabel, transcriptFlow } from "./transcript-flow.ts";

const W = (id, w, s, e) => ({ id, w, s, e });

test("words come through in time order even if the input is not", () => {
  const flow = transcriptFlow([W("b", "second", 2, 2.4), W("a", "first", 0, 0.4)]);
  assert.deepEqual(flow.filter((i) => i.kind === "word").map((i) => i.word.id), ["a", "b"]);
});

test("a short gap is speech rhythm and gets no chip", () => {
  const flow = transcriptFlow([W("a", "one", 0, 0.5), W("b", "two", 0.6, 1.0)]);
  assert.equal(flow.filter((i) => i.kind === "pause").length, 0);
});

test("a long gap becomes a pause chip carrying its length", () => {
  const flow = transcriptFlow([W("a", "one", 0, 0.5), W("b", "two", 1.09, 1.5)]);
  const pauses = flow.filter((i) => i.kind === "pause");
  assert.equal(pauses.length, 1);
  assert.ok(Math.abs(pauses[0].seconds - 0.59) < 1e-9);
});

test("the chip sits between the two words it separates", () => {
  const flow = transcriptFlow([W("a", "one", 0, 0.5), W("b", "two", 1.09, 1.5)]);
  assert.deepEqual(flow.map((i) => i.kind), ["word", "pause", "word"]);
});

test("the threshold is the documented one", () => {
  // Lowered from 0.35 to 0.15 (DG3.5): at 0.35 every pause on real fast-paced material was hidden, and the largest
  // inter-word gap measured across one project's six clips was 0.34 s - so the transcript offered no usable chip.
  assert.equal(PAUSE_FLOOR, 0.15);
});

test("a gap exactly at the threshold is shown", () => {
  const flow = transcriptFlow([W("a", "one", 0, 0.5), W("b", "two", 0.85, 1.2)]);
  assert.equal(flow.filter((i) => i.kind === "pause").length, 1);
});

test("no trailing chip after the last word", () => {
  const flow = transcriptFlow([W("a", "only", 0, 0.5)]);
  assert.deepEqual(flow.map((i) => i.kind), ["word"]);
});

test("the chip carries both edges of the silence, so it can be cut", () => {
  const flow = transcriptFlow([W("a", "one", 1, 1.5), W("b", "two", 2.09, 2.5)]);
  const pause = flow.find((i) => i.kind === "pause");
  assert.ok(Math.abs(pause.at - 1.5) < 1e-9, "starts where the word ended");
  assert.ok(Math.abs(pause.until - 2.09) < 1e-9, "ends where the next word starts");
});

test("a word is spoken once the playhead reaches its end", () => {
  const word = W("a", "one", 1, 2);
  assert.equal(isSpoken(word, null), false, "no playhead yet means nothing is marked");
  assert.equal(isSpoken(word, 1.5), false);
  assert.equal(isSpoken(word, 2), true);
  assert.equal(isSpoken(word, 3), true);
});

test("a pause reads as seconds with two decimals", () => {
  assert.equal(pauseLabel(0.59), "0.59s");
  assert.equal(pauseLabel(1), "1.00s");
});

test("a clip's transcript is only the words inside its own range", () => {
  // The owner's rule: "if the clip is 20sec we will only show that transcript". A clip is a window on the source, so the
  // panel must show the window and not the paragraph around it.
  const words = [
    W("a", "before", 0.0, 0.9), W("b", "inside", 1.0, 1.5), W("c", "more", 1.6, 2.0),
    W("d", "after", 2.1, 2.9),
  ];
  assert.equal(clipTranscript(words, { start: 1.0, end: 2.05 }), "inside more");

  // No window means the whole transcript, which is what an unfiltered source should read as.
  assert.equal(clipTranscript(words, undefined), "before inside more after");
  assert.equal(clipTranscript([], { start: 0, end: 9 }), "");
});

test("a word straddling the clip edge is kept, and a word fully outside is not", () => {
  // A clip that starts mid-sentence would otherwise open with a fragment missing its first word, which reads as a
  // transcription error rather than a cut. The boundary test is on the word's END for the start and its START for the end.
  const words = [
    W("a", "halfway", 0.5, 1.4),   // starts before 1.0, ends after it -> kept
    W("b", "gone", 0.0, 0.9),      // ends before 1.0 -> dropped
    W("c", "straddles", 2.9, 3.6), // starts before 3.0, ends after -> kept
    W("d", "later", 3.4, 4.0),     // starts after 3.0 -> dropped
  ];
  assert.equal(clipTranscript(words, { start: 1.0, end: 3.0 }), "halfway straddles");
});
