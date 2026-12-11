/**
 * DG3.3 — the audio lane must not claim audio where there is none.
 *
 * The owner: "Audio is not covered by the clip block - a silent stretch of video still draws the waveform and the
 * block, so the picture lies about what plays."
 *
 * Measured on 8769 against clip02: the Audio lane renders ONE block at `left: 0%` / `width: 100%` regardless of the
 * trim or of what is said. `audioBlock()` in `timeline-tracks.ts` returns exactly that, unconditionally, and there is no
 * waveform code anywhere in this repository (`grep -ri waveform` finds only comments saying one is deliberately not
 * drawn). So there is nothing that CAN show a silent stretch: the bar is a constant, not a picture of the audio.
 *
 * What we DO hold, and therefore may draw honestly:
 *   - the trim (`start`/`end`, source seconds) - outside it nothing plays, so audio must not be drawn there;
 *   - the transcript's word times - a long gap between words is a stretch with no speech;
 *   - `audio.gain_db` and its floor of -30 dB, which is where the clip is effectively muted.
 *
 * What we do NOT hold: per-second energy peaks. So the lane must never imply a waveform. A gap in the transcript is
 * evidence of no SPEECH, which is why the label says "silence" only when a transcript actually exists - with no
 * transcript we say nothing rather than inventing silence.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { audioBlocks } from "./timeline-tracks.ts";

const STRIP = { from: 10, to: 30 };   // 20 s of source on the strip
const TRIM = { start: 10, end: 30 };  // the whole strip is kept

/** w0 11-12, then a 6 s hole, then w1 18-19. Speech at the ends, nothing in the middle. */
const WORDS = [
  { id: "w0", w: "hello", s: 11, e: 12 },
  { id: "w1", w: "again", s: 18, e: 19 },
];

test("audio is drawn inside the trim, not over the trimmed-away head and tail", () => {
  // This is the defect that started it: the bar spanned the whole strip even when half of it was cut away.
  const blocks = audioBlocks(STRIP, {}, { start: 12, end: 18 }, WORDS);
  const left = Math.min(...blocks.map((b) => b.left));
  const right = Math.max(...blocks.map((b) => b.left + b.width));
  assert.ok(left >= 0.099, `nothing may be drawn before the trim start, got left=${left}`);
  assert.ok(right <= 0.401, `nothing may be drawn after the trim end, got right=${right}`);
});

test("a word straddling the trim end is clipped there, not drawn past it", () => {
  // This is the case only CLAMPING catches: the word passes the "overlaps the trim" filter, and without clamping the
  // audio block would run past the trim end and claim sound the export does not contain.
  const wide = { from: 0, to: 60 };
  const words = [{ id: "s", w: "trailing", s: 25, e: 35 }];
  const blocks = audioBlocks(wide, {}, { start: 10, end: 30 }, words);
  const right = Math.max(...blocks.map((b) => b.left + b.width));
  assert.ok(right <= 0.5 + 1e-6, `audio must stop at the trim end (0.500), got ${right}`);
});

test("a long gap in the transcript is drawn as silence, not as audio", () => {
  const blocks = audioBlocks(STRIP, {}, TRIM, WORDS);
  const silence = blocks.filter((b) => b.kind === "silence");
  // Three: the 2 s head before w0, the 6 s hole between the words, and the tail after them. The threshold is the
  // transcript's own PAUSE_THRESHOLD, so everything the pause chips would offer is drawn here too.
  assert.equal(silence.length, 3, "head, hole, and tail");
  // silence[0] is the 2 s head; the hole between the words is the second one.
  const hole = silence[1];
  // 12 s -> 18 s on a strip that starts at 10 s, which is 20 s long.
  assert.equal(hole.left.toFixed(3), "0.100");
  assert.equal(hole.width.toFixed(3), "0.300");
  assert.match(hole.label, /silent/i);
});

test("speech is drawn as audio and abuts the silence without overlapping it", () => {
  const blocks = audioBlocks(STRIP, {}, TRIM, WORDS).filter((b) => b.kind === "audio");
  assert.ok(blocks.length >= 2, "speech before and after the hole");
  for (const block of blocks) {
    assert.ok(block.width > 0, "every drawn block is visible");
  }
});

test("the blocks tile the trim exactly once - nothing double-drawn, nothing missing", () => {
  // An audio lane that leaves a hole where sound exists is as wrong as one that fills a silence.
  const blocks = audioBlocks(STRIP, {}, TRIM, WORDS).sort((a, b) => a.left - b.left);
  for (let i = 1; i < blocks.length; i++) {
    const prevEnd = blocks[i - 1].left + blocks[i - 1].width;
    assert.ok(Math.abs(prevEnd - blocks[i].left) < 1e-6,
      `block ${i} must start where ${i - 1} ends (${prevEnd} vs ${blocks[i].left})`);
  }
  const total = blocks.reduce((sum, b) => sum + b.width, 0);
  assert.ok(Math.abs(total - 1) < 1e-6, `blocks must cover the whole trim, covered ${total}`);
});

test("short gaps between words are not called silence", () => {
  // Natural pacing inside a sentence is still speech; marking it would make the lane unreadable.
  const close = [
    { id: "a", w: "one", s: 11, e: 12 },
    { id: "b", w: "two", s: 12.12, e: 13 },
  ];
  const blocks = audioBlocks(STRIP, {}, TRIM, close);
  // The 120 ms breath runs from 12.0 s to 12.12 s, under the 0.15 s floor, so no silence may cover it: the audio block
  // runs straight through.
  const fromUs = 12_000_000, toUs = 12_120_000;
  const straddling = blocks.filter((b) => {
    const start = (10 + b.left * 20) * 1_000_000;
    const end = (10 + (b.left + b.width) * 20) * 1_000_000;
    return b.kind === "silence" && start < toUs && end > fromUs;
  });
  assert.equal(straddling.length, 0, "a 120 ms breath is still not a silent stretch");
});

test("no transcript means no silence is claimed", () => {
  // Silence is inferred from word times. Without a transcript there is no evidence, so nothing is marked - the lane
  // draws the trim as audio rather than asserting a silence we never measured.
  const blocks = audioBlocks(STRIP, {}, TRIM, []);
  assert.equal(blocks.filter((b) => b.kind === "silence").length, 0);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, "audio");
});

test("a clip turned all the way down reads as muted, not as audio", () => {
  const blocks = audioBlocks(STRIP, { gain_db: -30 }, TRIM, WORDS);
  assert.equal(blocks.length, 1);
  // Its own kind, not "silence": nothing plays at all, which is different from a stretch with no speech.
  assert.equal(blocks[0].kind, "muted");
  assert.match(blocks[0].label, /mute/i);
});

test("the fades the document stores are still reported", () => {
  const blocks = audioBlocks(STRIP, { fade_in_ms: 500, fade_out_ms: 250 }, TRIM, WORDS);
  const labels = blocks.map((b) => b.label).join(" | ");
  assert.match(labels, /fade in 500ms/);
  assert.match(labels, /fade out 250ms/);
});
