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
  // G3.3.1: the handler now also receives the revision being exported, so the server can refuse a stale one.
  assert.match(editor, /onExport\?:\s*\(changes: object, revision: number\)/,
    "the editor must accept an export handler, and tell it which revision");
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
  assert.match(source, /onClick=\{\(\) => openEditor\(selected.id\)\}>\s*<Scissors[^>]*\/> Edit view/);
  assert.match(source, /editorClipId === selected.id && <dialog ref=\{fullEditor\}/);
  assert.match(source, /if \(element && !element.open\) element.showModal\(\)/);
  assert.match(source, /if \(!fullEditor.current\?\.open\) setEditorClipId\(null\)/);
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

test("the text layer has an authoring surface, and it edits the stored document", () => {
  // G3.5.2 shipped renderable but with no way to create one. This is the gap closing: a control that writes the same
  // `overlay` the painter draws and the renderer burns in - never a preview-only draft, because a draft is how a preview
  // comes to disagree with its export.
  assert.match(source, /function TextLayerField/);
  assert.match(source, /<TextLayerField overlay=\{editorActions\?\.overlay \?\? null\}/);
  assert.match(source, /studio-text-grid/, "a 3x3 position picker, not two free sliders");
  assert.match(source, /aria-label="Text colour"/);
  assert.match(source, /aria-label="Text size"/);
  assert.doesNotMatch(source, /previewOnly/, "no preview-only state exists");
});

test("setting the text layer goes through the document, not local state", () => {
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /overlay: \(store\.document\.overlay as OverlayInput \| null\) \?\? null/);
  assert.match(editor, /setOverlay: \(next\) => \{/);
  assert.match(editor, /update\(\(document\) => setOverlay\(document, next\)\)/);
});

