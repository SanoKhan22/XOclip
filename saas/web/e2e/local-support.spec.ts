import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

type Call = { path: string; body: unknown };

async function stub(page: Page, calls: Call[] = [], status: Record<string, unknown> = {}) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/overview", (route) => route.fulfill({ json: { paused: false, posts: [], creators: [], daily: [], recording: 0 } }));
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/notifications", (route) => route.fulfill({ json: { unread: 0, items: [] } }));
  await page.route("**/api/settings", (route) => {
    if (route.request().method() === "PUT") { calls.push({ path: "/api/settings", body: route.request().postDataJSON() }); return route.fulfill({ json: {} }); }
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/auth/resend-verification", (route) => {
    calls.push({ path: "/api/auth/resend-verification", body: null });
    return route.fulfill({ json: { sent: true, mail_ready: true } });
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 1, upload_part_mb: 1, max_batch: 1, styles: {}, layouts: {}, accounts: true,
    user: { name: "Sam", email: "sam@example.com", is_admin: true, verified: true }, unread: 0,
    links: { follow: "https://instagram.com/example" },
    ai: { ready: true, today_calls: 0, today_tokens: 0 },
    ...status,
  } }));
}

test("Send feedback opens the follow link, exactly as the original does", async ({ page }) => {
  await stub(page);
  await page.goto("/");
  await page.getByRole("button", { name: /Account/ }).click();
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("menuitem", { name: /Send feedback/ }).click(),
  ]);
  expect(popup.url()).toContain("instagram.com/example");
});

test("without a follow link, feedback says there is nowhere to send it", async ({ page }) => {
  await stub(page, [], { links: {} });
  await page.goto("/");
  await page.getByRole("button", { name: /Account/ }).click();
  await page.getByRole("menuitem", { name: /Send feedback/ }).click();
  await expect(page.getByText("There's no feedback link on this server.")).toBeVisible();
});

test("the update banner appears for a new version and Later hides it until the next one", async ({ page }) => {
  await stub(page, [], {
    update: { current: "1.4.0", latest: "1.5.0", behind: 3, restart: false, url: "https://github.com/SanoKhan22/XOclip",
      notes: [{ title: "Faster clipping", date: "2026-11-30" }] },
  });
  await page.goto("/");
  await expect(page.getByText(/A new version of XOclip is out/)).toBeVisible();
  await expect(page.getByRole("button", { name: "How to update" })).toBeVisible();

  await page.getByRole("button", { name: "Hide until the next version" }).click();
  // The built-in stores the latest version under "xoclip_update_seen".
  expect(await page.evaluate(() => localStorage.getItem("xoclip_update_seen"))).toBe("1.5.0");
  await expect(page.getByText(/A new version of XOclip is out/)).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(/A new version of XOclip is out/)).toHaveCount(0);
});

test("a downloaded update says to restart rather than how to update", async ({ page }) => {
  await stub(page, [], { update: { current: "1.4.0", latest: "1.5.0", behind: 1, restart: true, url: "https://github.com/SanoK22/XOclip", notes: [] } });
  await page.goto("/");
  await expect(page.getByText("The new version is downloaded.")).toBeVisible();
  await expect(page.getByRole("button", { name: "What's new" })).toBeVisible();
  await expect(page.getByRole("button", { name: "How to update" })).toHaveCount(0);
});

test("How to update gives the copyable commands", async ({ page }) => {
  await stub(page, [], {
    update: { current: "1.4.0", latest: "1.5.0", behind: 2, restart: false, url: "https://github.com/SanoKhan22/XOclip", notes: [] },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "How to update" }).click();
  const dialog = page.getByRole("dialog", { name: /A new version of XOclip is out/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("git pull && pip install -r requirements.txt")).toBeVisible();
  await dialog.getByRole("button", { name: "Remind me next version" }).click();
  await expect(page.getByRole("dialog", { name: /A new version/ })).toHaveCount(0);
});

test("an unconfirmed email offers to send a new link", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls, { user: { name: "Sam", email: "sam@example.com", is_admin: true, verified: false } });
  await page.goto("/");
  await expect(page.getByText("Confirm your email to start clipping.")).toBeVisible();
  await page.getByRole("button", { name: "Send a new link" }).click();
  await expect.poll(() => calls.filter((call) => call.path === "/api/auth/resend-verification").length).toBe(1);
  await expect(page.getByText(/New link sent to sam@example.com/)).toBeVisible();
});
