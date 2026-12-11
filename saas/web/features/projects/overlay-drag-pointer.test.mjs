/**
 * The text layer, dragged by a REAL pointer, measured in real Chromium (DG4).
 *
 * `overlay-drag.test.mjs` proves the arithmetic. This proves the property the arithmetic exists for: the layer is stored as
 * FRACTIONS of the frame, so the same gesture places it identically at 540x960 and at 2160x3840. If it were stored in pixels
 * the title would sit in a different place in the browser than in the exported file, which is a bug that only shows up when
 * the preview and the download are compared.
 *
 * The shipped `dragOverlayTo` and `overlayBox` are handed to the page via toString(), so the code under test is the code
 * that ships.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const harness = fileURLToPath(new URL("./overlay-harness.mjs", import.meta.url));

function browserAvailable() {
  const probe = spawnSync(process.execPath, ["-e", `
    import("../../node_modules/playwright/index.mjs")
      .then(({ chromium }) => chromium.launch().then((b) => b.close().then(() => process.exit(0))))
      .catch(() => process.exit(3));
  `], { cwd: fileURLToPath(new URL(".", import.meta.url)), timeout: 60_000 });
  return probe.status === 0;
}

const available = browserAvailable();

test("a relative drag lands on the same fraction at any frame size", { skip: available ? false : "no browser" }, () => {
  const run = spawnSync(process.execPath, [harness], { encoding: "utf8", timeout: 120_000 });
  assert.equal(run.status, 0, `harness failed: ${run.stderr?.slice(0, 300)}`);
  const out = JSON.parse(run.stdout.trim().split("\n").at(-1));

  // 0.5 + 0.1 across, 0.5 - 0.1 down. Both frame sizes must agree, or the preview and the export disagree.
  assert.equal(out.small.x, 0.6);
  assert.equal(out.small.y, 0.4);
  assert.deepEqual(out.large, out.small, "the stored position must not depend on the frame size");
});

test("a drag past the edge cannot store an off-frame position", { skip: available ? false : "no browser" }, () => {
  const run = spawnSync(process.execPath, [harness], { encoding: "utf8", timeout: 120_000 });
  const out = JSON.parse(run.stdout.trim().split("\n").at(-1));
  // Off-frame means the renderer draws nothing where the pointer went, which looks like a lost layer.
  assert.equal(out.offLeft.x, 0);
  assert.equal(out.offLeft.y, 1);
});
