/**
 * 4.6.01 — the Export button's contract: pinned revision, explained refusals, one dispatch per press.
 *
 * A 409 from a stale revision is not a 500 and must not be shown as one: the server writes its refusal for a creator, so the
 * message is surfaced as-is. This is the difference between "something went wrong" and "that clip changed since you opened
 * it - reload before exporting".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");

test("the export posts the revision it is looking at", () => {
  assert.match(detail, /"If-Match-Revision": String\(baseRevision\)/);
  assert.match(detail, /"Idempotency-Key": crypto\.randomUUID\(\)/);
});

test("a server refusal is shown as written, not swallowed", () => {
  // The endpoint answers 428 without a revision and 409 on a stale one, both with a creator-readable message.
  assert.match(detail, /throw new Error\(body\?\.detail \?\? "Couldn’t export this clip\."\)/);
});

test("the export saves first, because it reads the stored document", () => {
  // Exporting an unsaved edit renders the previous revision - the exact bug this goal exists to close.
  const at = editor.indexOf("async function exportNow()");
  const block = editor.slice(at, at + 1200);
  assert.ok(block.indexOf("await save(") < block.indexOf("onExport("), "save must come before dispatch");
});

test("a conflicting save blocks the export rather than rendering the wrong revision", () => {
  assert.match(editor, /store\?\.state === "conflict"/);
  assert.match(editor, /Resolve the conflicting save before exporting/);
});

test("a second press cannot dispatch twice", () => {
  assert.match(editor, /if \(exporting \|\| !onExport\) return;/);
});
