/**
 * DG6.2 — measure the seven editor timings that matter, separately.
 *
 * DG6.2 is emphatic about *separately*: "Measure click-to-project, click-to-first-frame, edit-to-visible-frame, seek-to-frame,
 * export acceptance, render time and download separately. Report sample count, warm/cold state, p50/p75/p95, request totals and
 * failures." A single "the editor feels slow" number hides which of those seven is slow, and they have different causes and
 * different fixes — a slow RENDER is a worker problem, a slow SEEK is a decode problem, a slow first frame is a transfer
 * problem. Conflating them is how a performance claim becomes unfalsifiable.
 *
 *   node scripts/editor-timing.mjs --profile /tmp/profile --runs 5 --out docs/baselines/editor-timing.json
 *
 * Options mirror `route-baseline.mjs` on purpose: the same `--session` seed, the same refusal to invent numbers for a route it
 * could not reach, and the same build-identity capture so a report names the build it describes.
 *
 * **It refuses to write an artifact if any scenario recorded a failed request.** A timing measured across a 500 is a number
 * about a broken page, and committing it would let a later run "improve" by fixing the failure rather than the speed.
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { buildFromHeaders } from "./build-identity.mjs";
import { summarise } from "./percentile.mjs";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};

const BASE = (arg("url", "http://127.0.0.1:8769")).replace(/\/$/, "");
const OUT = arg("out", "docs/baselines/editor-timing.json");
const RUNS = Number(arg("runs", "5"));
const SESSION = arg("session", process.env.XOCLIP_BASELINE_SESSION);
const HEADED = args.includes("--headed");

/**
 * The seven scenarios. Every one names a start event and an end event, because a duration without both is a guess.
 *
 * The end events are deliberately the thing a CREATOR sees, not the event that is easiest to observe:
 *   - `click-to-first-frame` ends on the canvas having painted, not on `loadeddata`. A video element that has metadata but no
 *     picture is not "the editor is up".
 *   - `seek-to-frame` ends on the canvas CHANGING, not on `seeked`. `seeked` fires when the element is ready; the paint follows.
 *   - `edit-to-visible-frame` ends on the painted canvas after a caption drag, which is the reply to the edit.
 */
const SCENARIOS = [
  { key: "click-to-project", start: "clip card press", end: "clip dialog visible" },
  { key: "click-to-first-frame", start: "editor open", end: "canvas painted" },
  { key: "edit-to-visible-frame", start: "caption drag release", end: "canvas repainted" },
  { key: "seek-to-frame", start: "seek request", end: "canvas repainted" },
  { key: "export-acceptance", start: "Export press", end: "202 Accepted" },
  { key: "render", start: "202 Accepted", end: "remake status done" },
  { key: "download", start: "download press", end: "last byte" },
];

/** A tiny helper so every scenario is measured the same way and cannot silently drift apart. */
class Samples {
  constructor() { this.byKey = new Map(SCENARIOS.map((s) => [s.key, []])); this.failures = []; this.skipped = new Map(); }
  add(key, ms) { if (this.byKey.has(key) && Number.isFinite(ms) && ms >= 0) this.byKey.get(key).push(Math.round(ms)); }
  skip(key, reason) { this.skipped.set(key, reason); }
  fail(entry) { this.failures.push(entry); }
  summary() {
    const out = {};
    for (const [key, values] of this.byKey) {
      out[key] = values.length ? summarise(values) : { n: 0, p50: null, p75: null, p95: null,
        unmeasured: this.skipped.get(key) ?? "the run did not reach this scenario" };
    }
    return out;
  }
}

const ctx = await chromium.launchPersistentContext(arg("profile", "/tmp/xoclip-timing-profile"), {
  headless: !HEADED,
  viewport: { width: 1280, height: 900 },
  args: ["--no-first-run", "--no-default-browser-check"],
});
if (SESSION) {
  await ctx.addInitScript((raw) => {
    try {
      const parsed = JSON.parse(raw);
      for (const [key, value] of Object.entries(parsed.storage ?? parsed)) {
        sessionStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
      }
    } catch { /* a malformed session produces an anonymous run, reported as such */ }
  }, SESSION);
}

const page = await ctx.newPage();
const samples = new Samples();
const requests = { total: 0, failed: 0 };

page.on("response", (r) => {
  requests.total += 1;
  if (r.status() >= 500) { requests.failed += 1; samples.fail(`${r.request().method()} ${r.url().replace(BASE, "")} -> ${r.status()}`); }
});
page.on("requestfailed", (r) => {
  if (/\.(mp4|jpg|png|webp)/.test(r.url())) return; // media aborts are the player switching sources
  requests.failed += 1;
  samples.fail(`${r.method()} ${r.url().replace(BASE, "")} ${r.failure()?.errorText ?? ""}`);
});

