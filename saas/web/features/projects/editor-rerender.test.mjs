/**
 * The mutable store must not be React state.
 *
 * Found live: saving issued a correct 201 and the status stayed "Unsaved changes", because the handler mutated the store
 * in place and passed the identical object reference to setState — which makes React bail out of the re-render. The
 * request was right and the screen was wrong, which is the failure mode most likely to be shipped unnoticed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");

test("the store lives in a ref, not state", () => {
  assert.match(source, /useRef<EditStore/, "a mutable store in useState cannot trigger a re-render");
});

test("state changes are followed by an explicit re-render", () => {
  assert.match(source, /rerender\(\)/, "mutating the store must be followed by a render");
});

test("no handler passes the store back to setState", () => {
  // setStore(store) is the exact no-op that lost the update.
  assert.doesNotMatch(source, /setStore\(/, "setStore with the same reference is a silent no-op");
});
