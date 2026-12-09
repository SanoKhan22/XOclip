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
  // The editor now also receives a publisher for its undo/redo/save/export, which the header draws.
  assert.match(source, /editor && selected\.id \? editor\(selected\.id, setLocalPreview, setEditorActions, playhead\)/);
});

test("the editor stage composits, and falls back rather than showing nothing", () => {
  // Found live: the compositor was mounted in the 170px sidebar while a 477px rendered MP4 - captions burned in - played
  // on the stage. Hiding a word appeared to do nothing because the big video was not the composited one.
  //
  // The surface toggle that followed was the owner's compromise and then their complaint: "we don't need that buttons you
  // put it like final clip and your edit". The editor is the edit, so it composits whenever a proxy exists, and shows the
  // rendered file only while the proxy is being prepared.
  assert.match(source, /<ClipPlayer src=\{localPreview\.src\}/);
  assert.match(source, /localPreview \? \(/, "composits when a proxy exists");
  assert.match(source, /Preparing the preview/, "and says so instead of rendering nothing");
  assert.doesNotMatch(source, /<SurfaceSwitch surface=\{surface\} onChange=\{setSurface\} \/>\s*\n\s*\{playable/,
    "the editor header no longer carries the toggle");
});

test("neither dialog carries a surface toggle", () => {
  // The owner removed it: "we don't need that buttons you put it like final clip and your edit. It is not needed, so it
  // is making the UI very bad." The quick dialog shows the file that exists; the editor is the edit. The state and the
  // component were deleted rather than left unrendered, so nothing can quietly bring the toggle back.
  assert.doesNotMatch(source, /SurfaceSwitch/);
  assert.doesNotMatch(source, /useState<"clip" \| "edit">/);
});

test("the construction site forwards the preview callback", () => {
  // Found live: the slot's type gained a second argument and the construction site ignored it, so the stage never learned
  // about the preview and kept playing the rendered MP4.
  assert.match(source, /editor=\{\(clipId, onPreview, onActions, head\) =>/);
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

test("the editor has the reference's header: back, title, and a way out", () => {
  const full = source.slice(source.indexOf("ref={fullEditor}"));
  assert.match(full, /aria-label="Back to the clips"/, "the back arrow the reference has on the left");
  assert.match(full, /fullTitleId/, "the clip's name beside it");
});

test("undo, redo, save and export live in the editor header, once", () => {
  // The reference puts them across the top. They belong to the edit document inside ClipEditor, so it publishes them and
  // the header draws them - and the panel must NOT also draw a second set, which is the duplication being removed.
  assert.match(source, /aria-label="Undo"/);
  assert.match(source, /aria-label="Redo"/);
  assert.match(source, />Save changes</);
  assert.match(source, /\{editorActions\?\.exporting \? "Exporting…" : "Export"\}/);
  assert.match(source, /onActions=\{onActions\}/, "the construction site forwards it to the editor");
});

test("the editor's own bar only appears when nobody took the actions", () => {
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /\{!onActions && \(/, "the bar is conditional on the header not owning it");
});

test("the right rail offers only the two things we have", () => {
  // The reference's rail has nine icons. We have captions and layout, so the rail has captions and layout. A dead icon
  // is a promise we cannot keep, so the others must not appear even greyed out.
  assert.match(source, /studio-editor-rail/);
  assert.match(source, /CAPTION_STYLES/, "the three real styles");
  assert.match(source, /LAYOUT_LABELS/, "the real layouts");
  // Check the rail's own markup, not the whole file: the comment above it names those icons in order to explain their
  // absence, and a whole-file search would match the explanation.
  const rail = source.slice(source.indexOf('className="studio-editor-rail"'), source.indexOf('className="studio-full-editor-panel"'));
  for (const absent of ["AI enhance", "Brand template", "B-roll", "Transitions", "Graphics", "My library"]) {
    assert.doesNotMatch(rail, new RegExp(absent), `"${absent}" is not a feature we have`);
  }
});

test("correction did not get lost when the transcript became a flow", () => {
  // The rewrite replaced a row-per-word list with running text. Correcting a spelling is a real edit (G2.4), so it has to
  // survive that rewrite - behind a toggle, because a permanent row of inputs is not a reading surface.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /correctWord/, "the correction operation is still called");
  assert.match(editor, /Fix wording/, "and it is reachable");
  assert.match(editor, /clip-transcript-fix/);
});
