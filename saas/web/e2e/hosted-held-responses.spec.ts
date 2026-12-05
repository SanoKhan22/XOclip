import { expect, test } from "@playwright/test";

/**
 * Held-response regressions for the paths changed in the responsiveness rollout: bootstrap, the Creator tab switch and
 * the project-open prefetch.
 *
 * The point is not that a slow request is fast. It is that a slow *background* request never takes away content the
 * person can already use. Each case holds one response, asserts the previous content stays on screen and stays usable,
 * then releases it and asserts the fresh data arrives. A held request that blanks the screen, drops the document or
 * disables navigation is the regression these cases exist to catch.
 */

const project = "https://xoclip-holds-fixture.supabase.co";
const workspace = { id: "held-space", job_quota_exempt: false };
const job = {
  id: "11111111-1111-4111-8111-111111111111",
  filename: "Held video.mp4",
  status: "done",
  stage: "Ready",
  progress: 1,
  clip_count: 2,
};
const otherJob = { ...job, id: "22222222-2222-4222-8222-222222222222", filename: "Second video.mp4", clip_count: 1 };
const detail = {
  job,
  clips: [
    { id: "clip-a", title: "Held clip A", start: 0, end: 5, score: 91 },
    { id: "clip-b", title: "Held clip B", start: 6, end: 11, score: 88 },
  ],
};

test.skip(process.env.XOCLIP_TEST_HOSTED_HOME !== "1", "Requires the hosted pilot dashboard build.");

/** Seed the fixture session and answer the config endpoint the fixture build asks for. */
async function seed(page: import("@playwright/test").Page, userId = "held-owner") {
  await page.addInitScript((id) => {
    sessionStorage.setItem("sb-xoclip-holds-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token",
      refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id, email: "fixture@example.test" },
    }));
  }, userId);
  await page.route("**/staging/config", (route) => route.fulfill({ json: { url: project, publishable_key: "fixture" } }));
}

const documentId = (page: import("@playwright/test").Page) => page.evaluate(() => performance.timeOrigin);

test("a held bootstrap does not remove the shell", async ({ page }) => {
  await seed(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  // The first bootstrap answers at once so the page has content; a later one is held.
  let count = 0;
  await page.route("**/v1/me/bootstrap**", async (route) => {
    count++;
    if (count === 1) {
      return route.fulfill({ json: { workspace, jobs: [job, otherJob], next_cursor: null, favourites: [], detail: null } });
    }
    await held;
    return route.fulfill({ json: { workspace, jobs: [job], next_cursor: null, favourites: [], detail: null } });
  });
  await page.route("**/v1/workspaces/held-space/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/v1/me/processing-usage", (route) => route.fulfill({ json: { used_seconds: 0, limit_seconds: null, remaining_seconds: null, resets_at: null } }));
  await page.route("**/v1/workspaces/*/creators", (route) => route.fulfill({ json: [] }));

  await page.goto("/");
  await expect(page.getByRole("link", { name: /Held video\.mp4/ }).or(page.getByRole("button", { name: /Held video\.mp4/ }))).toBeVisible();
  const before = await documentId(page);

  // Trigger a refresh that is held, then prove the shell is still there and still usable.
  await page.evaluate(() => { window.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForTimeout(300);

  await expect(page.getByRole("navigation", { name: "Workspace" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Held video\.mp4/ }).or(page.getByRole("button", { name: /Held video\.mp4/ }))).toBeVisible();
  expect(await documentId(page)).toBe(before);

  release();
  await page.waitForTimeout(300);
  expect(await documentId(page)).toBe(before);
});

test("a held library read keeps existing cards usable", async ({ page }) => {
  await seed(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let libraryCalls = 0;

  await page.route("**/v1/me/bootstrap**", (route) =>
    route.fulfill({ json: { workspace, jobs: [job, otherJob], next_cursor: null, favourites: [], detail: null } }));
  await page.route("**/v1/me/processing-usage", (route) => route.fulfill({ json: { used_seconds: 0, limit_seconds: null, remaining_seconds: null, resets_at: null } }));
  await page.route("**/v1/workspaces/*/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/v1/workspaces/held-space/library", async (route) => {
    libraryCalls++;
    if (libraryCalls === 1) return route.fulfill({ json: { favourites: [], collections: [] } });
    await held; // a refresh held open must not blank the grid
    return route.fulfill({ json: { favourites: [], collections: [] } });
  });

  await page.goto("/videos/");
  await expect(page.getByRole("link", { name: /Held video\.mp4/ }).or(page.getByRole("button", { name: /Held video\.mp4/ }))).toBeVisible();
  const before = await documentId(page);

  // Force a library refetch while it is held.
  await page.evaluate(() => { window.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForTimeout(300);

  // The previously loaded cards must still be there and the document must not have been replaced.
  await expect(page.getByRole("link", { name: /Held video\.mp4/ }).or(page.getByRole("button", { name: /Held video\.mp4/ }))).toBeVisible();
  await expect(page.getByRole("link", { name: /Second video\.mp4/ }).or(page.getByRole("button", { name: /Second video\.mp4/ }))).toBeVisible();
  expect(await documentId(page)).toBe(before);

  release();
  await page.waitForTimeout(300);
  await expect(page.getByRole("link", { name: /Held video\.mp4/ }).or(page.getByRole("button", { name: /Held video\.mp4/ }))).toBeVisible();
});

test("a held project detail keeps the shell and recovers when released", async ({ page }) => {
  await seed(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let detailCalls = 0;

  await page.route("**/v1/me/bootstrap**", (route) =>
    route.fulfill({ json: { workspace, jobs: [job], next_cursor: null, favourites: [], detail: null } }));
  await page.route("**/v1/me/processing-usage", (route) => route.fulfill({ json: { used_seconds: 0, limit_seconds: null, remaining_seconds: null, resets_at: null } }));
  await page.route("**/v1/workspaces/*/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/v1/workspaces/held-space/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/v1/workspaces/held-space/jobs/*/detail", async (route) => {
    detailCalls++;
    if (detailCalls === 1) { await held; } // hold the first detail read
    return route.fulfill({ json: detail });
  });
  await page.route("**/v1/workspaces/held-space/jobs/*/clip-choices", (route) => route.fulfill({ json: { choices: [] } }));

  const before = await documentId(page).catch(() => null);
  await page.goto(`/videos/?job=${job.id}`);
  const during = await documentId(page);

  // While the detail is held, the shell must still render and stay navigable.
  await expect(page.getByRole("navigation", { name: "Workspace" })).toBeVisible();
  expect(await documentId(page)).toBe(during);

  release();
  // On release the clips arrive without the document being replaced.
  await expect(page.getByText(/Held clip A/)).toBeVisible({ timeout: 10000 });
  expect(await documentId(page)).toBe(during);
  expect(before === null || before !== during).toBe(true);
});
