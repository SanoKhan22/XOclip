import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

test("All videos opens saved results and keeps the selected layout", async ({ page }) => {
  const jobs = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/jobs" && response.ok(),
  );
  await page.goto("/");
  await page.getByRole("link", { name: "All videos", exact: true }).click();
  await expect(page).toHaveURL(/\/videos\/$/);
  const items: { id: string; status: string; clips: { status: string; file: string; cover: string }[] }[] = await (await jobs).json();
  const finished = items.find((item) => item.status === "done");
  expect(finished, "The local test requires a completed video").toBeDefined();
  const link = page.locator(`a[href="/project/?localJob=${encodeURIComponent(finished!.id)}"]`);
  await expect(link).toBeVisible();
  await page.getByRole("button", { name: "List view" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "List view" })).toHaveAttribute("aria-pressed", "true");
  await link.click();
  const clips = finished!.clips.filter((clip) => clip.status === "done" && clip.file && clip.cover);
  await expect(page.getByRole("region", { name: "Project clips" }).getByRole("listitem")).toHaveCount(clips.length);
  await page.getByRole("link", { name: "Back to All videos" }).click();
  await expect(link).toBeVisible();
});

test("All videos can filter, sort, and reset a no-match view", async ({ page }) => {
  await page.route("**/api/jobs", (route) => route.fulfill({ json: [
    { id: "sample-one", title: "Short recording", status: "done", duration: 30, created: 2, clips: [{ status: "queued" }] },
    { id: "sample-two", title: "Long recording", status: "done", duration: 60, created: 1, clips: [{ status: "queued" }] },
  ] }));
  await page.goto("/videos/");
  const cards = page.locator(".saved-video-card");
  await expect(cards.first()).toContainText("Short recording");
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page.getByLabel("Sort by").selectOption("longest");
  await expect(cards.first()).toContainText("Long recording");
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("combobox", { name: "Clips", exact: true }).selectOption("none");
  await expect(page.getByText("Nothing matches those filters")).toBeVisible();
  await page.getByRole("button", { name: "Show everything" }).click();
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Long recording");
});
