/**
 * G2.4.8: editing and saving must issue zero render requests.
 *
 * This is the assertion that makes G2.4 worth doing. Before it, any change to a clip went through the remake endpoint
 * and cost a Modal render; the whole point of the edit document is that it does not.
 *
 * Read as source rather than executed, because the guarantee is about which endpoints the editor is even capable of
 * calling. A test that stubbed fetch would pass even if the editor had a render button hanging off it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");

test("the editor never calls the remake endpoint", () => {
  assert.doesNotMatch(editor, /remakes/, "a remake is a render; the editor must not reach it");
});

test("the editor never triggers a render", () => {
  assert.doesNotMatch(editor, /\/render\b/, "export is G3 and is the only thing allowed to render");
});

test("the editor only writes to the edit endpoint", () => {
  const writes = [...editor.matchAll(/method:\s*"(POST|PUT|PATCH|DELETE)"/g)].map((m) => m[1]);
  assert.deepEqual(writes, ["PUT"], "the only write the editor performs is the edit PUT");
});

test("the editor saves with a mutation id so a retry is safe", () => {
  assert.match(editor, /mutation_id/, "a save without a mutation id cannot be retried safely");
});

test("the editor sends the base revision it edited from", () => {
  assert.match(editor, /base_revision/, "without the base, two tabs cannot be reconciled");
});
