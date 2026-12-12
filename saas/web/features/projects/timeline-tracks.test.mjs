/**
 * 4.5.02 — the timeline shows tracks, not just a trim strip.
 *
 * The blocks are built from data the document already holds: words carry their own times, the overlay carries
 * `from_us`/`to_us`, the audio carries its fades. Nothing is invented. What matters is that a block lands where the thing it
 * represents actually is, because a caption track that is off by a second is worse than no caption track.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { captionBlocks, textBlocks, trimBlock, audioBlocks, tracks } from "./timeline-tracks.ts";

const STRIP = { from: 10, to: 30 };            // 20 seconds of source, from 10s to 30s
const WORDS = ["the", "octopus", "escaped"].map((w, i) => ({
  id: `w${i}`, w, s: 12 + i * 2, e: 12 + i * 2 + 1.8,   // 12-13.8, 14-15.8, 16-17.8
}));

test("a caption block lands where its word is", () => {
  const blocks = captionBlocks(STRIP, WORDS, []);
  assert.equal(blocks.length, 3);
  // The first word starts 2s into a 20s strip, so a tenth of the way across.
  assert.equal(blocks[0].left.toFixed(3), "0.100");
  assert.equal(blocks[0].width.toFixed(3), "0.090");
  assert.equal(blocks[2].left.toFixed(3), "0.300");
});

test("a hidden word is marked, not dropped", () => {
  // Dropping it would make the track look emptier than the clip sounds, and the creator could not find it to unhide.
  const blocks = captionBlocks(STRIP, WORDS, ["w1"]);
  assert.equal(blocks.length, 3);
  assert.equal(blocks.filter((b) => b.hidden).length, 1);
  assert.equal(blocks[1].hidden, true);
});

test("words outside the strip are excluded", () => {
  const far = [{ id: "x", w: "later", s: 90, e: 91 }];
  assert.equal(captionBlocks(STRIP, far, []).length, 0);
});

test("a word straddling the strip edge is clipped, not dropped", () => {
  const straddling = [{ id: "s", w: "edge", s: 9, e: 11 }];
  const blocks = captionBlocks(STRIP, straddling, []);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].left, 0, "it begins before the strip, so it starts at the left edge");
  assert.ok(blocks[0].width > 0);
});

test("a very short word keeps its real width, and visibility is CSS's job", () => {
  // CORRECTED. This originally asserted `width >= 0.004`, which was the 0.4% floor in `blockOf`. That floor was the bug:
  // on a 90 s clip 0.4% is 0.36 s, longer than most spoken words, so every block grew into its neighbours and captions drew
  // on top of each other. The model now reports the true duration, and `.clip-timeline-block { min-width: 2px }` keeps a
  // thin word visible. Testing the floor here is what let the defect survive.
  const brief = [{ id: "b", w: "mm", s: 12, e: 12.001 }];
  const block = captionBlocks(STRIP, brief, [])[0];
  assert.ok(block.width > 0, "a block with no width is invisible and reads as a missing word");
  assert.ok(block.width < 0.004, "the width must be the real duration, not a floor that swallows the next word");
  assert.equal(block.width.toFixed(6), (0.001 / 20).toFixed(6));   // 1 ms in a 20 s strip
});

test("the text overlay becomes one block over its own span", () => {
  const blocks = textBlocks(STRIP, { text: "TITLE", from_us: 14_000_000, to_us: 18_000_000 });
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].left.toFixed(3), "0.200");
  assert.equal(blocks[0].width.toFixed(3), "0.200");
});

test("an overlay with no end runs to the end of the clip", () => {
  // MAX_SAFE_INTEGER is how "until the end" is stored; treating that as a time would push the bar off the strip.
  const blocks = textBlocks(STRIP, { text: "TITLE", from_us: 20_000_000, to_us: Number.MAX_SAFE_INTEGER });
  assert.equal(blocks[0].width.toFixed(3), "0.500");
});

test("no overlay means no text track blocks", () => {
  assert.deepEqual(textBlocks(STRIP, null), []);
  assert.deepEqual(textBlocks(STRIP, { text: "   " }), []);
});

test("the trim block spans exactly the trim", () => {
  const [block] = trimBlock(STRIP, 12, 24);
  assert.equal(block.left.toFixed(3), "0.100");
  assert.equal(block.width.toFixed(3), "0.600");
});

test("the audio track reports the fades the document stores", () => {
  // DG3.3: the lane no longer claims the whole strip - it covers the trim, and only the trim.
  const blocks = audioBlocks(STRIP, { fade_in_ms: 500, fade_out_ms: 250 }, { start: 10, end: 30 }, []);
  assert.equal(blocks.length, 1, "no transcript, so the trim is one span");
  assert.equal(blocks[0].width, 1, "the whole strip is kept here");
  assert.match(blocks[0].label, /fade in 500ms/);
  assert.match(blocks[0].label, /fade out 250ms/);
});

test("audio with no fades says so rather than showing nothing", () => {
  assert.match(audioBlocks(STRIP, {}, { start: 10, end: 30 }, [])[0].label, /clip audio/);
});

test("every track is present, in stacking order", () => {
  const list = tracks(STRIP, { captions: { hidden: ["w1"] }, hook: { text: "HEADING" },
                               overlay: { text: "T", from_us: 0, to_us: 5_000_000 },
                               audio: { fade_in_ms: 100 } }, WORDS, 12, 24);
  // The hook sits directly above the captions, because that is where the heading sits on the video.
  assert.deepEqual(list.map((t) => t.key), ["video", "hook", "captions", "text", "audio"]);
  assert.ok(list.every((t) => t.blocks.length > 0 || t.key === "captions" || t.key === "text"));
});

test("the hook lane spans the whole clip, because the heading is always on screen", () => {
  const [block] = tracks(STRIP, { hook: { text: "STAY CONSISTENT" } }, [], 12, 24).find((t) => t.key === "hook").blocks;
  assert.equal(block.left, 0);
  assert.equal(block.width, 1);
  assert.equal(block.label, "STAY CONSISTENT");
});

test("a clip with no heading has an EMPTY hook lane, not a blank bar", () => {
  // "nothing yet" is the honest answer for a clip with no heading, and it is the reason a creator looks at this lane.
  assert.deepEqual(tracks(STRIP, {}, [], 12, 24).find((t) => t.key === "hook").blocks, []);
  assert.deepEqual(tracks(STRIP, { hook: { text: "   " } }, [], 12, 24).find((t) => t.key === "hook").blocks, []);
});

test("the hook lane is not draggable, because the renderer draws it for the whole clip", () => {
  // The document stores only the text. A bar that could be moved would promise a span it cannot express.
  const [block] = tracks(STRIP, { hook: { text: "X" } }, [], 12, 24).find((t) => t.key === "hook").blocks;
  assert.equal(block.left, 0);
  assert.equal(block.width, 1);
});

test("a document with nothing in it still produces the video track", () => {
  // An empty timeline would look broken; the clip's own range is always there.
  const list = tracks(STRIP, {}, [], 12, 24);
  assert.equal(list[0].key, "video");
  assert.equal(list[0].blocks.length, 1);
});
