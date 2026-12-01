import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const jobs = [
  { id: "job-a", status: "done", creator: "c1", title: "Alpha video", created: 1764700000, duration: 300, clips: [] },
  { id: "job-b", status: "done", creator: "c2", title: "Beta video", created: 1764700100, duration: 100, clips: [] },
];

async function stub(page: Page) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [{ id: "c1", name: "Creator one" }, { id: "c2", name: "Creator two" }] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: jobs }));
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [{ id: "col_1", name: "Highlights", clips: ["j:job-a"] }] } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 100, upload_part_mb: 40, max_batch: 5, styles: { bounce: "Bounce" }, layouts: { blur: "Blurred fill" },
  } }));
}

test("Select, Filter and Sort sit on the left of the toolbar, after the layout switch and the count", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  const groups = await page.locator(".video-library-tools > *").evaluateAll((els) =>
    els.map((el) => el.className.toString().split(" ")[0]));
  expect(groups[0]).toBe("clip-switch");
  expect(groups[1]).toBe("text-sm");
  expect(groups[2]).toBe("selection-tools");

  // The actions are left-aligned rather than pushed to the right edge.
  const tools = (await page.locator(".video-library-tools").boundingBox())!;
  const first = (await page.getByRole("button", { name: "Select", exact: true }).boundingBox())!;
  expect(first.x - tools.x).toBeLessThan(tools.width / 2);
});

test("the filter panel offers every built-in option and narrows the list", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.getByRole("button", { name: /^Filter/ }).click();
  const groups = await page.locator(".vgroup > span").allInnerTexts();
  expect(groups).toEqual(["Creator", "Added", "Clips", "State"]);
  for (const option of ["Anyone", "Any time", "Last 7 days", "Last 30 days", "Has clips", "No clips yet", "Made", "Being made", "Stopped"]) {
    await expect(page.locator(".vopt", { hasText: new RegExp(`^${option}$`) })).toBeVisible();
  }

  await page.locator(".vopt", { hasText: "Creator one" }).click();
  await expect(page.locator(".saved-video-text strong")).toHaveText(["Alpha video"]);
  // An active filter shows as a removable chip, as in the built-in page.
  await expect(page.locator(".vchip").first()).toContainText("Creator one");
  await page.locator(".vchip").first().click();
  await expect(page.locator(".saved-video-text strong")).toHaveCount(2);
});

test("the sort panel offers every built-in order and reorders the list", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.getByRole("button", { name: /^Sort/ }).click();
  for (const label of ["Newest first", "Oldest first", "Most clips", "Longest", "Title A–Z"]) {
    await expect(page.getByRole("menuitem", { name: label })).toBeVisible();
  }
  await page.getByRole("menuitem", { name: "Oldest first" }).click();
  await expect(page.locator(".saved-video-text strong").first()).toHaveText("Alpha video");
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitem", { name: "Title A–Z" }).click();
  await expect(page.locator(".saved-video-text strong").first()).toHaveText("Alpha video");
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitem", { name: "Longest" }).click();
  await expect(page.locator(".saved-video-text strong").first()).toHaveText("Alpha video");  // 300s beats 100s
});

test("a collection card's controls are compact, not full-width pills", async ({ page }) => {
  await stub(page);
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Collections", exact: true }).click();
  const more = page.locator(".colcard .vmore").first();
  await expect(more).toHaveAttribute("aria-haspopup", "menu");
  const box = await more.boundingBox();
  // A bare icon, not a 44px tall padded button.
  expect(box!.width).toBeLessThanOrEqual(36);
  expect(box!.height).toBeLessThanOrEqual(36);
});
