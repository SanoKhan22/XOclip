/**
 * The words are placed, not laid out by the browser (Goals.md G3.2.1, corrected).
 *
 * The engine measures every word with the real font and draws it at its own x, so the word being said can pop without
 * shoving its neighbours sideways. A naive preview joins the words into a string and lets the browser centre it, which is
 * why the old preview looked nothing like the exported clip.
 *
 * These tests pin the placement rules: the grouping limits, the shrink-to-fit, the per-word x, the pop curve and the
 * colour of the word being said.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeGroup, drawnText, fitSize, groupWords, layoutLine, lineWidth, normaliseKey, popFor, popScale, wordGap,
} from "./caption-layout.ts";
import { CAPTION_STYLES, CAP_MAX_W, emOf } from "./caption-style.ts";

/**
 * A stand-in measurer: every character is 0.5 em wide, a space included. Deterministic and monotonic, which is all the
 * layout rules depend on. The real font metrics are exercised by the geometry parity test, not here.
 */
const measure = (text, font, size) => text.length * emOf(font, size) * 0.5;

const W = (id, w, s, e) => ({ id, w, s, e });
const words = [
  W("w1", "An", 4.08, 4.30),
  W("w2", "octopus", 4.32, 4.90),
  W("w3", "has", 5.12, 5.34),
  W("w4", "three", 5.36, 5.60),
  W("w5", "hearts,", 5.60, 6.30),
];

test("groups stop at the style's words-per-line", () => {
  const seven = ["a", "b", "c", "d", "e", "f", "g"].map((w, i) => W(`g${i}`, w, i * 0.2, i * 0.2 + 0.15));
  const groups = groupWords(seven, 3);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].length, 3);
  assert.equal(groups[2].length, 1);
});

test("a silence splits a line, at the renderer's 0.45 s threshold", () => {
  const short = [W("a", "hi", 0, 0.2), W("b", "there", 0.5, 0.7)];
  assert.equal(groupWords(short, 5).length, 1, "a 0.3 s gap stays on one line");
  const long = [W("a", "hi", 0, 0.2), W("b", "there", 0.7, 0.9)];
  assert.equal(groupWords(long, 5).length, 2, "a 0.5 s gap starts a new line");
});

test("a character budget splits a long line even under the word limit", () => {
  // "seventeen letters" is 7 + 7 + 1 = 15; adding another 7 goes past the renderer's 16.
  const line = [W("a", "sevente", 0, 0.2), W("b", "nletter", 0.25, 0.45), W("c", "another", 0.5, 0.7)];
  assert.equal(groupWords(line, 99).length, 2);
});

test("a finished sentence splits, so the next line starts clean", () => {
  const line = [W("a", "Done.", 0, 0.3), W("b", "Next", 0.4, 0.6)];
  assert.equal(groupWords(line, 99).length, 2);
});

test("upper-case styles upper-case what is drawn, and clean does not", () => {
  assert.equal(drawnText("hearts,", CAPTION_STYLES.bounce), "HEARTS");
  assert.equal(drawnText("hearts,", CAPTION_STYLES.clean), "hearts");
});

test("a line that fits keeps the style's own size", () => {
  const { size, shrunk } = fitSize(measure, CAPTION_STYLES.bounce, "Poppins ExtraBold", ["HI", "OK"]);
  assert.equal(size, CAPTION_STYLES.bounce.size);
  assert.equal(shrunk, false);
});

test("a line too wide shrinks as a whole rather than running off the frame", () => {
  const long = ["EXTRAORDINARILY", "LONGWORDSXXX"];
  const { size, shrunk } = fitSize(measure, CAPTION_STYLES.bounce, "Poppins ExtraBold", long);
  assert.equal(shrunk, true);
  assert.ok(size < CAPTION_STYLES.bounce.size);
  assert.ok(size >= 36, "never below 36, as the renderer never goes below 36");
  assert.ok(lineWidth(measure, CAPTION_STYLES.bounce, "Poppins ExtraBold", size, long) <= CAP_MAX_W + 1);
});

test("the gap between words allows for both outlines", () => {
  const style = CAPTION_STYLES.hype;
  const gap = wordGap(measure, style, style.font, style.size);
  const plainSpace = measure("n n", style.font, style.size) - 2 * measure("n", style.font, style.size);
  assert.ok(gap > plainSpace, "the renderer adds room for the outlines on top of the space");
});

