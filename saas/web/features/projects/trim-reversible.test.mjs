/**
 * DG2.2 — a trim you can undo by dragging back.
 *
 * `trim()` INTERSECTS the segments with the requested range. That is correct for narrowing and wrong for widening:
 * once a clip has been trimmed from 60-80s to 65-80s, asking for 60-80 again intersects the stored 65-80 and returns
 * 65-80. The clip cannot grow back. Dragging the handle to the left does nothing, which reads as a broken handle.
 *
 * The fix is to remember what the clip's untrimmed window IS - the artifact's own start/end - and rebuild from there
 * rather than intersecting the current trim. The document has no such field, so the caller passes it.
 *
 * Internal cuts are a different matter: a gap removed INSIDE the clip is a deliberate edit and must survive a widen,
 * because widening to the artifact's bounds and re-adding a removed pause the creator deleted would be far worse.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { trim } from "./edit-operations.ts";
import { piecesOf } from "./player-time.ts";

const US = 1_000_000;
const base = (startUs, endUs) => ({
  schema_version: 1,
  segments: [{ source_start_us: startUs, source_end_us: endUs, output_start_us: 0 }],
  captions: { hidden: [], text: {} },
  geometry: {}, audio: {}, overlay: null,
});

test("narrowing works as before", () => {
  const next = trim(base(60 * US, 80 * US), 65 * US, 80 * US);
  const pieces = piecesOf(next);
  assert.equal(pieces[0].startUs, 65 * US);
  assert.equal(pieces[pieces.length - 1].endUs, 80 * US);
});

test("widening restores what was trimmed away", () => {
  // The defect: this used to return 65-80 again, so the handle would not move.
  const narrowed = trim(base(60 * US, 80 * US), 65 * US, 80 * US);
  const back = trim(narrowed, 60 * US, 80 * US, { boundsStartUs: 60 * US, boundsEndUs: 80 * US });
  const pieces = piecesOf(back);
  assert.equal(pieces[0].startUs, 60 * US, "the clip could not grow back to where it started");
});

test("widening cannot exceed the artifact's own window", () => {
  // There is no footage outside the artifact, so a drag past its edges must clamp rather than invent media.
  const narrowed = trim(base(60 * US, 80 * US), 65 * US, 75 * US);
  const back = trim(narrowed, 10 * US, 120 * US, { boundsStartUs: 60 * US, boundsEndUs: 80 * US });
  const pieces = piecesOf(back);
  assert.equal(pieces[0].startUs, 60 * US);
  assert.equal(pieces[pieces.length - 1].endUs, 80 * US);
});

test("the editor hands trim the artifact's bounds, or the widen path is unreachable", () => {
  // A fix nothing calls is the defect this whole goal keeps finding.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /boundsStartUs: coverage\?\.startUs/, "the setter must pass the bounds");
  assert.match(editor, /boundsStartUs: number;/, "and publish them for the timeline");
});

test("a removed gap inside the clip survives a widen", () => {
  // Two pieces with a deliberate cut between them. Widening the outer edges must not re-join them.
  const cut = {
    ...base(60 * US, 80 * US),
    segments: [
      { source_start_us: 60 * US, source_end_us: 70 * US, output_start_us: 0 },
      { source_start_us: 75 * US, source_end_us: 80 * US, output_start_us: 10 * US },
    ],
  };
  const next = trim(cut, 60 * US, 80 * US, { boundsStartUs: 60 * US, boundsEndUs: 80 * US });
  const pieces = piecesOf(next);
  assert.equal(pieces.length, 2, "the internal cut was undone by the widen");
});
