/**
 * After clicking the timeline, PLAYBACK MUST CONTINUE. This is the owner's actual bug, not "does the seek land".
 *
 * The report: "I click in the timeline ... and I then play a video, it is buffering. The frame is stuck and the voice does
 * the same." Every existing seek test stops at "the element's currentTime equals the target", which passes even when the
 * component immediately drags it back. So the loop was invisible to the suite.
 *
 * What makes it a loop: `seekRequest` is set by a timeline click and is never cleared (only `openEditor` resets it). If the
 * seek effect re-runs for any reason other than a new request, it sees `|currentTime - target| >= 0.05` as soon as
 * playback moves, and seeks BACK. The picture freezes on the clicked second while the clock keeps running.
 *
 * The assertion is therefore a direction, not a value: sample `currentTime` repeatedly while playing and require it to
 * INCREASE past the click point. A stalled or rewinding player fails; a working one cannot.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const provider = "https://xoclip-seekplay-fixture.supabase.co";
const workspace = "/v1/workspaces/play-space";
const job = { id: "play-job", filename: "Play sample.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";
// The proxy starts at source 0 here, so the strip and the element share one clock and the arithmetic in this test is the
// simplest case - the point is playback, not the conversion (seek-clock-component.spec.ts pins that separately).
const START_US = 0;
const END_US = 3_900_000;

const clip = { id: "play-clip", title: "Play clip", start: 0, end: END_US / 1_000_000, status: "done",
  file: "play-clip.mp4", cover: "play-clip.jpg", version: 1, thumbnail_url: "/sample/xoclip-demo-clean.jpg",
  captions: true, style: "bounce", layout: "blur" };

async function stub(page: Page) {
  const context = page.context();
  // The hosted dashboard reads its session from Supabase's storage key before it will render a library. Without this the
  // page answers 404 and the editor never mounts - which is a harness fault, not a product one.
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-seekplay-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-user", email: "fixture@example.test" },
    }));
  });
  const media = await readFile(resolve(__dirname, "../../../tests/fixtures/media/plain.mp4"));
  await context.route(`**${sample}*`, (route) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    if (!range) return route.fulfill({ contentType: "video/mp4", body: media, headers: { "accept-ranges": "bytes" } });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1;
    return route.fulfill({
      status: 206, contentType: "video/mp4", body: media.subarray(start, end + 1),
      headers: { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${media.length}` },
    });
  });
  await context.route("**/staging/config", (route) => route.fulfill({
    json: { url: provider, publishable_key: "sb_publishable_fixture" } }));
  await context.route(`${provider}/auth/v1/**`, (route) => route.fulfill({
    json: { id: "fixture-user", email: "fixture@example.test" }, headers: { "access-control-allow-origin": "*" } }));
  await context.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const clipPath = `${jobPath}/clips/play-clip`;
    if (path === "/v1/me/bootstrap") return route.fulfill({ json: {
      workspace: { id: "play-space" }, jobs: [job], next_cursor: null, favourites: [], detail: null } });
    if (path === "/v1/me/processing-usage") return route.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "play-space" } });
    if (path === `${workspace}/jobs`) return route.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (path === `${jobPath}/detail`) return route.fulfill({ json: { job, clips: [clip] } });
    if (path === `${jobPath}/transcript`) return route.fulfill({ json: { source_preview_url: sample, words: [
      { id: "w1", w: "before", s: 0.2, e: 0.6 }, { id: "w2", w: "after", s: 1.6, e: 2.0 } ] } });
    if (path === `${workspace}/creators`) return route.fulfill({ json: { creators: [], next_cursor: null } });
    if (path === `${workspace}/library`) return route.fulfill({ json: { favourites: [], collections: [] } });
    if (path === `${workspace}/clip-options`) return route.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    if (path === `${workspace}/ops/queue`) return route.fulfill({ json: { paused: false } });
    if (path === `${clipPath}/links`) return route.fulfill({ json: { preview_url: sample, download_url: sample } });
    if (path === `${clipPath}/remakes`) return route.fulfill({ json: null });
    if (path === `${clipPath}/proxy`) return route.fulfill({ json: {
      url: sample, kind: "proxy", fallback: false, expires_in: 300, start_us: START_US, end_us: END_US } });
    if (path === `${clipPath}/edit`) return route.fulfill({ json: { revision: 1, document: {
      schema_version: 1,
      segments: [{ source_start_us: START_US, source_end_us: END_US, output_start_us: 0 }],
      captions: { hidden: [], text: {} }, geometry: {}, audio: {}, overlay: null, source: {}, marks: [] } } });
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
}


