import { expect, test } from "@playwright/test";

const project = "https://xoclip-bootstrap-fixture.supabase.co";
const jobs = "/v1/workspaces/cached-space/jobs";
const job = { id: "00000000-0000-4000-8000-000000000001", filename: "Cached video.mp4", status: "done", stage: "Ready", progress: 1 };
const detail = { job, clips: [{ id: "clip01", title: "Cached clip", start: 0, end: 5 }] };

test.skip(process.env.XOCLIP_TEST_HOSTED_HOME !== "1", "Requires the hosted pilot dashboard build.");

test("Home and All videos reuse one bootstrap without a document reload", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-bootstrap-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-owner", email: "fixture@example.test" },
    }));
  });
  const calls = { bootstrap: 0, workspace: 0, jobs: 0, detail: 0, usage: 0, creators: 0 };
  await page.route("**/staging/config", (route) => route.fulfill({ json: { url: project, publishable_key: "fixture" } }));
  await page.route("**/v1/me/bootstrap**", (route) => {
    calls.bootstrap++;
    const selected = new URL(route.request().url()).searchParams.get("job_id");
    return route.fulfill({ json: { workspace: { id: "cached-space", job_quota_exempt: false },
      jobs: [job], next_cursor: null, favourites: [], detail: selected === job.id ? detail : null } });
  });
  await page.route("**/v1/workspaces/personal", (route) => {
    calls.workspace++;
    return route.fulfill({ json: { id: "cached-space" } });
  });
  await page.route(`**${jobs}`, (route) => {
    calls.jobs++;
    return route.fulfill({ json: [job] });
  });
  await page.route(`**${jobs}/${job.id}/detail`, (route) => {
    calls.detail++;
    return route.fulfill({ json: detail });
  });
  await page.route("**/v1/me/processing-usage", (route) => {
    calls.usage++;
    return route.fulfill({ json: { used_seconds: 0, remaining_seconds: 1200, limit_seconds: 1200,
      resets_at: "2099-01-01T00:00:00Z" } });
  });
  await page.route("**/v1/workspaces/cached-space/creators", (route) => {
    calls.creators++;
    return route.fulfill({ json: [] });
  });
  await page.route("**/v1/workspaces/cached-space/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));

  await page.goto("/");
  const homeCard = page.getByRole("link", { name: /Cached video.mp4/ });
  await expect(homeCard).toBeVisible();
  expect(calls.bootstrap).toBe(1);
  const document = () => page.evaluate(() => performance.timeOrigin);
  const initialDocument = await document();
  const menu = page.getByRole("button", { name: "Show the menu" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "All videos" }).click();
  await expect(page.getByRole("button", { name: /Cached video.mp4/ })).toBeVisible();
  expect(await document()).toBe(initialDocument);
  await page.goBack();
  await expect(homeCard).toBeVisible();
  await homeCard.click();
  await expect(page.getByRole("heading", { name: "Clips of this video" })).toBeVisible();
  expect(await document()).toBe(initialDocument);
  expect(calls).toEqual({ bootstrap: 1, workspace: 0, jobs: 0, detail: 1, usage: 1, creators: 1 });

  await page.reload();
  await expect(page.getByRole("heading", { name: "Clips of this video" })).toBeVisible();
  expect(calls.bootstrap).toBe(2);
  expect(calls.detail).toBe(1);
  expect(calls.workspace + calls.jobs).toBe(0);
});

test("a new account creates its workspace once and reuses it on navigation", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-bootstrap-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-new-owner", email: "fixture@example.test" },
    }));
  });
  const sequence: string[] = [];
  let workspace = false;
  await page.route("**/staging/config", (route) => route.fulfill({ json: { url: project, publishable_key: "fixture" } }));
  await page.route("**/v1/me/bootstrap", (route) => {
    sequence.push("read");
    return route.fulfill({ json: { workspace: workspace ? { id: "cached-space" } : null,
      jobs: [], next_cursor: null, favourites: [], detail: null } });
  });
  await page.route("**/v1/workspaces/personal", (route) => {
    expect(route.request().method()).toBe("POST");
    sequence.push("create");
    workspace = true;
    return route.fulfill({ json: { id: "cached-space" } });
  });
  await page.route("**/v1/workspaces/cached-space/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/v1/workspaces/cached-space/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.goto("/");
  await expect(page.getByText("Your videos will appear here after you make clips.")).toBeVisible();
  expect(sequence).toEqual(["read", "create", "read"]);
  const document = await page.evaluate(() => performance.timeOrigin);
  await page.getByRole("link", { name: "View all videos" }).click();
  await expect(page.getByRole("heading", { name: "All videos", exact: true })).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(document);
  expect(sequence).toEqual(["read", "create", "read"]);
});
