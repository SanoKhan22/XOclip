import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const twitchLive = {
  channel: "https://twitch.tv/them",
  live: true, viewers: 1234, title: "Ranked grind", started: Math.round(Date.now() / 1000) - 95 * 60,
  embed: "them", followers: "12,400 followers",
};

const creator = (over: Record<string, unknown> = {}) => ({
  id: "sample-one", name: "Sample creator", channel: "https://twitch.tv/them",
  channels: { twitch: "https://twitch.tv/them" },
  profiles: { twitch: twitchLive },
  ...over,
});

async function stub(page: Page, creators: unknown[], jobs: unknown[], posts: unknown[] = []) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: creators }));
  // Playwright matches the last route registered first, so the single-recording poll is registered after the
  // list route: otherwise the list pattern would answer it with an array.
  await page.route("**/api/jobs*", (route) => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ json: jobs[0] });
    }
    return route.fulfill({ json: jobs });
  });
  await page.route(/\/api\/jobs\/[^/?]+$/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    const found = jobs.find((job) => (job as { id?: string }).id === id);
    return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: { detail: "No such video" } });
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 4096, upload_part_mb: 40, max_batch: 5,
    styles: { bounce: "Bounce" }, layouts: { blur: "Blurred fill" },
  } }));
  await page.route("**/api/creators/*/avatar*", (route) => route.fulfill({ path: "public/sample/xoclip-demo-clean.jpg" }));
}

const liveJob = {
  id: "live-job-1", kind: "live", status: "live", creator: "sample-one", title: "Ranked grind",
  uploader: "them", stage: "Watching the stream",
  live: {
    elapsed: 3725, buffer_sec: 1200, lines: ["that was insane", "no way he lived"], level: [-40, -32, -22, -45, -18],
    chat: [1, 3, 8, 2, 5, 9], checks: 41, skipped: 3, rejected: 7, every_min: 3, pending_clips: 1,
    verdicts: [{ t: 2400, transcript: 88, reaction: 71, result: "clip made" }, { t: 2500, transcript: 42, result: "not a moment" }],
  },
  clips: [{ id: "c1", status: "done", file: "clip01.mp4", cover: "clip01.jpg", version: 1, start: 10, end: 40, title: "Clutch" }],
};

test("a live creator shows the player, their details and the watch link", async ({ page }) => {
  await stub(page, [creator({
    channel: "https://youtube.com/@them",
    channels: { youtube: "https://youtube.com/@them" },
    profiles: { youtube: { channel: "https://youtube.com/@them", live: true, viewers: 1234, title: "Ranked grind", embed: "abc123XYZ99", followers: "12,400 followers", started: Math.round(Date.now() / 1000) - 95 * 60 } },
  })], []);
  await page.goto("/creators/?id=sample-one&tab=live");

  await expect(page.getByRole("heading", { name: "Ranked grind" })).toBeVisible();
  await expect(page.getByText("Live on YouTube").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Record this stream/ })).toBeVisible();
  // Viewers, time live and followers, as the built-in panel shows them.
  await expect(page.getByText("1234")).toBeVisible();
  await expect(page.getByText("1h 35m")).toBeVisible();
  await expect(page.getByText("12,400")).toBeVisible();

  // The embed address is the one the platform's player needs.
  const frame = page.locator(".live-player iframe");
  await expect(frame).toHaveAttribute("src", /youtube-nocookie\.com\/embed\/abc123XYZ99/);
});

test("Twitch on a bare address explains itself instead of showing a dead player", async ({ page }) => {
  await stub(page, [creator()], []);
  await page.goto("/creators/?id=sample-one&tab=live");
  // The suite runs against 127.0.0.1, which Twitch will not embed in.
  await expect(page.getByText("Twitch only plays inside sites with a web address")).toBeVisible();
  await expect(page.getByRole("link", { name: "Watch on Twitch" })).toHaveAttribute("href", "https://twitch.tv/them");
  await expect(page.locator(".live-player iframe")).toHaveCount(0);
});

test("an offline creator says so, and a channel-less one points at Setup", async ({ page }) => {
  // A channel is connected but the stream is not running.
  await stub(page, [creator({ profiles: {}, auto_watch: true })], []);
  await page.goto("/creators/?id=sample-one&tab=live");
  await expect(page.getByText("Not live right now")).toBeVisible();
  await expect(page.getByText(/as soon as they go live, and XOclip records it by itself/)).toBeVisible();
  await expect(page.getByText("Connect one of their channels in Setup")).toHaveCount(0);

  await stub(page, [creator({ channel: "", channels: {}, profiles: {} })], []);
  await page.goto("/creators/?id=sample-one&tab=live");
  await expect(page.getByText("Connect one of their channels in Setup, then come back when they are live.")).toBeVisible();
});

