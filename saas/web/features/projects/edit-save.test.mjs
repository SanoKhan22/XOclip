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
import { saveResult, draftKey, writeDraft, readDraft, clearDraft, prepareRevisionWrite, putRevision } from "./edit-save.ts";
import { setLayout } from "./edit-operations.ts";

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

test("one layout write keeps every other edit and retries the same mutation after a lost reply", async (t) => {
  const existing = {
    ...document(["w9"]),
    captions: { hidden: ["w9"], text: { w1: "Edited" } },
    geometry: { layout: "crop", crop: { x: 0, y: 0, w: 0.9, h: 0.9 } },
    overlay: { kind: "text", text: "Existing overlay" },
    marks: [1_000_000],
  };
  const expected = { ...existing, geometry: { ...existing.geometry, layout: "zoom" } };
  const payload = { base_revision: 3, document: setLayout(existing, "zoom") };
  const first = prepareRevisionWrite(payload);
  const retry = prepareRevisionWrite({ ...payload }, first);
  const writes = [];
  const path = "/v1/workspaces/sample/jobs/job/clips/clip/edit";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, path);
    assert.equal(init.method, "PUT");
    assert.equal(init.headers.Authorization, "Bearer fixture");
    writes.push(JSON.parse(init.body));
    if (writes.length === 1) throw new TypeError("Connection lost");
    if (writes.length === 3) return Response.json({ head: { revision: 5, document: existing } }, { status: 409 });
    return Response.json({ revision: 4, document: expected }, { status: 201 });
  });
  await assert.rejects(putRevision(path, "fixture", first), /Connection lost/);
  assert.deepEqual(await putRevision(path, "fixture", retry), { kind: "saved", revision: 4, document: expected });
  assert.deepEqual(writes, Array(2).fill({ base_revision: 3, mutation_id: first.mutationId, document: expected }));
  const newBase = prepareRevisionWrite({ ...payload, base_revision: 4 }, retry);
  assert.notEqual(newBase.mutationId, first.mutationId);
  assert.deepEqual(await putRevision(path, "fixture", newBase),
    { kind: "conflict", head: { revision: 5, document: existing } });
  assert.equal(writes.length, 3);
});
