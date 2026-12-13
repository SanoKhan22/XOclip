import { expect, test } from "@playwright/test";

const project = "https://xoclip-choice-fixture.supabase.co";
const base = "/v1/workspaces/fixture-space/jobs";
const job = { id: "fixture-job", filename: "Choice source.mp4", status: "done", stage: "Ready", progress: 1 };
const sample = "/sample/xoclip-demo-clean.mp4";

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the shared cloud library.");

test("tracks visible position and explicit downloads without delaying media", async ({ page }) => {
  const events: Array<Record<string, unknown>> = [];
  const transcriptJob = { ...job, id: "transcript-job", filename: "Transcript source.mp4", stage: "No clips found" };
  let transcriptReads = 0;
  const studioCalls: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.port === "8768" || /^\/(api|media)\//.test(url.pathname)) studioCalls.push(url.pathname);
  });
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-choice-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-user", email: "fixture@example.test" },
    }));
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route(project + "/auth/v1/**", (route) => route.fulfill({
    json: { id: "fixture-user", email: "fixture@example.test" }, headers: { "access-control-allow-origin": "*" },
  }));
  await page.route("**/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    expect(request.headers().authorization).toBe("Bearer fixture-token");
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "fixture-space" } });
    if (path === base) return route.fulfill({ json: [job, transcriptJob] });
    if (path === base + "/transcript-job/detail") return route.fulfill({ json: { job: transcriptJob, clips: [] } });
    if (path === base + "/transcript-job/transcript") {
      transcriptReads += 1;
      return route.fulfill({ json: { source_preview_url: sample, word_count: 2, coverage_start: 1.25,
        coverage_end: 1.9, model: "fixture", language: null,
        words: [{ w: "A", s: 1.25, e: 1.4 }, { w: "payoff.", s: 1.5, e: 1.9 }] } });
    }
    if (path === base + "/fixture-job/detail") return route.fulfill({ json: { job, clips: [
      { id: "top", title: "Zebra", start: 0, end: 24, score: 90, media_revision: "a".repeat(32), recommendation_rank: 1 },
      { id: "second", title: "Apple", start: 24, end: 44, score: 72, media_revision: "b".repeat(32), recommendation_rank: 2 },
    ] } });
    if (path.endsWith("/clip-choices")) {
      events.push(...request.postDataJSON());
      return route.fulfill({ status: 503 });
    }
    if (path.endsWith("/links")) return route.fulfill({ json: { preview_url: sample, download_url: sample + "?download=1" } });
    if (path.endsWith("/library")) return route.fulfill({ json: { favourites: [], collections: [] } });
    if (path.endsWith("/remakes")) return route.fulfill({ json: null });
    return route.fulfill({ status: 404, json: { detail: "Not found" } });
  });

  await page.goto("/videos/");
  await page.getByRole("button", { name: /Choice source/ }).click();
  const top = page.getByRole("button", { name: "Open clip: Zebra" });
  await top.scrollIntoViewIfNeeded();
  await expect.poll(() => events).toContainEqual(expect.objectContaining({
    clip_id: "top", position: 1, surface: "grid", sort: "score", kind: "impression",
  }));
  const gridDownload = page.waitForEvent("download");
  await page.locator(".clip-card").filter({ has: top }).getByRole("button", { name: "Download clip" }).click();
  await gridDownload;
  await expect.poll(() => events).toContainEqual(expect.objectContaining({
    clip_id: "top", position: 1, surface: "grid", kind: "download_requested",
  }));

  const controls = page.getByRole("group", { name: "Clip layout" });
  await controls.getByRole("button", { name: "List view" }).click();
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page.getByRole("button", { name: "Title A–Z" }).click();
  await top.scrollIntoViewIfNeeded();
  await expect.poll(() => events).toContainEqual(expect.objectContaining({
    clip_id: "top", position: 2, surface: "list", sort: "title", kind: "impression",
  }));
  const listDownload = page.waitForEvent("download");
  await page.locator(".clip-card").filter({ has: top }).getByRole("button", { name: "Download clip" }).click();
  await listDownload;
  await expect.poll(() => events).toContainEqual(expect.objectContaining({
    clip_id: "top", position: 2, surface: "list", sort: "title", kind: "download_requested",
  }));
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.locator("#video-filters").getByLabel("Score").selectOption("80");
  await expect(page.getByRole("button", { name: "Open clip: Apple" })).toHaveCount(0);
  await expect.poll(() => events).toContainEqual(expect.objectContaining({
    clip_id: "top", position: 1, surface: "list", sort: "title", filters: { score: "80" }, kind: "impression",
  }));
  await top.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("video")).toHaveAttribute("src", sample);
  await expect.poll(() => events).toContainEqual(expect.objectContaining({
    clip_id: "top", position: 1, surface: "dialog", kind: "impression",
  }));
  expect(events.filter((event) => event.surface === "dialog" && event.kind === "download_requested")).toHaveLength(0);
  const dialogDownload = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Download clip" }).click();
  await dialogDownload;
  await expect.poll(() => events).toContainEqual(expect.objectContaining({
    clip_id: "top", position: 1, surface: "dialog", kind: "download_requested",
  }));
  await dialog.getByRole("navigation", { name: "Clips in this video" }).getByRole("button", { name: /Apple/ }).click();
  await expect(page).toHaveURL(/clip=second/);
  await expect(page.getByRole("dialog", { name: "Apple" })).toBeVisible();
  expect(transcriptReads).toBe(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(top).toBeFocused();
  await page.goto("/videos/");
  await page.getByRole("button", { name: /Transcript source/ }).click();
  await expect(page.getByText("No finished clips in this video.")).toBeVisible();
  expect(transcriptReads).toBe(0);
  await page.getByRole("button", { name: "View transcript", exact: true }).click();
  const line = page.getByRole("button", { name: /A payoff/ });
  await expect(line).toBeVisible();
  await line.click();
  const source = page.getByLabel("Source video", { exact: true });
  await expect.poll(() => source.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeCloseTo(1.25);
  expect(transcriptReads).toBeGreaterThan(0);
  expect(studioCalls).toEqual([]);
});

