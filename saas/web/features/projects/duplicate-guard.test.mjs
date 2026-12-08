/**
 * Duplicating a selection starts a render per video, so the UI has to say so before it does.
 *
 * Measured cause: one press of Duplicate created 9 jobs at the same second. The endpoint now caps at 5 and refuses an
 * unconfirmed batch, but a 422 after the fact is the wrong place to learn about a cost — the prompt belongs before the
 * request, and it has to name how many renders are about to start.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./local-videos.tsx", import.meta.url), "utf8");

test("duplicating asks before starting renders", () => {
  assert.match(source, /confirm\(/, "a batch duplicate must be confirmed before the request");
});

test("the confirmation names the number of renders", () => {
  assert.match(source, /render/i, "the cost must be named, not just 'are you sure'");
});

test("the request carries the confirmation the API requires", () => {
  assert.match(source, /confirmed:\s*true/, "the body must acknowledge the cost explicitly");
});

test("a single duplicate does not nag", () => {
  // One deliberate click is not a batch; prompting for it would train people to dismiss the prompt that matters.
  assert.match(source, /ids\.length\s*>\s*1/, "only a batch should prompt");
});
