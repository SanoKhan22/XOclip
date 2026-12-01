import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const base = {
  id: "sample-one", name: "Sample creator", channel: "", channels: {} as Record<string, string>,
  captions: true, style: "bounce", layout: "blur", min_len: 15, max_len: 60, max_clips: 6,
  facecam_mode: "overlay", facecam_corner: "top-right", facecam_side: "top", facecam_ratio: 30,
  game: "", buffer_min: 20, ai_every_min: 3, live_per_hour: 4, decide_mode: "both", min_score: 80,
  must_clip_min: 0, min_gap_min: 2, trigger_words: "clip that, clip it", auto_watch: false,
  autopost: false, accounts: [] as string[], post_min_score: 75, post_gap_min: 45, daily_cap: 6,
  privacy: "public", post_footer: "", rate_per_1k: 0, log: [{ t: 1764547200, msg: "Started recording." }],
};

const status = {
  max_upload_mb: 4096, upload_part_mb: 40, max_batch: 5,
  styles: { bounce: "Bounce", clean: "Clean", hype: "Hype" },
  layouts: { blur: "Blurred fill", zoom: "Zoomed in", crop: "Fill screen", gameplay: "Gameplay + facecam" },
};

const accounts = [
  { id: "acc-yt", name: "@channel", label: "YouTube", platform: "youtube" },
  { id: "acc-tt", name: "@tiktok", label: "TikTok", platform: "tiktok" },
];

async function stub(page: Page, puts: Record<string, unknown>[], deletes: string[], creator = base) {
  let current = creator;
  await page.route("**/api/creators", (route) => route.fulfill({ json: [current] }));
  await page.route("**/api/accounts", (route) => route.fulfill({ json: accounts }));
  await page.route("**/api/status", (route) => route.fulfill({ json: status }));
  await page.route("**/api/jobs", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/creators/*/avatar*", (route) => route.fulfill({ path: "public/sample/xoclip-demo-clean.jpg" }));
  await page.route("**/api/creators/sample-one", async (route) => {
    if (route.request().method() === "PUT") {
      const patch = route.request().postDataJSON();
      puts.push(patch);
      current = { ...current, ...patch };
      return route.fulfill({ json: current });
    }
    if (route.request().method() === "DELETE") {
      deletes.push("sample-one");
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: current });
  });
  return () => current;
}

test("Setup shows every saved creator field", async ({ page }) => {
  const puts: Record<string, unknown>[] = [];
  await stub(page, puts, []);
  await page.goto("/creators/?id=sample-one&tab=setup");

  await expect(page.getByRole("heading", { name: "Sample creator", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Their stream" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "How the AI decides" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Clips" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Posting" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Delete this creator" })).toBeVisible();

  // Saved values are shown, not defaults.
  await expect(page.getByRole("spinbutton", { name: "Words judge must score at least" })).toHaveValue("80");
  await expect(page.getByRole("spinbutton", { name: "Most live clips per hour" })).toHaveValue("4");
  await expect(page.getByRole("spinbutton", { name: "Clips per video" })).toHaveValue("6");
  await expect(page.getByRole("combobox", { name: "Layout" })).toHaveValue("blur");
  await expect(page.getByLabel("Always clip the last 30 seconds when someone says")).toHaveValue("clip that, clip it");

  // The live-call estimate is the legacy formula: round(60 / every * 2). Three minutes gives about 40.
  await expect(page.getByText(/About 40 AI calls per live hour/)).toBeVisible();
  await page.getByRole("combobox", { name: "Check the live stream every" }).selectOption("5");
  await expect(page.getByText(/About 24 AI calls per live hour/)).toBeVisible();

  // Facecam fields only belong to the gameplay layout.
  await expect(page.getByRole("combobox", { name: "Facecam arrangement" })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Layout" }).selectOption("gameplay");
  await expect(page.getByRole("combobox", { name: "Facecam arrangement" })).toBeVisible();
  await page.getByRole("combobox", { name: "Facecam arrangement" }).selectOption("split");
  await expect(page.getByRole("combobox", { name: "Facecam / gameplay" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Facecam corner" })).toHaveCount(0);
});

test("ordinary fields wait for Save changes and can be discarded", async ({ page }) => {
  const puts: Record<string, unknown>[] = [];
  await stub(page, puts, []);
  await page.goto("/creators/?id=sample-one&tab=setup");

  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await page.getByRole("spinbutton", { name: "Clips per video" }).fill("9");
  const bar = page.getByRole("status").filter({ hasText: "You have unsaved changes" });
  await expect(bar).toBeVisible();

  // Discard puts the saved value back and makes no request.
  await bar.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("spinbutton", { name: "Clips per video" })).toHaveValue("6");
  expect(puts).toHaveLength(0);

  // Save sends the whole form and then reports success.
  await page.getByRole("spinbutton", { name: "Clips per video" }).fill("9");
  await page.getByRole("spinbutton", { name: "Words judge must score at least" }).fill("70");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0]).toMatchObject({ max_clips: 9, min_score: 70 });
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
});

test("switches and channels save on their own", async ({ page }) => {
  const puts: Record<string, unknown>[] = [];
  await stub(page, puts, []);
  await page.goto("/creators/?id=sample-one&tab=setup");

  // Auto-record is a switch: it saves immediately and leaves nothing in the unsaved bar.
  await page.getByRole("checkbox", { name: /Record automatically when they go live/ }).check();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0]).toEqual({ auto_watch: true });
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);

  // Connecting a channel saves the channel map, with the link normalised to https.
  await page.getByLabel("Twitch channel link").fill("twitch.tv/someone");
  await page.getByRole("button", { name: "Connect" }).nth(1).click();
  await expect.poll(() => puts.length).toBe(2);
  expect(puts[1]).toMatchObject({ channels: { twitch: "https://twitch.tv/someone" } });
});