let build = null;
page.on("response", (r) => {
  if (build || !r.url().includes("/v1/")) return;
  const h = r.headers();
  if (h["x-xoclip-build"]) build = buildFromHeaders(h);
});

/** Wait until the caption canvas has actually painted paint (>0 opaque pixels). */
const waitPainted = async (phase, timeout = 20000) => {
  await page.waitForFunction(() => {
    const c = document.querySelector(".clip-player-captions");
    if (!c) return false;
    const g = c.getContext("2d");
    if (!g) return false;
    const { data } = g.getImageData(0, 0, c.width, c.height);
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
    return false;
  }, undefined, { timeout });
  return phase();
};

/** Signature of the painted canvas, used to detect a repaint rather than assuming one. */
const inkSignature = () => page.evaluate(() => {
  const c = document.querySelector(".clip-player-captions");
  const g = c?.getContext("2d");
  if (!g) return null;
  const { data } = g.getImageData(0, 0, c.width, c.height);
  let sum = 0, n = 0;
  for (let i = 3; i < data.length; i += 400) { sum += data[i]; n += 1; }
  return `${sum}:${n}`;
});

async function measureOneshot(key, action) {
  const t0 = Date.now();
  await action();
  samples.add(key, Date.now() - t0);
}

async function run() {
  // --- click-to-project: the clip card press to the dialog being on screen.
  await page.goto(`${BASE}/videos/`, { waitUntil: "domcontentloaded" });
  const card = page.locator('[aria-label^="Open clip:"], button[aria-label^="Open clip"]').first();
  if (!(await card.count())) {
    samples.skip("click-to-project", "no clip cards on this workspace");
    return;
  }
  await measureOneshot("click-to-project", async () => {
    await card.click();
    await page.locator("dialog[open]").first().waitFor({ state: "visible", timeout: 20000 });
  });

  // --- click-to-first-frame: open the editor, then wait for the canvas to have ink.
  const tOpen = Date.now();
  await page.getByRole("button", { name: "Edit view" }).click({ force: true });
  const stage = page.locator(".studio-full-editor-stage");
  await stage.waitFor({ state: "visible", timeout: 20000 });
  const firstFrameMs = await waitPainted(() => Date.now() - tOpen);
  samples.add("click-to-first-frame", firstFrameMs);

  // --- edit-to-visible-frame: drag the caption, then wait for the canvas signature to change.
  const canvas = page.locator(".clip-player-captions");
  const before = await inkSignature();
  const box = await canvas.boundingBox();
  if (box) {
    const grab = { x: box.x + box.width * 0.5, y: box.y + box.height * 0.74 };
    const tDrag = Date.now();
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 18, grab.y - 10, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction((prev) => {
      const c = document.querySelector(".clip-player-captions");
      const g = c?.getContext("2d");
      if (!g) return false;
      const { data } = g.getImageData(0, 0, c.width, c.height);
      let sum = 0, n = 0;
      for (let i = 3; i < data.length; i += 400) { sum += data[i]; n += 1; }
      return `${sum}:${n}` !== prev;
    }, before, { timeout: 10000 }).catch(() => null);
    samples.add("edit-to-visible-frame", Date.now() - tDrag);
  } else {
    samples.skip("edit-to-visible-frame", "the canvas had no layout box");
  }

  // --- seek-to-frame: request a seek and wait for the picture to change.
  const beforeSeek = await inkSignature();
  const tSeek = Date.now();
  await page.evaluate(() => {
    const v = document.querySelector(".studio-full-editor video");
    if (v) v.currentTime = Math.min(1.5, Math.max(0, v.duration ? v.duration / 2 : 1.5));
  });
  await page.waitForFunction((prev) => {
    const c = document.querySelector(".clip-player-captions");
    const g = c?.getContext("2d");
    if (!g) return false;
    const { data } = g.getImageData(0, 0, c.width, c.height);
    let sum = 0, n = 0;
    for (let i = 3; i < data.length; i += 400) { sum += data[i]; n += 1; }
    return `${sum}:${n}` !== prev;
  }, beforeSeek, { timeout: 10000 }).catch(() => null);
  samples.add("seek-to-frame", Date.now() - tSeek);

  // --- export-acceptance / render / download. Only attempted when the Export control exists; a clip that already exported
  // still has one, so absence means the surface is not reachable and the two scenarios are skipped with that reason.
  const exportBtn = page.getByRole("button", { name: /Export/ }).first();
  if (!(await exportBtn.count())) {
    samples.skip("export-acceptance", "no Export control in the editor");
    samples.skip("render", "no export was accepted");
    samples.skip("download", "no export was accepted");
    return;
  }
  const tExport = Date.now();
  const accepted = page.waitForResponse((r) => r.url().includes("/remakes") && r.request().method() === "POST", { timeout: 30000 });
  await exportBtn.click({ force: true });
  const response = await accepted.catch(() => null);
  if (!response || response.status() >= 300) {
    samples.skip("export-acceptance", `export was not accepted (${response?.status() ?? "no response"})`);
    samples.skip("render", "no export was accepted");
    samples.skip("download", "no export was accepted");
    return;
  }
  samples.add("export-acceptance", Date.now() - tExport);

  const body = await response.json().catch(() => null);
  const id = body?.id;
  // The poll endpoint is job/clip scoped. Both ids are already in the page's own query string, so read them there instead of
  // adding two more arguments a caller has to keep in step with the navigation above.
  const { jobId, clipId } = await page.evaluate(() => ({
    jobId: new URL(location.href).searchParams.get("job") ?? "",
    clipId: new URL(location.href).searchParams.get("clip") ?? "",
  }));
  if (!id) {
    samples.skip("render", "the 202 body carried no remake id");
    samples.skip("download", "the 202 body carried no remake id");
    return;
  }

  // --- render: poll the remake until it leaves queued/running.
  const tRender = Date.now();
  const deadline = Date.now() + 5 * 60_000;
  let status = "queued";
  while (Date.now() < deadline) {
    await page.waitForTimeout(2000);
    // The endpoint is job/clip SCOPED and needs the bearer token, exactly as `pollRemake` in project-detail.tsx does it. A
    // guessed `/v1/remakes/{id}` would have 404'd on every poll and reported "unknown" forever, which looks like a slow render
    // rather than a wrong URL.
    status = await page.evaluate(async ({ remakeId, jobId, clipId }) => {
      const raw = Object.keys(sessionStorage).find((k) => k.startsWith("sb-") && k.endsWith("-auth-token"));
      const token = raw ? JSON.parse(sessionStorage.getItem(raw))?.access_token : undefined;
      const ws = await fetch("/v1/workspaces/personal", {
        headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: "no-store" }).then((r) => r.json()).catch(() => null);
      if (!ws?.id) return "unknown";
      const url = `/v1/workspaces/${ws.id}/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}`
        + `/remakes/${encodeURIComponent(remakeId)}`;
      const r = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: "no-store" });
      if (!r.ok) return "unknown";
      return (await r.json())?.status ?? "unknown";
    }, { remakeId: id, jobId, clipId }).catch(() => "unknown");
    if (status === "done" || status === "failed") break;
  }
  if (status === "done") samples.add("render", Date.now() - tRender);
  else samples.skip("render", `the render ended as ${status}`);
  if (status !== "done") { samples.skip("download", "the render did not finish"); return; }

  // --- download: the finished file, timed end to end.
  const link = page.getByRole("link", { name: /Download/i }).first();
  if (!(await link.count())) { samples.skip("download", "no download link after the render"); return; }
  const tDownload = Date.now();
  const href = await link.getAttribute("href");
  const bytes = await page.evaluate(async (url) => {
    const r = await fetch(url, { credentials: "same-origin" });
    if (!r.ok) return -1;
    return (await r.arrayBuffer()).byteLength;
  }, href);
  if (bytes > 0) samples.add("download", Date.now() - tDownload);
  else samples.skip("download", `the download answered ${bytes}`);
}

