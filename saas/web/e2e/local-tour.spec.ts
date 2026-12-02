import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

type Call = { path: string; method: string; body: unknown };

async function stub(page: Page, calls: Call[], tour = true) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/overview", (route) => route.fulfill({ json: { paused: false, posts: [], creators: [], daily: [], recording: 0 } }));
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/notifications", (route) => route.fulfill({ json: { unread: 0, items: [] } }));
  await page.route("**/api/settings", (route) => {
    if (route.request().method() === "PUT") {
      calls.push({ path: "/api/settings", method: "PUT", body: route.request().postDataJSON() });
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 1, upload_part_mb: 1, max_batch: 1, styles: {}, layouts: {}, accounts: true,
    user: { name: "Sam", email: "sam@example.com", is_admin: false }, unread: 0, tour,
    links: {}, ai: { ready: true, today_calls: 0, today_tokens: 0 },
  } }));
}

async function startTour(page: Page) {
  await page.getByRole("button", { name: /Account/ }).click();
  await page.getByRole("menuitem", { name: /Take the tour/ }).click();
}

test("the tour opens from the account menu and shows the welcome step", async ({ page }) => {
  await stub(page, []);
  await page.goto("/");
  await startTour(page);
  const tour = page.getByRole("dialog", { name: /Welcome to XOclip/ });
  await expect(tour).toBeVisible();
  await expect(tour).toContainText("Long videos and live streams go in, captioned vertical clips come out.");
});

test("Next walks the eight steps and then finishes", async ({ page }) => {
  await stub(page, []);
  await page.goto("/");
  await startTour(page);
  const titles = [
    "Welcome to XOclip", "Start with any video", "Your day at a glance", "Every video in one place",
    "Add the creators you clip", "The AI picks the moments", "Your account and alerts", "You're ready to clip",
  ];
  // The built-in numbers the steps "n of 8".
  for (const [index, title] of titles.entries()) {
    await expect(page.getByRole("dialog", { name: new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })).toBeVisible();
    await expect(page.getByText(`${index + 1} of ${titles.length}`)).toBeVisible();
    if (index < titles.length - 1) await page.getByRole("button", { name: "Next" }).click();
  }
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Back returns to the previous step and is disabled on the first", async ({ page }) => {
  await stub(page, []);
  await page.goto("/");
  await startTour(page);
  await expect(page.getByRole("button", { name: "Back" })).toBeDisabled();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("button", { name: "Back" })).toBeEnabled();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("dialog", { name: /Welcome to XOclip/ })).toBeVisible();
});

test("arrow keys move between steps and Escape closes", async ({ page }) => {
  await stub(page, []);
  await page.goto("/");
  await startTour(page);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog", { name: /Start with any video/ })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("dialog", { name: /Welcome to XOclip/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("closing the tour records that it is done", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await page.goto("/");
  await startTour(page);
  await page.getByRole("button", { name: "Close the tour" }).click();
  await expect.poll(() => calls.filter((call) => call.path === "/api/settings").length).toBe(1);
  expect(calls.find((call) => call.path === "/api/settings")?.body).toEqual({ tour_done: true });
});

test("the tour does not record again once it was finished with Next", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await page.goto("/");
  await startTour(page);
  for (let step = 0; step < 7; step += 1) await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  // One save for the whole visit, however it ended.
  await expect.poll(() => calls.filter((call) => call.path === "/api/settings").length).toBe(1);
  expect(calls.filter((call) => call.path === "/api/settings")).toHaveLength(1);
});
