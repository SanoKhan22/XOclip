/**
 * Transcript search, tested without a browser (Goals.md G3.5.6).
 *
 * The rules that matter are about matching: punctuation in ASR output, multi-word phrases crossing a line break, and the
 * same word appearing many times. All answerable here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchingIndices, normalise, searchTranscript } from "./transcript-search.ts";

const W = (id, w, s, e) => ({ id, w, s, e });
const WORDS = [
  W("w0", "Why", 0.0, 0.3), W("w1", "octopuses", 0.35, 0.9), W("w2", "can", 1.0, 1.2),
  W("w3", "only", 1.3, 1.5), W("w4", "swim", 1.6, 1.9), W("w5", "a", 2.0, 2.1),
  W("w6", "little.", 2.2, 2.7), W("w7", "Octopuses", 4.0, 4.5), W("w8", "are", 4.6, 4.8),
  W("w9", "clever", 4.9, 5.4),
];

function doc(overrides = {}) {
  return {
    schema_version: 1,
    segments: [{ source_start_us: 0, source_end_us: 10_000_000, output_start_us: 0 }],
    captions: { hidden: [], text: {} },
    geometry: {},
    audio: {},
    overlay: null,
    source: {},
    ...overrides,
  };
}

test("a query is case-insensitive", () => {
  assert.equal(matchingIndices(WORDS, "OCTOPUSES").length, 2);
});

test("trailing punctuation in the transcript does not stop a match", () => {
  // ASR writes "little." and nobody types the full stop.
  assert.deepEqual(matchingIndices(WORDS, "little"), [6]);
});

test("a single word matches as a prefix", () => {
  // Typing "octo" in a search box should narrow as you type; exact-only matching feels broken on the first keystroke.
  assert.deepEqual(matchingIndices(WORDS, "octo"), [1, 7]);
});

test("a multi-word query matches a phrase, not words scattered apart", () => {
  assert.deepEqual(matchingIndices(WORDS, "can only"), [2, 3]);
  // "only little" is not a phrase in this transcript: "a" sits between them.
  assert.deepEqual(matchingIndices(WORDS, "only little"), []);
});

test("every word of a phrase is reported so the whole run can be highlighted", () => {
  const hits = searchTranscript(doc(), WORDS, "swim a little");
  assert.deepEqual(hits.map((h) => h.index), [4, 5, 6]);
});

test("the same word found twice is two hits", () => {
  const hits = searchTranscript(doc(), WORDS, "octopuses");
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map((h) => h.start), [0.35, 4.0]);
});

test("an empty query finds nothing rather than everything", () => {
  // Returning every word would make an empty box look like a full highlight of the transcript.
  assert.deepEqual(matchingIndices(WORDS, ""), []);
  assert.deepEqual(matchingIndices(WORDS, "   "), []);
});

test("a hit carries its source times, so clicking can seek", () => {
  const [hit] = searchTranscript(doc(), WORDS, "swim");
  assert.equal(hit.start, 1.6);
  assert.equal(hit.end, 1.9);
});

test("a corrected word is searched by what the creator typed", () => {
  // If the transcript says "octopuss" and it was corrected to "octopus", searching the correction must find it - matching
  // the raw ASR text would report no results for a word that is plainly on screen.
  const words = [W("w0", "octopuss", 0, 0.5), W("w1", "clever", 1, 1.5)];
  const hits = searchTranscript(doc({ captions: { hidden: [], text: { w0: "octopus" } } }), words, "octopus");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "octopus");
  // And the original misspelling no longer matches, because it is not what the transcript shows.
  assert.equal(searchTranscript(doc({ captions: { hidden: [], text: { w0: "octopus" } } }), words, "octopuss").length, 0);
});

test("a hidden word is still searchable", () => {
  // A creator who removed a word needs to find it again to put it back.
  const hits = searchTranscript(doc({ captions: { hidden: ["w4"], text: {} } }), WORDS, "swim");
  assert.equal(hits.length, 1);
});

test("an apostrophe does not have to be typed", () => {
  const words = [W("a", "don't", 0, 1), W("b", "panic", 1, 2)];
  assert.equal(matchingIndices(words, "dont").length, 1);
  assert.equal(matchingIndices(words, "don't").length, 1);
});

test("a curly apostrophe is the same as a straight one", () => {
  const words = [W("a", "don\u2019t", 0, 1)];
  assert.equal(matchingIndices(words, "don't").length, 1);
});

test("normalising strips punctuation but keeps letters", () => {
  assert.equal(normalise("Octopus,"), "octopus");
  assert.equal(normalise("don\u2019t"), "don't");
});
