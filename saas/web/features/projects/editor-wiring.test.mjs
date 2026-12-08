/**
 * The editor prop must reach the component that renders it.
 *
 * Found live: the editor never appeared in the inspector while typecheck was clean, because ProjectView accepted the
 * prop and then never forwarded it. TypeScript cannot catch that - the parameter is legal and simply unused - so it is
 * pinned here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");

test("ProjectView forwards the editor to ClipReview", () => {
  const call = source.match(/<ClipReview[\s\S]{0,600}?\/>/);
  assert.ok(call, "ClipReview must be rendered");
  assert.match(call[0], /editor=\{editor\}/, "an unforwarded prop renders nothing and typechecks fine");
});

test("ClipReview renders the editor for the selected clip", () => {
  // The editor now also receives a callback to publish its preview, so the stage can show the compositor rather than the
  // rendered clip with captions already in the pixels.
  assert.match(source, /editor && selected\.id \? editor\(selected\.id, setLocalPreview\)/);
});

test("the stage prefers the local compositor over the rendered clip", () => {
  // Found live: the compositor was mounted in the 170px sidebar while a 477px rendered MP4 - captions burned in - played
  // on the stage. Hiding a word appeared to do nothing because the big video was not the composited one.
  assert.match(source, /: localPreview \? \(/);
  assert.match(source, /<ClipPlayer src=\{localPreview\.src\}/);
});

test("the construction site forwards the preview callback", () => {
  // Found live: the slot's type gained a second argument and the construction site ignored it, so the stage never learned
  // about the preview and kept playing the rendered MP4.
  assert.match(source, /editor=\{\(clipId, onPreview\) =>/);
  assert.match(source, /onPreview=\{onPreview\}/);
});

test("CloudProject supplies the editor", () => {
  assert.match(source, /<ClipEditor/, "the editor must actually be constructed somewhere");
});


test("the preview has a transport, not just a paused video", () => {
  // Found live: the owner said "there is nothing to see, only a small box with a thumbnail and nothing else". The player
  // rendered a <video> with controls={false} and no buttons, so it was impossible to play. A preview you cannot play is
  // not a preview.
  const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");
  assert.match(player, /className="clip-player-play"/, "no play button");
  assert.match(player, /type="range"/, "no scrubber");
  assert.match(player, /onClick=\{toggle\}/, "the video itself is not clickable");
  assert.match(player, /onPlay=\{|\(onPlay\)/, "play state never updates");
});
