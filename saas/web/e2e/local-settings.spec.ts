import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

test("Settings and Storage stay in the Next.js app", async ({ page }) => {
  await page.goto("/videos/");
  const origin = new URL(page.url()).origin;
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(origin + "/settings/");
  await expect(page.getByRole("heading", { name: "Storage" })).toBeVisible();
  await page.getByRole("link", { name: /^Storage/ }).click();
  await expect(page).toHaveURL(origin + "/settings/storage/");
  await page.reload();
  await expect(page.getByRole("progressbar", { name: "Drive space used" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test("Storage schedules a change and can undo the pending folder", async ({ page }) => {
  const storage = {
    path: "/existing", drive: "drive", free_gb: 60, total_gb: 100, used_gb: 10, min_free_gb: 2,
    full: false, fixed: false, pending: "", local: false,
  };
  await page.route("**/api/storage", (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      expect(body).toEqual(storage.pending ? { cancel: true } : { path: "/new-folder", move: true });
      storage.pending = body.cancel ? "" : body.path;
    }
    return route.fulfill({ json: storage });
  });
  await page.goto("/settings/storage/");
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "40");
  await page.getByRole("button", { name: "Change folder" }).click();
  await page.getByRole("textbox", { name: "New folder" }).fill("/new-folder");
  await page.getByRole("button", { name: "Use this folder" }).click();
  await expect(page.getByText("The folder changes to", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("The folder changes to", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change folder" })).toBeVisible();
});

test("AI stays in Next.js and distinguishes a saved setting from a failed provider test", async ({ page }) => {
  const config = {
    provider: "custom", models: ["current-model"], base_url: "http://127.0.0.1:1234/v1",
    has_key: true, ready: true, label: "Custom service",
    providers: [{ id: "custom", label: "Custom service", needs_key: false }],
  };
  await page.route("**/api/ai", (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      expect(body).toEqual({ provider: "custom", models: "new-model", base_url: config.base_url });
      config.models = [body.models];
    }
    return route.fulfill({ json: config });
  });
  await page.route("**/api/ai/models", (route) => route.fulfill({ json: { models: ["new-model"] } }));
  await page.route("**/api/ai/test", (route) => route.fulfill({ status: 502, json: { detail: "Provider unavailable." } }));
  await page.goto("/settings/");
  const origin = new URL(page.url()).origin;
  await page.getByRole("link", { name: /^AI Your AI service/ }).click();
  await expect(page).toHaveURL(origin + "/settings/ai/");
  await expect(page.getByLabel("Key", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "Find models" }).click();
  await expect(page.getByText("1 model found.")).toBeVisible();
  await page.getByLabel("Model", { exact: true }).fill("new-model");
  await page.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByText("Settings saved. The test failed. Provider unavailable.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue("new-model");
});
