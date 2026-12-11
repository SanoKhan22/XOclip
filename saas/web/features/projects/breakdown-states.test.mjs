/**
 * C1.2 — "missing" and "zero" (and "absent") must be DIFFERENT STATES in the API and the UI.
 *
 * The API has three: `absent` (never judged), `sparse` (some dimensions), `complete`. The UI collapsed the first two into
 * nothing at all, so an unjudged clip and a broken panel looked identical - a blank space where a fact should be.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

test("an unjudged clip says so instead of drawing nothing", () => {
  assert.match(detail, /wasn’t scored, so there is no breakdown/,
    "absent must be a sentence, not a blank space");
});

test("the absent branch is reached for both a null object and the absent state", () => {
  // Either one alone leaves a hole: a clip with `breakdown: "absent"` and no dimensions, or the reverse.
  const at = detail.indexOf("function BreakdownRows");
  const block = detail.slice(at, at + 1200);
  assert.match(block, /breakdown === "absent" \|\| !dimensions/);
});

test("a partially scored clip is still named as partial", () => {
  assert.match(detail, /Not scored: \{missing\} of 4/);
});

test("the three states are visually distinct, not just textually", () => {
  // A class with no rule is an unstyled element that renders as body text - the same failure the editor styles test catches.
  assert.match(css, /\.studio-inspector-breakdown\.is-absent \{/);
  assert.match(css, /\.studio-inspector-dim-missing \{/);
  assert.match(css, /\.studio-inspector-dim-score \{/);
});

test("a zero score renders as zero, not as missing", () => {
  // `typeof ... === "number"` is what keeps 0 a real score. A truthiness check would drop it and call the dimension missing.
  const at = detail.indexOf("function BreakdownRows");
  const block = detail.slice(at, at + 900);
  assert.match(block, /typeof scored\[key\]\?\.score === "number"/);
  assert.doesNotMatch(block, /filter\(\(\{ key \}\) => scored\[key\]\?\.score\)/);
});
