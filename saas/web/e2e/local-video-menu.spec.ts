import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const jobs = [
  { id: "job-a", status: "done", creator: "", title: "Video A", created: 1764700000, duration: 300, clips: [
    { id: "a1", status: "done", file: "a1.mp4", cover: "a1.jpg", version: 1, start: 0, end: 10, title: "Clip one" },
  ] },
  { id: "job-b", status: "done", creator: "", title: "Video B", created: 1764700100, duration: 200, clips: [] },
];

async function stub(page: Page, collections = [{ id: "col_1", name: "Highlights", clips: ["j:job-a"] }]) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => {
    const single = new URL(route.request().url()).pathname.match(/\/api\/jobs\/([^/]+)$/);
    if (single) {
      const found = jobs.find((job) => job.id === decodeURIComponent(single[1]));
      return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: {} });
    }
    return route.fulfill({ json: jobs });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections } }));
  await page.route("**/api/collections/col_1/clips", (route) => route.fulfill({ json: { favourites: [], collections } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 100, upload_part_mb: 40, max_batch: 5, styles: { bounce: "Bounce" }, layouts: { blur: "Blurred fill" },
  } }));
}

test("a video card carries a More menu with the built-in items", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  const card = page.locator(".saved-videos-grid > li", { hasText: "Video A" });
  await card.getByRole("button", { name: "More for this video" }).click();
  await expect(page.getByRole("menuitem", { name: "Open" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Download clips" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
});

test("a video with no finished clips has no Download clips item", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.locator(".saved-videos-grid > li", { hasText: "Video B" })
    .getByRole("button", { name: "More for this video" }).click();
  await expect(page.getByRole("menuitem", { name: "Download clips" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Open" })).toBeVisible();
});

test("Open goes to the video's own page", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.locator(".saved-videos-grid > li", { hasText: "Video A" })
    .getByRole("button", { name: "More for this video" }).click();
  await page.getByRole("menuitem", { name: "Open" }).click();
  await expect(page).toHaveURL(/\/project\/\?localJob=job-a$/);
});

test("the menu closes on an outside click and on Escape", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  const more = page.locator(".saved-videos-grid > li", { hasText: "Video A" })
    .getByRole("button", { name: "More for this video" });
  await more.click();
  await expect(page.getByRole("menuitem", { name: "Open" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Open" })).toHaveCount(0);

  await more.click();
  await expect(page.getByRole("menuitem", { name: "Open" })).toBeVisible();
  await page.locator("h1").click();
  await expect(page.getByRole("menuitem", { name: "Open" })).toHaveCount(0);
});

test("inside a collection the menu can take the video out of it", async ({ page }) => {
  const calls: unknown[] = [];
  await stub(page);
  await page.route("**/api/collections/col_1/clips", (route) => {
    if (route.request().method() === "POST") calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { favourites: [], collections: [] } });
  });
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Collections", exact: true }).click();
  await page.getByRole("button", { name: /Highlights/ }).click();

  await page.locator(".saved-videos-grid > li", { hasText: "Video A" })
    .getByRole("button", { name: "More for this video" }).click();
  await page.getByRole("menuitem", { name: "Take out of this collection" }).click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toEqual({ remove: ["j:job-a"] });
});
