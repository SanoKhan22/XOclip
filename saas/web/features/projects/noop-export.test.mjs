/**
 * Exporting twice with no change must not save a second revision, and must not render twice.
 *
 * THE COST. `exportNow` saves before exporting, so the file matches the screen. That save used to insert a revision even
 * when the document was byte-identical to the head. The export dedupe keys on `(flat edit, edit_revision)`, so two identical
 * presses produced two revisions, the dedupe saw two identities, and the second press paid for a Modal render of a file
 * that already existed. Measured before the fix: 40 consecutive identical saves made 40 revisions.
 *
 * The fix is in both layers, and both are pinned here because a fix in only one of them still leaks money:
 *   * the editor does not call save at all when the document is not dirty;
 *   * the save endpoint returns the existing revision (200) instead of inserting when the digest matches the head.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");

/** The body of `exportNow`, with comments stripped so this pins behaviour rather than prose. */
function exportBody() {
  const at = editor.indexOf("async function exportNow()");
  assert.ok(at > -1, "the export flow must exist");
  const raw = editor.slice(at, editor.indexOf("\n  }", at));
  return raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

test("the export does not save a document that has not changed", () => {
  // The cheap half of the fix. `dirty` means "the stored head differs from the screen", so not dirty means the head IS
  // what the creator is looking at - exporting its revision renders the picture they see.
  const body = exportBody();
  assert.match(body, /store\?\.dirty \? await save\(/, "a clean document must skip the save round trip entirely");
  assert.match(body, /if \(!saved\)/, "a genuinely failed save must still stop the export");
});

test("the outcome is still recorded only after the server accepted", () => {
  // Ordering matters: recording before `onExport` would count a refused export as an outcome and teach the ranking from
  // something that did not happen.
  const body = exportBody();
  const exportAt = body.indexOf("await onExport(");
  const recordedAt = body.indexOf("setExported(true)");
  assert.ok(exportAt > -1 && recordedAt > -1, "both steps must be present");
  assert.ok(exportAt < recordedAt, "the outcome must follow the accepted export");
});

test("the server turns an identical save into a no-op, not a new revision", () => {
  // The defence on the other end. Even a client that always saves must not be able to make revisions (and therefore
  // renders) out of nothing.
  const source = readFileSync(new URL("../../../api/edits.py", import.meta.url), "utf8");
  assert.match(source, /decide_save\(/, "the endpoint must ask the shared decision function");
  assert.match(source, /decision\.action == "unchanged"/, "and handle the unchanged case");
  // 200, not 201: nothing was created, and the client reads the revision from the body to reuse what is rendered.
  assert.match(source, /response\.status_code = 200/);
});

test("the decision compares CONTENT, not just revisions", () => {
  // A client saving the same document repeatedly always sends a base equal to the head, so the base check passes and only
  // the digest can tell us there is nothing to do. Comparing revisions alone is exactly the bug.
  const source = readFileSync(new URL("../../../../saas/data/edits.py", import.meta.url), "utf8");
  assert.match(source, /head_hash == digest/, "the no-op test must be on the content hash");
});