test("the clip dialog steps between clips without closing", async ({ page }) => {
  // The owner asked for the up/down arrows Opus Clip has, so a creator reviews every clip without going back to the grid.
  // Two things could silently break and both are asserted: the picture and text must actually CHANGE (the URL moving while
  // the dialog stayed stale was a real bug here, because `replaceState` with the same state object does not re-render), and
  // the arrows must not offer a clip that does not exist.
  // The same three pieces the other test in this file needs, and for the same reasons: a session in sessionStorage so the
  // dashboard does not redirect to sign-in, /staging/config so the client knows which Supabase to talk to, and the auth route
  // because a token refresh is a real request even for a fixture user.
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-choice-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-user", email: "fixture@example.test" },
    }));
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route(project + "/auth/v1/**", (route) => route.fulfill({
    json: { id: "fixture-user", email: "fixture@example.test" }, headers: { "access-control-allow-origin": "*" },
  }));

  const base = "/v1/workspaces/fixture-space/jobs";
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    // 404 on bootstrap is what makes the client use the paged `/jobs` endpoint below. Answering `{}` instead looked like a
    // successful bootstrap with no workspace, so the library rendered empty and no clip card ever appeared.
    if (path === "/v1/me/bootstrap") return route.fulfill({ status: 404, json: { detail: "Not found" } });
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "fixture-space" } });
    if (path === base) return route.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (path === `${base}/fixture-job`) return route.fulfill({ json: job });
    if (path === `${base}/fixture-job/detail`) return route.fulfill({ json: { job, clips: [
      { id: "top", title: "Zebra", start: 0, end: 24, score: 90, media_revision: "a".repeat(32), recommendation_rank: 1 },
      { id: "second", title: "Apple", start: 24, end: 44, score: 72, media_revision: "b".repeat(32), recommendation_rank: 2 },
    ] } });
    if (path.endsWith("/clip-choices")) return route.fulfill({ status: 204 });
    if (path.endsWith("/links")) return route.fulfill({ json: { preview_url: sample, download_url: sample + "?download=1" } });
    if (path.endsWith("/library")) return route.fulfill({ json: { favourites: [], collections: [] } });
    if (path.endsWith("/remakes")) return route.fulfill({ json: null });
    if (path.endsWith("/transcript")) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 404, json: { detail: "Not found" } });
  });

  await page.goto("/videos/");
  await page.getByRole("button", { name: /Choice source/ }).click();
  await page.getByRole("button", { name: "Open clip: Zebra" }).click();

  const dialog = page.locator("dialog[open]").first();
  await expect(dialog).toBeVisible({ timeout: 15000 });
  await expect(dialog.getByText("Zebra")).toBeVisible({ timeout: 15000 });

  const step = async (delta: number) => page.evaluate((d) => {
    const buttons = [...document.querySelectorAll('dialog[open] button[aria-label]')];
    const want = d < 0 ? "Previous clip" : "Next clip";
    (buttons.find((b) => b.getAttribute("aria-label") === want) as HTMLButtonElement | undefined)?.click();
  }, delta);

  // Zebra is first, so Previous must be disabled rather than absent: a hidden button reflows the row under the pointer.
  const previousOff = await page.evaluate(() => {
    const b = document.querySelector('dialog[open] button[aria-label="Previous clip"]') as HTMLButtonElement | null;
    return b ? b.disabled : "missing";
  });
  expect(previousOff, "Previous must be present but disabled on the first clip").toBe(true);

  await step(1);
  await expect(dialog.getByText("Apple"), "the dialog did not move to the next clip").toBeVisible({ timeout: 10000 });
  await expect(dialog.getByText("Zebra"), "the previous clip's title is still showing").toHaveCount(0);
  await expect(page).toHaveURL(/clip=second/);

  const nextOff = await page.evaluate(() => {
    const b = document.querySelector('dialog[open] button[aria-label="Next clip"]') as HTMLButtonElement | null;
    return b ? b.disabled : "missing";
  });
  expect(nextOff, "Next must be disabled on the last clip").toBe(true);

  // And back, which must restore the title the other way.
  await step(-1);
  await expect(dialog.getByText("Zebra"), "stepping back did not restore the first clip").toBeVisible({ timeout: 10000 });

  // Close is part of the same group and must still leave the dialog.
  await page.locator('dialog[open] button[aria-label="Close"]').click();
  await expect(page.locator("dialog[open]")).toHaveCount(0, { timeout: 10000 });
});