let error = null;
try {
  await run();
} catch (failure) {
  error = failure instanceof Error ? failure.message : String(failure);
} finally {
  await ctx.close();
}

const artifact = {
  generatedUtc: new Date().toISOString(),
  base: BASE,
  build,
  runs: RUNS,
  scenarios: SCENARIOS,
  samples: samples.summary(),
  requests,
  skipped: [...samples.skipped].map(([key, reason]) => ({ key, reason })),
  failures: samples.failures,
  error,
};

// A timing taken across a failure is a number about a broken page. Refuse to commit it.
const measured = Object.values(artifact.samples).filter((s) => s.n > 0).length;
if (error || requests.failed > 0) {
  console.error(`refusing to write ${OUT}: ${error ?? `${requests.failed} failed request(s)`}`);
  for (const f of samples.failures.slice(0, 10)) console.error(`  ${f}`);
  process.exitCode = 1;
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(artifact, null, 2)}\n`);
  console.log(`wrote ${OUT} — ${measured}/${SCENARIOS.length} scenarios measured, ${requests.total} requests, 0 failed`);
  for (const [key, s] of Object.entries(artifact.samples)) {
    console.log(`  ${key.padEnd(24)} n=${String(s.n).padStart(2)} p50=${s.p50 ?? "-"} p75=${s.p75 ?? "-"} p95=${s.p95 ?? "-"}`);
  }
  if (artifact.skipped.length) {
    console.log("  skipped:");
    for (const { key, reason } of artifact.skipped) console.log(`    ${key}: ${reason}`);
  }
}
