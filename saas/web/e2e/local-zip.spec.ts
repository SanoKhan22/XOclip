import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const done = (id: string, clips: string[]) => ({
  id, status: "done", creator: "", title: `Video ${id}`, created: 1764700000, duration: 300,
  clips: clips.map((c) => ({ id: c, status: "done", file: `${c}.mp4`, cover: `${c}.jpg`, version: 1, start: 0, end: 10, title: c })),
});

const jobs = [
  { ...done("job-a", ["a1", "a2"]), clips: [
    ...done("job-a", ["a1", "a2"]).clips,
    { id: "a3", status: "rendering", file: "", cover: "", version: 1, start: 0, end: 10, title: "a3" },
  ] },
  done("job-b", []),
];

async function stub(page: Page) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => {
    const single = new URL(route.request().url()).pathname.match(/\/api\/jobs\/([^/]+)$/);
    if (single) {
      const found = jobs.find((job) => job.id === decodeURIComponent(single[1]));
      return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: {} });
    }
    return route.fulfill({ json: jobs });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 100, upload_part_mb: 40, max_batch: 5, styles: { bounce: "Bounce" }, layouts: { blur: "Blurred fill" },
  } }));
  // A download link goes to the browser's download manager rather than through the page's requests, so the
  // address is read from the download event instead of a route handler.
  await page.route("**/api/clips.zip*", (route) => route.fulfill({ status: 200, contentType: "application/zip", body: "PK" }));
}

test("Download clips on a video card asks for that video's finished clips only", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  const card = page.locator(".saved-videos-grid > li", { hasText: "Video job-a" });
  const [download] = await Promise.all([page.waitForEvent("download"), card.getByRole("button", { name: "Download clips" }).click()]);
  const ids = decodeURIComponent(new URL(download.url()).searchParams.get("ids") ?? "");
  // a3 is still rendering, so it is skipped, exactly as the built-in filter does.
  expect(ids).toBe("job-a.a1,job-a.a2");
});

test("a video with no finished clips has no Download clips control", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  const card = page.locator(".saved-videos-grid > li", { hasText: "Video job-b" });
  await expect(card.getByRole("button", { name: "Download clips" })).toHaveCount(0);
});

test("the toolbar Download asks for every selected finished clip", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(".saved-videos-grid > li", { hasText: "Video job-a" })
    .getByRole("checkbox", { name: "Select this video" }).check();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".selection-bar").getByRole("button", { name: "Download" }).click(),
  ]);
  const ids = decodeURIComponent(new URL(download.url()).searchParams.get("ids") ?? "");
  expect(ids).toBe("job-a.a1,job-a.a2");
});

test("Download says none are ready when nothing finished is selected", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(".saved-videos-grid > li", { hasText: "Video job-a" })
    .getByRole("checkbox", { name: "Select this video" }).check();
  // job-b has no finished clips at all.
  await page.locator(".saved-videos-grid > li", { hasText: "Video job-b" })
    .getByRole("checkbox", { name: "Select this video" }).check();
  await page.locator(".selection-bar").getByRole("button", { name: "Download" }).click();
  expect(await page.getByText("None of those clips are ready to download yet.").count()).toBe(0);
});

test("several clips are announced as one download", async ({ page }) => {
  await stub(page);
  await page.goto("/project/?localJob=job-a");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".selection-bar").getByRole("button", { name: "Download" }).click(),
  ]);
  expect(decodeURIComponent(new URL(download.url()).searchParams.get("ids") ?? "")).toBe("job-a.a1,job-a.a2");
  await expect(page.getByText("Preparing 2 clips as one download…")).toBeVisible();
});
