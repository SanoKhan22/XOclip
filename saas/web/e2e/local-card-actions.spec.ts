import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const job = {
  id: "job-a", status: "done", creator: "", title: "Video A", created: 1764700000, duration: 300,
  clips: [
    { id: "a1", status: "done", file: "a1.mp4", cover: "a1.jpg", version: 1, start: 0, end: 10, title: "A one", hook: "Hook one", description: "Desc", hashtags: ["one"] },
    { id: "a2", status: "done", file: "a2.mp4", cover: "a2.jpg", version: 1, start: 10, end: 20, title: "A two", hook: "Hook two" },
  ],
};

type Calls = { path: string; method: string; body: unknown }[];

async function stub(page: Page, calls: Calls, favourites: string[] = []) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => {
    const single = new URL(route.request().url()).pathname.match(/\/api\/jobs\/([^/]+)$/);
    return route.fulfill({ json: single ? job : [job] });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites, collections: [] } }));
  await page.route("**/api/library/favourite", (route) => {
    calls.push({ path: "favourite", method: route.request().method(), body: route.request().postDataJSON() });
    return route.fulfill({ json: { favourites: ["c:job-a.a1"], collections: [] } });
  });
  await page.route("**/api/bulk/delete", (route) => {
    calls.push({ path: "delete", method: route.request().method(), body: route.request().postDataJSON() });
    return route.fulfill({ json: { videos: 0, clips: 1, skipped: 0 } });
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 100, upload_part_mb: 40, max_batch: 5, styles: { bounce: "Bounce" }, layouts: { blur: "Blurred fill" },
  } }));
  await page.route("**/api/accounts", (route) => route.fulfill({ json: [] }));
}

test("every clip card carries the built-in controls", async ({ page }) => {
  await stub(page, []);
  await page.goto("/project/?localJob=job-a");
  const card = page.locator(".clip-card").first();
  await expect(card.getByRole("link", { name: "Download" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Copy post text" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Delete this clip" })).toBeVisible();
  // "Post" is also the word in the card's dialog, so the check looks at the card's own action row.
  await expect(card.locator(".clip-actions").getByRole("button", { name: "Post", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Add to favourites" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Add to a collection" })).toBeVisible();
});

test("deleting one clip from its card removes only that clip, and Undo brings it back", async ({ page }) => {
  const calls: Calls = [];
  await stub(page, calls);
  await page.goto("/project/?localJob=job-a");
  const card = page.locator(".clip-card").first();
  await card.getByRole("button", { name: "Delete this clip" }).click();

  // Only this clip leaves the list.
  await expect(page.getByText("Hook one")).toHaveCount(0);
  await expect(page.getByText("Hook two")).toBeVisible();
  expect(calls.filter((c) => c.path === "delete")).toHaveLength(0);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Hook one")).toBeVisible();
});

test("the clip delete commits the exact pair the endpoint expects", async ({ page }) => {
  const calls: Calls = [];
  await stub(page, calls);
  await page.goto("/project/?localJob=job-a");
  await page.locator(".clip-card").first().getByRole("button", { name: "Delete this clip" }).click();
  await expect.poll(() => calls.filter((c) => c.path === "delete").length, { timeout: 12000 }).toBe(1);
  expect(calls.find((c) => c.path === "delete")?.body).toEqual({ videos: [], clips: [["job-a", "a1"]] });
});

test("the heart files a clip without leaving the page", async ({ page }) => {
  const calls: Calls = [];
  await stub(page, calls);
  await page.goto("/project/?localJob=job-a");
  await page.locator(".clip-card").first().getByRole("button", { name: "Add to favourites" }).click();
  await expect.poll(() => calls.filter((c) => c.path === "favourite").length).toBe(1);
  expect(calls.find((c) => c.path === "favourite")?.body).toEqual({ add: ["c:job-a.a1"] });
  // The button turns into its saved state rather than staying "Add".
  await expect(page.locator(".clip-card").first().getByRole("button", { name: "Remove from favourites" })).toBeVisible();
});

test("Post on a card opens the same dialog as clicking the clip", async ({ page }) => {
  await stub(page, []);
  await page.goto("/project/?localJob=job-a");
  await page.locator(".clip-card").first().locator(".clip-actions").getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "A one" })).toBeVisible();
});

test("a video card carries the same marks", async ({ page }) => {
  await stub(page, []);
  await page.goto("/videos/");
  const card = page.locator(".saved-videos-grid > li").first();
  await expect(card.getByRole("button", { name: "Add to favourites" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Add to a collection" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Delete this video" })).toBeVisible();
});
