/**
 * One setting, one control.
 *
 * The owner: "in this layout we have caption style and style both does the same thing... caption style does not work for
 * now." Both were real controls. The rail's "Style" writes the edit document; the panel's "Caption style" writes the flat
 * clip field. `export.py` prefers the document, so the panel's control was silently ignored on every clip that had a saved
 * document - which is every clip anyone had edited.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { panelMustSkip, panelShows } from "./inspector-ownership.ts";

test("the panel drops a setting the editor's rail owns", () => {
  // This is the defect: two controls, one setting, and the one the creator can see change nothing because the other wins.
  assert.equal(panelShows(true, "caption_style"), false);
  assert.equal(panelShows(true, "layout"), false);
});

test("with no editor, the panel keeps both controls", () => {
  // A clip with no document has no rail. Hiding the panel's controls then would leave NO way to set a style at all.
  assert.equal(panelShows(false, "caption_style"), true);
  assert.equal(panelShows(false, "layout"), true);
});

test("the rail owns layout for exactly the same reason as caption style", () => {
  // Layout was fixed first (`layoutViaEdit`); caption style was left behind. The rule is one rule, not two special cases.
  assert.deepEqual([...panelMustSkip(true)].sort(), ["caption_style", "layout"]);
  assert.deepEqual([...panelMustSkip(false)], []);
});

test("each call answers from the rule, not from a set a caller has mutated", () => {
  // A module-level singleton would let one panel's mutation change every other panel's answer, which is the kind of bug
  // that only shows up with two editors open. Every call builds its own set.
  const first = panelMustSkip(true);
  first.delete("layout");
  assert.equal(panelShows(true, "layout"), false,
    "mutating a returned set must not change the next call's answer");
});
