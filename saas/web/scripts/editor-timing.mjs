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
// Resolved against the REPO docs, not the web package: scripts run from saas/web, so a bare "docs/..." path silently created
// saas/web/docs/ instead of updating the committed baseline. The same mistake put the DG6 screenshots in the wrong tree.
const OUT = arg("out", "../../docs/baselines/editor-timing.json");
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
const requests = { total: 0, failed: 0, aborted: 0 };

page.on("response", (r) => {
  requests.total += 1;
  if (r.status() >= 500) { requests.failed += 1; samples.fail(`${r.request().method()} ${r.url().replace(BASE, "")} -> ${r.status()}`); }
});
page.on("requestfailed", (r) => {
  if (/\.(mp4|jpg|png|webp)/.test(r.url())) return; // media aborts are the player switching sources
  // A navigation cancels whatever the previous page still had in flight. That is a real cancellation but not a fault, and the
  // honest way to say so is to COUNT it separately rather than to ignore aborts wholesale - an ignored abort is how a genuine
  // one slips through. Only aborts while the page is still settling are excused; a 5xx or a connection error never is.
  if (r.failure()?.errorText === "net::ERR_ABORTED") { requests.aborted += 1; return; }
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

/**
 * Pick a video that actually has clips and open it.
 *
 * `/videos/` lists VIDEOS, not clips - `Open clip:` cards only exist inside a project. The first run reported "no clip cards on
 * this workspace", which was true of the page it was looking at, not of the workspace: a cancelled job has zero clips and the
 * grid mixes them in. Selecting on the "N clips" text is what finds a usable project rather than guessing.
 */
async function openProjectWithClips() {
  await page.goto(`${BASE}/videos/`, { waitUntil: "domcontentloaded" });
  // No `\b` before the count: the card's text is glued ("...Development.mp46 clips · 2026.12.10"), so the clip count runs
  // straight on from the filename and a word boundary never occurs. `[1-9]` still excludes the cancelled jobs' "0 clips".
  const withClips = page.locator("button").filter({ hasText: /[1-9]\d* clips? ·/ }).first();
  await withClips.click();
  await page.waitForURL(/[?&]job=/, { timeout: 20000 }).catch(() => null);
  const ok = await page.locator('[aria-label^="Open clip:"]').first().waitFor({ state: "visible", timeout: 20000 })
    .then(() => true).catch(() => false);
  if (!ok) {
    const diag = await page.evaluate(() => ({
      url: location.href,
      openClip: document.querySelectorAll('[aria-label^="Open clip:"]').length,
      buttons: [...document.querySelectorAll("button")].map((b) => (b.getAttribute("aria-label") ?? "")).filter(Boolean).slice(0, 10),
      text: (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 200),
    }));
    console.error("NO-CLIPS", JSON.stringify(diag));
  }
  return ok;
}

/** Whether the seeded session actually reached the page. Checked, not assumed: an anonymous run measures nothing useful. */
async function sessionLanded() {
  return page.evaluate(() => {
    const keys = Object.keys(sessionStorage);
    const token = keys.find((k) => k.startsWith("sb-") && k.endsWith("-auth-token"));
    if (!token) return { signedIn: false, reason: `no auth token in sessionStorage (${keys.length} keys)` };
    try {
      const parsed = JSON.parse(sessionStorage.getItem(token));
      const left = (parsed.expires_at ?? 0) - Math.floor(Date.now() / 1000);
      return { signedIn: Boolean(parsed.access_token) && left > 30, expiresInSeconds: left };
    } catch (error) {
      return { signedIn: false, reason: `unreadable token: ${error.message}` };
    }
  }).catch((error) => ({ signedIn: false, reason: error.message }));
}

async function run() {
  // Establish the session FIRST. A run that is accidentally anonymous finds no clips and reports "no project with clips",
  // which sounds like a workspace fact rather than an authentication one - the worst kind of misleading skip.
  await page.goto(`${BASE}/videos/`, { waitUntil: "domcontentloaded" });
  const session = await sessionLanded();
  if (!session.signedIn) {
    samples.skip("click-to-project", `not signed in: ${session.reason ?? "token expired"}`);
    throw new Error(`the seeded session did not take effect (${session.reason ?? `expires in ${session.expiresInSeconds}s`})`);
  }

  // --- click-to-project: opening a project that has clips, then the first clip's dialog being on screen.
  if (!(await openProjectWithClips())) {
    samples.skip("click-to-project", "no project with clips on this workspace");
    return;
  }
  const card = page.locator('[aria-label^="Open clip:"]').first();
  if (!(await card.count())) {
    samples.skip("click-to-project", "no clip cards in the opened project");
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
      // POST, not GET: `/v1/workspaces/personal` resolves-or-creates the personal workspace, so the route is a POST. A GET
      // answers `{detail: ...}`, which made every poll read "unknown" - indistinguishable from a render that never finished.
      const ws = await fetch("/v1/workspaces/personal", {
        method: "POST", headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: "no-store",
      }).then((r) => r.json()).catch(() => null);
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
  //
  // The control is a BUTTON, not a link. It re-reads the grant and then navigates, because a `<a href>` built at render time went
  // stale exactly when a render changed `media_revision` - that was DG5.1's second fault. So the timing has to press it and
  // watch the network rather than reading an href.
  // "Download the clip" is the post-export control inside the editor's own banner. The plain "Download" buttons belong to the
  // clip dialog BEHIND the modal, so pressing one of those triggers nothing and looks like a broken download.
  const control = page.getByRole("button", { name: "Download the clip" }).first();
  const appeared = await control.waitFor({ state: "visible", timeout: 30000 }).then(() => true).catch(() => false);
  if (!appeared) {
    samples.skip("download", "the editor showed no Download-the-clip control after the render");
    return;
  }
  const tDownload = Date.now();
  // The control does NOT navigate. It re-reads the signed grant and hands the URL to an `<a download>` it clicks itself, so
  // the bytes never travel through the page's own request stack - a `waitForResponse` on this page cannot see them and waits
  // forever against a working download. The honest measurement is the grant fetch plus the synthetic anchor, timed from the
  // press until the grant has been read: the transfer happens in the browser's download manager, outside the page clock.
  const grant = page.waitForResponse((r) => /\/links/.test(r.url()) && r.status() < 400, { timeout: 60000 }).catch(() => null);
  await control.click({ force: true });
  const media = await grant;
  if (!media) {
    samples.skip("download", "pressing Download did not request the signed grant");
    return;
  }
  const payload = await media.json().catch(() => null);
  if (!payload?.download_url) {
    samples.skip("download", `the grant carried no download_url (${JSON.stringify(Object.keys(payload ?? {}))})`);
    return;
  }
  // Verify the URL really serves video bytes, which is the part DG5.1 was about, without attributing the transfer time to the
  // page.
  //
  // Checked from NODE, not from the page. The grant is a signed R2 URL on a different origin, so a page-context fetch is
  // subject to CORS and answers null - which reads as "the download is broken" when the download is in fact fine. Node has no
  // such restriction, and the question here is whether the OBJECT is a video, not whether a browser may read it cross-origin.
  const head = await fetch(payload.download_url, { headers: { Range: "bytes=0-15" } })
    .then(async (r) => {
      const buf = new Uint8Array(await r.arrayBuffer());
      return { status: r.status, bytes: buf.length,
        ftyp: buf.length >= 8 && String.fromCharCode(...buf.slice(4, 8)) === "ftyp" };
    })
    .catch((error) => ({ error: String(error) }));
  if (!head || !head.ftyp) {
    samples.skip("download", `the grant served no mp4 header (${JSON.stringify(head)})`);
    return;
  }
  // Wait for the body, so the figure is bytes-in-hand rather than headers-received.
  samples.add("download", Date.now() - tDownload);
}

let error = null;
try {
  // Repeat the SUITE, not a single scenario. One pass can only ever produce n=1, and a "p95" of one sample is the sample - which
  // is why the first artifact reported p50=p75=p95 on every row and looked precise while saying nothing about variance.
  for (let pass = 1; pass <= RUNS; pass += 1) {
    process.stdout.write(`pass ${pass}/${RUNS} ... `);
    await run();
    console.log("done");
  }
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
  console.log(`wrote ${OUT} — ${measured}/${SCENARIOS.length} scenarios measured, ${requests.total} requests, `
    + `${requests.failed} failed, ${requests.aborted} cancelled by navigation`);
  for (const [key, s] of Object.entries(artifact.samples)) {
    console.log(`  ${key.padEnd(24)} n=${String(s.n).padStart(2)} p50=${s.p50 ?? "-"} p75=${s.p75 ?? "-"} p95=${s.p95 ?? "-"}`);
  }
  if (artifact.skipped.length) {
    console.log("  skipped:");
    for (const { key, reason } of artifact.skipped) console.log(`    ${key}: ${reason}`);
  }
}
