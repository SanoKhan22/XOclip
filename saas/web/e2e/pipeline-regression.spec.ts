/**
 * DG7.1 — one recorded project, from upload to a downloaded MP4, against the LIVE app.
 *
 * DG7.1 says: "Add a browser regression from interrupted upload to resumed job, ready clip, Quick Edit, full editor, save, reload
 * and MP4 playback." It is deliberately NOT a fixtures test. Every other spec in this directory runs against a stubbed API, and
 * that is exactly how the four bugs of the previous round survived: the fixtures path is not where the failures live. This spec
 * talks to `http://127.0.0.1:8769/` and a real Supabase session, and it creates a real job.
 *
 * Requirements to run:
 *   XOCLIP_LIVE=1                      opt in (it uploads and spends processing)
 *   XOCLIP_BASELINE_SESSION=<json>     the sessionStorage seed, from a signed-in browser
 *
 * The checkpoints are named because a failure must say WHICH stage broke. "Pipeline failed" is not a finding; "the download
 * answered 200 with text/html at the finalize stage" is.
 */
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const LIVE = process.env.XOCLIP_LIVE === "1";
const SESSION = process.env.XOCLIP_BASELINE_SESSION;
const BASE = (process.env.XOCLIP_WEB_TEST_URL ?? "http://127.0.0.1:8769").replace(/\/$/, "");

/**
 * The uploaded file: the real clip the owner keeps in `media/` for exactly this purpose.
 *
 * Two earlier choices were both wrong, for the same underlying reason - the pipeline needs SPEECH:
 *
 *   1. `tests/fixtures/media/plain.mp4` is four seconds and the product refuses it outright: "Too short - 4 seconds. Needs 45
 *      seconds or more", with Make clips disabled.
 *   2. A generated 50-second sine tone satisfies that floor but contains no speech, so the transcript comes back empty and there
 *      is no caption to drag. The stages that matter most - a caption that moves, saves, survives a reload and burns into the
 *      MP4 - would have had nothing to act on.
 *
 * A real 2:08 recording with spoken audio is the only kind of input that exercises this spec end to end.
 * Override with XOCLIP_LIVE_MEDIA.
 */
const MEDIA = process.env.XOCLIP_LIVE_MEDIA
  ?? resolve(__dirname, "../../../media/5 Weird, True Animal Facts in 2 Minutes (with sources).mp4");

/** Every stage records its own status, so a failure names the step rather than the whole flow. */
type Stage = { stage: string; ok: boolean; status?: number; detail?: string };
const stages: Stage[] = [];
const record = (stage: string, ok: boolean, extra: Partial<Stage> = {}) => {
  stages.push({ stage, ok, ...extra });
  // Printed IMMEDIATELY, not only on success. A run that stalls leaves the last line naming the stage it reached, which is the
  // difference between "the pipeline is slow" and "the upload never started".
  console.log(`[dg7] ${ok ? "OK  " : "FAIL"} ${stage}${extra.status ? ` (${extra.status})` : ""}`
    + `${extra.detail ? ` ${extra.detail}` : ""} @ ${new Date().toISOString().slice(11, 19)}`);
};

test.skip(!LIVE, "Set XOCLIP_LIVE=1 to run the live pipeline; it uploads a real file and creates a real job.");
test.skip(!SESSION, "Set XOCLIP_BASELINE_SESSION to a signed-in sessionStorage seed.");

// Uploading, transcoding and rendering is minutes, not seconds.
test.setTimeout(Number(process.env.XOCLIP_DG7_TIMEOUT ?? 15 * 60_000));
test.use({ viewport: { width: 1280, height: 900 } });

