import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const creators = [
  { id: "sample-one", name: "Sample creator", channel: "https://twitch.tv/one", captions: false, max_clips: 3, min_len: 10, max_len: 45, style: "clean", layout: "zoom" },
  { id: "sample-two", name: "Sample creator", channel: "https://twitch.tv/two", captions: true, live_job: "live-1" },
];

const jobs = [
  { id: "job-one", status: "done", creator: "sample-one", title: "First video", duration: 300, created: 1764547200, clips: [
    { id: "c1", status: "done", file: "clip01.mp4", cover: "clip01.jpg", version: 1, start: 1, end: 12, title: "Clip one" },
  ] },
  { id: "job-two", status: "queued", creator: "sample-one", title: "Second video", created: 1764633600, clips: [] },
  { id: "job-three", status: "done", creator: "sample-two", title: "Other creator video", duration: 120, created: 1764720000, clips: [] },
  { id: "job-none", status: "done", title: "Unassigned video", duration: 120, created: 1764806400, clips: [] },
];

const limits = {
  max_upload_mb: 4096, upload_part_mb: 40, max_batch: 5,
  styles: { bounce: "Bounce", clean: "Clean" }, layouts: { blur: "Blurred fill", zoom: "Zoomed in", gameplay: "Gameplay" },
};

async function stub(page: Page, posted: unknown[]) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: creators }));
  await page.route("**/api/jobs", (route) => {
    if (route.request().method() === "POST") {
      posted.push(route.request().postDataJSON());
      return route.fulfill({ status: 202, json: jobs[1] });
    }
    return route.fulfill({ json: jobs });
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: limits }));
}

test("creator Clips lists only that creator's videos and files new ones under them", async ({ page }) => {
  const posted: Record<string, unknown>[] = [];
  await stub(page, posted);
  await page.goto("/creators/?id=sample-one&tab=clips");

  await expect(page.getByRole("heading", { name: "Sample creator", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Clips \(2\)/ })).toHaveAttribute("aria-current", "page");

  // Only this creator's two videos, and the other creator's video is never shown.
  const cards = page.locator(".saved-videos-grid > li");
  await expect(cards).toHaveCount(2);
  await expect(page.getByText("Other creator video", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Unassigned video", { exact: true })).toHaveCount(0);

  // The picker is locked on this page: the batch always belongs to the creator whose page this is.
  const picker = page.getByRole("button", { name: "File under creator" });
  await expect(picker).toBeDisabled();
  await expect(picker).toContainText("Sample creator");

  // Options open on this creator's saved clip settings, not the built-in defaults.
  await page.getByRole("button", { name: "Options" }).click();
  await expect(page.getByRole("spinbutton", { name: "How many" })).toHaveValue("3");
  await expect(page.getByRole("spinbutton", { name: "Shortest" })).toHaveValue("10");
  await expect(page.getByRole("spinbutton", { name: "Longest" })).toHaveValue("45");
  await expect(page.getByRole("button", { name: "Zoomed in" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("checkbox", { name: "Generate captions" })).not.toBeChecked();

  await page.route("**/api/preview?*", (route) => route.fulfill({ json: { title: "Pasted video", duration: 60, uploader: "Someone" } }));
  await page.getByLabel("Video link").fill("https://youtube.com/watch?v=abcdefghijk");
  await expect(page.getByText("Pasted video", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Make clips/ }).click();

  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]).toMatchObject({ creator: "sample-one", url: "https://youtube.com/watch?v=abcdefghijk" });
  expect(posted[0].options).toMatchObject({ max_clips: 3, min_len: 10, max_len: 45, style: "clean", layout: "zoom", captions: false });

  // The finished video opens the Next.js results page, not the built-in one.
  await expect(page.locator('.saved-videos-grid a[href*="job-one"]')).toHaveAttribute("href", "/project/?localJob=job-one");
});

test("each creator keeps its own composer draft and filter state", async ({ page }) => {
  const posted: Record<string, unknown>[] = [];
  await stub(page, posted);
  // The preview route must answer before the link is typed: the composer looks a link up on its own
  // shortly after typing, and a failed lookup would stay attached to that draft.
  await page.route("**/api/preview?*", (route) => route.fulfill({ json: { title: "First draft", duration: 60 } }));
  await page.goto("/creators/?id=sample-one&tab=clips");
  await expect(page.getByRole("button", { name: /Make clips/ })).toBeVisible();

  await page.getByLabel("Video link").fill("https://twitch.tv/videos/1234567890");
  await expect(page.getByText("First draft", { exact: true })).toBeVisible();

  // A different creator must not inherit that attachment. Move between creators the way the app does,
  // with the sidebar links, so the tab keeps its drafts instead of reloading the whole page.
  const nav = page.getByRole("navigation", { name: "Creators", exact: true });
  await nav.locator('a[href*="sample-two"]').click();
  await expect(page).toHaveURL(/id=sample-two/);
  await expect(page.getByRole("button", { name: /Make clips/ })).toBeVisible();
  await expect(page.getByText("First draft", { exact: true })).toHaveCount(0);

  // Coming back finds the draft still there: drafts live in the tab, like the built-in composer.
  await nav.locator('a[href*="sample-one"]').click();
  await expect(page).toHaveURL(/id=sample-one/);
  await expect(page.getByText("First draft", { exact: true })).toBeVisible();

  // A saved filter choice survives a reload and is scoped to this creator.
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByLabel("Sort by").selectOption("old");
  await page.reload();
  await page.getByRole("button", { name: /^Sort/ }).click();
  await expect(page.getByLabel("Sort by")).toHaveValue("old");
  const stored = await page.evaluate(() => localStorage.getItem("xoclip.creatorClips.sample-one"));
  expect(stored).toContain('"old"');
});

test("Setup and Activity are Next.js pages, not handoffs", async ({ page }) => {
  const posted: Record<string, unknown>[] = [];
  await stub(page, posted);
  await page.goto("/creators/?id=sample-one&tab=setup");
  await expect(page.getByRole("heading", { name: "Their stream" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Open creator setup/ })).toHaveCount(0);
  await page.goto("/creators/?id=sample-one&tab=activity");
  await expect(page.getByRole("heading", { name: "Sample creator", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Open creator activity/ })).toHaveCount(0);
});

test("a missing or unknown creator id shows a usable state", async ({ page }) => {
  const posted: Record<string, unknown>[] = [];
  await stub(page, posted);
  await page.goto("/creators/?id=does-not-exist&tab=clips");
  await expect(page.getByRole("heading", { name: "Creator not found" })).toBeVisible();
});
