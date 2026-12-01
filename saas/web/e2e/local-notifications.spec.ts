import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const now = () => Math.floor(Date.now() / 1000);

function items(overrides: Partial<Record<string, unknown>> = {}) {
  return [
    { id: 1, t: now() - 30, kind: "live", title: "Recording started", body: "For Creator one", link: "", read: false, ...overrides },
    { id: 2, t: now() - 3600, kind: "post", title: "A clip failed to post", body: "The account was disconnected.", link: "", read: false },
    { id: 3, t: now() - 90000, kind: "clip", title: "3 clips are ready", body: "", link: "", read: true },
  ];
}

type Call = { path: string; method: string };

async function stub(page: Page, calls: Call[], payload = { unread: 2, items: items() }, unread = 2) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/overview", (route) => route.fulfill({ json: { paused: false, posts: [], creators: [], daily: [], recording: 0 } }));
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/notifications", (route) => {
    calls.push({ path: "/api/notifications", method: route.request().method() });
    return route.fulfill({ json: payload });
  });
  await page.route("**/api/notifications/read", (route) => {
    calls.push({ path: "/api/notifications/read", method: route.request().method() });
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 1, upload_part_mb: 1, max_batch: 1, styles: {}, layouts: {}, accounts: true,
    user: { name: "Sam", email: "sam@example.com", is_admin: false }, unread,
    ai: { ready: true, today_calls: 0, today_tokens: 0 },
  } }));
}

test("the bell shows the unread count and caps it at 9+", async ({ page }) => {
  await stub(page, [], { unread: 2, items: items() }, 2);
  await page.goto("/");
  const bell = page.getByRole("button", { name: /Notifications/ });
  await expect(bell).toHaveAttribute("aria-label", "Notifications, 2 new");
  await expect(bell).toContainText("2");
});

test("more than nine unread reads as 9+", async ({ page }) => {
  await stub(page, [], { unread: 12, items: items() }, 12);
  await page.goto("/");
  const bell = page.getByRole("button", { name: /Notifications/ });
  await expect(bell).toContainText("9+");
});

test("opening the bell lists the notices with their wording and age", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await page.goto("/");
  await page.getByRole("button", { name: /Notifications/ }).click();

  const panel = page.getByRole("dialog", { name: "Notifications" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Recording started")).toBeVisible();
  await expect(panel.getByText("For Creator one")).toBeVisible();
  await expect(panel.getByText("A clip failed to post")).toBeVisible();
  // `ago`: under a minute is "just now", under an hour is minutes, a day is hours.
  await expect(panel.getByText("just now")).toBeVisible();
  await expect(panel.getByText("1 h ago")).toBeVisible();
  expect(calls.some((call) => call.path === "/api/notifications")).toBe(true);
});

test("the unread ones are marked and can all be read at once", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await page.goto("/");
  await page.getByRole("button", { name: /Notifications/ }).click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  await expect(panel.locator(".notice.new")).toHaveCount(2);

  await panel.getByRole("button", { name: "Mark all as read" }).click();
  await expect.poll(() => calls.filter((call) => call.path === "/api/notifications/read").length).toBe(1);
  await expect(page.getByRole("button", { name: "Notifications" })).toHaveAttribute("aria-label", "Notifications");
});

test("an empty bell explains what will appear there", async ({ page }) => {
  await stub(page, [], { unread: 0, items: [] }, 0);
  await page.goto("/");
  await page.getByRole("button", { name: "Notifications" }).click();
  await expect(page.getByText("Nothing yet. Recordings, finished clips and posts that need a look show up here.")).toBeVisible();
});

test("the bell closes on Escape and on an outside click", async ({ page }) => {
  await stub(page, []);
  await page.goto("/");
  const bell = page.getByRole("button", { name: /Notifications/ });
  await bell.click();
  await expect(page.getByRole("dialog", { name: "Notifications" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Notifications" })).toHaveCount(0);

  await bell.click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  await expect(panel).toBeVisible();
  // Click well below the panel, which is where the page is uncovered at both viewport sizes.
  const box = (await panel.boundingBox())!;
  const viewport = page.viewportSize()!;
  await page.mouse.click(40, Math.min(viewport.height - 40, box.y + box.height + 120));
  await expect(panel).toHaveCount(0);
});