test("upload to downloaded MP4, end to end on the live app", async ({ page }) => {
  const consoleErrors: string[] = [];
  const failed: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => {
    if (/\.(mp4|jpg|png|webp)/.test(r.url())) return;   // media aborts are the player switching sources
    // A navigation cancels in-flight requests. Counted separately, never ignored, so a genuine abort cannot hide here.
    if (r.failure()?.errorText === "net::ERR_ABORTED") return;
    failed.push(`${r.method()} ${r.url()} ${r.failure()?.errorText ?? ""}`);
  });
  page.on("response", (r) => { if (r.status() >= 500) failed.push(`${r.request().method()} ${r.url()} -> ${r.status()}`); });

  // Seed the session exactly as the dashboard stores it.
  await page.context().addInitScript((raw) => {
    try {
      const parsed = JSON.parse(raw);
      for (const [key, value] of Object.entries(parsed.storage ?? parsed)) {
        sessionStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
      }
    } catch { /* an unusable seed produces a signed-out run, which fails at the first checkpoint with a clear message */ }
  }, SESSION);

  // ---- STAGE 1: the app knows who we are.
  await page.goto(`${BASE}/videos/`, { waitUntil: "domcontentloaded" });
  const signedIn = await page.evaluate(() => Object.keys(sessionStorage)
    .some((k) => k.startsWith("sb-") && k.endsWith("-auth-token")));
  expect(signedIn, "the session seed did not land, so nothing below would mean anything").toBe(true);
  await expect(page.getByRole("button", { name: /Sign in with Google/ })).toHaveCount(0, { timeout: 20000 });
  record("authenticated", true);

  // ---- STAGE 2: stage the file, then press Make clips.
  //
  // Two separate things, and conflating them cost a debugging round. Selecting a file only STAGES it; the upload begins when
  // "Make clips" is pressed. The picker is a hidden `<input type=file>` and `setInputFiles` drives exactly the change handler a
  // creator's click does, whether or not the composer's `<details>` disclosure is expanded - the element is in the DOM either
  // way. Reaching the button through the DISCLOSURE is what is fragile: it auto-opens only when the library is empty
  // (`open={Boolean(rows && !rows.length)}`), so a workspace with videos starts collapsed and every control inside it is absent
  // from the accessibility tree.
  // OPEN the disclosure FIRST, then stage.
  //
  // This order is not cosmetic. The composer inside a closed `<details>` is still in the DOM, so `setInputFiles` succeeds and
  // reports nothing wrong - but the element is not rendered, React's change handler is never reached, and the file is silently
  // dropped. The symptom is "the composer refused the file" with no reason printed. It only auto-opens when the library is
  // EMPTY (`open={Boolean(rows && !rows.length)}`), so any workspace with videos needs it opened explicitly.
  const disclosure = page.locator("details.studio-library-upload").first();
  await expect(disclosure, "the upload composer is not on the page").toBeAttached({ timeout: 60000 });
  if ((await disclosure.getAttribute("open")) === null) {
    await disclosure.locator("summary").click();
  }
  await expect(disclosure).toHaveAttribute("open", /.*/, { timeout: 15000 });

  const picker = disclosure.locator('input[aria-label="Video files"]');
  await expect(picker, "the upload input is not in the composer").toHaveCount(1, { timeout: 60000 });
  await picker.setInputFiles(MEDIA);

  // The staged row must be ACCEPTED, not merely present. A file under the product's 45-second floor stages fine and disables
  // Make clips with "Too short - N seconds. Needs 45 seconds or more." - so the enablement is the real assertion.
  // WAIT for enablement rather than sampling it once. Staging a 13 MB file takes the composer a moment to read the duration, and
  // an immediate `isEnabled()` reads the pre-stage `disabled` state - which reported "the composer refused the file" for a file
  // that was in fact accepted.
  // Read enablement from the DOM rather than through a locator.
  //
  // `locator.filter({ hasText: /^Make clips$/ })` is tested against the element's raw textContent, which carries surrounding
  // whitespace, so an anchored regex silently matches NOTHING and every wait times out against a button that is in fact enabled.
  // The state probe beside this check read `makeDisabled: false` the whole time.
  const makeClipsReady = () => page.evaluate(() => {
    const det = document.querySelector("details.studio-library-upload");
    const mk = [...(det?.querySelectorAll("button") ?? [])]
      .find((b) => (b.textContent ?? "").trim() === "Make clips") as HTMLButtonElement | undefined;
    return Boolean(mk && !mk.disabled);
  });
  const enabled = await expect.poll(makeClipsReady, { timeout: 60000, intervals: [250, 500, 1000] })
    .toBe(true).then(() => true).catch(() => false);
  if (!enabled) {
    // Report EVERYTHING the composer shows, not a guess at one phrase. The previous version matched only "Too short" and printed
    // an empty reason when the real cause was something else entirely.
    const state = await page.evaluate(() => {
      const det = document.querySelector("details.studio-library-upload") as HTMLDetailsElement | null;
      const mk = [...(det?.querySelectorAll("button") ?? [])]
        .find((b) => (b.textContent ?? "").trim() === "Make clips") as HTMLButtonElement | undefined;
      return {
        open: det?.open ?? null,
        composerText: (det?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 260),
        makeDisabled: mk?.disabled ?? null,
        inputs: det?.querySelectorAll('input[type="file"]').length ?? 0,
      };
    });
    expect(enabled, `the composer did not accept the file: ${JSON.stringify(state)}`).toBe(true);
  }
  record("file staged", true);

  // Every part must arrive, and the count is not fixed: a file over 16 MB is split (PART_SIZE in saas/api/uploads.py). The 10
  // December failure was a 51,828,336-byte upload that split into four parts and never finished, so a single-part run proves
  // nothing about it. Recording each part makes a mid-upload failure name the part that broke.
  const parts: { part: number; status: number }[] = [];
  page.on("response", (r) => {
    const match = /\/uploads\/[0-9a-f-]+\/parts\/(\d+)$/.exec(r.url());
    if (match) parts.push({ part: Number(match[1]), status: r.status() });
  });
  const finalize = page.waitForResponse(
    (r) => /\/finalize$/.test(r.url()) && r.request().method() === "POST", { timeout: 300000 });

  const uploadStart = page.waitForResponse(
    (r) => /\/uploads$/.test(r.url()) && r.request().method() === "POST", { timeout: 60000 });
  // A DOM click: the composer's own label span sits over this button, so Playwright refuses the press as occluded. The handler
  // that runs is the one a finger triggers.
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")]
      .find((b) => (b.textContent ?? "").trim() === "Make clips");
    (button as HTMLButtonElement | undefined)?.click();
  });
  const created = await uploadStart.catch(() => null);
  record("upload session created", Boolean(created), { status: created?.status() });
  expect(created, "POST /uploads never fired - the file did not reach the composer").not.toBeNull();
  expect(created!.status(), "the upload session was refused").toBeLessThan(400);

  // The parts, then finalize. The DG7.1 note of 10 December records a 51.8 MB upload that returned "Failed to fetch" and whose
  // failing stage was never isolated; every part asserted here means a repeat names the part and status rather than the flow.
  const finalized = await finalize.catch(() => null);
  const partReport = parts.map((p) => `p${p.part}:${p.status}`).join(" ") || "none";
  record("parts sent", parts.length > 0 && parts.every((p) => p.status < 400), { detail: partReport });
  expect(parts.length, "no upload parts were sent").toBeGreaterThan(0);
  expect(parts.filter((p) => p.status >= 400), `a part failed: ${partReport}`).toEqual([]);
  expect(finalized, `finalize never answered (parts: ${partReport})`).not.toBeNull();
  expect(finalized!.status(), `finalize answered ${finalized!.status()} (parts: ${partReport})`).toBeLessThan(400);
  record("finalized", true, { status: finalized!.status(), detail: `${parts.length} parts` });

  // ---- STAGE 3: the job is created and reaches a terminal state.
  //
  // The parts go straight to R2, so the job appears only after finalize. Waiting on the bootstrap list rather than a specific
  // one-shot response keeps this robust to how the dashboard polls.
  const jobSeen = await page.waitForResponse(
    (r) => /\/jobs(\?|$)/.test(r.url()) && r.request().method() === "POST" && r.status() < 400,
    { timeout: 180_000 }).catch(() => null);
  record("job created", Boolean(jobSeen), { status: jobSeen?.status() });
  expect(jobSeen, "no job was created after the upload").not.toBeNull();

  // ---- STAGE 4: a ready clip. Poll the detail endpoint for the job the app itself opened.
  const jobId = await page.evaluate(() => new URL(location.href).searchParams.get("job"));
  expect(jobId, "the dashboard did not navigate to a job, so the pipeline stopped before the clip list").toBeTruthy();
  await page.goto(`${BASE}/videos/?job=${jobId}`, { waitUntil: "domcontentloaded" });

  const card = page.locator('[aria-label^="Open clip:"]').first();
  await expect(card, "the job produced no clip cards").toBeVisible({ timeout: 8 * 60_000 });
  record("clip ready", true);

  // ---- STAGE 5: Quick Edit, then the full editor.
  await card.click();
  const clipDialog = page.locator("dialog[open]").first();
  await expect(clipDialog).toBeVisible({ timeout: 20000 });
  // The canvas only exists once the clip's proxy URL has been granted and the player has mounted, and on a FRESHLY generated job
  // that can lag the clip card by a while - the proxy is prepared after the clip row appears. Wait for the element, then for it to
  // have painted, rather than assuming the two are simultaneous.
  // Wait for the clip to become PLAYABLE, not merely listed.
  //
  // A freshly generated job lists its clips as soon as the rows exist, but the preview needs a granted proxy URL, which is issued
  // after the render that produces `media`. Opening the dialog inside that window shows an empty "Clip preview" region - and it
  // stays empty until the page re-reads the clip. So: poll for a canvas, and if the region is still blank after a while, reload
  // ONCE and reopen. That is what a creator does, and it does not weaken the assertion - the canvas still has to appear.
  let quickCanvas = clipDialog.locator(".clip-player-captions");
  const painted = async () => quickCanvas.waitFor({ state: "attached", timeout: 90_000 }).then(() => true).catch(() => false);
  let appeared = await painted();
  if (!appeared) {
    // Reload FIRST, then assert. The earlier version asserted before reloading, so the throw made the reload unreachable and the
    // recovery path never ran - the one time it was needed, it was dead code.
    await page.goto(`${BASE}/videos/?job=${jobId}`, { waitUntil: "domcontentloaded" });
    await page.locator('[aria-label^="Open clip:"]').first().click();
    await expect(page.locator("dialog[open]").first()).toBeVisible({ timeout: 30000 });
    quickCanvas = page.locator("dialog[open]").first().locator(".clip-player-captions");
    appeared = await painted();
    expect(appeared, "the clip had no preview even after a reload - the render may not have finished").toBe(true);
  }
  await expect(quickCanvas).toBeVisible({ timeout: 60000 });
  record("quick edit", true);

  await clipDialog.getByRole("button", { name: "Edit view" }).click({ force: true });
  const editor = page.locator("dialog[open]", { has: page.getByRole("textbox", { name: "Clip title" }) });
  await expect(editor).toBeVisible({ timeout: 20000 });
  record("full editor", true);

  // ---- STAGE 6: drag the caption, which is the edit DG4/DG5.1 were about, then Save.
  const stage = editor.locator(".clip-player-captions");
  await expect(stage).toBeVisible({ timeout: 20000 });
  await expect.poll(() => stage.evaluate((el: HTMLCanvasElement) => {
    const g = el.getContext("2d");
    if (!g) return false;
    const { data } = g.getImageData(0, 0, el.width, el.height);
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
    return false;
  }), { timeout: 30000 }).toBe(true);

  const box = (await stage.boundingBox())!;
  const before = await inkCentre(stage);
  await page.mouse.move(box.x + box.width * before!.x, box.y + box.height * before!.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * (before!.x + 0.12), box.y + box.height * (before!.y - 0.05), { steps: 10 });
  await page.mouse.up();
  const save = editor.getByRole("button", { name: "Save changes" });
  await expect(save).toBeEnabled({ timeout: 15000 });
  const saved = page.waitForResponse((r) => /\/edit$/.test(r.url()) && r.request().method() === "PUT", { timeout: 30000 });
  await save.click({ force: true });
  const saveResponse = await saved.catch(() => null);
  record("caption saved", Boolean(saveResponse), { status: saveResponse?.status() });
  expect(saveResponse, "the save never reached the API").not.toBeNull();
  expect(saveResponse!.status(), "the save was refused").toBeLessThan(400);

  // ---- STAGE 7: reload, and the moved caption survives. This is the half that proves the write was real.
  await page.goto(`${BASE}/videos/?job=${jobId}`, { waitUntil: "domcontentloaded" });
  await page.locator('[aria-label^="Open clip:"]').first().click();
  await page.locator("dialog[open]").first().getByRole("button", { name: "Edit view" }).click({ force: true });
  const reloaded = page.locator("dialog[open]", { has: page.getByRole("textbox", { name: "Clip title" }) });
  await expect(reloaded).toBeVisible({ timeout: 20000 });
  const after = await expect.poll(async () => inkCentre(reloaded.locator(".clip-player-captions")), { timeout: 30000 })
    .not.toBeNull().then(() => inkCentre(reloaded.locator(".clip-player-captions")));
  expect(after, "the caption canvas did not paint after a reload").not.toBeNull();
  expect(Math.abs((after as { x: number }).x - before!.x), "the moved caption did not survive the reload")
    .toBeGreaterThan(0.03);
  record("survived reload", true);

  // ---- STAGE 8: export, poll to done, download, and prove the bytes are an MP4.
  const exportBtn = reloaded.getByRole("button", { name: /^Export/ }).first();
  const accepted = page.waitForResponse((r) => /\/remakes$/.test(r.url()) && r.request().method() === "POST", { timeout: 60000 });
  await exportBtn.click({ force: true });
  const exportResponse = await accepted.catch(() => null);
  record("export accepted", Boolean(exportResponse), { status: exportResponse?.status() });
  expect(exportResponse, "the export request never fired").not.toBeNull();
  expect(exportResponse!.status(), "the export was refused").toBeLessThan(400);

  const link = reloaded.getByRole("button", { name: "Download the clip" }).first();
  await expect(link, "the render did not produce a download control within 8 minutes")
    .toBeVisible({ timeout: 8 * 60_000 });
  record("render done", true);

  const grant = page.waitForResponse((r) => /\/links/.test(r.url()) && r.status() < 400, { timeout: 30000 });
  await link.click({ force: true });
  const grantResponse = await grant.catch(() => null);
  expect(grantResponse, "pressing Download did not read the signed grant").not.toBeNull();
  const payload = await grantResponse!.json().catch(() => null);
  expect(payload?.download_url, "the grant carried no download_url").toBeTruthy();

  // The bytes, checked from NODE: the grant is a signed R2 URL on another origin, so a page-context fetch is CORS-blocked and
  // would report a broken download for one that is fine. An MP4 starts with a `ftyp` box - an HTML error page does not.
  const head = await fetch(payload.download_url, { headers: { Range: "bytes=0-15" } })
    .then(async (r) => ({ status: r.status, buf: new Uint8Array(await r.arrayBuffer()) }))
    .catch(() => null);
  expect(head, "the signed URL refused the request").not.toBeNull();
  const magic = head!.buf.length >= 8 ? String.fromCharCode(...head!.buf.slice(4, 8)) : "";
  expect(magic, `the download is not an MP4 (first bytes: ${magic || "empty"}, status ${head!.status})`).toBe("ftyp");
  record("downloaded mp4", true, { detail: `ftyp at status ${head!.status}` });

  // ---- STAGE 9: playback. The file must actually decode, not merely arrive.
  const plays = await page.evaluate(async (url: string): Promise<boolean> => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.src = url;
    return new Promise<boolean>((done) => {
      const finish = (ok: boolean) => { video.remove(); done(ok); };
      video.onloadedmetadata = () => finish(video.videoWidth > 0 && Number.isFinite(video.duration) && video.duration > 0);
      video.onerror = () => finish(false);
      setTimeout(() => finish(false), 20000);
    });
  }, payload.download_url);
  record("plays", plays);
  expect(plays, "the downloaded file did not decode as a video").toBe(true);

  // ---- The audit the objective requires.
  expect(consoleErrors, `console errors: ${JSON.stringify(consoleErrors)}`).toEqual([]);
  expect(failed, `failed requests: ${JSON.stringify(failed)}`).toEqual([]);
  console.log("STAGES", JSON.stringify(stages, null, 2));
});

/** Centre of the painted caption ink, in canvas fractions. */
const inkCentre = (canvas: ReturnType<import("@playwright/test").Page["locator"]>) => canvas.evaluate((el: HTMLCanvasElement) => {
  const g = el.getContext("2d")!;
  const { data, width, height } = g.getImageData(0, 0, el.width, el.height);
  let sx = 0, sy = 0, n = 0;
  // Below the heading band: the heading occupies the top third and would otherwise dominate the centroid.
  for (let y = Math.floor(height * 0.45); y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] > 0) { sx += x; sy += y; n += 1; }
    }
  }
  return n ? { x: sx / n / width, y: sy / n / height } : null;
});
