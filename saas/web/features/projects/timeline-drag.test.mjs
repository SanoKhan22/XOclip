/**
 * DG4.2 — the timeline's non-caption lanes must respond, and the caption lane must not lie about it.
 *
 * The owner: "I cannot drag captions in the timeline." The survey found the truth is narrower and worse:
 *
 *  * the TEXT lane was rendered `disabled` unconditionally (`lane.key !== "captions"`), so the title's bar could not be
 *    moved at all - even though the document stores `overlay.from_us`/`to_us` and the renderer honours both;
 *  * the CAPTION lane was clickable but not draggable, and it never could be: a caption block sits on a word's own
 *    timestamps, so dragging it would desync the caption from the speech it transcribes.
 *
 * So the caption lane keeps clicking (which is correct) and the text lane gains a drag that writes real times.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const timeline = readFileSync(new URL("./clip-timeline.tsx", import.meta.url), "utf8");

test("the text overlay bar can be moved, not only seen", () => {
  // It was `disabled` for every lane except captions.
  // The old expression disabled EVERY lane except captions, which is what made the title bar inert. The caption lane may
  // (and should) still be click-only; what must be gone is the blanket rule.
  const at = timeline.indexOf('lane.key === "text" && onMoveOverlay');
  assert.ok(at > -1, "the text lane must branch on its own before the disabled path");
  assert.ok(at < timeline.indexOf('lane.key !== "captions"'), "the text lane must be handled BEFORE that guard");
  assert.match(timeline, /is-movable/, "the text block must be marked movable");
  assert.match(timeline, /onPointerDown=\{\(event\) => \{/, "and must handle a pointer drag");
});

test("dragging the text bar writes real document times", () => {
  // The schema stores from_us/to_us and `render_clip` uses them; a drag that only moved pictures on screen would be the
  // same defect as the old timeline drawing the artifact's range.
  const math = readFileSync(new URL("./clip-timeline-math.ts", import.meta.url), "utf8");
  assert.match(math, /export function spanAfterDrag/, "the drag must compute document times");
  assert.match(timeline, /onMoveOverlay\(next\.from_us, next\.to_us\)/, "and write them back");
  assert.match(timeline, /spanAfterDrag/, "through that helper");
});

test("the caption lane says why it does not drag rather than looking broken", () => {
  // A block that ignores a drag without explanation reads as a fault. A caption is anchored to its word.
  assert.match(timeline, /anchored|cannot be moved|follows the (word|speech)/i,
    "the caption lane must explain that it tracks speech");
});
