/**
 * A failed load must say what failed and retry the transient ones by itself.
 *
 * Reported live: the panel showed "Couldn't load this clip's edit" while the actual response was a 502 from the proxy
 * during a network blip. Everything looked like a broken clip, and the only remedy offered was one manual retry.
 *
 * The distinction that matters:
 * - 401/404/422 are about this clip or this session; retrying by itself would be pointless or rude.
 * - 5xx and a dropped connection are about the moment; they should recover on their own with a bounded backoff.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyLoadFailure, shouldRetry } from "./edit-load.ts";

test("a 5xx is transient and worth retrying", () => {
  assert.equal(classifyLoadFailure(502), "transient");
  assert.equal(classifyLoadFailure(503), "transient");
  assert.equal(shouldRetry(502), true);
});

test("a dropped connection is transient", () => {
  assert.equal(classifyLoadFailure(0), "transient");
  assert.equal(shouldRetry(0), true);
});

test("a 401 means the session ended, not the clip", () => {
  assert.equal(classifyLoadFailure(401), "signed-out");
  assert.equal(shouldRetry(401), false, "retrying an expired session cannot succeed");
});

test("a 404 means the clip is gone", () => {
  assert.equal(classifyLoadFailure(404), "missing");
  assert.equal(shouldRetry(404), false);
});

test("a 422 is a refusal", () => {
  assert.equal(classifyLoadFailure(422), "refused");
  assert.equal(shouldRetry(422), false);
});

test("the message names what happened rather than blaming the clip", () => {
  assert.match(classifyLoadFailure(502), /transient/);
});
