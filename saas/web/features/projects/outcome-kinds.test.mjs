/**
 * G4.5 C5.1/C5.2 — the client and the server must agree on which outcome kinds exist, and every event must carry an id.
 *
 * Twice now a list has gone stale in one place: the server's `Literal` refused three kinds the table accepted, and the
 * client's union could not even SEND four of the five. A feedback loop with a list that lags is a loop that never closes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OUTCOME_KINDS } from "../staging/outcome-kinds.ts";

const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");

test("the client offers all five outcome kinds", () => {
  assert.deepEqual([...OUTCOME_KINDS], ["impression", "opened", "download_requested", "exported", "published"]);
});

test("the client list matches the migration that defines the table", () => {
  // The CHECK in 0037 is the authority. A kind the client offers but the table rejects is a 500 waiting to happen.
  const sql = readFileSync(new URL("../../../data/migrations/0037_clip_outcomes.sql", import.meta.url), "utf8");
  for (const kind of OUTCOME_KINDS) {
    assert.ok(sql.includes(`'${kind}'`), `${kind} is in the client but not in the table's CHECK`);
  }
});

test("the client list matches the server's", () => {
  // The python module is the other half; a drift between them is exactly the bug this file exists to prevent.
  const python = readFileSync(new URL("../../../../saas/data/artifacts.py", import.meta.url), "utf8");
  for (const kind of OUTCOME_KINDS) {
    assert.ok(python.includes(`"${kind}"`), `${kind} is in the client but not in the server's OUTCOME_KINDS`);
  }
});

test("every event carries a stable id for deduplication", () => {
  // C5.1: the server deduplicates on `event_id`. Minting it per REQUEST would make a retry look like a new event.
  assert.match(detail, /event_id: crypto\.randomUUID\(\)/,
    "an event without an id cannot be deduplicated");
});

test("the id is minted once per event, not once per send", () => {
  // `choiceFor` builds the event; `trackChoices` only sends it. If the id were minted in the sender a retry would be a
  // different event, which is the whole failure mode.
  const sender = detail.slice(detail.indexOf("const trackChoices"), detail.indexOf("Words for the editor"));
  assert.doesNotMatch(sender, /randomUUID/, "the id must be part of the event, not added when sending");
  const builder = detail.slice(detail.indexOf("const choiceFor"), detail.indexOf("const placements"));
  assert.match(builder, /event_id: crypto\.randomUUID\(\)/);
});

test("the product actually emits opened and exported", () => {
  // The kinds existing is not the same as anything sending them. `opened`, `exported` and `published` were reachable in the
  // API for a whole round while no code emitted any of them - the same "declared but unreachable" shape as everything else
  // this goal has hit.
  assert.match(detail, /"dialog", "opened"/, "opening the dialog must record an OPEN, not another impression");
  assert.match(detail, /"dialog", "exported"/, "a finished export must record an outcome");
});

test("the export outcome fires once per export, not on every render", () => {
  // C5.4 counts reconcile to actions; an effect that re-fires inflates them.
  assert.match(detail, /function ExportOutcome/, "the recorder must remember what it already sent");
  assert.match(detail, /if \(last\.current === key\) return;/);
});

test("the export outcome is recorded only after the server accepted", () => {
  // `exportNow` sets `exported` after `onExport` resolves. Recording before would count refused exports.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  const at = editor.indexOf("async function exportNow()");
  // Wide enough to hold the whole body: the export flow gained a comment about skipping an unnecessary save, and a
  // fixed slice that ends mid-body would assert on a fragment rather than the ordering it is about.
  const block = editor.slice(at, at + 2400);
  assert.ok(block.indexOf("await onExport(") < block.indexOf("setExported(true)"),
    "the outcome must not be recorded for an export the server refused");
  assert.match(detail, /fired=\{Boolean\(editorActions\?\.exported\)\}/);
});
