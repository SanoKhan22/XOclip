import { strict as assert } from "node:assert";
import { test } from "node:test";

import { buildFromHeaders, compareBuilds } from "./build-identity.mjs";

/**
 * A baseline report has to name the build it measured.
 *
 * Goals.md G0.1 added X-XOclip-Build and NEXT_PUBLIC_XOCLIP_BUILD; G0.4's live gate asks for "build identity"
 * in the collected evidence. The route baseline captured Server-Timing but not the build, so a report could
 * describe timings from a build nobody can identify — the same blindness that made several results in this
 * project unattributable.
 *
 * These cases pin how the two halves are read and compared.
 */

test("the API build is read from the response header", () => {
  const seen = buildFromHeaders({ "x-xoclip-build": "abc1234", "x-xoclip-region": "eu-west" });
  assert.equal(seen.api, "abc1234");
  assert.equal(seen.region, "eu-west");
});

test("a missing header is unknown, never an empty string", () => {
  const seen = buildFromHeaders({});
  assert.equal(seen.api, "unknown");
  assert.equal(seen.region, undefined);
});

test("header names are matched case-insensitively", () => {
  const seen = buildFromHeaders({ "X-XOClip-Build": "abc1234" });
  assert.equal(seen.api, "abc1234");
});

test("a matching frontend and backend is reported as a match", () => {
  const result = compareBuilds({ frontend: "abc1234", api: "abc1234" });
  assert.equal(result.agree, true);
  assert.deepEqual(result.notes, []);
});

test("a stale frontend is reported as a mismatch, not as a pass", () => {
  const result = compareBuilds({ frontend: "old9999", api: "abc1234" });
  assert.equal(result.agree, false);
  assert.ok(result.notes.some((n) => n.includes("differ")), result.notes.join("; "));
});

test("an unknown side cannot be reported as agreeing", () => {
  for (const pair of [
    { frontend: "unknown", api: "abc1234" },
    { frontend: "abc1234", api: "unknown" },
    { frontend: "unknown", api: "unknown" },
  ]) {
    const result = compareBuilds(pair);
    assert.equal(result.agree, null, JSON.stringify(pair));
    assert.ok(result.notes.length > 0, "an undecidable comparison must say so");
  }
});

test("the comparison states what it compared, so a report is self-describing", () => {
  const result = compareBuilds({ frontend: "abc1234", api: "abc1234" });
  assert.equal(result.frontend, "abc1234");
  assert.equal(result.api, "abc1234");
});
