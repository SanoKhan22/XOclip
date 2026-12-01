import { expect, test } from "@playwright/test";

test("the project list links to processing, failed, and ready views", async ({ page }) => {
  await page.goto("/projects/");
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();

  await page.getByRole("link", { name: /Editing room session/ }).click();
  await expect(page.getByText("Writing the transcript", { exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
  await page.reload();
  await expect(page.getByText("Writing the transcript", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Back to Projects" }).click();
  await page.getByRole("link", { name: /Sunday stream/ }).click();
  await expect(page.getByText("This video needs an audio track.", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Choose another video" }).click();
  await expect(page.getByRole("heading", { name: "Upload video" })).toBeVisible();
});

test("clip selection controls the playable preview and download", async ({ page }) => {
  await page.goto("/projects/");
  await page.getByRole("link", { name: /Creator interview/ }).click();
  await expect(page.getByRole("heading", { name: "Creator interview" })).toBeVisible();
  const player = page.locator("video");
  await expect(player).toHaveCount(0);
  const firstClip = page.getByRole("button", { name: "Open clip: The turning point" });
  await firstClip.click();
  const dialog = page.getByRole("dialog", { name: "The turning point" });
  await expect(dialog).toBeVisible();
  await expect(player).toHaveAttribute("src", /demo-clean\.mp4$/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(firstClip).toBeFocused();
  await expect(player).toHaveCount(0);

  const secondCard = page.getByRole("listitem").filter({ hasText: "The mistake I kept making" });
  await secondCard.getByRole("button", { name: /Open clip/ }).click();
  await expect(player).toHaveAttribute("src", /demo-bounce\.mp4$/);
  await player.evaluate((video: HTMLVideoElement) => video.play());
  await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  for (const layout of ["Grid view", "List view"]) {
    await page.getByRole("button", { name: layout }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      secondCard.getByRole("link", { name: "Download", exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("xoclip-the-mistake-i-kept-making.mp4");
    await secondCard.getByRole("button", { name: "Copy post text" }).click();
    await expect(page.getByRole("status")).toHaveText("Post text copied");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(
      "The mistake I kept making\n\nWhat finally broke the pattern.\n\n#creator #editing",
    );
  }
});

test("empty account leads to the file picker without horizontal overflow", async ({ page }) => {
  await page.goto("/projects/?view=empty");
  await expect(page.getByRole("heading", { name: "Make your first clips" })).toBeVisible();
  await page.getByRole("link", { name: "Upload video" }).last().click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "example.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from([0, 0, 0, 0]),
  });
  await expect(page.getByText("example.mp4", { exact: true })).toBeVisible();
  await expect(page.getByText("File selected for this preview.", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test("creators can change clip layout and return to it after previewing", async ({ page }) => {
  await page.goto("/projects/");
  await page.getByRole("link", { name: /Creator interview/ }).click();
  const grid = page.getByRole("button", { name: "Grid view" });
  const list = page.getByRole("button", { name: "List view" });
  const cards = page.getByRole("region", { name: "Project clips" }).getByRole("listitem");
  await expect(cards).toHaveCount(3);
  const titles = await cards.allTextContents();
  await expect(grid).toHaveAttribute("aria-pressed", "true");
  await list.click();
  await page.reload();
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveText(titles);
  const first = await cards.nth(0).boundingBox();
  const second = await cards.nth(1).boundingBox();
  expect(second!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
  await cards.first().getByRole("button", { name: /Open clip/ }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await grid.click();
  await expect(grid).toHaveAttribute("aria-pressed", "true");
  expect((await cards.nth(1).boundingBox())!.y).toBe((await cards.first().boundingBox())!.y);
});
