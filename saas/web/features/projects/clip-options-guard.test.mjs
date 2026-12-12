/**
 * A failed clip-options request must not take the clip review down with it.
 *
 * `ClipFields` renders `Object.entries(options.styles)` and `Object.entries(options.layouts)`. In the hosted path
 * `options` is `remake.options ?? data.options`, and `remake.options` comes from `GET …/clip-options`. When that request
 * fails, `remake.options` is undefined AND `data.options` is undefined too, because the local `/api/status` fetch is
 * skipped while `cloudPending` - so the expression yields undefined and `Object.entries` throws
 * "Cannot convert undefined or null to object".
 *
 * The whole review page then falls to its error boundary: the creator cannot edit, cannot export, and is told only that
 * "this page couldn't load". One failed options request removed the entire surface.
 *
 * The styles and layouts have sensible defaults. A missing catalog must degrade to those, not to a blank page.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const controls = readFileSync(new URL("./local-clip-controls.tsx", import.meta.url), "utf8");

test("no style catalogue is dereferenced in the panel at all", () => {
  // This assertion used to require `const styles = options?.styles ?? FALLBACK_STYLES`, because reading the raw prop was
  // what threw "Cannot convert undefined or null to object" and took the whole review page down.
  //
  // The control has since moved to `QuickLayout`, which reads its own engine-checked table, so the panel has no style
  // catalogue left to default. The crash is now impossible for a stronger reason than a guard: the dereference is gone.
  assert.doesNotMatch(controls, /Object\.entries\(options\.styles\)/, "the raw prop must never be dereferenced");
  assert.doesNotMatch(controls, /options\?\.styles/, "the panel no longer needs a style catalogue");
});

test("the layout list falls back too", () => {
  assert.doesNotMatch(controls, /Object\.entries\(options\.layout\)/);
  assert.match(controls, /const layouts = options\?\.layouts/, "the layout catalog must be defaulted before use");
});

test("the defaults are the same four layouts the renderer draws", () => {
  // A fallback that offered a layout the engine cannot draw would be a dead choice.
  for (const id of ["blur", "zoom", "crop", "gameplay"]) {
    assert.ok(controls.includes(id), `${id} is missing from the fallback list`);
  }
});

test("the caption style control lives where the document is owned", () => {
  // This control used to sit in the panel, where `clip.style || "bounce"` fed a select that posted the FLAT remake
  // field. The render reads the document, so that select changed nothing. It now lives in `QuickLayout` and defaults to
  // the saved document value, which also removes the risk this test guarded against: a hand-written fallback list that
  // omitted the default and rendered a blank select.
  const quick = readFileSync(new URL("./quick-layout.tsx", import.meta.url), "utf8");
  // The default now lives in `quick-edit-draft.ts` (one place that answers "what is saved right now"), so assert there.
  const draft = readFileSync(new URL("./quick-edit-draft.ts", import.meta.url), "utf8");
  assert.match(draft, /geometry\?\.caption_style \?\? DEFAULT_STYLE/, "the default must come from the document");
  assert.match(draft, /DEFAULT_STYLE = "bounce"/);
  assert.match(quick, /Object\.entries\(CAPTION_STYLES\)/, "the options come from the engine-checked table");
  assert.doesNotMatch(controls, /FALLBACK_STYLES/, "a dead fallback list would be a second source of truth");
});
