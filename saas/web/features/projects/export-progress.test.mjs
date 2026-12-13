/**
 * DG5.1 — an accepted export is not a finished export.
 *
 * `POST …/remakes` answers 202 with a remake whose status is `queued`. The worker then renders for seconds. The client used
 * to call `refreshClips()` and declare success straight away, so the creator saw "Exported" over a clip whose file did not
 * exist yet - and the download link either 404'd or pointed at an old render.
 *
 * The status endpoint already exists: `GET …/remakes/{remake_id}` returns `queued` | `running` | `done` | `failed`.
 * Nothing polled it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");

test("the accepted export's id is kept so its status can be read", () => {
  const at = detail.indexOf("/remakes`");
  assert.ok(at > -1, "the export dispatch must still be here");
  const block = detail.slice(at, at + 2200);
  // The body is now read only after its CONTENT-TYPE is checked (DG5.1): a 200 that is an HTML error page must not be parsed
  // as a remake, or the poll is skipped and the screen reports an export that was never queued.
  assert.match(block, /content-type/, "the response type must be checked before the body is trusted");
  assert.match(block, /JSON\.parse|response\.json\(\)/, "the accepted body must still be read for its id");
  assert.match(block, /accepted\?\.id/, "the 202 body carries the remake id the poll needs");
});

test("the client polls the remake until it leaves queued/running", () => {
  assert.match(detail, /remakes\/\$\{[^}]+\}/, "the status endpoint must be called");
  assert.match(detail, /"done"|'done'/, "the poll must look for the finished status");
});

test("export progress is shown, not assumed", () => {
  // `exporting` must stay true until the RENDER completes, not until the POST is accepted. A UI that jumps straight to
  // "Exported" over a clip whose file does not exist yet is the owner's bug.
  assert.match(detail, /await pollRemake\(/, "the dispatch must await the render, not just the POST");
  assert.match(detail, /onExport=|onExport\b/, "the dispatch is wired through onExport");
});

test("a failed render is reported as a failure, not as a finished export", () => {
  // Throwing is how the editor turns it into an error message; returning quietly would show "Exported" over nothing.
  // Read the HELPER, not the call site.
  const at = detail.indexOf("async function pollRemake");
  assert.ok(at > -1, "the poll helper must exist");
  const body = detail.slice(at, at + 1800);
  assert.match(body, /"failed"/, "a failed remake must be recognised");
  assert.match(body, /throw new Error/, "a failed render must throw so the editor shows the error");
  // AND it must carry the recorded reason. The old message was "Try again, or shorten the clip" for every failure, which
  // sent the owner looking for a cause in the clip's length when the cause was a frame the renderer could not resolve.
  assert.match(body, /failure_reason/, "the server records why; the message must use it rather than guess");
  assert.match(body, /The export failed: \$\{detail\}/, "the reason is shown when there is one");
});

test("the poll gives up rather than spinning forever", () => {
  const at = detail.indexOf("async function pollRemake");
  const body = detail.slice(at, at + 1800);
  assert.match(body, /deadline/, "an unbounded wait leaves the creator on a spinner with no way out");
  assert.match(body, /throw new Error\("The export is taking longer/, "a timeout must say what happened");
});
