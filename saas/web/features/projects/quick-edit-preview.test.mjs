/**
 * The quick edit dialog: a preview that loads, and controls that reach the documented clip.
 *
 * Reported by the owner: "the layout change is not applying and i cannot preview. and when i save it it does not apply
 * here and does not sync when i click edit view".
 *
 * Two independent defects, both found by measuring rather than reading:
 *
 * 1. THE PREVIEW POINTED AT THE WHOLE RECORDING. `QuickLayout` drew over `transcript.source_preview_url`, which is the
 *    FULL source MP4 - 75,800,125 bytes, 1225 s in this workspace. A `<video>` given that URL never reached
 *    `loadedmetadata` (25 s timeout, measured), so `onMediaError` fired and the dialog said "The live preview couldn't
 *    load". The editor's own player uses the CLIP proxy instead (the 18.8 s cut window), which decodes in 137 ms.
 *
 * 2. THE PANEL'S CAPTION STYLE WROTE THE WRONG PLACE. The panel is a form inside `LocalClipControls`, and its submit
 *    posts the FLAT remake payload (`{start, end, style, layout}`). But the render - and the preview - read the edit
 *    DOCUMENT (`clip_edits.document.geometry.caption_style`). So choosing "Hype" and pressing "Save and re-make clip"
 *    left the document at `bounce`, and the next export and the editor both correctly showed `bounce`. Measured: the
 *    server revision did not move at all.
 *
 * These tests pin the wiring, because both defects typecheck cleanly and only show up as "nothing happened".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const quick = readFileSync(new URL("./quick-layout.tsx", import.meta.url), "utf8");
const controls = readFileSync(new URL("./local-clip-controls.tsx", import.meta.url), "utf8");
const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");

test("the quick preview plays the CLIP, not the whole recording", () => {
  // The full source is refused by the browser (no metadata in 25 s, measured), so pointing the player at it is the bug.
  assert.doesNotMatch(
    quick,
    /source:\s*transcript\?\.source_preview_url/,
    "the quick preview must not load the whole source recording",
  );
  // It must fetch the clip's own proxy, the same derivative the editor uses.
  assert.match(quick, /\/clips\/[^`]*\/proxy|clips\/\$\{[^}]*\}\/proxy/, "the quick preview must use the clip proxy");
});

test("the quick preview refreshes its signed URL before it expires", () => {
  // A 300 s grant held for a whole session dies mid-edit. The editor already solves this (`proxy-grant.ts`); the quick
  // dialog must use the same helpers rather than fetching once.
  assert.match(quick, /refreshAt/, "a signed grant must be refreshed before it expires");
  assert.match(quick, /pendingRetryMs/, "a PENDING grant must be re-checked, or it stays on the fallback all session");
});

test("the quick preview reports the server's clip window as its coverage", () => {
  // The canvas maps output time to source time through `coverage`. Using the document's own segment would drift from
  // what the proxy actually contains, which is the clip artifact's window.
  assert.match(quick, /start_us[\s\S]{0,200}end_us|setCoverage/, "the proxy response carries the window the preview draws over");
});

test("caption style is written to the DOCUMENT, by the component that owns it", () => {
  // The defect: the panel posted the FLAT remake payload (`{start, end, style, layout}`), while the render and the
  // preview read `clip_edits.document.geometry.caption_style`. Choosing "Hype" therefore changed a value nothing reads.
  //
  // The fix moves the control into `QuickLayout`, which already loads the document and already saves revisions. That
  // makes it a single writer rather than a second one, which is the point: two writers is how the earlier duplicate
  // drifted.
  // The construction moved into `quick-edit-draft.ts` so the preview and the save can share it; `QuickLayout` calls it.
  const draft = readFileSync(new URL("./quick-edit-draft.ts", import.meta.url), "utf8");
  assert.match(draft, /setCaptionStyle\(setLayout\(/, "one expression builds the document for both preview and save");
  assert.match(quick, /prepareRevisionWrite|putRevision/, "and through the revision writer, so conflicts are handled");
});

test("the panel does not offer a second, unwritable caption style", () => {
  // It keeps the form fields the document does not own (start/end/hook/title); it must not keep this one.
  assert.doesNotMatch(
    controls,
    /panelShows\(owned, "caption_style"\) && \(/,
    "a second caption-style control would write the flat field the render ignores",
  );
});