/**
 * Collect console errors for the life of a page, so "the console is clean" is asserted rather than eyeballed.
 *
 * A Chromium pass that ignores the console can be green while the app throws on every render: the captions still paint, the
 * assertions still hold, and the errors stay invisible. These slices are meant to close with a clean console.
 */
function watchConsole(page: Page): { errors: () => string[] } {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return { errors: () => errors };
}

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");

/**
 * Sample `currentTime` while playing and return the series. The element is played through the component's own control, so
 * this exercises the real player rather than a detached <video>.
 */
async function playAndSample(page: Page, samples = 8, gapMs = 220): Promise<number[]> {
  const video = page.locator(".clip-player-band video");
  await page.locator(".clip-player-play").click();
  const seen: number[] = [];
  for (let i = 0; i < samples; i += 1) {
    await page.waitForTimeout(gapMs);
    seen.push(await video.evaluate((v: HTMLVideoElement) => v.currentTime));
  }
  return seen;
}

test("after a timeline click, playback advances past the clicked second", async ({ page }) => {
  const console_ = watchConsole(page);
  await stub(page);
  await page.goto("/videos/?job=play-job&clip=play-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  await expect(page.locator(".clip-timeline")).toBeVisible();

  const video = page.locator(".clip-player-band video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15000 })
    .toBeGreaterThanOrEqual(2);

  // Click about a fifth along, comfortably before the end so there is room to keep playing. `expect.poll` returns a matcher,
  // not the value it waited for, so the landed position is read directly after the poll has confirmed it.
  const track = await page.locator(".clip-timeline-track").boundingBox();
  await page.mouse.click(track!.x + track!.width * 0.2, track!.y + track!.height / 2);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 5000 })
    .toBeGreaterThan(0.1);
  const at = await video.evaluate((v: HTMLVideoElement) => v.currentTime);

  const seen = await playAndSample(page);

  // THE ASSERTION THAT MATTERS. A stuck player returns the same number every time, or oscillates around the click point.
  // A working one moves forward monotonically. Compared first-to-last rather than through a spread, so an unexpected hole in
  // the series reports as a hole instead of collapsing to NaN.
  const first = seen[0];
  const last = seen[seen.length - 1];
  expect(Number.isFinite(first) && Number.isFinite(last),
    `the sample series must be numbers: ${JSON.stringify(seen)}`).toBe(true);
  expect(last - first, `currentTime over ${seen.length} samples was ${JSON.stringify(seen)} - it did not advance from ${at}`)
    .toBeGreaterThan(0.5);

  // And it must never go BACKWARDS. The bug was a re-seek to `at` on every repaint, which reads as a small backward jump.
  for (let i = 1; i < seen.length; i += 1) {
    expect(seen[i], `currentTime went backwards: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(seen[i - 1] - 0.02);
  }

  // A clean console is part of the acceptance, not a nicety.
  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});

test("a second click elsewhere still plays on from the new place", async ({ page }) => {
  const console_ = watchConsole(page);
  // The repeated case: the owner clicks several points. If the first click left a lingering seek request, the second click
  // re-arms it and playback sticks again. Two clicks in a row is the sequence they described.
  await stub(page);
  await page.goto("/videos/?job=play-job&clip=play-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  const video = page.locator(".clip-player-band video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15000 })
    .toBeGreaterThanOrEqual(2);

  const track = await page.locator(".clip-timeline-track").boundingBox();
  await page.mouse.click(track!.x + track!.width * 0.15, track!.y + track!.height / 2);
  await page.waitForTimeout(250);
  await page.mouse.click(track!.x + track!.width * 0.45, track!.y + track!.height / 2);
  await page.waitForTimeout(400);

  const seen = await playAndSample(page, 6, 220);
  expect(Math.max(...seen) - Math.min(...seen), `did not advance after two clicks: ${JSON.stringify(seen)}`)
    .toBeGreaterThan(0.4);

  // A clean console is part of the acceptance, not a nicety.
  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});
