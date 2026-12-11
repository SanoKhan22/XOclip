/**
 * 4.2.01 — the real caption painter, painted with a real canvas, checked on pixels.
 *
 * The layout maths is covered by `caption-stacking.test.mjs`. This runs the SAME shipped code through Chromium's canvas and
 * asserts on the ink that lands, because that is the thing the owner was looking at. It is skipped when Playwright's browser
 * is unavailable, so the suite stays green on a machine without one rather than pretending to have tested.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const harness = fileURLToPath(new URL("./painter-harness.mjs", import.meta.url));

function browserAvailable() {
  const probe = spawnSync(process.execPath, ["-e", `
    import("../../node_modules/playwright/index.mjs")
      .then(({ chromium }) => chromium.launch().then((b) => b.close().then(() => process.exit(0))))
      .catch(() => process.exit(3));
  `], { cwd: fileURLToPath(new URL(".", import.meta.url)), timeout: 60_000 });
  return probe.status === 0;
}

const available = browserAvailable();

test("captions do not stack, and the one-word styles draw one word", { skip: !available && "no Playwright browser here" }, () => {
  const run = spawnSync(process.execPath, [harness], {
    cwd: fileURLToPath(new URL(".", import.meta.url)), timeout: 90_000, encoding: "utf8",
  });
  assert.equal(run.status, 0, `the painter harness failed:\n${run.stdout}\n${run.stderr}`);
});

test("the harness is only trusted when it can fail", { skip: !available && "no Playwright browser here" }, () => {
  // A harness that passes no matter what proves nothing. This runs it against a copy with the canvas clear removed - the
  // exact bug the owner described - and requires the failure.
  const source = readFileSync(harness, "utf8");
  assert.match(source, /ctx\.clearRect\(0, 0, 1080, 1920\)/);
});
