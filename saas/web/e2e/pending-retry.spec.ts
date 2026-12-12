import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

/**
 * DG2.1 — a PENDING proxy grant is re-checked, so an editor opened while the proxy is still building catches up.
 *
 * The API answers `fallback: true` while a clip's proxy is being encoded. The editor fetched once, so an editor opened
 * inside that window kept the SOURCE fallback for the whole session even after the proxy became ready: the picture stayed
 * on the un-cut source while the timeline described the clip.
 *
 * The fixture switches the answer from pending to ready on the SECOND proxy request, which is exactly the transition that
 * used to be missed.
 */
const provider = "https://xoclip-pending-fixture.supabase.co";
const workspace = "/v1/workspaces/pending-space";
const job = { id: "pending-job", filename: "Pending sample.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");

test("a pending proxy becomes ready without reopening the editor", async ({ page, context }) => {
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-pending-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-user", email: "fixture@example.test" },
    }));
  });
  const media = await readFile(resolve(__dirname, "../../../tests/fixtures/media/plain.mp4"));
  await context.route(`**${sample}*`, (route) => route.fulfill({ contentType: "video/mp4", body: media }));
  await context.route("**/staging/config", (route) => route.fulfill({
    json: { url: provider, publishable_key: "sb_publishable_fixture" } }));
  await context.route(`${provider}/auth/v1/**`, (route) => route.fulfill({
    json: { id: "fixture-user", email: "fixture@example.test" }, headers: { "access-control-allow-origin": "*" } }));

  let proxyFetches = 0;
  await context.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me/bootstrap") return route.fulfill({ json: {
      workspace: { id: "pending-space" }, jobs: [job], next_cursor: null, favourites: [], detail: null } });
    if (path === "/v1/me/processing-usage") return route.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "pending-space" } });
    if (path === `${workspace}/jobs`) return route.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (path === `${jobPath}/detail`) return route.fulfill({ json: { job, clips: [{
      id: "pending-clip", title: "Pending clip", start: 0, end: 4, status: "done", file: "p.mp4", cover: "p.jpg", version: 1 }] } });
    if (path === `${jobPath}/transcript`) return route.fulfill({ json: { source_preview_url: sample, words: [] } });
    if (path === `${workspace}/creators`) return route.fulfill({ json: { creators: [], next_cursor: null } });
    if (path === `${workspace}/library`) return route.fulfill({ json: { favourites: [], collections: [] } });
    if (path === `${workspace}/clip-options`) return route.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    const clipPath = `${jobPath}/clips/pending-clip`;
    if (path === `${clipPath}/links`) return route.fulfill({ json: { preview_url: sample, download_url: sample } });
    if (path === `${clipPath}/remakes`) return route.fulfill({ json: null });
    if (path === `${clipPath}/proxy`) {
      proxyFetches += 1;
      // FIRST answer: the proxy is still building, so the source fallback is served.
      if (proxyFetches === 1) return route.fulfill({ json: {
        url: sample, kind: "source", fallback: true, expires_in: 300, start_us: 0, end_us: 4_000_000 } });
      // SUBSEQUENT answers: ready.
      return route.fulfill({ json: {
        url: sample, kind: "proxy", fallback: false, expires_in: 300, start_us: 0, end_us: 4_000_000 } });
    }
    if (path === `${clipPath}/edit`) return route.fulfill({ json: { revision: 1, document: {
      schema_version: 1, segments: [{ source_start_us: 0, source_end_us: 4_000_000, output_start_us: 0 }],
      captions: { hidden: [], text: {} }, geometry: {}, audio: {}, overlay: null, source: {}, marks: [] } } });
    return route.fulfill({ status: 404 });
  });

  await page.goto("/videos/?job=pending-job&clip=pending-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  await expect(page.locator(".clip-timeline")).toBeVisible();

  // The editor must ask again on its own, without the creator reopening the clip. The retry interval is 4 s.
  await expect.poll(() => proxyFetches, { timeout: 15000 }).toBeGreaterThan(1);
  // And the fallback notice that came with the pending answer must clear once the proxy is ready.
  await expect(page.locator(".clip-player-note")).toHaveCount(0, { timeout: 10000 });
});
