import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

test("Home shows saved activity and opens the working dashboard links", async ({ page }) => {
  const overview = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/overview" && response.ok(),
  );
  await page.goto("/");
  const activity: { daily: { clips: number }[] } = await (await overview).json();
  const totalClips = activity.daily.reduce((total, day) => total + day.clips, 0);
  await expect(page.getByRole("heading", { name: "What do you want to clip today?" })).toBeVisible();
  await expect(page.getByRole("term").filter({ hasText: /^Clips made$/ }).locator("+ dd")).toHaveText(String(totalClips));
  await expect(page.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "All videos" })).toHaveAttribute("href", /\/app\/videos$/);
  await expect(page.getByRole("link", { name: "Make clips" })).toHaveAttribute("href", /\/app$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/settings(?:\/.*)?$/);
  await expect(page.getByText("Connected apps", { exact: true }).first()).toBeVisible();
});

test("Home can retry a failed activity request", async ({ page }) => {
  await page.route("**/api/overview", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto("/");
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t load your activity" })).toHaveText("Couldn’t load your activity and AI usage.");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
});
