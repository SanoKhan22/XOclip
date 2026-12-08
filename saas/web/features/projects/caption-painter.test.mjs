/**
 * G3.2.1: which words are on screen at a given moment.
 *
 * This is the function that makes hiding a word actually remove it. It reads the G2 document (hidden words, corrections)
 * and answers "what should the caption say right now". No canvas, no DOM: the decision is testable on its own, which is
 * what lets the painter stay a thin drawing loop.
 *
 * Times are microseconds in the SOURCE, matching the edit document. The caller converts to output time with the time map
 * that G2.3.3 already built; this file must not duplicate that mapping.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { wordsAt, captionLines, CAPTION_WINDOW_US } from "./caption-painter.ts";

const doc = (over = {}) => ({
  schema_version: 1,
  segments: [{ source_start_us: 3_930_000, source_end_us: 19_230_000, output_start_us: 0 }],
  captions: { hidden: [], text: {} },
  geometry: {},
  audio: {},
  overlay: null,
  source: {},
  ...over,
});

const words = [
  { id: "w1", w: "An", s: 4.08, e: 4.3 },
  { id: "w2", w: "octopus", s: 4.32, e: 4.9 },
  { id: "w3", w: "has", s: 5.12, e: 5.34 },
  { id: "w4", w: "three", s: 5.36, e: 5.6 },
  { id: "w5", w: "hearts,", s: 5.6, e: 6.3 },
];

test("words in the window are shown", () => {
  const shown = wordsAt(doc(), words, 5.4);
  assert.deepEqual(shown.map((w) => w.id), ["w4"]);
});

test("a hidden word is excluded entirely", () => {
  // The whole point of G3.2.1: this is what makes hide visible.
  const shown = wordsAt(doc({ captions: { hidden: ["w4"], text: {} } }), words, 5.4);
  assert.deepEqual(shown.map((w) => w.id), []);
});

test("hiding does not shift the times of the words that remain", () => {
  // Hide is a caption operation; the audio does not move.
  const shown = wordsAt(doc({ captions: { hidden: ["w3"], text: {} } }), words, 5.4);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].s, 5.36);
});

test("a correction replaces the displayed text but not the id", () => {
  const shown = wordsAt(doc({ captions: { hidden: [], text: { w2: "octopuses" } } }), words, 4.5);
  assert.equal(shown[0].w, "octopuses");
  assert.equal(shown[0].id, "w2");
});

test("a blank correction falls back to the transcript text", () => {
  const shown = wordsAt(doc({ captions: { hidden: [], text: { w2: "   " } } }), words, 4.5);
  assert.equal(shown[0].w, "octopus");
});

test("a word is visible from its start and not before", () => {
  assert.equal(wordsAt(doc(), words, 5.35).length, 0);
  assert.equal(wordsAt(doc(), words, 5.36).length, 1);
});

test("a word stays visible up to but not including its end", () => {
  // Half-open, matching the edit document's own convention.
  assert.equal(wordsAt(doc(), words, 5.6).filter((w) => w.id === "w4").length, 0);
});

test("the caption window is bounded, so one word does not caption a whole clip", () => {
  // Without a window the line would accumulate every word already spoken.
  assert.ok(CAPTION_WINDOW_US > 0 && CAPTION_WINDOW_US <= 6_000_000);
});

test("the line is built from the words inside the window, in order", () => {
  // At 5.50s "hearts," has not begun (it starts at 5.60), so it must NOT appear: a caption that shows unspoken words is
  // ahead of the audio.
  const line = captionLines(doc(), words, 5.5);
  assert.equal(line.length, 1);
  assert.equal(line[0].text, "An octopus has three");
});

test("a word appears the moment it begins, and not one frame earlier", () => {
  assert.doesNotMatch(captionLines(doc(), words, 5.59)[0].text, /hearts/);
  assert.match(captionLines(doc(), words, 5.6)[0].text, /hearts/);
});

test("an all-hidden window produces no line rather than an empty caption", () => {
  const line = captionLines(doc({ captions: { hidden: words.map((w) => w.id), text: {} } }), words, 5.5);
  assert.deepEqual(line, []);
});

test("times outside every segment produce nothing", () => {
  assert.deepEqual(wordsAt(doc(), words, 100), []);
});

test("a word exactly at the clip start is included", () => {
  const shown = wordsAt(doc(), words, 3.93);
  assert.deepEqual(shown, []);
  const shownAtFirst = wordsAt(doc(), [{ id: "z", w: "start", s: 3.93, e: 4.0 }], 3.93);
  assert.equal(shownAtFirst.length, 1);
});