test("the reframe is drawn by the preview AND the renderer, from one stored crop", () => {
  // Found by audit: geometry.crop was stored, validated and read by NEITHER surface. "Crop to 80%" wrote a value nothing
  // drew, so a creator could crop and get an uncropped export with no error at any point.
  const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");
  assert.match(player, /document\.geometry\.crop/, "the preview reads the stored crop");
  assert.match(player, /transform: `scale\(/, "and applies it as a transform on the video itself");

  const render = readFileSync(new URL("../../../../studio/render.py", import.meta.url), "utf8");
  assert.match(render, /def _crop_chain/, "the renderer has the equivalent");
  assert.match(render, /crop_text, crop_w, crop_h = _crop_chain\(clip\.get\("crop"\)/, "and is called with the stored crop");

  const exportPlan = readFileSync(new URL("../../../workers/export.py", import.meta.url), "utf8");
  assert.match(exportPlan, /crop=_crop_of\(geometry\)/, "the plan carries it from the document to the renderer");
});

test("the length control describes the whole clip, not its first part", () => {
  // A document with a removed gap has several segments. Reading `segments[0]` here showed the wrong length AND let
  // `trim()` rebuild the document as one continuous range, silently undoing the cut.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /const pieces = piecesOf\(store\.document\)/);
  assert.match(editor, /pieces\[0\]\.startUs/);
  assert.match(editor, /pieces\[pieces\.length - 1\]\.endUs/);
  assert.match(editor, /const clipSeconds = pieces\.reduce/, "the length is summed, not a span");
  // The span between the outer bounds counts the removed gap as if it were still there.
  assert.doesNotMatch(editor, /This clip is <b>\{formatClock\(\(segment\.source_end_us - segment\.source_start_us\)/);
});

test("the trim handler and the export payload use the outer bounds too", () => {
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  // `indexOf("setTrim:")` finds the TYPE declaration first, so this anchors on the implementation's own signature.
  const from = editor.indexOf("setTrim: ({ start: nextStart, end: nextEnd }) =>");
  assert.ok(from > 0, "the trim handler must exist");
  const handler = editor.slice(from, from + 1200);
  assert.match(handler, /const outerStart = pieces\[0\]\.startUs/, "the trim's other edge is the clip's, not the piece's");
  const exporter = editor.slice(editor.indexOf("async function exportNow"));
  assert.match(exporter, /const pieces = piecesOf\(store!\.document\)/);
});

test("the inspector renders the stored breakdown, in three distinct states", () => {
  // G4.1 C1.1/C1.2. The panel used to say "We have no such split - the score is one number", which stopped being true the
  // moment migration 0022 landed; the comment outlived the fact.
  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
  assert.match(detail, /function BreakdownRows/);
  assert.match(detail, /<BreakdownRows breakdown=/, "the inspector uses it");
  assert.match(detail, /breakdown === "sparse"/, "sparse is named, not silently hidden");
  assert.match(detail, /Not scored: \{missing\} of 4/);
  assert.doesNotMatch(detail, /We have no such split/, "the stale claim must be gone");
});

test("a zero score is drawn as zero, not as 'Hand'", () => {
  // The old badge used `clip.score ?? "Hand"`, so 0 would render as "Hand" - turning "judged worthless" into "unscored".
  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
  assert.match(detail, /typeof clip\.score === "number" \? clip\.score/);
  assert.doesNotMatch(detail, /\{clip\.score \?\? "Hand"\}/);
});

test("the breakdown survives the hosted-to-local mapping", () => {
  // `?? undefined` would have collapsed an explicit null into absent, which is the distinction the server just made.
  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
  assert.match(detail, /breakdown: c\.breakdown \?\? undefined, dimensions: c\.dimensions \?\? undefined/);
});

test("the timeline draws the document's trim, not the artifact row", () => {
  // 4.4.02. The timeline was handed `selected.local.start`/`end`, which is the artifact's immutable range. A trim changed
  // the document and the export, and the timeline went on drawing the original clip - the owner's "clip length I cannot
  // adjust". The fix is that the editor publishes its live bounds and the timeline prefers them.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /trimStartUs: piecesOf\(store!\.document\)\[0\]\?\.startUs/);
  assert.match(editor, /trimEndUs: piecesOf\(store!\.document\)\.at\(-1\)\?\.endUs/);

  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
  assert.match(detail, /start=\{\(editorActions\?\.trimStartUs \?\?/,
    "the timeline must prefer the live trim");
  assert.match(detail, /end=\{\(editorActions\?\.trimEndUs \?\?/);
});

test("trim bounds come from the document even when it has several segments", () => {
  // A gapped document's bounds are the OUTER edges of its pieces, which `piecesOf` gives and `segments[0]` did not.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  const block = editor.slice(editor.indexOf("trimStartUs:"));
  assert.doesNotMatch(block.slice(0, 400), /segments\[0\]/);
});

test("a finished export is shown, not swallowed", () => {
  // 4.6.01. `setExported(true)` ran on success and `exported` was read by NOTHING: the button said "Exporting…", returned to
  // "Export", and that was all. The owner's "nothing is exporting, nothing is changing" was accurate - the render was
  // dispatched and its result discarded.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /^\s*exported: boolean;/m, "the editor must publish the outcome");
  assert.match(editor, /^\s*exported,$/m, "and fill it in");

  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
  assert.match(detail, /editorActions\?\.exported &&/, "the header must render it");
  assert.match(detail, /studio-export-done/, "and render it visibly");
});

test("the export confirmation offers the file", () => {
  // "Exported" without a link leaves the creator to hunt for the download they just made.
  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
  const block = detail.slice(detail.indexOf("studio-export-done"));
  assert.match(block.slice(0, 400), /download/);
});

test("the full editor occupies space only while its dialog is open", () => {
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.clip-dialog\.studio-full-editor:not\(\[open\]\)\s*\{\s*display: none;/);
  assert.match(css, /\.clip-dialog\.studio-full-editor\[open\]\s*\{\s*display: flex;/);
});
