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

test("the style list falls back rather than dereferencing a missing catalog", () => {
  // `Object.entries(options.styles)` straight from the prop is the crash.
  assert.doesNotMatch(controls, /Object\.entries\(options\.styles\)/, "the raw prop is dereferenced without a guard");
  assert.match(controls, /const styles = options\?\.styles/, "the catalog must be defaulted before use");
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

test("the default caption style is still one the fallback offers", () => {
  // `clip.style || "bounce"` selects the value; if the fallback list did not contain it the select would render blank and
  // the creator's saved style would look lost.
  assert.match(controls, /clip\.style \|\| "bounce"/, "the default style changed");
  assert.match(controls, /bounce: "Bounce"/, "the fallback must offer the default, or the select renders empty");
});
