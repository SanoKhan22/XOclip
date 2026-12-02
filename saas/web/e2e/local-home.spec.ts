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
  await expect(page.getByRole("link", { name: "All videos" })).toHaveAttribute("href", /\/videos\/$/);
  await expect(page.getByRole("button", { name: "Make clips" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (await page.getByRole("button", { name: "Show the menu" }).isVisible()) {
    await page.getByRole("button", { name: "Show the menu" }).click();
  }
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/:8769\/settings\/$/);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
});

test("Home can retry a failed activity request", async ({ page }) => {
  await page.route("**/api/overview", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto("/");
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t load your activity" })).toHaveText("Couldn’t load your activity and AI usage.");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
});

test("Home previews and submits links before opening the real video library", async ({ page }) => {
  const job = { id: "home-composer-sample", title: "Queued from Home", status: "done", clips: [] };
  let queued = false;
  await page.route("**/api/preview?*", (route) => route.fulfill({ json: { title: "Home preview", duration: 90 } }));
  await page.route("**/api/jobs", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: queued ? [job] : [] });
    expect(route.request().postDataJSON()).toEqual({ url: "https://youtu.be/abcdefghijk", creator: "" });
    queued = true;
    return route.fulfill({ json: job });
  });
  await page.goto("/");
  await page.getByRole("textbox", { name: "Video link" }).fill("https://youtu.be/abcdefghijk");
  await expect(page.getByText("Home preview", { exact: true })).toBeVisible();
  expect(queued).toBe(false);
  await page.getByRole("button", { name: "Make clips" }).click();
  await expect(page).toHaveURL(/\/videos\/$/);
  await expect(page.getByRole("link", { name: /Queued from Home/ })).toBeVisible();
});

test("Home and All videos keep separate link and file drafts across navigation", async ({ page }) => {
  await page.route("**/api/preview?*", (route) => {
    const url = new URL(route.request().url()).searchParams.get("url") || "";
    return route.fulfill({ json: { title: url.includes("abcdefghijk") ? "Home draft link" : "Library draft link" } });
  });
  await page.goto("/");
  const link = page.getByRole("textbox", { name: "Video link" });
  await link.fill("https://youtu.be/abcdefghijk");
  await expect(page.getByText("Home draft link", { exact: true })).toBeVisible();
  await page.locator('input[aria-label="Video files"]').setInputFiles({
    name: "home-draft.mp4", mimeType: "video/mp4", buffer: Buffer.from([1, 2, 3]),
  });
  if (await page.getByRole("button", { name: "Show the menu" }).isVisible()) {
    await page.getByRole("button", { name: "Show the menu" }).click();
  }
  await page.getByRole("link", { name: "All videos", exact: true }).click();
  await expect(link).toBeVisible();
  await expect(page.getByText("home-draft.mp4", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Home draft link", { exact: true })).toHaveCount(0);
  await link.fill("https://youtu.be/lmnopqrstuv");
  await expect(page.getByText("Library draft link", { exact: true })).toBeVisible();
  if (await page.getByRole("button", { name: "Show the menu" }).isVisible()) {
    await page.getByRole("button", { name: "Show the menu" }).click();
  }
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByText("Home draft link", { exact: true })).toBeVisible();
  await expect(page.getByText("home-draft.mp4", { exact: true })).toBeVisible();
  await expect(page.getByText("Library draft link", { exact: true })).toHaveCount(0);
  if (await page.getByRole("button", { name: "Show the menu" }).isVisible()) {
    await page.getByRole("button", { name: "Show the menu" }).click();
  }
  await page.getByRole("link", { name: "All videos", exact: true }).click();
  await expect(page.getByText("Library draft link", { exact: true })).toBeVisible();
});
