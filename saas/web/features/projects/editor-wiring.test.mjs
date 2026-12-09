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

test("the stage shows the local compositor when the creator asks for it", () => {
  // Found live: the compositor was mounted in the 170px sidebar while a 477px rendered MP4 - captions burned in - played
  // on the stage. Hiding a word appeared to do nothing because the big video was not the composited one.
  //
  // Then the owner asked for the OPPOSITE of a replacement: "there will be two videos. First, the default video which is
  // already generated... and then we will have the edits applied, and we can see those edits in real time." Replacing the
  // finished clip outright had meant the only way to see what was actually made was to download it, so the stage now
  // switches between the two and the finished clip is what it opens on.
  // The compositor lives in the full editor now; the quick dialog shows the generated file.
  assert.match(source, /localPreview && surface === "edit" \? \(/);
  assert.match(source, /<ClipPlayer src=\{localPreview\.src\}/);
});

test("the quick dialog shows the generated clip, and the editor view shows the edit", () => {
  // The owner removed the "Final clip / Your edits" toggle from the quick dialog: "we don't need that buttons you put
  // like final clip and your edit. It is not needed, so it is making the UI very bad." The two surfaces did not
  // disappear - they separated: the quick dialog is the file that exists, the full editor is the one being shaped.
  const quick = source.slice(source.indexOf('className="clip-editor"'), source.indexOf('ref={fullEditor}'));
  assert.doesNotMatch(quick, /SurfaceSwitch/, "the quick dialog carries no surface toggle");
  assert.match(source, /function SurfaceSwitch\(/, "the full editor still switches between the two");
  assert.match(source, /useState<"clip" \| "edit">\("clip"\)/, "and still opens on the finished clip");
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

test("the editor can put an edit on a file, and only on request", () => {
  // The gap this closes: saving is document-only (correct - it is what makes editing free), but nothing ever rendered a
  // saved edit, so a creator could hide a word and never get a clip without it. Export is the one action that costs a
  // render, and it saves first so the file matches what was on screen.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /onExport\?:\s*\(changes: object\)/, "the editor must accept an export handler");
  assert.match(editor, /async function exportNow\(\)/, "there must be an export action");
  assert.match(editor, /await save\("manual"\)/, "the document is saved before it is rendered");
  assert.match(editor, /Export clip/, "the button says what it does");
  // A conflicting save is resolved first, or the file would not match the screen.
  assert.match(editor, /store\?\.state === "conflict"/, "a conflicting save is resolved before exporting");
});

test("export posts an idempotency key so a double click cannot bill twice", () => {
  assert.match(source, /"Idempotency-Key": crypto\.randomUUID\(\)/);
});

test("there is a full editor, and it is reached by asking for it", () => {
  // The owner's split, in their words: the quick dialog keeps "simple options" and the full editor is behind a button.
  // In the reference that button is "Edit clip" in the action list and a pencil beside the clip's name.
  assert.match(source, /Edit clip/, "the action that opens the full editor");
  assert.match(source, /aria-label="Edit the caption text"/, "and the pencil beside the title");
  assert.match(source, /ref=\{fullEditor\}/, "a second dialog, not a mode flag on the first");
  assert.match(source, /studio-full-editor/);
  assert.match(source, /fullEditor\.current\?\.showModal\(\)/);
});

test("the full editor offers both surfaces, so an edit and the clip can be compared", () => {
  // The quick dialog has the switch, and so must the full editor: the whole reason for two videos is to check an edit
  // against the finished clip, and that does not stop being true at the larger size.
  const full = source.slice(source.indexOf("ref={fullEditor}"));
  assert.match(full, /Final clip/);
  assert.match(full, /Your edits/);
});
