/**
 * G2.4.5 and G2.4.7: the save client, conflict reconciliation and draft safety.
 *
 * The two things that matter here are both about what happens when something goes wrong:
 *
 * - a 409 must land the creator in a state they can act on, with both documents available, not an error toast;
 * - an unsaved draft must survive a reload, because closing the tab is not a decision to discard work.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { saveResult, draftKey, writeDraft, readDraft, clearDraft } from "./edit-save.ts";

function document(hidden = []) {
  return { schema_version: 1, segments: [{ source_start_us: 1_000_000, source_end_us: 5_000_000, output_start_us: 0 }],
           captions: { hidden, text: {} }, geometry: {}, audio: {}, overlay: null, source: {} };
}

test("a 201 is a save", () => {
  const result = saveResult(201, { revision: 4, document: document() });
  assert.equal(result.kind, "saved");
  assert.equal(result.revision, 4);
});

test("a 409 is a conflict carrying the head, not an error", () => {
  const result = saveResult(409, { detail: "changed", head: { revision: 7, document: document(["w1"]) } });
  assert.equal(result.kind, "conflict");
  assert.equal(result.head.revision, 7);
});

test("a 409 with no head still reports a conflict", () => {
  // The clip may have been saved by someone else and the head since deleted; the creator still must not be told
  // their work was fine.
  const result = saveResult(409, { detail: "changed", head: null });
  assert.equal(result.kind, "conflict");
  assert.equal(result.head, null);
});

test("a 422 is a refusal with a message worth showing", () => {
  const result = saveResult(422, { detail: "Segments cannot overlap in the source timeline." });
  assert.equal(result.kind, "refused");
  assert.match(result.message, /overlap/);
});

test("a 500 is a failure the creator can retry, not a refusal", () => {
  const result = saveResult(500, null);
  assert.equal(result.kind, "failed");
});

test("a network failure with no body is a failure", () => {
  assert.equal(saveResult(0, null).kind, "failed");
});

test("drafts are scoped to an account and a clip", () => {
  // Two accounts in one browser must not see each other's drafts, and neither must two clips.
  const a = draftKey("user-a", "clip01");
  assert.notEqual(a, draftKey("user-b", "clip01"));
  assert.notEqual(a, draftKey("user-a", "clip02"));
});

test("a draft survives a write and read", () => {
  const storage = new MapStorage();
  writeDraft(storage, "k", document(["w9"]), 2);
  const back = readDraft(storage, "k");
  assert.deepEqual(back.document.captions.hidden, ["w9"]);
  assert.equal(back.baseRevision, 2);
});

test("a corrupt draft is ignored rather than crashing the editor", () => {
  const storage = new MapStorage();
  storage.setItem("k", "{not json");
  assert.equal(readDraft(storage, "k"), null);
});

test("a draft saved against a much older revision is still readable", () => {
  // It is up to the caller to decide it is stale; losing it silently would be the real bug.
  const storage = new MapStorage();
  writeDraft(storage, "k", document(["w1"]), 1);
  assert.notEqual(readDraft(storage, "k"), null);
});

test("clearing a draft removes it", () => {
  const storage = new MapStorage();
  writeDraft(storage, "k", document(), 1);
  clearDraft(storage, "k");
  assert.equal(readDraft(storage, "k"), null);
});

class MapStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, v); }
  removeItem(k) { this.map.delete(k); }
}
