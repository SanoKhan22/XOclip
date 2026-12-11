/**
 * The drag primitive, driven by a REAL pointer in Chromium (not by calling `apply` directly).
 *
 * Every draggable thing in the editor uses `beginDrag`: the trim handles, the playhead, and the text bar. Calling `apply`
 * from a unit test proves the arithmetic; it does not prove that a real press, move and release reaches it, that the gesture
 * survives the pointer leaving its element, or that it ends exactly once.
 *
 * The shipped function is handed to the page via `toString()`, so what runs is the shipped code.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const harness = fileURLToPath(new URL("./drag-harness.mjs", import.meta.url));

function browserAvailable() {
  const probe = spawnSync(process.execPath, ["-e", `
    import("../../node_modules/playwright/index.mjs")
      .then(({ chromium }) => chromium.launch().then((b) => b.close().then(() => process.exit(0))))
      .catch(() => process.exit(3));
  `], { cwd: fileURLToPath(new URL(".", import.meta.url)), timeout: 60_000 });
  return probe.status === 0;
}

const available = browserAvailable();

test("a real pointer drag reaches the shipped beginDrag", { skip: available ? false : "no browser" }, () => {
  const run = spawnSync(process.execPath, [harness], { encoding: "utf8", timeout: 120_000 });
  assert.equal(run.status, 0, `harness failed: ${run.stderr?.slice(0, 300)}`);
  const out = JSON.parse(run.stdout.trim().split("\n").at(-1));

  assert.ok(out.values.length >= 3, `the drag produced ${out.values.length} values, so the gesture did not run`);
  // It must keep running after the pointer leaves the 16px handle: this is the "handle stops mid-drag" bug.
  assert.ok(out.values.some((v) => v > 0.9), "the drag stopped when the pointer left the element");
  // And it must end exactly once, or every drag leaves a listener behind.
  assert.equal(out.done, 1, "the drag must report completion exactly once");
});
