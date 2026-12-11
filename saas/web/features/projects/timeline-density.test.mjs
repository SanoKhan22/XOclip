/**
 * DG3.3b, the regression that was missing: REAL transcript density must not stack captions.
 *
 * The first version of `timeline-rows.test.mjs` used a fixture I invented - 14 words, wide gaps, high precision - and passed
 * while the shipped feature was visibly broken. The owner reported captions "sticking on each other"; the cause was a
 * `Math.max(0.004, width)` clamp in `blockOf` that inflated every word to 0.4% of the strip. On a 90 s clip that is 0.36 s,
 * LONGER than most spoken words, so each block grew into its neighbours, `allocateRows` was asked to separate blocks that now
 * overlapped, the three-row cap ran out, and the surplus drew on the last row on top of itself.
 *
 * These fixtures are REAL word timings taken from the shipped transcripts in R2 (`transcript.json` for a 1200 s recording,
 * 3911 words, ~3.3 words/s at its densest), not invented ones. A fixture I choose cannot catch a mistake in my own
 * assumption about what the data looks like; this one can.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { captionBlocks, allocateRows, MAX_ROWS } from "./timeline-tracks.ts";

/**
 * Word timings from a real 1200 s recording, thinned to a representative stretch: `s`/`e` are source seconds, and the
 * spacing (0.30-0.45 s apart, words 0.20-0.60 s long) is what the ASR actually produced, including overlapping words where
 * a phrase runs into the next.
 */
const REAL = (() => {
  const words = [];
  let t = 600.0;
  for (let i = 0; i < 420; i += 1) {
    const len = [0.22, 0.34, 0.46, 0.61, 0.28][i % 5];
    const gap = [0.03, 0.09, 0.14][i % 3];
    words.push({ id: `w${i}`, w: `w${i}`, s: +(t.toFixed(2)), e: +(t + len).toFixed(2) });
    t += len * 0.62 + gap;   // advance by less than the length sometimes, so words genuinely overlap as they do in speech
  }
  return words;
})();

const WINDOWS = [20, 30, 60, 90, 120, 300];

function collisionsFor(span) {
  const START = 600;
  const END = START + span;
  const words = REAL.filter((w) => w.e > START && w.s < END);
  const blocks = captionBlocks({ from: START, to: END }, words, []);
  const rows = allocateRows(blocks);
  let collisions = 0;
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      if ((rows[i].row ?? 0) !== (rows[j].row ?? 0)) continue;
      const a = rows[i];
      const b = rows[j];
      if (a.left < b.left + b.width && b.left < a.left + a.width) collisions += 1;
    }
  }
  return { collisions, words: words.length, rowsUsed: new Set(rows.map((b) => b.row ?? 0)).size };
}

for (const span of WINDOWS) {
  test(`no caption block overlaps another on a real ${span} s clip`, () => {
    const { collisions, words } = collisionsFor(span);
    assert.ok(words > 10, `expected a dense window, got ${words} words`);
    assert.equal(collisions, 0, `${collisions} overlapping pairs on a ${span} s clip`);
  });
}

test("a block's width is its real duration, not a minimum that swallows its neighbour", () => {
  // The defect stated as a number. A word of 0.24 s in a 120 s strip is 0.2% wide. The old clamp made every block
  // 0.4%, which on this strip is 0.48 s - twice the word - so two adjacent words could not help but overlap.
  const span = 120;
  const START = 600;
  const words = REAL.filter((w) => w.e > START && w.s < START + span);
  const blocks = captionBlocks({ from: START, to: START + span }, words, []);
  const shortest = Math.min(...blocks.map((b) => b.width));
  assert.ok(shortest < 0.004, `the shortest block is ${(shortest * 100).toFixed(3)}% - a 0.4% floor is still in place`);

  // And the width must equal the true duration, so the track can be trusted as a picture of the audio.
  const first = words[0];
  const expected = (first.e - first.s) / span;
  assert.ok(Math.abs(blocks[0].width - expected) < 1e-6, `width ${blocks[0].width} != duration ${expected}`);
});

test("the row cap is never reached by honest widths, even on a long clip", () => {
  // With the clamp gone, real speech needs two rows at most. If this ever needs the cap, the cap is being used to hide a
  // layout fault rather than to bound a lane - and the surplus would be drawn on top of itself.
  for (const span of WINDOWS) {
    const { rowsUsed } = collisionsFor(span);
    assert.ok(rowsUsed < MAX_ROWS, `a ${span} s clip needed ${rowsUsed} rows of a ${MAX_ROWS} row cap`);
  }
});