test("the line is centred in the 1080-wide frame", () => {
  const style = CAPTION_STYLES.bounce;
  const group = words.slice(0, 2);
  const placed = layoutLine(group, { style, measure, capY: 1380, strong: new Set(), at: 99 });
  // The first word's centre is half its own width right of the line's left edge.
  const left = (1080 - lineWidth(measure, style, style.font, placed.size, group.map((w) => drawnText(w.w, style)))) / 2;
  const expected = left + measure(drawnText(group[0].w, style), style.font, placed.size) / 2;
  assert.ok(Math.abs(placed.words[0].x - expected) < 0.5, `first word centre ${placed.words[0].x}, expected ${expected}`);
});

test("each word sits to the right of the one before it", () => {
  const placed = layoutLine(words.slice(0, 3), {
    style: CAPTION_STYLES.bounce, measure, capY: 1380, strong: new Set(), at: 99,
  });
  const xs = placed.words.map((w) => w.x);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b));
});

test("the word being said is drawn in the active colour; the others are not", () => {
  // At 5.45 only "three" (5.36-5.60) is being said.
  const placed = layoutLine(words.slice(2, 5), {
    style: CAPTION_STYLES.bounce, measure, capY: 1380, strong: new Set(), at: 5.45,
  });
  const active = placed.words.filter((w) => w.active);
  assert.equal(active.length, 1);
  assert.equal(active[0].id, "w4");
  assert.equal(active[0].colour, CAPTION_STYLES.bounce.active);
  const idle = placed.words.find((w) => w.id === "w3");
  assert.equal(idle.colour, CAPTION_STYLES.bounce.base);
});

test("an unspoken word waits at rest scale, and a said word relaxes back to it", () => {
  assert.equal(popScale(0, "waiting", 112), 1);
  assert.equal(popScale(500, "said", 112), 1);
  // Mid-pop is larger than rest.
  assert.ok(popScale(70, "saying", 112) > 1);
});

test("a long word grows less than a short one, so neighbours are not pushed", () => {
  const short = popFor(measure, "Poppins ExtraBold", 132, "HI", CAPTION_STYLES.bounce);
  const long = popFor(measure, "Poppins ExtraBold", 132, "EXTRAORDINARILY", CAPTION_STYLES.bounce);
  assert.ok(long <= short);
  assert.ok(long >= 104, "never below the renderer's 104 floor");
  assert.ok(short <= CAPTION_STYLES.bounce.pop);
});

test("the strong word is drawn in the highlight colour", () => {
  const placed = layoutLine([W("x", "WOW", 0, 0.5)], {
    style: CAPTION_STYLES.hype, measure, capY: 1380, strong: new Set(["wow"]), at: 0.6,
  });
  assert.equal(placed.words[0].colour, CAPTION_STYLES.hype.strong);
});

test("strong-word matching ignores case and punctuation, like the renderer's _key", () => {
  assert.equal(normaliseKey("Hearts,"), "hearts");
  assert.equal(normaliseKey("don't"), "don't");
});

test("the cap shift places the text below the centre line, as ASS anchors it", () => {
  const placed = layoutLine([W("x", "HI", 0, 0.5)], {
    style: CAPTION_STYLES.bounce, measure, capY: 1380, strong: new Set(), at: 0.6,
  });
  // Poppins ExtraBold: (asc-desc)/2 - cap/2 = (1135-627)/2 - 709/2, scaled by size/(asc+desc).
  const size = CAPTION_STYLES.bounce.size;
  const shift = (((1135 - 627) / 2 - 709 / 2) * size) / (1135 + 627);
  assert.ok(Math.abs(placed.words[0].y - (1380 + shift)) < 0.5);
});

test("the group on screen is the one being spoken, not the last in the clip", () => {
  // Found by rendering all three styles in a browser: Hype showed only "HEARTS", because the preview drew the tail group
  // whatever the clock said. The renderer draws each line only during its own window.
  const all = ["one", "two", "three", "four", "five"].map((w, i) => W(`s${i}`, w, i * 0.6, i * 0.6 + 0.4));
  const groups = groupWords(all, 2);
  // Two words each, because the 0.2 s gaps are under the 0.45 s split: [one two] [three four] [five].
  assert.equal(groups.length, 3);
  assert.equal(activeGroup(groups, 0.1)[0].w, "one");
  assert.equal(activeGroup(groups, 0.7)[0].w, "one", "still the first line while it is being spoken");
  assert.equal(activeGroup(groups, 1.3)[0].w, "three", "the second line once its first word begins");
  assert.equal(activeGroup(groups, 2.5)[0].w, "five");
});

test("nothing is drawn before the first word is spoken", () => {
  const groups = groupWords([W("a", "later", 5.0, 5.4)], 3);
  assert.equal(activeGroup(groups, 4.9), null);
  assert.equal(activeGroup([], 1), null);
});
