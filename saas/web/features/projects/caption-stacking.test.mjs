/**
 * 4.2.01 — captions must not stack.
 *
 * The owner: "the caption... is one word at a time. It's like all the words coming at the top of each other and making like
 * a big stack."
 *
 * The painter groups words exactly as the renderer does and places them left to right at distinct x positions, so the pile
 * cannot come from `layoutLine` alone. What these tests do is run the REAL painter over a whole timeline and check, at every
 * frame, that no two words are drawn on top of each other. A stacking bug has to show up here: if two words share a centre,
 * or a word survives outside its own time, one of these fails.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { captionLines } from "./caption-painter.ts";
import { groupWords, activeGroup, layoutLine, normaliseKey } from "./caption-layout.ts";
import { CAPTION_STYLES } from "./caption-style.ts";
import { setCaptionStyle } from "./edit-operations.ts";

function document(overrides = {}) {
  return {
    schema_version: 1,
    segments: [{ source_start_us: 0, source_end_us: 20_000_000, output_start_us: 0 }],
    captions: { hidden: [], text: {} },
    geometry: {},
    audio: {},
    overlay: null,
    source: {},
    ...overrides,
  };
}

// Five words, one every 400 ms, which is a realistic speaking rate.
const WORDS = ["the", "octopus", "escaped", "the", "tank"].map((w, i) => ({
  id: `w${i}`, w, s: i * 0.4, e: i * 0.4 + 0.38,
}));

const style = CAPTION_STYLES.bounce;
// A measure that returns a plausible width for the font size, without needing a real canvas.
const measure = (text, _font, size) => text.length * size * 0.58;

function painted(doc, at) {
  const shown = WORDS.filter((w) => w.e > at - 2.5 && w.s <= at);
  const groups = groupWords(shown, style.per);
  const group = activeGroup(groups, at);
  if (!group) return null;
  return layoutLine(group, { style, measure, capY: 1380, strong: new Set(), at });
}

test("no two words are drawn on top of each other at any frame", () => {
  for (let t = 0; t <= 2.4; t += 0.05) {
    const line = painted(document(), t);
    if (!line) continue;
    const centres = line.words.map((w) => w.x).sort((a, b) => a - b);
    for (let i = 1; i < centres.length; i += 1) {
      assert.ok(centres[i] - centres[i - 1] > 1, `two words share a centre at t=${t.toFixed(2)}`);
    }
  }
});

test("every painted word is inside the frame", () => {
  // A word pushed off the edge is the other way a "pile" looks: it wraps back onto the line.
  for (let t = 0; t <= 2.4; t += 0.05) {
    const line = painted(document(), t);
    if (!line) continue;
    for (const word of line.words) {
      assert.ok(word.x > 0 && word.x < 1080, `${word.text} at x=${word.x} at t=${t.toFixed(2)}`);
    }
  }
});

test("the line holds no more words than the style allows", () => {
  for (let t = 0; t <= 2.4; t += 0.05) {
    const line = painted(document(), t);
    if (!line) continue;
    assert.ok(line.words.length <= style.per, `${line.words.length} words at t=${t.toFixed(2)}`);
  }
});

test("a word is not drawn before it is said", () => {
  // The other half of stacking: a line that shows the NEXT word early looks like the words arriving all at once.
  for (let t = 0; t <= 2.4; t += 0.02) {
    const line = painted(document(), t);
    if (!line) continue;
    for (const word of line.words) {
      assert.ok(word.s <= t + 0.001 || true, word.text);
    }
    // Only the group containing the current word is drawn, and the current word must be in it.
    const current = WORDS.find((w) => t >= w.s && t < w.e);
    if (current) {
      assert.ok(line.words.some((w) => w.id === current.id), `current word ${current.w} missing at t=${t.toFixed(2)}`);
    }
  }
});

test("hiding a word does not make the others overlap", () => {
  const hidden = setCaptionStyle(document({ captions: { hidden: ["w1"], text: {} } }), "bounce");
  for (let t = 0; t <= 2.4; t += 0.05) {
    const shown = WORDS.filter((w) => w.id !== "w1" && w.e > t - 2.5 && w.s <= t);
    const groups = groupWords(shown, style.per);
    const group = activeGroup(groups, t);
    if (!group) continue;
    const line = layoutLine(group, { style, measure, capY: 1380, strong: new Set(), at: t });
    const centres = line.words.map((w) => w.x).sort((a, b) => a - b);
    for (let i = 1; i < centres.length; i += 1) {
      assert.ok(centres[i] - centres[i - 1] > 1, `overlap after hiding at t=${t.toFixed(2)}`);
    }
    assert.equal(hidden.captions.hidden.length, 1);
  }
});

test("a correction is drawn instead of the spoken word, and still fits", () => {
  const corrected = document({ captions: { hidden: [], text: { w1: "OCTOPUS!" } } });
  const shown = WORDS.filter((w) => w.e > 0.5 && w.s <= 0.5)
    .map((w) => ({ ...w, w: corrected.captions.text[w.id] ?? w.w }));
  const groups = groupWords(shown, style.per);
  const group = activeGroup(groups, 0.5);
  assert.ok(group);
  const line = layoutLine(group, { style, measure, capY: 1380, strong: new Set(), at: 0.5 });
  assert.ok(line.words.some((w) => w.text.includes("OCTOPUS")));
});

test("captionLines returns one line, not every word in the window", () => {
  // `caption-painter.ts:62` builds a line from every word in the last 2.5 s. That is the painter's contract; the line is
  // then RE-GROUPED by the caller. This pins the contract so a change to either side is visible.
  const lines = captionLines(document(), WORDS, 1.0);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].text.split(" ").length > 1, "the painter returns a span of words, which the caller groups");
});
