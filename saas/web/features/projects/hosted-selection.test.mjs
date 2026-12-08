/**
 * G2.1: bulk select must work on the hosted product, not only the local one.
 *
 * `SelectionBar selectable={!hosted}` disabled multi-select for every signed-in account - which is the whole product -
 * while the local-only path kept it. Bulk delete and favourite now exist on the API with per-id results, so the gate
 * that was hiding them has to go, and the hosted delete must go through those endpoints rather than silently doing
 * nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const videos = readFileSync(new URL("./local-videos.tsx", import.meta.url), "utf8");

test("selection is not disabled for hosted accounts", () => {
  assert.doesNotMatch(videos, /selectable=\{!hosted\}/,
    "disabling select for hosted accounts hides the feature from the only users who have an account");
});

test("hosted bulk delete goes through the scoped endpoint", () => {
  // The endpoint takes exact ids and reports each result; using it keeps the client on the same contract the tests
  // cover rather than inventing a second path.
  assert.match(videos, /bulk\/delete/, "hosted bulk delete must call the scoped bulk endpoint");
});
