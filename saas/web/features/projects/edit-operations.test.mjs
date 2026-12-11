/**
 * G2.4.2-G2.4.4: trim, transcript correction/hide, crop and caption settings.
 *
 * These are pure functions over a document so they can be tested without a browser, and so the same rules the server
 * enforces (3-180 s, contiguous segments) are enforced before a request is ever made. A client that lets you build an
 * invalid document and then explains the 422 is a worse product than one that refuses the keystroke.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { trim, setHidden, correctWord, setCrop, setCaptionStyle, setLayout, cutGap, splitAt, mergeAt,
         totalUs, setOverlay, setAudio, OVERLAY_MAX_SIZE, LAYOUTS, MIN_SECONDS, MAX_SECONDS } from "./edit-operations.ts";

function doc(overrides = {}) {
  return {
    schema_version: 1,
    segments: [{ source_start_us: 10_000_000, source_end_us: 20_000_000, output_start_us: 0 }],
    captions: { hidden: [], text: {} },
    geometry: {},
    audio: {},
    overlay: null,
    source: {},
    ...overrides,
  };
}

test("trim moves both edges of a single segment", () => {
  const out = trim(doc(), 12_000_000, 18_000_000);
  assert.deepEqual(out.segments[0], { source_start_us: 12_000_000, source_end_us: 18_000_000, output_start_us: 0 });
});

test("trim refuses a clip shorter than the server minimum", () => {
  assert.throws(() => trim(doc(), 10_000_000, 11_000_000), /3/);
});

test("trim refuses a clip longer than the server maximum", () => {
  assert.throws(() => trim(doc(), 0, (MAX_SECONDS + 10) * 1_000_000), /180/);
});

test("trim refuses a reversed range", () => {
  assert.throws(() => trim(doc(), 18_000_000, 12_000_000));
});

test("trim keeps the minimum and maximum the same as the server", () => {
  assert.equal(MIN_SECONDS, 3);
  assert.equal(MAX_SECONDS, 180);
});

test("trimming a multi-segment document drops segments outside the range", () => {
  const multi = doc({ segments: [
    { source_start_us: 2_000_000, source_end_us: 5_000_000, output_start_us: 0 },
    { source_start_us: 8_000_000, source_end_us: 10_000_000, output_start_us: 3_000_000 },
    { source_start_us: 12_000_000, source_end_us: 15_000_000, output_start_us: 5_000_000 },
  ] });
  const out = trim(multi, 3_000_000, 9_000_000);
  assert.equal(out.segments.length, 2);
  // Output positions must be recomputed so they stay contiguous after the cut.
  assert.deepEqual(out.segments.map((s) => s.output_start_us), [0, 2_000_000]);
});

test("hiding a word adds it once, and unhiding removes it", () => {
  const hidden = setHidden(doc(), "w3", true);
  assert.deepEqual(hidden.captions.hidden, ["w3"]);
  assert.deepEqual(setHidden(hidden, "w3", true).captions.hidden, ["w3"], "idempotent");
  assert.deepEqual(setHidden(hidden, "w3", false).captions.hidden, []);
});

test("hiding leaves the segments untouched", () => {
  // Hide is a caption operation; the audio and the timeline must not move.
  const before = doc();
  const after = setHidden(before, "w3", true);
  assert.deepEqual(after.segments, before.segments);
});

test("correcting a word stores the replacement against its id", () => {
  const out = correctWord(doc(), "w5", "the");
  assert.equal(out.captions.text.w5, "the");
});

test("an empty correction removes the override rather than storing an empty string", () => {
  // An empty override would render as a blank word instead of falling back to the source text.
  const corrected = correctWord(doc(), "w5", "the");
  const cleared = correctWord(corrected, "w5", "   ");
  assert.equal("w5" in cleared.captions.text, false);
});

test("a correction never edits the transcript itself", () => {
  const out = correctWord(doc(), "w5", "the");
  assert.equal(out.source.transcript, undefined);
});

test("crop is stored as fractions and clamped to the frame", () => {
  const out = setCrop(doc(), { x: 0.1, y: 0.2, w: 0.8, h: 0.6 });
  assert.deepEqual(out.geometry.crop, { x: 0.1, y: 0.2, w: 0.8, h: 0.6 });
  assert.throws(() => setCrop(doc(), { x: 2, y: 0, w: 0.5, h: 0.5 }));
  assert.throws(() => setCrop(doc(), { x: 0, y: 0, w: 0, h: 0.5 }));
});

test("a caption style is stored and an empty one clears it", () => {
  const styled = setCaptionStyle(doc(), "bounce");
  assert.equal(styled.geometry.caption_style, "bounce");
  assert.equal(setCaptionStyle(styled, "").geometry.caption_style, undefined);
});

test("the layout is written to the document", () => {
  // Found while wiring the editor: the layout dropdown had no operation behind it, so choosing
  // "Full frame + blurred fill" changed a control and no document.
  const next = setLayout(doc(), "zoom");
  assert.equal(next.geometry.layout, "zoom");
});

test("a layout the renderer cannot draw is refused", () => {
  assert.throws(() => setLayout(doc(), "sepia"), /not a layout/);
});

test("the offered layouts are exactly the ones the renderer has", () => {
  // The dropdown is built from this list, so it can only ever offer something the engine can produce.
  assert.deepEqual([...LAYOUTS].sort(), ["blur", "crop", "gameplay", "zoom"]);
});

test("cutting a pause splits the clip into two pieces", () => {
  // This is what makes the transcript's pause chip real: the document carries two ranges and the renderer joins them.
  const next = cutGap(doc(), 13_000_000, 15_000_000);   // a 2 s silence in the middle of 10 - 20
  assert.equal(next.segments.length, 2);
  assert.deepEqual(next.segments.map((s) => [s.source_start_us, s.source_end_us]),
    [[10_000_000, 13_000_000], [15_000_000, 20_000_000]]);
});

test("the joined pieces are contiguous in output time", () => {
  const next = cutGap(doc(), 13_000_000, 15_000_000);
  assert.equal(next.segments[0].output_start_us, 0);
  assert.equal(next.segments[1].output_start_us,
    next.segments[0].source_end_us - next.segments[0].source_start_us);
});

test("cutting a pause removes exactly its length", () => {
  const before = 20_000_000 - 10_000_000;
  const next = cutGap(doc(), 13_000_000, 15_000_000);
  const after = next.segments.reduce((sum, s) => sum + (s.source_end_us - s.source_start_us), 0);
  assert.equal(before - after, 2_000_000);
});

test("a pause at the edge is refused, because that is a trim not a cut", () => {
  assert.throws(() => cutGap(doc(), 10_000_000, 12_000_000), /edge of the clip/);
  assert.throws(() => cutGap(doc(), 18_000_000, 20_000_000), /edge of the clip/);
});

test("a gap that would leave a clip too short is refused", () => {
  assert.throws(() => cutGap(doc(), 12_000_000, 19_800_000), /at least/);
});

test("splitting marks a place without changing what plays", () => {
  // G3.5.4. A split is a marking, not a cut: the segments must be untouched or the export would drop footage.
  const before = doc();
  const after = splitAt(before, 4_000_000);
  assert.deepEqual(after.segments, before.segments);
  assert.deepEqual(after.marks, [4_000_000]);
});

test("marks are kept in order however they arrive", () => {
  const once = splitAt(doc(), 6_000_000);
  const twice = splitAt(once, 2_000_000);
  assert.deepEqual(twice.marks, [2_000_000, 6_000_000]);
});

test("a split at either edge is refused", () => {
  // A mark at zero or at the end has nothing on one side, and could never be dragged.
  assert.throws(() => splitAt(doc(), 0), /away from the ends/);
  assert.throws(() => splitAt(doc(), 10_000_000), /away from the ends/);
});

test("two splits a frame apart are refused", () => {
  const once = splitAt(doc(), 4_000_000);
  assert.throws(() => splitAt(once, 4_050_000), /already a split/);
});

test("merging removes exactly the mark it names", () => {
  const twice = splitAt(splitAt(doc(), 2_000_000), 6_000_000);
  const merged = mergeAt(twice, 2_000_000);
  assert.deepEqual(merged.marks, [6_000_000]);
});

test("merging somewhere with no split is refused", () => {
  assert.throws(() => mergeAt(doc(), 5_000_000), /no split there/);
});

test("the total is summed from the segments", () => {
  // Not `end - start`: a document with a gap removed has segments that do not span one continuous range.
  const withGap = cutGap(doc(), 13_000_000, 15_000_000);
  assert.equal(totalUs(withGap), 8_000_000);
});

test("a text layer is clamped to what the server will accept", () => {
  // edl.py enforces the same bounds. A 422 after a creator has positioned their text is a bad trade for saving a few
  // lines of validation here.
  const next = setOverlay(doc(), { text: "Hello", x: 2, y: -1, size: 99, colour: "#ff0000",
                                   from_us: 0, to_us: 5_000_000 });
  assert.equal(next.overlay.x, 1, "x cannot leave the frame");
  assert.equal(next.overlay.y, 0);
  assert.equal(next.overlay.size, OVERLAY_MAX_SIZE);
  assert.equal(next.overlay.colour, "#FF0000", "a colour is normalised to upper case");
});

test("a text layer's time range is bounded by the clip", () => {
  const next = setOverlay(doc(), { text: "Hello", x: 0.5, y: 0.5, size: 0.08, colour: "#FFFFFF",
                                   from_us: 0, to_us: 99_000_000 });
  assert.equal(next.overlay.to_us, 10_000_000, "clamped to the clip's length, not stored past it");
});

test("an empty text layer is refused rather than stored blank", () => {
  assert.throws(() => setOverlay(doc(), { text: "   ", x: 0.5, y: 0.5, size: 0.08, colour: "#FFFFFF",
                                          from_us: 0, to_us: 1_000_000 }), /needs some text/);
});

test("a layer that ends before it starts is refused", () => {
  assert.throws(() => setOverlay(doc(), { text: "x", x: 0.5, y: 0.5, size: 0.08, colour: "#FFFFFF",
                                          from_us: 5_000_000, to_us: 1_000_000 }), /end after it starts/);
});

test("null removes the text layer", () => {
  const withText = setOverlay(doc(), { text: "x", x: 0.5, y: 0.5, size: 0.08, colour: "#FFFFFF",
                                       from_us: 0, to_us: 1_000_000 });
  assert.equal(setOverlay(withText, null).overlay, null);
});

test("a bad colour falls back rather than rendering black", () => {
  const next = setOverlay(doc(), { text: "x", x: 0.5, y: 0.5, size: 0.08, colour: "red",
                                   from_us: 0, to_us: 1_000_000 });
  assert.equal(next.overlay.colour, "#FFFFFF");
});

test("a fade is bounded so the server will accept it", () => {
  const next = setAudio(doc(), { fade_in_ms: 500, fade_out_ms: 500 });
  assert.deepEqual(next.audio, { fade_in_ms: 500, fade_out_ms: 500 });
});

test("two fades longer than the clip are refused", () => {
  // On a 10 s clip, 6 + 6 would leave no sound in the middle; edl.py refuses the same thing.
  assert.throws(() => setAudio(doc(), { fade_in_ms: 6000, fade_out_ms: 6000 }), /longer than the clip/);
});

test("a negative fade and a silly gain are refused", () => {
  assert.throws(() => setAudio(doc(), { fade_in_ms: -1 }), /cannot be negative/);
  assert.throws(() => setAudio(doc(), { gain_db: 40 }), /between -30 and \+12/);
});

test("clearing the fades clears the stored audio", () => {
  // Not `{fade_in_ms: 0}` left behind: the renderer treats an empty object as untouched audio.
  assert.deepEqual(setAudio(doc(), {}).audio, {});
});
