/**
 * No hook may appear after an early return.
 *
 * Found in production: opening a clip blanked the entire page with React error #310 ("rendered more hooks than during
 * the previous render"). The cause was a `useRef` sitting below `if (!store) return <Loading/>` — on the first render the
 * component returned before reaching it, so the hook count differed between renders.
 *
 * Nothing else caught this: typecheck passes, every unit test of the store passes, and the component simply unmounts the
 * app when it runs. It is a structural rule, so it is checked structurally.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const HOOK = /\b(use[A-Z]\w*)\s*\(/g;
const source = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");

test("every hook is declared before the first early return", () => {
  // Work on the component's own line range, and find the guard returns by their actual shape (`if (...) return`),
  // not by indentation alone - the previous version matched the final JSX return instead and proved nothing.
  const lines = source.split("\n");
  const start = lines.findIndex((l) => l.includes("export function ClipEditor"));
  assert.ok(start >= 0, "the component must exist");

  let firstGuard = Infinity;
  const hooks = [];
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s{2}if \(.*\)\s*\{?\s*$/.test(line) && /return/.test(lines[i + 1] ?? "")) {
      firstGuard = Math.min(firstGuard, i);
    }
    if (/^\s{2}if \([^)]*\)\s*return\b/.test(line)) firstGuard = Math.min(firstGuard, i);
    if (/^\s{2}(?:const \w+ =\s*)?use[A-Z]\w*\(/.test(line)) hooks.push({ line: i, text: line.trim() });
  }

  assert.notEqual(firstGuard, Infinity, "the component must have an early return to guard against");
  const after = hooks.filter((h) => h.line > firstGuard);
  assert.deepEqual(after, [], "a hook after an early return makes the hook count differ between renders");
});

test("the guard is detected at all, so the rule cannot silently stop checking", () => {
  // A meta-test: if the guard regex stops matching, the main test would pass vacuously.
  const found = /^\s{2}if \(!store\)\s*return/m.test(source);
  assert.ok(found, "the early return this rule exists for must still be findable");
});

test("there are no hooks inside the JSX return", () => {
  const jsxStart = source.indexOf("\n  return (");
  const jsx = source.slice(jsxStart);
  const inside = [...jsx.matchAll(/=\{?\s*(use[A-Z]\w*)\(/g)].map((m) => m[1]);
  assert.deepEqual(inside, [], "calling a hook conditionally in JSX is the same bug");
});
