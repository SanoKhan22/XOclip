/**
 * The CLIENT must send the revision it is exporting (DG5.1).
 *
 * `saas/api/remakes.py::submit` refuses a remake with **428** unless `If-Match-Revision` is present, and with **409** when it
 * is stale. That refusal exists for a good reason - the export must render the revision the creator was looking at, not
 * whatever head happens to hold - and `tests/test_export_revision.py` already proves the SERVER declares the header.
 *
 * What no test covered is the other half: whether the client SENDS it. There are two export paths and they were built
 * separately:
 *
 *   clip-editor -> project-detail onExport   sends `If-Match-Revision`
 *   LocalClipControls -> hosted-remake.submit   did NOT
 *
 * The second one is the Quick Edit remake button, reachable from the quick dialog whenever `hostedRemake` is provided. With
 * the header missing, every press of it is a 428 - the server refusing with "say which revision you are exporting" - which
 * surfaces to the creator as a remake that never starts.
 *
 * So this asserts on the SOURCE of the client, because the defect is a missing header in a fetch call and no unit test would
 * reach it without inventing a whole browser. It is the same technique the repo already uses for wiring that TypeScript
 * cannot catch (a header name is a string).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const remake = readFileSync(new URL("../staging/hosted-remake.ts", import.meta.url), "utf8");
const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");

/** Comments stripped, so these assertions pin CODE and never prose - the comments here discuss the bug at length. */
function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const live = code(remake);
const liveDetail = code(detail);

test("the remake submit sends If-Match-Revision", () => {
  // The fetch inside `submit`, which is the Quick Edit remake call.
  const at = live.indexOf("async function submit");
  assert.ok(at > -1, "submit must exist");
  const body = live.slice(at, live.indexOf("return { options", at));
  assert.match(body, /"If-Match-Revision"/, "submit must send the revision it is exporting");
});

test("the revision comes from the loaded remake state, not a literal", () => {
  // A hard-coded 0 would defeat the check: the server would accept it only when head really is 0, and 409 otherwise, which is
  // the same symptom with a more confusing message.
  const at = live.indexOf("async function submit");
  const body = live.slice(at, live.indexOf("return { options", at));
  assert.doesNotMatch(body, /"If-Match-Revision":\s*"0"/, "the revision must not be a literal");
  assert.match(body, /[Rr]evision/, "and it must be derived from the loaded state");
});

test("the editor's export path still sends it too", () => {
  // The path that already worked, pinned so a future refactor cannot quietly drop it while the other one is being fixed.
  assert.match(liveDetail, /"If-Match-Revision":\s*String\(baseRevision\)/,
    "the editor export must keep sending the revision it is exporting");
});

test("a 428 is not swallowed into a silent success", () => {
  // The remake hook retries 502/504 (a gateway timeout can hide a successful admission) and rethrows everything else. A 428
  // must therefore reach the caller rather than being treated as a transient failure to retry forever.
  assert.match(live, /\[502, 504\]/, "only gateway timeouts are retried");
  assert.doesNotMatch(live, /\[428\]|428,/, "a missing-precondition must not be retried as if it were transient");
});

test("a 200 that is an HTML error page is refused at the boundary", () => {
  // DG5.1's explicit requirement: reject HTML/error responses at the API boundary. A gateway can return its own HTML with a
  // 200; `response.json()` on that throws a bare SyntaxError and the caller reports "couldn't download", losing the cause -
  // and the download path would point a browser at that page under an `.mp4` name.
  const client = code(readFileSync(new URL("../staging/staging-client.ts", import.meta.url), "utf8"));
  assert.match(client, /content-type/, "the response type must be checked before parsing");
  assert.match(client, /includes\("json"\)/, "and non-JSON must be refused rather than parsed");
});

test("a save tells the shared state to refresh, not only an export", () => {
  // Bug 3. `save()` in the editor PUT the revision and marked the store saved, but never called back to the parent - so the
  // clip list and the quick dialog kept whatever they had loaded. The only refresh hook was `onExported`, which fires after an
  // EXPORT. A creator who saved and switched views saw the old values until a manual reload.
  const editor = code(readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8"));
  // `save` is declared AFTER `exportNow`, so the slice runs to the end of the function that follows it.
  const start = editor.indexOf("async function save(");
  const end = editor.indexOf("function exportNow(", start) > -1
    ? editor.indexOf("function exportNow(", start)
    : editor.indexOf("\n  }", editor.indexOf("return true;", start));
  const body = editor.slice(start, end > start ? end : start + 3000);
  assert.ok(body.length > 200, "the save function must be found");
  assert.match(body, /onSaved\?\./, "a successful save must notify the caller so shared state can refresh");
});

test("the save callback is wired to the shared refresh", () => {
  // The hook existing is not enough; the dialog has to pass it, and it has to be `refreshClips`.
  const detail = code(readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8"));
  assert.match(detail, /onSaved=\{\(\) => void refreshClips\(\)\}/,
    "the editor must be given a save callback that refreshes the shared clips");
});
