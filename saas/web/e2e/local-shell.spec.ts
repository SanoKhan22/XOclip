import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

type Call = { path: string; method: string };

async function stub(page: Page, calls: Call[] = [], accounts = true) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/overview", (route) => route.fulfill({ json: { paused: false, posts: [], creators: [], daily: [], recording: 0 } }));
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/notifications", (route) => route.fulfill({ json: { unread: 0, items: [] } }));
  await page.route("**/api/auth/logout", (route) => {
    calls.push({ path: "/api/auth/logout", method: route.request().method() });
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 1, upload_part_mb: 1, max_batch: 1, styles: {}, layouts: {}, accounts,
    user: accounts ? { name: "Sam Rivera", email: "sam@example.com", is_admin: true } : { name: "You", email: "you@localhost", is_admin: true },
    unread: 0, links: { follow: "https://instagram.com/example" },
    ai: { ready: true, today_calls: 0, today_tokens: 0 },
  } }));
}

test("the account menu shows who is signed in and where to go", async ({ page }) => {
  await stub(page, [], true);
  await page.goto("/");
  await page.getByRole("button", { name: /Account/ }).click();
  const menu = page.getByRole("menu", { name: /Account/ });
  await expect(menu).toBeVisible();
  await expect(menu.getByText("Sam Rivera")).toBeVisible();
  await expect(menu.getByText("sam@example.com")).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Settings/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /AI usage/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Send feedback/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Sign out/ })).toBeVisible();
});

test("with sign-in off there is no identity and no sign out", async ({ page }) => {
  await stub(page, [], false);
  await page.goto("/");
  await page.getByRole("button", { name: /Account/ }).click();
  const menu = page.getByRole("menu", { name: /Account/ });
  await expect(menu.getByRole("menuitem", { name: /Settings/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Sign out/ })).toHaveCount(0);
  await expect(menu.getByText("you@localhost")).toHaveCount(0);
});

test("Sign out posts to the existing logout endpoint", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls, true);
  await page.goto("/");
  await page.getByRole("button", { name: /Account/ }).click();
  await page.getByRole("menuitem", { name: /Sign out/ }).click();
  await expect.poll(() => calls.filter((call) => call.path === "/api/auth/logout").length).toBe(1);
  expect(calls.find((call) => call.path === "/api/auth/logout")?.method).toBe("POST");
});

test("the account menu closes on Escape and on an outside click", async ({ page }) => {
  await stub(page, [], true);
  await page.goto("/");
  const trigger = page.getByRole("button", { name: /Account/ });
  await trigger.click();
  const menu = page.getByRole("menu", { name: /Account/ });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await trigger.click();
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  const viewport = page.viewportSize()!;
  await page.mouse.click(20, Math.min(viewport.height - 30, box.y + box.height + 140));
  await expect(menu).toHaveCount(0);
});

test("the sidebar can be collapsed and the choice is kept", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The rail is behind the menu button on a narrow screen.");
  await stub(page);
  await page.goto("/");
  const rail = page.locator(".rail");
  await expect(rail).not.toHaveClass(/mini/);
  await page.getByRole("button", { name: "Collapse the sidebar" }).click();
  await expect(rail).toHaveClass(/mini/);
  // The built-in stores this in localStorage under "mini" and reads it back on the next visit.
  expect(await page.evaluate(() => localStorage.getItem("mini"))).toBe("1");
  await page.reload();
  await expect(page.locator(".rail")).toHaveClass(/mini/);
  await page.getByRole("button", { name: "Expand the sidebar" }).click();
  await expect(page.locator(".rail")).not.toHaveClass(/mini/);
});

test("a narrow screen hides the sidebar behind a menu button", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stub(page);
  await page.goto("/");
  const open = page.getByRole("button", { name: "Show the menu" });
  await expect(open).toBeVisible();
  await open.click();
  await expect(page.locator(".rail")).toHaveClass(/open/);
  // The scrim behind the drawer takes it away again.
  await page.locator(".rail-scrim").click();
  await expect(page.locator(".rail")).not.toHaveClass(/open/);
});
