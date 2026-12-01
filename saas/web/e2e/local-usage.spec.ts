import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const daily = Array.from({ length: 30 }, (_, i) => ({
  day: `2026-11-${String(i + 2).padStart(2, "0")}`, tokens: i === 29 ? 4200 : 0, calls: i === 29 ? 3 : 0,
}));

const usage = {
  ready: true, provider: "Custom (OpenAI-compatible)", model: "nvidia/nemotron-3.5",
  today_calls: 8, today_tokens: 89219, calls_total: 15, tokens_total: 130605,
  daily,
  by_purpose: [["Caption wording fix", 99104, 12], ["Clip picking", 31501, 3]],
  by_creator: [["No creator", 130605, 15]],
  recent: [
    { t: 1796140338, tokens: 9807, purpose: "Caption wording fix", where: "How to Teach Yourself", creator_name: "" },
    { t: 1796140000, tokens: 2100, purpose: "Clip picking", where: "", creator_name: "Creator one" },
  ],
};

async function stub(page: Page, payload = usage, isAdmin = true) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/overview", (route) => route.fulfill({ json: { paused: false, posts: [], creators: [], daily: [], recording: 0 } }));
  await page.route("**/api/usage", (route) => route.fulfill({ json: payload }));
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 1, upload_part_mb: 1, max_batch: 1, styles: {}, layouts: {}, accounts: false,
    user: isAdmin ? { is_admin: true } : null,
    ai: { ready: payload.ready, today_calls: payload.today_calls, today_tokens: payload.today_tokens },
  } }));
}

test("the usage page shows all five tiles with the built-in labels", async ({ page }) => {
  await stub(page);
  await page.goto("/usage/");
  for (const label of ["AI calls today", "Tokens today", "AI calls in total", "Tokens in total"]) {
    await expect(page.getByText(label)).toBeVisible();
  }
  // fmtK: 89219 -> 89.2K, 130605 -> 130.6K
  await expect(page.locator(".usage-tile", { hasText: "Tokens today" })).toContainText("89.2K");
  await expect(page.locator(".usage-tile", { hasText: "Tokens in total" })).toContainText("130.6K");
  await expect(page.getByText("Custom (OpenAI-compatible)")).toBeVisible();
});

test("the 30 day chart and both breakdowns are drawn", async ({ page }) => {
  await stub(page);
  await page.goto("/usage/");
  await expect(page.getByRole("region", { name: "Tokens per day" })).toBeVisible();
  await expect(page.getByRole("region", { name: "What it was used for" }).getByText("Caption wording fix")).toBeVisible();
  await expect(page.getByText("99.1K tokens · 12 calls")).toBeVisible();
  await expect(page.getByRole("region", { name: "By creator" })).toBeVisible();
  await expect(page.getByText("No creator")).toBeVisible();
});

test("recent activity lists the latest calls with their tokens", async ({ page }) => {
  await stub(page);
  await page.goto("/usage/");
  const table = page.getByRole("region", { name: "Recent AI activity" });
  await expect(table.getByText("How to Teach Yourself")).toBeVisible();
  await expect(table.getByText("9,807")).toBeVisible();
});

test("an unset AI explains what happens instead, worded for who is reading", async ({ page }) => {
  await stub(page, { ...usage, ready: false, provider: "", model: "", today_calls: 0, calls_total: 0 }, true);
  await page.goto("/usage/");
  await expect(page.getByText("No AI key is set, so clips are picked by loudness only. Add your key under Settings, AI.")).toBeVisible();
  await expect(page.getByText("Not set up")).toBeVisible();
});

test("a normal creator sees the simpler wording", async ({ page }) => {
  await stub(page, { ...usage, ready: false, provider: "", model: "", today_calls: 0, calls_total: 0 }, false);
  await page.goto("/usage/");
  await expect(page.getByText("The AI isn't set up on this server yet, so clips are picked by loudness.")).toBeVisible();
});

test("nothing used yet says so rather than drawing empty bars", async ({ page }) => {
  await stub(page, { ...usage, by_purpose: [], by_creator: [], recent: [], daily: daily.map((d) => ({ ...d, tokens: 0, calls: 0 })) });
  await page.goto("/usage/");
  await expect(page.getByText("Nothing yet.").first()).toBeVisible();
  await expect(page.getByText("No AI calls yet.")).toBeVisible();
  await expect(page.getByText("No AI used in the last 30 days.")).toBeVisible();
});

test("Home links to the port's own usage page, not the built-in one", async ({ page }) => {
  await stub(page);
  await page.goto("/");
  const link = page.getByRole("link", { name: /View usage/ });
  await expect(link).toHaveAttribute("href", "/usage/");
});
