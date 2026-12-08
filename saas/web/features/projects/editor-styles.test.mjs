/**
 * Every class the editor uses must exist in the stylesheet.
 *
 * Found in production: clip-editor.tsx shipped with `clip-editor-words`, `clip-editor-state` and friends, and none of
 * them were in globals.css. The panel rendered as unstyled flow content with every control on top of the next, which the
 * owner described as "completely mixed". Nothing in the build complains about a class that does not exist.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
const source = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");

test("every class used by the editor is defined", () => {
  const used = new Set();
  for (const match of source.matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`\})/g)) {
    for (const token of (match[1] ?? match[2] ?? "").split(/\s+/)) {
      // Only assert on our own editor classes; utility classes come from the design system.
      // A template class like clip-editor-state--${state} is checked by its prefix, since the suffix is runtime data.
      const base = token.includes("${") ? token.slice(0, token.indexOf("${")) : token;
      if (!base) continue;
      if (base.startsWith("clip-edit") || base.startsWith("clip-editor")) used.add(base);
    }
  }
  assert.ok(used.size > 0, "the editor must use some of its own classes");
  const missing = [...used].filter((name) => !css.includes(`.${name}`));
  assert.deepEqual(missing, [], "a class with no rule renders as unstyled content");
});
