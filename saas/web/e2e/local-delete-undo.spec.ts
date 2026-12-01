import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const jobs = [
  { id: "job-a", status: "done", creator: "", title: "Video A", created: 1764700000, duration: 300, clips: [
    { id: "a1", status: "done", file: "a1.mp4", cover: "a1.jpg", version: 1, start: 0, end: 10, title: "A one" },
  ] },
  { id: "job-b", status: "done", creator: "", title: "Video B", created: 1764700100, duration: 200, clips: [] },
];

// The library lists newest first, so a test names the video it wants instead of taking the first card.
async function pickVideo(page: Page, title: string) {
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(".saved-videos-grid > li", { hasText: title }).getByRole("checkbox", { name: "Select this video" }).check();
}

async function stub(page: Page, posts: Record<string, unknown>[]) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: jobs }));
  await page.route("**/api/bulk/delete", (route) => {
    posts.push(route.request().postDataJSON());
    return route.fulfill({ json: { videos: 1, clips: 0 } });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 100, upload_part_mb: 40, max_batch: 5, styles: { bounce: "Bounce" }, layouts: { blur: "Blurred fill" },
  } }));
}

test("a deleted video disappears at once and comes back on Undo", async ({ page }) => {
  const posts: Record<string, unknown>[] = [];
  await stub(page, posts);
  await page.goto("/videos/");
  await pickVideo(page, "Video A");
  await page.locator(".selection-bar").getByRole("button", { name: "Delete", exact: true }).click();

  // Gone from the list immediately, and nothing has been sent yet.
  await expect(page.getByText("Video A")).toHaveCount(0);
  expect(posts).toHaveLength(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Video A")).toBeVisible();
  expect(posts).toHaveLength(0);
});

test("the delete commits after eight seconds", async ({ page }) => {
  const posts: Record<string, unknown>[] = [];
  await stub(page, posts);
  await page.goto("/videos/");
  await pickVideo(page, "Video A");
  await page.locator(".selection-bar").getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(() => posts.length, { timeout: 12000 }).toBe(1);
  expect(posts[0]).toEqual({ videos: ["job-a"], clips: [] });
});

test("a second delete commits the first", async ({ page }) => {
  const posts: Record<string, unknown>[] = [];
  await stub(page, posts);
  await page.goto("/videos/");
  await pickVideo(page, "Video A");
  await page.locator(".selection-bar").getByRole("button", { name: "Delete", exact: true }).click();

  await pickVideo(page, "Video B");
  await page.locator(".selection-bar").getByRole("button", { name: "Delete", exact: true }).click();

  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toEqual({ videos: ["job-a"], clips: [] });
});

test("a video the server left alone is reported, not silently kept", async ({ page }) => {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: jobs }));
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: { max_upload_mb: 1, upload_part_mb: 1, max_batch: 1, styles: {}, layouts: {} } }));
  // The backend refuses to delete a video that is still being made and counts it instead.
  await page.route("**/api/bulk/delete", (route) => route.fulfill({ json: { videos: 0, clips: 0, skipped: 1 } }));
  await page.goto("/videos/");
  await pickVideo(page, "Video A");
  await page.locator(".selection-bar").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("1 still being made was left alone.")).toBeVisible({ timeout: 12000 });
});

test("removing the last video shows the empty state", async ({ page }) => {
  const posts: Record<string, unknown>[] = [];
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: [jobs[1]] }));
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: { max_upload_mb: 1, upload_part_mb: 1, max_batch: 1, styles: {}, layouts: {} } }));
  await page.goto("/videos/");
  await pickVideo(page, "Video B");
  await page.locator(".selection-bar").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No videos yet")).toBeVisible();
});