test("starting a recording posts the watched channel and shows Starting", async ({ page }) => {
  const starts: unknown[] = [];
  await stub(page, [creator()], []);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/creators/sample-one/live", async (route) => {
    starts.push(route.request().postDataJSON());
    await gate;
    return route.fulfill({ json: liveJob });
  });
  await page.goto("/creators/?id=sample-one&tab=live");
  await page.getByRole("button", { name: /Record this stream/ }).click();
  await expect(page.getByRole("button", { name: "Starting…" })).toBeDisabled();
  release();
  await expect.poll(() => starts.length).toBe(1);
  expect(starts[0]).toEqual({ channel: "https://twitch.tv/them" });
  await expect(page.getByText(/Recording started. Clips appear below/)).toBeVisible();
});

test("a recorder shows the live card: counters, sparklines, decisions and transcript", async ({ page }) => {
  await stub(page, [creator({ live_job: "live-job-1" })], [liveJob]);
  await page.goto("/creators/?id=sample-one&tab=live");

  await expect(page.getByRole("region", { name: "Recording status" })).toBeVisible();
  await expect(page.getByText("1:02:05")).toBeVisible();          // recorded
  await expect(page.getByText("20 min")).toBeVisible();           // kept in buffer
  await expect(page.locator(".live-stat", { hasText: "AI calls" })).toContainText("41");
  await expect(page.getByText(/3 skipped/)).toBeVisible();
  await expect(page.getByText(/7 turned down/)).toBeVisible();
  await expect(page.getByText("Hand clip being prepared")).toBeVisible();

  // Both meters follow the built-in scaling.
  await expect(page.getByRole("img", { name: "Loudness in the last minute" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Chat messages per second" })).toBeVisible();
  const bars = page.locator(".live-spark").first().locator("i");
  await expect(bars).toHaveCount(5);

  await expect(page.getByText(/words 88 · reaction 71 · clip made/)).toBeVisible();
  await expect(page.getByText("that was insane")).toBeVisible();
  await expect(page.getByText("Clutch")).toBeVisible();
  await expect(page.getByRole("link", { name: /Clutch/ })).toHaveAttribute("href", /\/project\/\?localJob=live-job-1&clip=c1/);
});

test("stopping asks first and keeps the clips already made", async ({ page }) => {
  const stops: string[] = [];
  await stub(page, [creator({ live_job: "live-job-1" })], [liveJob]);
  await page.route("**/api/live/live-job-1/stop", (route) => {
    stops.push("stop");
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/creators/?id=sample-one&tab=live");

  // Cancelling the confirmation must not send anything.
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "Stop recording" }).click();
  expect(stops).toHaveLength(0);

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect.poll(() => stops.length).toBe(1);
  await expect(page.getByText("Recording stopped. Clips already made are kept.")).toBeVisible();
});

test("manual clips send their length and surface the server's limit", async ({ page }) => {
  const clips: unknown[] = [];
  await stub(page, [creator({ live_job: "live-job-1" })], [liveJob]);
  await page.route("**/api/live/live-job-1/clip", (route) => {
    clips.push(route.request().postDataJSON());
    return clips.length > 1
      ? route.fulfill({ status: 429, json: { detail: "Give it a moment: your last clips are still being made." } })
      : route.fulfill({ json: { ok: true } });
  });
  await page.goto("/creators/?id=sample-one&tab=live");

  await page.getByRole("button", { name: /Clip last 30s/ }).click();
  await expect.poll(() => clips.length).toBe(1);
  expect(clips[0]).toEqual({ seconds: 30 });
  await expect(page.getByText("Clipping the last 30 seconds…")).toBeVisible();

  await page.getByRole("button", { name: "Last 60s" }).click();
  await expect.poll(() => clips.length).toBe(2);
  expect(clips[1]).toEqual({ seconds: 60 });
  await expect(page.getByText("Give it a moment: your last clips are still being made.")).toBeVisible();
});

test("the AI interval writes through the creator contract", async ({ page }) => {
  const puts: unknown[] = [];
  await stub(page, [creator({ live_job: "live-job-1" })], [liveJob]);
  await page.route("**/api/creators/sample-one", async (route) => {
    if (route.request().method() === "PUT") { puts.push(route.request().postDataJSON()); return route.fulfill({ json: creator() }); }
    return route.fulfill({ json: creator() });
  });
  await page.goto("/creators/?id=sample-one&tab=live");
  await page.getByLabel("AI checks every").selectOption("5");
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0]).toEqual({ ai_every_min: 5 });
});

test("two live channels can be switched without losing the player", async ({ page }) => {
  const both = creator({
    channels: { twitch: "https://twitch.tv/them", youtube: "https://youtube.com/@them" },
    profiles: {
      twitch: twitchLive,
      youtube: { channel: "https://youtube.com/@them", live: true, embed: "abc123XYZ99", title: "YouTube stream" },
    },
  });
  await stub(page, [both], []);
  await page.goto("/creators/?id=sample-one&tab=live");

  // The creator's own channel leads.
  await expect(page.getByRole("heading", { name: "Ranked grind" })).toBeVisible();
  await page.getByRole("button", { name: "YouTube" }).click();
  await expect(page.getByRole("heading", { name: "YouTube stream" })).toBeVisible();
  await expect(page.locator(".live-player iframe")).toHaveAttribute("src", /youtube-nocookie\.com\/embed\/abc123XYZ99/);
});
