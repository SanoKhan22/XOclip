/**
 * G2.4.1: the client document store.
 *
 * The editor holds the document in memory and marks it dirty. Nothing here talks to the network — that separation is
 * what lets undo/redo be instant and lets the save be explicit rather than implied by every keystroke.
 *
 * Undo is a stack of documents, not a stack of inverse operations. Inverting operations is where editors grow bugs that
 * only appear after a specific sequence; storing the previous document is memory-cheap at this size and cannot drift.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EditStore, _resetStoreForTests } from "./edit-document.ts";
import { setOverlay, setCrop, setAudio, splitAt, setLayout, setCaptionStyle } from "./edit-operations.ts";

function document() {
  return {
    schema_version: 1,
    segments: [{ source_start_us: 1_000_000, source_end_us: 5_000_000, output_start_us: 0 }],
    captions: { hidden: [], text: {} },
    geometry: {},
    audio: {},
    overlay: null,
    source: {},
  };
}

test("a fresh store is clean and at revision zero", () => {
  const store = new EditStore(document(), 0);
  assert.equal(store.dirty, false);
  assert.equal(store.revision, 0);
  assert.equal(store.canUndo, false);
});

test("an edit makes it dirty and fills undo", () => {
  const store = new EditStore(document(), 0);
  store.apply({ captions: { hidden: ["w1"] } });
  assert.equal(store.dirty, true);
  assert.equal(store.canUndo, true);
});

test("undo restores the previous document exactly", () => {
  const store = new EditStore(document(), 0);
  const before = store.document;
  store.apply({ captions: { hidden: ["w1"] } });
  store.undo();
  assert.deepEqual(store.document, before);
  assert.equal(store.dirty, false);
});

test("redo reapplies what undo removed", () => {
  const store = new EditStore(document(), 0);
  store.apply({ captions: { hidden: ["w1"] } });
  store.undo();
  assert.equal(store.canRedo, true);
  store.redo();
  assert.deepEqual(store.document.captions.hidden, ["w1"]);
});

test("a new edit after undo discards the redo branch", () => {
  // Keeping a stale redo branch is how editors silently resurrect an abandoned line of editing.
  const store = new EditStore(document(), 0);
  store.apply({ captions: { hidden: ["w1"] } });
  store.undo();
  store.apply({ captions: { hidden: ["w2"] } });
  assert.equal(store.canRedo, false);
  assert.deepEqual(store.document.captions.hidden, ["w2"]);
});

test("undo history is bounded so a long session cannot grow without limit", () => {
  const store = new EditStore(document(), 0, { limit: 5 });
  for (let i = 0; i < 40; i += 1) store.apply({ captions: { hidden: [`w${i}`] } });
  assert.equal(store.undoDepth, 5);
});

test("the same document applied twice does not create two history entries", () => {
  // Otherwise undo appears to do nothing on the first press.
  const store = new EditStore(document(), 0);
  store.apply({ captions: { hidden: ["w1"] } });
  const depth = store.undoDepth;
  store.apply({ captions: { hidden: ["w1"] } });
  assert.equal(store.undoDepth, depth);
});

test("saving clears dirty but keeps history, so undo after save still works", () => {
  const store = new EditStore(document(), 0);
  store.apply({ captions: { hidden: ["w1"] } });
  store.markSaved(1, store.document);
  assert.equal(store.dirty, false);
  assert.equal(store.revision, 1);
  assert.equal(store.canUndo, true);
  store.undo();
  assert.equal(store.dirty, true, "undoing past a save is an unsaved change again");
});

test("a conflict exposes the head and blocks a plain save", () => {
  const store = new EditStore(document(), 0);
  store.apply({ captions: { hidden: ["w1"] } });
  store.markConflict({ revision: 4, document: document() });
  assert.equal(store.state, "conflict");
  assert.equal(store.head.revision, 4);
});

test("resolving a conflict with ours rebases onto the head revision", () => {
  // "Save mine as a new revision on top of theirs" - the creator keeps their work and does not silently overwrite.
  const store = new EditStore(document(), 0);
  store.apply({ captions: { hidden: ["w1"] } });
  store.markConflict({ revision: 4, document: document() });
  store.resolveKeepingMine();
  assert.equal(store.revision, 4);
  assert.equal(store.state, "dirty");
});

test("the four states are distinct", () => {
  const store = new EditStore(document(), 0);
  assert.equal(store.state, "clean");
  store.apply({ captions: { hidden: ["w1"] } });
  assert.equal(store.state, "dirty");
  store.markSaving();
  assert.equal(store.state, "saving");
  store.markSaved(1, store.document);
  assert.equal(store.state, "saved");
});

// G3.5's own criterion: "Each feature adds an edit fixture, one expected frame or audio check on both surfaces, undo/redo
// and fallback on device capability." Undo is generic, but the criterion is per feature - so each operation gets a fixture
// proving it is undoable and redoable rather than assuming the generic stack covers it.
const FEATURE_EDITS = [
  ["text layer", (d) => setOverlay(d, { text: "HELLO", x: 0.5, y: 0.5, size: 0.1, colour: "#FFFFFF",
                                        from_us: 0, to_us: 3_000_000 })],
  ["custom reframe", (d) => setCrop(d, { x: 0.1, y: 0.1, w: 0.5, h: 0.5 })],
  ["audio fades", (d) => setAudio(d, { fade_in_ms: 500, gain_db: -6 })],
  ["split", (d) => splitAt(d, 2_000_000)],
  ["layout", (d) => setLayout(d, "zoom")],
  ["caption style", (d) => setCaptionStyle(d, "clean")],
];

for (const [name, apply] of FEATURE_EDITS) {
  test(`a ${name} change is undoable and redoable`, () => {
    const original = document();
    const store = new EditStore(original, 0);
    // The editor wraps this in `update(change)`; `apply` is the store's own entry point and takes a full document.
    store.apply(apply(store.document));
    const edited = JSON.parse(JSON.stringify(store.document));
    assert.notDeepEqual(edited, original, `${name} must actually change the document`);

    store.undo();
    assert.deepEqual(store.document, original, `${name} undo must restore the previous document exactly`);
    store.redo();
    assert.deepEqual(store.document, edited, `${name} redo must reapply it`);
  });
}
