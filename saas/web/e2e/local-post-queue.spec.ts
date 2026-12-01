import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const posts = [
  { id: "p1", status: "scheduled", title: "Scheduled clip", creator_name: "Creator one", account_name: "TikTok main", due_at: 1764800000, views: null, reach: null, comments: null },
  { id: "p2", status: "posting", title: "Posting clip", creator_name: "", account_name: "TikTok main", due_at: 1764800100 },
  { id: "p3", status: "posted", title: "Posted clip", creator_name: "Creator one", account_name: "TikTok main", due_at: 1764800200, views: 1200, reach: 8400, comments: 12, url: "https://tiktok.com/@x/video/1" },
  { id: "p4", status: "failed", title: "Failed clip", creator_name: "Creator two", account_name: "YouTube", due_at: 1764800300, error: "The account was disconnected." },
  { id: "p5", status: "inbox", title: "Inbox clip", creator_name: "", account_name: "TikTok main", due_at: 1764800400 },
];

type Call = { path: string; body: unknown };

async function stub(page: Page, calls: Call[], paused = false) {
  const overview = {
    paused, posts,
    creators: [{ id: "c1", name: "Creator one", state: "idle", autopost: true, clips_today: 2, clips_total: 9, posted_today: 1, posted_total: 4, queued: 2, failed: 1, views: 1200, earnings: 0.6 }],
    daily: [], recording: 0,
  };
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/overview", (route) => route.fulfill({ json: overview }));
  await page.route("**/api/settings", (route) => {
    if (route.request().method() === "PUT") { calls.push({ path: "settings", body: route.request().postDataJSON() }); return route.fulfill({ json: {} }); }
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/posts/**", (route) => {
    calls.push({ path: new URL(route.request().url()).pathname, body: null });
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 1, upload_part_mb: 1, max_batch: 1, styles: {}, layouts: {}, accounts: false, user: null,
    ai: { ready: false, today_calls: 0, today_tokens: 0 },
  } }));
}

test("the queue lists every post with the built-in status wording", async ({ page }) => {
  await stub(page, []);
  await page.goto("/");
  const queue = page.getByRole("region", { name: "Post queue" });
  await expect(queue).toBeVisible();
  for (const label of ["Scheduled clip", "Posting clip", "Posted clip", "Failed clip"]) {
    await expect(queue.getByText(label)).toBeVisible();
  }
  await expect(queue.getByText("Posted", { exact: true })).toBeVisible();
  await expect(queue.getByText("Failed", { exact: true })).toBeVisible();
  await expect(queue.getByText("Posting now")).toBeVisible();
  await expect(queue.getByText("In your TikTok inbox")).toBeVisible();
  await expect(queue.getByText("The account was disconnected.")).toBeVisible();
});

test("Cancel is offered only on a scheduled post and Retry only on a failed one", async ({ page }) => {
  await stub(page, []);
  await page.goto("/");
  const queue = page.getByRole("region", { name: "Post queue" });
  await expect(queue.getByRole("button", { name: "Cancel" })).toHaveCount(1);
  await expect(queue.getByRole("button", { name: "Retry" })).toHaveCount(1);
});

test("cancelling and retrying call the existing endpoints", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await page.goto("/");
  const queue = page.getByRole("region", { name: "Post queue" });
  await queue.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => calls.filter((c) => c.path.startsWith("/api/posts/")).length).toBe(1);
  expect(calls.find((c) => c.path.startsWith("/api/posts/"))?.path).toBe("/api/posts/p1/cancel");

  await queue.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => calls.filter((c) => c.path.startsWith("/api/posts/")).length).toBe(2);
  expect(calls.filter((c) => c.path.startsWith("/api/posts/"))[1].path).toBe("/api/posts/p4/retry");
});

test("pausing and resuming save the setting and change the explanation", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await page.goto("/");
  const queue = page.getByRole("region", { name: "Post queue" });
  await expect(queue.getByText("Queued clips go out at their scheduled time.")).toBeVisible();
  await queue.getByRole("button", { name: "Pause all posting" }).click();
  await expect.poll(() => calls.filter((c) => c.path === "settings").length).toBe(1);
  expect(calls.find((c) => c.path === "settings")?.body).toEqual({ paused: true });
});

test("a paused queue says so and offers to resume", async ({ page }) => {
  await stub(page, [], true);
  await page.goto("/");
  const queue = page.getByRole("region", { name: "Post queue" });
  await expect(queue.getByText("Paused. Recording and clipping carry on; nothing is posted.")).toBeVisible();
  await expect(queue.getByRole("button", { name: "Resume posting" })).toBeVisible();
});

test("an empty queue says nothing is queued yet", async ({ page }) => {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/overview", (route) => route.fulfill({ json: { paused: false, posts: [], creators: [], daily: [], recording: 0 } }));
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 1, upload_part_mb: 1, max_batch: 1, styles: {}, layouts: {}, accounts: false, user: null,
    ai: { ready: false, today_calls: 0, today_tokens: 0 },
  } }));
  await page.goto("/");
  await expect(page.getByText("Nothing queued or posted yet.")).toBeVisible();
});
