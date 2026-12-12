/**
 * DG3.2 — the preview must reflect gain and fades, the way the export does.
 *
 * `studio/render.py::_audio_chain` applies `volume=<gain>dB`, then `afade=t=in:st=0:d=<fade_in>`, then
 * `afade=t=out:st=<duration - fade_out>:d=<fade_out>`. The editor stored and exported those values but the PREVIEW played
 * the source audio untouched, so a creator set a fade, heard no fade, and had to export the file to find out whether it
 * worked. That is the same defect class as the crop field that nothing read.
 *
 * These are the pure parts: what volume, and which fade window, at a given moment of the clip.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { gainAt, volumeOf } from "./audio-preview.ts";

test("a gain becomes a linear multiplier, because that is what an audio element takes", () => {
  assert.equal(volumeOf({ gain_db: 0 }), 1);
  // -6 dB is about half the amplitude.
  assert.ok(Math.abs(volumeOf({ gain_db: -6 }) - 0.5012) < 0.01);
  // +6 dB is about double, but clamped to what an element can express.
  assert.equal(volumeOf({ gain_db: 6 }), 1);
});

test("no settings means no change at all", () => {
  assert.equal(gainAt({}, 1, 10), 1);
  assert.equal(gainAt({ gain_db: 0 }, 1, 10), 1);
});

test("a fade-in ramps from silence to full over its own window", () => {
  const audio = { fade_in_ms: 2000 };
  assert.equal(gainAt(audio, 0, 10), 0);          // the first instant is silent
  assert.ok(Math.abs(gainAt(audio, 1, 10) - 0.5) < 0.001);  // half way through the fade
  assert.equal(gainAt(audio, 2, 10), 1);          // fade finished
  assert.equal(gainAt(audio, 5, 10), 1);
});

test("a fade-out is measured from the END of the clip, not the end of the source", () => {
  // This is the renderer's rule, and the reason it matters: a trimmed clip whose fade was measured from the source would
  // put the fade in the wrong place, or never reach it.
  const audio = { fade_out_ms: 2000 };
  assert.equal(gainAt(audio, 8, 10), 1);          // before the fade starts
  assert.ok(Math.abs(gainAt(audio, 9, 10) - 0.5) < 0.001);  // half way through
  assert.equal(gainAt(audio, 10, 10), 0);         // the last instant is silent
});

test("gain multiplies the fade rather than replacing it", () => {
  // The renderer's order is volume THEN afade, so both apply. A preview that let one overwrite the other would disagree
  // with the file.
  const audio = { gain_db: -6, fade_in_ms: 2000 };
  const atHalfFade = gainAt(audio, 1, 10);
  // Half of a -6 dB signal.
  assert.ok(Math.abs(atHalfFade - 0.5012 * 0.5) < 0.01, `got ${atHalfFade}`);
});

test("a fade longer than the clip never goes negative, and never exceeds full", () => {
  // A 5 s fade-in on a 2 s clip does NOT finish - it reaches 40 % at the last instant, which is exactly what ffmpeg's
  // `afade=t=in:d=5` does over a 2 s input. The preview must agree with the file rather than clamping the fade to "done",
  // and must never produce a negative gain or one above 1.
  const audio = { fade_in_ms: 5000 };
  assert.equal(gainAt(audio, 0, 2), 0);
  assert.ok(Math.abs(gainAt(audio, 2, 2) - 0.4) < 0.001, `got ${gainAt(audio, 2, 2)}`);
  for (const at of [0, 0.5, 1, 1.5, 2]) {
    const gain = gainAt(audio, at, 2);
    assert.ok(gain >= 0 && gain <= 1, `gain ${gain} at ${at}s must stay in 0..1`);
  }
});
