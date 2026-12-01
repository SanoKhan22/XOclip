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

test("Connected apps stays in Next.js and confirms a disconnect", async ({ page }) => {
  const account = { id: "sample-account", platform: "youtube", name: "Sample channel", detail: "YouTube channel" };
  let disconnected = false;
  await page.route("**/api/accounts", (route) => route.fulfill({ json: disconnected ? [] : [account] }));
  await page.route("**/api/accounts/sample-account", (route) => {
    expect(route.request().method()).toBe("DELETE");
    disconnected = true;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/settings/");
  const origin = new URL(page.url()).origin;
  await page.getByRole("link", { name: /^Connected apps/ }).click();
  await expect(page).toHaveURL(origin + "/settings/apps/");
  await expect(page.getByText("Sample channel", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Disconnect Sample channel" }).click();
  await expect(page.getByText("Posts still waiting for this account will fail.")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(disconnected).toBe(false);
  await page.getByRole("button", { name: "Disconnect Sample channel" }).click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByText("Sample channel disconnected.")).toBeVisible();
  expect(disconnected).toBe(true);
});

test("Connected apps saves setup and uses the existing OAuth start link", async ({ page }) => {
  const youtube = {
    ready: false, id_label: "Client ID", secret_label: "Client secret", id_hint: "",
    redirect: "http://127.0.0.1:8768/oauth/youtube/callback", https: false, via_facebook: false, mode: "",
  };
  await page.route("**/api/accounts", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/apps", (route) => {
    if (route.request().method() === "PUT") {
      expect(route.request().postDataJSON()).toEqual({
        platform: "youtube", client_id: "example-client", client_secret: "fixture-only",
      });
      youtube.ready = true;
    }
    return route.fulfill({ json: { youtube } });
  });
  await page.goto("/settings/apps/");
  const card = page.getByRole("region", { name: "YouTube" });
  await card.getByRole("button", { name: "Set up", exact: true }).click();
  await expect(card.getByText(youtube.redirect)).toBeVisible();
  await card.getByLabel("Client ID", { exact: true }).fill("example-client");
  await card.getByLabel("Client secret", { exact: true }).fill("fixture-only");
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Setup saved.")).toBeVisible();
  const connect = card.getByRole("link", { name: /^Connect YouTube/ });
  await expect(connect).toHaveAttribute("href", /\/oauth\/youtube\/start$/);
  await expect(connect).toHaveAttribute("target", "_blank");
});

test("TikTok posting mode is saved through the existing settings API", async ({ page }) => {
  await page.route("**/api/apps", (route) => route.fulfill({ json: {
    tiktok: { ready: false, via_facebook: false, mode: "inbox" },
  } }));
  await page.route("**/api/settings", (route) => {
    expect(route.request().method()).toBe("PUT");
    expect(route.request().postDataJSON()).toEqual({ tt_mode: "auto" });
    return route.fulfill({ json: { tt_mode: "auto" } });
  });
  await page.goto("/settings/apps/");
  const card = page.getByRole("region", { name: "TikTok" });
  await card.getByRole("button", { name: "Post automatically instead" }).click();
  await expect(page.getByText("Posting mode saved. Connect TikTok again for the change to take effect.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Send to my inbox instead" })).toBeVisible();
});
