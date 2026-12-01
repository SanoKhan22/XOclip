import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const jobs = [
  { id: "job-a", status: "done", creator: "sample-one", title: "Video A", created: 1764700000, duration: 300, clips: [
    { id: "a1", status: "done", file: "a1.mp4", cover: "a1.jpg", version: 1, start: 0, end: 10, title: "A one" },
    { id: "a2", status: "done", file: "a2.mp4", cover: "a2.jpg", version: 1, start: 10, end: 20, title: "A two" },
  ] },
  { id: "job-b", status: "done", creator: "sample-two", title: "Video B", created: 1764700100, duration: 200, clips: [] },
  { id: "job-c", status: "done", creator: "sample-one", title: "Video C", created: 1764700200, duration: 100, clips: [] },
  { id: "job-q", status: "queued", creator: "sample-one", title: "Video queued", created: 1764700300, clips: [] },
  { id: "job-r", status: "running", creator: "sample-one", title: "Video running", created: 1764700400, clips: [] },
];

async function stub(page: Page) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [
    { id: "sample-one", name: "Sample one" }, { id: "sample-two", name: "Sample two" },
  ] }));
  await page.route("**/api/jobs**", (route) => {
    const single = new URL(route.request().url()).pathname.match(/\/api\/jobs\/([^/]+)$/);
    if (single) {
      const found = jobs.find((job) => job.id === decodeURIComponent(single[1]));
      return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: { detail: "No such video" } });
    }
    return route.fulfill({ json: jobs });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 100, upload_part_mb: 40, max_batch: 5, styles: { bounce: "Bounce" }, layouts: { blur: "Blurred fill" },
  } }));
}

test("Select all applies to the filtered list only", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Filter" }).click();
  await page.locator("#video-filters").getByLabel("Creator").selectOption("sample-one");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  // Two finished videos belong to sample-one; the queued and running ones can never be picked.
  await expect(page.getByText("2 selected")).toBeVisible();
});

test("a job still being made can never be selected", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  // Three finished videos out of five; the queued and running ones stay out.
  await expect(page.getByText("3 selected")).toBeVisible();
});

test("selecting a video covers its clips", async ({ page }) => {
  await stub(page);
  await page.goto("/project/?localJob=job-a");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  await expect(page.getByText("2 selected")).toBeVisible();
});

test("Cancel and Escape leave selection mode and clear the count", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("checkbox", { name: "Select this video" }).first().check();
  await expect(page.getByText("1 selected")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Select", exact: true })).toBeVisible();
  await expect(page.getByText(/selected/)).toHaveCount(0);
});

test("Unselect all appears once everything eligible is picked", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  const unselect = page.getByRole("button", { name: "Unselect all" });
  await expect(unselect).toBeVisible();
  await unselect.click();
  await expect(page.getByRole("button", { name: "Select all" })).toBeVisible();
});
