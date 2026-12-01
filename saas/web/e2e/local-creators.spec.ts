import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

test("creator sidebar, picker and routes distinguish creators with the same name", async ({ page }) => {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [
    { id: "sample-one", name: "Sample creator", channel: "", captions: false },
    { id: "sample-two", name: "Sample creator", channel: "https://twitch.tv/second", live_job: "live-job-1",
      profile: { channel: "https://twitch.tv/second", pic: "image/jpeg", at: 1 } },
  ] }));
  await page.route("**/api/creators/sample-two/avatar?*", (route) => route.fulfill({ path: "public/sample/xoclip-demo-clean.jpg" }));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Creators", exact: true });
  const first = nav.locator('a[href*="sample-one"]');
  const second = nav.locator('a[href*="sample-two"]');
  await expect(first).toContainText("Sample creator");
  await expect(second).toContainText("Rec");
  await expect.poll(() => second.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const picker = page.getByRole("button", { name: "File under creator" });
  await picker.click();
  const options = page.getByRole("radiogroup", { name: "Creator", exact: true });
  await expect(options.getByRole("radio", { name: "No creator" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(options).toBeHidden();
  await expect(picker).toContainText("Sample creator");
  await page.getByRole("button", { name: "Options" }).click();
  await expect(page.getByRole("checkbox", { name: "Generate captions" })).not.toBeChecked();
  await page.getByRole("checkbox", { name: "Generate captions" }).check();
  await picker.click();
  await options.getByRole("radio", { name: "No creator" }).click();
  await picker.click();
  await options.getByRole("radio", { name: "Sample creator", exact: true }).first().click();
  await expect(page.getByRole("checkbox", { name: "Generate captions" })).toBeChecked();
  await second.click();
  await expect(page).toHaveURL(/\/creators\/\?id=sample-two&tab=clips$/);
  await expect(page.getByRole("heading", { name: "Sample creator", exact: true })).toBeVisible();
  // The Clips tab is now a Next.js page: no handoff link to the built-in workspace.
  await expect(page.getByRole("link", { name: /^Open creator clips/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Clips/ })).toHaveAttribute("aria-current", "page");
  await expect(second).toHaveAttribute("aria-current", "page");
  await first.click();
  await expect(page).toHaveURL(/id=sample-one/);
  await page.goBack();
  await expect(page).toHaveURL(/id=sample-two/);
});

test("New creator preserves typed names, handles quota errors and opens the correct tab", async ({ page }) => {
  const creators: { id: string; name: string; channel: string }[] = [];
  let receiveFirst!: () => void;
  let releaseFirst!: () => void;
  const firstRequested = new Promise<void>((resolve) => { receiveFirst = resolve; });
  const firstMayFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
  await page.route("**/api/channel-preview?*", async (route) => {
    const channel = new URL(route.request().url()).searchParams.get("url");
    if (channel?.endsWith("first")) {
      receiveFirst();
      await firstMayFinish;
      await route.fulfill({ json: { name: "Stale name", platform: "Twitch" } }).catch(() => {});
    } else await route.fulfill({ json: { name: "Suggested name", platform: "Twitch", followers: "100 followers" } });
  });
  let fail = true;
  await page.route("**/api/creators", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: creators });
    if (fail) { fail = false; return route.fulfill({ status: 400, json: { detail: "Creator limit reached." } }); }
    const { name, channel } = route.request().postDataJSON();
    const creator = { id: channel ? "channel-workspace" : "blank-workspace", name, channel };
    creators.push(creator);
    return route.fulfill({ json: creator });
  });
  await page.goto("/");
  const sidebar = page.getByRole("navigation", { name: "Creators", exact: true });
  await sidebar.getByRole("button", { name: "New creator" }).click();
  const dialog = page.getByRole("dialog", { name: "New creator" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "File under creator" }).click();
  await page.locator(".creator-picker-pop").getByRole("button", { name: "New creator" }).click();
  const channel = dialog.getByLabel("Channel link");
  const name = dialog.getByLabel("Name", { exact: true });
  await channel.fill("https://twitch.tv/first");
  await firstRequested;
  await name.fill("My typed name");
  await channel.fill("https://twitch.tv/second");
  await expect(dialog.getByText("Suggested name", { exact: true })).toBeVisible();
  releaseFirst();
  await expect(name).toHaveValue("My typed name");
  await dialog.getByRole("button", { name: "Create workspace" }).click();
  await expect(dialog.getByText("Creator limit reached.")).toBeVisible();
  await expect(name).toHaveValue("My typed name");
  await dialog.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/id=channel-workspace&tab=clips$/);
  await sidebar.getByRole("button", { name: "New creator" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("Name only");
  await dialog.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/id=blank-workspace&tab=setup$/);
  // A name-only workspace opens Setup, which is now a Next.js page.
  await expect(page.getByRole("heading", { name: "Their stream" })).toBeVisible();
});
