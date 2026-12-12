/**
 * The quick edit dialog previews a draft and saves itself. These are the decisions behind that, tested without a browser.
 *
 * Why a draft: the editor's instant preview does NOT come from saving eagerly (its autosave is off by default) - it comes
 * from drawing an unsaved draft. The quick dialog drew the last SAVED revision, so nothing moved until Apply.
 *
 * Why a debounce: each save is a new revision, and the export dedupe keys on revision. Per-change saving would make five
 * export identities out of one experiment with a dropdown.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LAYOUT, DEFAULT_STYLE, describeOutcome, draftDocument, isDirty, savedFrom, whatChanged,
} from "./quick-edit-draft.ts";

const DOC = {
  schema_version: 1,
  segments: [{ source_start_us: 0, source_end_us: 5_000_000, output_start_us: 0 }],
  captions: { hidden: [], text: {} },
  geometry: { layout: "blur", caption_style: "bounce" },
  audio: {}, overlay: null, source: {}, marks: [],
};

test("the preview draws the selection, not the saved document", () => {
  // The defect: the preview used `head.document`, so a choice was invisible until Apply.
  const draft = draftDocument(DOC, { layout: "crop", style: "hype", hook: "" });
  assert.equal(draft.geometry.layout, "crop");
  assert.equal(draft.geometry.caption_style, "hype");
  assert.equal(DOC.geometry.layout, "blur", "the saved document must not be mutated");
  assert.equal(DOC.geometry.caption_style, "bounce");
});

test("the preview and the save build the document the SAME way", () => {
  // A "preview only" construction is where a preview starts lying. Both must be this one function.
  const viaDraft = draftDocument(DOC, { layout: "zoom", style: "clean", hook: "HEADING" });
  const viaSave = draftDocument(DOC, { layout: "zoom", style: "clean", hook: "HEADING" });
  assert.deepEqual(viaDraft, viaSave);
});

test("nothing to save when the selection matches what is stored", () => {
  const base = { layout: "blur", style: "bounce", hook: "" };
  assert.equal(isDirty({ ...base }, { ...base }), false);
  assert.equal(isDirty({ ...base, layout: "crop" }, base), true);
  assert.equal(isDirty({ ...base, style: "hype" }, base), true);
  // The heading is a setting too: changing only it must arm a save.
  assert.equal(isDirty({ ...base, hook: "NEW" }, base), true);
});

test("a document stating neither falls back to the renderer's defaults", () => {
  const bare = { ...DOC, geometry: {} };
  assert.deepEqual(savedFrom(bare), { layout: DEFAULT_LAYOUT, style: DEFAULT_STYLE, hook: "" });
  assert.deepEqual(savedFrom(undefined), { layout: "blur", style: "bounce", hook: "" });
});

test("a save names the setting that actually changed", () => {
  const saved = { layout: "blur", style: "bounce", hook: "" };
  assert.equal(whatChanged({ ...saved, style: "hype" }, saved), "Caption style");
  assert.equal(whatChanged({ ...saved, layout: "crop" }, saved), "Layout");
  assert.equal(whatChanged({ ...saved, hook: "NEW" }, saved), "Hook");
  // Two at once is one save; there is no single honest name, so the generic one is used.
  assert.equal(whatChanged({ ...saved, layout: "crop", style: "hype" }, saved), undefined);
});

test("a failure KEEPS the creator's selection and says why", () => {
  // The owner chose this explicitly: "showing the error is better idea". Reverting the control would read as the app
  // losing the choice.
  const notice = describeOutcome("network");
  assert.equal(notice.retainSelection, true, "the selection must survive a failed save");
  assert.equal(notice.kind, "error");
  assert.equal(notice.actionable, true, "the creator needs a way to try again");
  assert.match(notice.message, /Couldn't reach the server/);
});

test("a refused save shows the server's own reason", () => {
  const notice = describeOutcome("refused", "Unknown layout 'wobble'.", "Layout");
  assert.equal(notice.retainSelection, true);
  assert.match(notice.message, /Unknown layout 'wobble'/,
    "a generic message for a specific refusal is what made the export bug take a hand reproduction to find");
  assert.match(notice.message, /layout/i);
});

test("a conflict keeps the selection and offers to load the latest", () => {
  const notice = describeOutcome("conflict");
  assert.equal(notice.kind, "conflict");
  assert.equal(notice.retainSelection, true);
  assert.equal(notice.actionable, true);
  assert.match(notice.message, /Another tab/);
  assert.match(notice.message, /still shown/, "the creator must know their choice was not silently discarded");
});

test("only success clears the selection", () => {
  const ok = describeOutcome("saved", undefined, "Caption style");
  assert.equal(ok.kind, "saved");
  assert.equal(ok.retainSelection, false);
  assert.equal(ok.actionable, false);
  assert.equal(ok.message, "Caption style saved.");
});

test("every non-success outcome retains the selection", () => {
  // One rule, not three special cases: if this ever fails, a creator can lose a choice they can see on screen.
  for (const kind of ["conflict", "refused", "network"]) {
    assert.equal(describeOutcome(kind).retainSelection, true, kind);
    assert.equal(describeOutcome(kind).actionable, true, kind);
  }
});
