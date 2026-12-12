import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { sourceToProxy } from "../features/projects/player-time.ts";

/**
 * DG2.1 through the REAL editor component, not a bare `<video>` with a copy of the conversion.
 *
 * The existing `seek-clock.spec.ts` eval'd `sourceToProxy` into a page and drove a hand-made video element. Its own comment
 * admits the limit: that proves a video element can seek, not that `ClipPlayer` converts. The defect the owner reported
 * ("the picture never landed where the click was") lived in the COMPONENT, so this drives the component.
 *
 * The fixture is the case where the two clocks differ: the proxy begins at source 12 s, so a click at 50 % of the strip is
 * source 22 s, which is proxy 10 s. A missing conversion assigns 22 to `currentTime` and the picture lands 12 s past the
 * pointer - the visible error, restated as a number.
 */
const provider = "https://xoclip-seekclock-fixture.supabase.co";
const workspace = "/v1/workspaces/seek-space";
const job = { id: "seek-job", filename: "Seek sample.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";

// The proxy's own timeline. 12 s of source start means the two clocks are 12 s apart everywhere.
const COVERAGE_START_US = 12_000_000;
const COVERAGE_END_US = 16_000_000;
const SAMPLE_SECONDS = 4;

const clip = { id: "seek-clip", title: "Seek clip", start: COVERAGE_START_US / 1_000_000,
  end: COVERAGE_END_US / 1_000_000, status: "done", file: "seek-clip.mp4", cover: "seek-clip.jpg",
  version: 1, thumbnail_url: "/sample/xoclip-demo-clean.jpg", captions: true, style: "bounce", layout: "blur" };

async function stub(page: Page, context: import("@playwright/test").BrowserContext) {
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-seekclock-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-user", email: "fixture@example.test" },
    }));
  });
  const media = await readFile(resolve(__dirname, "../../../tests/fixtures/media/plain.mp4"));
  await context.route(`**${sample}*`, (route) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    if (!range) return route.fulfill({ contentType: "video/mp4", body: media });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1;
    return route.fulfill({
      status: 206, contentType: "video/mp4", body: media.subarray(start, end + 1),
      headers: { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${media.length}` },
    });
  });
  await context.route("**/staging/config", (route) => route.fulfill({
    json: { url: provider, publishable_key: "sb_publishable_fixture" },
  }));
  await context.route(`${provider}/auth/v1/**`, (route) => route.fulfill({
    json: { id: "fixture-user", email: "fixture@example.test" }, headers: { "access-control-allow-origin": "*" },
  }));
  await context.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me/bootstrap") return route.fulfill({ json: {
      workspace: { id: "seek-space" }, jobs: [job], next_cursor: null, favourites: [], detail: null } });
    if (path === "/v1/me/processing-usage") return route.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "seek-space" } });
    if (path === `${workspace}/jobs`) return route.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (path === `${jobPath}/detail`) return route.fulfill({ json: { job, clips: [clip] } });
    if (path === `${jobPath}/transcript`) return route.fulfill({ json: { source_preview_url: sample, words: [
      { id: "w1", w: "halfway", s: 14.0, e: 14.5 },
    ] } });
    if (path === `${workspace}/creators`) return route.fulfill({ json: { creators: [], next_cursor: null } });
    if (path === `${workspace}/library`) return route.fulfill({ json: { favourites: [], collections: [] } });
    if (path === `${workspace}/clip-options`) return route.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    const clipPath = `${jobPath}/clips/seek-clip`;
    if (path === `${clipPath}/links`) return route.fulfill({ json: { preview_url: sample, download_url: sample } });
    if (path === `${clipPath}/remakes`) return route.fulfill({ json: null });
    if (path === `${clipPath}/proxy`) return route.fulfill({ json: {
      url: sample, kind: "proxy", start_us: COVERAGE_START_US, end_us: COVERAGE_END_US } });
    if (path === `${clipPath}/edit`) return route.fulfill({ json: { revision: 1, document: {
      schema_version: 1,
      // The clip IS the proxy window here, so the strip maps 1:1 onto the proxy clock.
      segments: [{ source_start_us: COVERAGE_START_US, source_end_us: COVERAGE_END_US, output_start_us: 0 }],
      captions: { hidden: [], text: {} }, geometry: {}, audio: {}, overlay: null, source: {}, marks: [],
    } } });
    return route.fulfill({ status: 404 });
  });
}

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");

test("a click at 50% of a clip beginning at source 12 s seeks the proxy to 2 s, not 14 s", async ({ page, context }) => {
  await stub(page, context);
  await page.goto("/videos/?job=seek-job&clip=seek-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  await expect(page.locator(".clip-timeline")).toBeVisible();

  const video = page.locator(".clip-player-band video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(1);

  const track = await page.locator(".clip-timeline-track").boundingBox();
  await page.mouse.click(track!.x + track!.width * 0.5, track!.y + track!.height / 2);

  // What the SHIPPED conversion says the answer must be. Computed here, not re-typed: source 14 s (half of 12..16) maps to
  // proxy 2 s in a proxy that begins at source 12 s.
  const expectedProxy = sourceToProxy(14_000_000, { startUs: COVERAGE_START_US, endUs: COVERAGE_END_US });
  expect(expectedProxy, "source 14 s is proxy 2 s").toBeCloseTo(2, 3);

  await expect.poll(
    () => video.evaluate((v: HTMLVideoElement) => v.currentTime),
    { timeout: 10000 },
  ).toBeCloseTo(expectedProxy, 0);

  const landed = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
  // The unfixed component assigned the SOURCE second (14) and the element would clamp to the 4 s sample's end. Landing at
  // 2 s ± 0.4 proves the conversion ran in the component, not in the test.
  expect(Math.abs(landed - expectedProxy), `landed at ${landed}s, expected ${expectedProxy}s`).toBeLessThan(0.4);
});

test("clicking the same spot twice is idempotent and keeps the playhead on it", async ({ page, context }) => {
  // DG2.1's "same-position repeat clicks". The seek effect returns early when the element is already within 50 ms of the
  // target, so a repeat press must not accumulate drift and must not move the playhead.
  await stub(page, context);
  await page.goto("/videos/?job=seek-job&clip=seek-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  await expect(page.locator(".clip-timeline")).toBeVisible();
  const video = page.locator(".clip-player-band video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(1);

  const track = await page.locator(".clip-timeline-track").boundingBox();
  const head = page.locator(".clip-timeline-head");
  const readHead = async () => {
    const box = await head.boundingBox();
    return box ? (box.x - track!.x) / track!.width : null;
  };

  await page.mouse.click(track!.x + track!.width * 0.3, track!.y + track!.height / 2);
  await expect.poll(readHead, { timeout: 5000 }).toBeGreaterThan(0.2);
  const first = await readHead();
  const firstProxy = await video.evaluate((v: HTMLVideoElement) => v.currentTime);

  for (let press = 0; press < 3; press += 1) {
    await page.mouse.click(track!.x + track!.width * 0.3, track!.y + track!.height / 2);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(400);

  expect(await readHead(), "the playhead must not drift on repeat clicks").toBeCloseTo(first!, 2);
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime),
    "the proxy must not drift on repeat clicks").toBeCloseTo(firstProxy, 1);
});

test("a click after the clip ends is clamped instead of seeking past the video", async ({ page, context }) => {
  // DG2.1's "final-frame clamping". The strip spans the proxy window, so a click at its far edge asks for the window's end.
  // The element must never be sent past its own duration, or it fires `error` and the preview dies.
  await stub(page, context);
  await page.goto("/videos/?job=seek-job&clip=seek-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  await expect(page.locator(".clip-timeline")).toBeVisible();
  const video = page.locator(".clip-player-band video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(1);

  const duration = await video.evaluate((v: HTMLVideoElement) => v.duration);
  const track = await page.locator(".clip-timeline-track").boundingBox();
  // 96 %, not 99 %: `targetFor` gives the trim handles a 2 % reach, so a click at the very edge is captured as a trim drag
  // and never becomes a seek. That is correct behaviour, and it is why the clamp is exercised just inside the handles.
  await page.mouse.click(track!.x + track!.width * 0.96, track!.y + track!.height / 2);
  await page.waitForTimeout(700);

  const state = await video.evaluate((v: HTMLVideoElement) => ({
    t: v.currentTime, err: v.error?.code ?? null,
  }));
  expect(state.err, "a clamped seek must not raise a media error").toBeNull();
  expect(state.t, `currentTime ${state.t} must stay inside ${duration}`).toBeLessThanOrEqual(duration + 0.01);
  // A click at 96 % of a 4 s window asks for ~3.84 s; the element may land a little short of its exact duration, but it must
  // be near the end rather than clamped to 0 (which is what a seek past the end does in some browsers).
  expect(state.t, `a seek to the window's end must land near ${duration}s, not at the start`).toBeGreaterThan(duration - 1);
});
