/**
 * The client's 3-180 s limits must equal the server's.
 *
 * They are duplicated because the client must refuse a keystroke and the server must refuse a request; neither can import
 * the other. Duplication without a check is how the two quietly diverge, so this reads the Python and compares.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MIN_SECONDS, MAX_SECONDS } from "./edit-operations.ts";

test("the client's limits match the server's", () => {
  const py = readFileSync(new URL("../../../../saas/workers/remake.py", import.meta.url), "utf8");
  const match = py.match(/if not (\d+) <= self\.end - self\.start <= (\d+):/);
  assert.ok(match, "the server's range check must be findable");
  assert.equal(Number(match[1]), MIN_SECONDS);
  assert.equal(Number(match[2]), MAX_SECONDS);
});
