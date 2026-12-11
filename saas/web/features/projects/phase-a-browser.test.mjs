/**
 * Phase A through Chromium: the row geometry and the z-order, on real pixels.
 *
 * Both halves are skipped when Playwright's browser is unavailable, so the suite stays green on a machine without one
 * rather than pretending to have tested - the same rule `painter.test.mjs` follows.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = new URL(".", import.meta.url);
const run = (script) => spawnSync(process.execPath, [fileURLToPath(new URL(script, here))], {
  cwd: fileURLToPath(here), timeout: 90_000, encoding: "utf8",
});

function browserAvailable() {
  const probe = spawnSync(process.execPath, ["-e", `
    import("../../node_modules/playwright/index.mjs")
      .then(({ chromium }) => chromium.launch().then((b) => b.close().then(() => process.exit(0))))
      .catch(() => process.exit(3));
  `], { cwd: fileURLToPath(here), timeout: 60_000 });
  return probe.status === 0;
}

const available = browserAvailable();

test("overlapping caption blocks are laid out without covering each other", { skip: !available && "no Playwright browser here" }, () => {
  const result = run("rows-harness.mjs");
  assert.equal(result.status, 0, `rows harness failed:\n${result.stdout}\n${result.stderr}`);
});

test("the caption line sits over an unselected title, and under a selected one", { skip: !available && "no Playwright browser here" }, () => {
  const result = run("overlay-zorder-harness.mjs");
  assert.equal(result.status, 0, `z-order harness failed:\n${result.stdout}\n${result.stderr}`);
});