test("auto-posting asks before it is switched on and reverts on cancel", async ({ page }) => {
  const puts: Record<string, unknown>[] = [];
  await stub(page, puts, []);
  await page.goto("/creators/?id=sample-one&tab=setup");
  const toggle = page.getByRole("checkbox", { name: /Post new clips automatically/ });

  // Dismissing the confirmation leaves the switch off: no request is sent and nothing changes.
  page.once("dialog", (dialog) => dialog.dismiss());
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(puts.filter((body) => "autopost" in body)).toHaveLength(0);

  page.once("dialog", (dialog) => dialog.accept());
  await toggle.click();
  await expect.poll(() => puts.filter((body) => "autopost" in body).length).toBe(1);
  await expect(toggle).toBeChecked();
});

test("deleting a creator needs the typed name", async ({ page }) => {
  const deletes: string[] = [];
  await stub(page, [], deletes);
  await page.goto("/creators/?id=sample-one&tab=setup");

  await page.getByRole("button", { name: "Delete creator" }).click();
  const confirm = page.getByRole("button", { name: "Delete creator" }).last();
  await expect(confirm).toBeDisabled();
  await page.getByLabel("Creator name").fill("sample");
  await expect(confirm).toBeDisabled();
  expect(deletes).toHaveLength(0);

  await page.getByLabel("Creator name").fill("Sample creator");
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect.poll(() => deletes.length).toBe(1);
  await expect(page).toHaveURL(/\/$/);
});

test("a busy creator keeps its data and explains why", async ({ page }) => {
  const puts: Record<string, unknown>[] = [];
  await stub(page, puts, []);
  await page.route("**/api/creators/sample-one", (route) => route.request().method() === "DELETE"
    ? route.fulfill({ status: 409, json: { detail: "This creator is recording right now." } })
    : route.fulfill({ json: base }));
  await page.goto("/creators/?id=sample-one&tab=setup");
  await page.getByRole("button", { name: "Delete creator" }).click();
  await page.getByLabel("Creator name").fill("Sample creator");
  await page.getByRole("button", { name: "Delete creator" }).last().click();
  await expect(page.getByText("This creator is recording right now.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sample creator", exact: true })).toBeVisible();
});

test("Activity lists the saved events and explains an empty log", async ({ page }) => {
  await stub(page, [], []);
  await page.goto("/creators/?id=sample-one&tab=activity");
  await expect(page.getByText("Started recording.")).toBeVisible();
  await expect(page.getByText("Nothing has happened yet")).toHaveCount(0);

  await page.route("**/api/creators", (route) => route.fulfill({ json: [{ ...base, log: [] }] }));
  await page.goto("/creators/?id=sample-one&tab=activity");
  await expect(page.getByText("Nothing has happened yet")).toBeVisible();
  await expect(page.getByText("Recordings, clips and posts for this creator will be listed here.")).toBeVisible();
});
