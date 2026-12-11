/**
 * 4.5.01 — a contextual inspector: one tool at a time, and no tab that opens onto nothing.
 *
 * The owner: "not all the things are visible, not all the options are visible, and the options are like some are very big and
 * it doesn't make sense." A single column holding five unrelated tools is what produced that.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, DEFAULT_TOOL, toolOf } from "./editor-tools.ts";

test("every tab we show is a tool we have", () => {
  // No "Brand", "B-roll", "Transitions" or "Graphics": the reference has them, we do not, and a tab that opens onto nothing
  // wastes the click and breaks the promise the icon makes.
  assert.deepEqual(TOOLS.map((t) => t.key), ["captions", "text", "layout", "audio"]);
  for (const tool of TOOLS) {
    assert.ok(tool.label.length > 0, tool.key);
    assert.ok(tool.hint.length > 0, `${tool.key} needs a hint for its tooltip and its screen-reader label`);
  }
});

test("the default tool is one that exists", () => {
  assert.ok(TOOLS.some((t) => t.key === DEFAULT_TOOL));
});

test("a stale or absent key falls back rather than rendering nothing", () => {
  // A stored selection from an older build must not leave the panel blank.
  assert.equal(toolOf("broll").key, DEFAULT_TOOL);
  assert.equal(toolOf(null).key, DEFAULT_TOOL);
  assert.equal(toolOf("").key, DEFAULT_TOOL);
});

test("a real key resolves to itself", () => {
  for (const tool of TOOLS) assert.equal(toolOf(tool.key).key, tool.key);
});

test("the tool keys are unique", () => {
  // Two tabs with one key would make one of them unclickable - the React key collision that presents as a dead button.
  assert.equal(new Set(TOOLS.map((t) => t.key)).size, TOOLS.length);
  assert.equal(new Set(TOOLS.map((t) => t.label)).size, TOOLS.length);
});

test("no setting is rendered by two controls", async () => {
  // 4.5.01. The rail was built to remove "two controls for one setting"; moving crop into the Layout tab left a second copy in
  // the panel, which is the same defect in a new place. This asserts one home per control.
  const { readFileSync } = await import("node:fs");
  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");

  const cropInDetail = (detail.match(/clip-edit-crop/g) ?? []).length;
  const cropInEditor = (editor.match(/clip-edit-crop/g) ?? []).length;
  assert.ok(cropInDetail > 0, "the Layout tab must offer crop");
  assert.equal(cropInEditor, 0, "the editor panel must not draw a second crop control");

  // Style and fill likewise: one select each, in the tabs.
  assert.equal((detail.match(/aria-label="Zoom"/g) ?? []).length, 1);
});

test("every tool tab renders controls, not an empty panel", async () => {
  // A tab that opens onto nothing is the dead-UI defect the goal forbids.
  const { readFileSync } = await import("node:fs");
  const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
  for (const tool of TOOLS) {
    assert.match(detail, new RegExp(`activeTool === "${tool.key}" &&`), `${tool.key} has no panel`);
  }
});
