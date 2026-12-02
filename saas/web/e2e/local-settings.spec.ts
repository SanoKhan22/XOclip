import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

test("Settings and Storage stay in the Next.js app", async ({ page }) => {
  await page.goto("/videos/");
  const origin = new URL(page.url()).origin;
  if (await page.getByRole("button", { name: "Show the menu" }).isVisible()) {
    await page.getByRole("button", { name: "Show the menu" }).click();
  }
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

test("Profile renders account details and Security preserves the typed delete confirmation", async ({ page }) => {
  const account = { name: "Example Creator", email: "creator@example.test", has_password: true, google: true, is_admin: false,
    verified: false, created_at: 1704067200, photo: 0 };
  await page.route("**/api/status", (route) => route.fulfill({ json: { accounts: true, user: account, connect: {} } }));
  await page.route("**/api/account/delete", (route) => {
    expect(route.request().postDataJSON()).toEqual({ confirm: "CREATOR@example.test" });
    return route.fulfill({ status: 409, json: { detail: "Wait for the current video to finish." } });
  });
  await page.goto("/settings/");
  const origin = new URL(page.url()).origin;
  await page.getByRole("link", { name: /^Profile/ }).click();
  await expect(page).toHaveURL(origin + "/settings/profile/");
  await expect(page.getByText("Example Creator", { exact: true })).toBeVisible();
  for (const text of ["Not confirmed", "Google and password", "Standard", "Member since"]) {
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  }
  await page.getByRole("link", { name: /^Security/ }).click();
  await expect(page).toHaveURL(origin + "/settings/security/");
  await expect(page.getByRole("link", { name: "Forgot it?" })).toHaveAttribute("href", /\/reset$/);
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  const opener = page.getByRole("button", { name: "Delete my account" });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Delete your account?" });
  const button = dialog.getByRole("button", { name: "Delete my account" });
  await expect(button).toBeDisabled();
  await dialog.getByRole("textbox").fill("someone-else@example.test");
  await expect(button).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.click();
  await dialog.getByRole("textbox").fill("CREATOR@example.test");
  await button.click();
  await expect(dialog.getByText("Wait for the current video to finish.")).toBeVisible();
  await expect(page).toHaveURL(origin + "/settings/security/");
});

test("Security lets Google accounts set a password and then change it", async ({ page }) => {
  const account = { name: "Example Creator", email: "creator@example.test", has_password: false, google: true, is_admin: false };
  await page.route("**/api/status", (route) => route.fulfill({ json: { accounts: true, user: account, connect: {} } }));
  await page.route("**/api/auth/password", (route) => {
    const password = route.request().postDataJSON();
    expect(password).toEqual({ current: account.has_password ? "fixture-first" : "", new: account.has_password ? "fixture-second" : "fixture-first" });
    account.has_password = true;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/settings/security/");
  await expect(page.getByLabel("Current password")).toHaveCount(0);
  await page.getByLabel("Password", { exact: true }).fill("fixture-first");
  await page.getByRole("button", { name: "Set password", exact: true }).click();
  await expect(page.getByText("Password set. Other devices were signed out.")).toBeVisible();
  await page.getByLabel("Current password", { exact: true }).fill("fixture-first");
  await page.getByLabel("New password", { exact: true }).fill("fixture-second");
  await page.getByRole("button", { name: "Change password", exact: true }).click();
  await expect(page.getByText("Password changed. Other devices were signed out.")).toBeVisible();
  await expect(page.getByLabel("New password", { exact: true })).toHaveValue("");
});

test("Security signs out using the current session endpoint", async ({ page }) => {
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    accounts: true, connect: {}, user: { name: "Example Creator", email: "creator@example.test", has_password: true },
  } }));
  await page.route("**/api/auth/logout", (route) => {
    expect(route.request().method()).toBe("POST");
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("http://127.0.0.1:8768/", (route) => route.fulfill({ body: "Signed-out destination" }));
  await page.goto("/settings/security/");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByText("Signed-out destination")).toBeVisible();
  await expect(page).toHaveURL("http://127.0.0.1:8768/");
});

test("Profile and Security controls stay hidden when sign-in is off", async ({ page }) => {
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    accounts: false, connect: {}, user: { name: "Local owner", email: "local@example.test" },
  } }));
  await page.goto("/settings/security/");
  await expect(page.getByText("Sign-in is off for this XOclip installation.")).toBeVisible();
  for (const name of ["Sign out", "Delete my account", "Set password"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole("link", { name: /^Profile/ })).toHaveCount(0);
});
