import { expect, test } from "@playwright/test";

const project = "https://xoclip-home-fixture.supabase.co";
const jobs = "/v1/workspaces/pilot-space/jobs";
const job = { id: "pilot-job", filename: "pilot.mp4", status: "done", stage: "Ready", progress: 1 };

test.skip(process.env.XOCLIP_TEST_HOSTED_HOME !== "1", "Requires the hosted pilot dashboard build.");

test("hosted Profile and Usage keep two accounts separate", async ({ browser, baseURL, viewport }) => {
  for (const [id, seconds, remaining] of [["tester-one", 480, "12 min"], ["tester-two", 0, "20 min"]] as const) {
    const context = await browser.newContext({ baseURL, viewport });
    try {
      const page = await context.newPage();
      await page.addInitScript((userId) => {
        sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
          access_token: userId, refresh_token: "pilot-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: userId, email: "browser-only@example.test" },
        }));
      }, id);
      await page.route("**/staging/config", (route) => route.fulfill({
        json: { url: project, publishable_key: "sb_publishable_fixture" },
      }));
      await page.route("**/v1/me/profile", (route) => {
        expect(route.request().headers().authorization).toBe(`Bearer ${id}`);
        return route.fulfill({ json: { id, email: `${id}@example.test` } });
      });
      await page.route("**/v1/me/processing-usage", (route) => {
        expect(route.request().headers().authorization).toBe(`Bearer ${id}`);
        return route.fulfill({ json: { used_seconds: seconds, limit_seconds: 1200, remaining_seconds: 1200 - seconds,
          resets_at: new Date(Date.now() + 3600000).toISOString() } });
      });
      await page.goto("/settings/profile/");
      await expect(page.locator(".local-profile").getByText(`${id}@example.test`, { exact: true })).toBeVisible();
      await expect(page.getByText("browser-only@example.test")).toHaveCount(0);
      const menu = page.getByRole("button", { name: "Show the menu" });
      if (await menu.isVisible()) await menu.click();
      await page.getByRole("link", { name: "Usage", exact: true }).click();
      await expect(page.locator(".page-shell").getByRole("heading", { name: "Processing usage" })).toBeVisible();
      await expect(page.getByRole("group", { name: "Remaining today" }).getByText(remaining, { exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  }
});

test("hosted Home reopens a cloud job in the shared dashboard", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
      access_token: "pilot-token", refresh_token: "pilot-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "pilot-user", email: "pilot@example.test" },
    }));
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: { id: "pilot-space" } }));
  await page.route(`**${jobs}`, (route) => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    return route.fulfill({ json: [job] });
  });
  await page.route(`**${jobs}/pilot-job`, (route) => route.fulfill({ json: job }));
  await page.route(`**${jobs}/pilot-job/detail`, (route) => route.fulfill({
    json: { job, clips: [{ id: "clip01", title: "Pilot clip", start: 0, end: 5 }] },
  }));
  await page.route(`**${jobs}/pilot-job/clips/clip01/links`, (route) => route.fulfill({
    json: { preview_url: "/sample/xoclip-demo-clean.mp4", download_url: "/pilot-download" },
  }));

  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Workspace" });
  await expect(nav.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("main")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole("heading", { name: "What do you want to clip today?" })).toBeVisible();
  await expect(page.locator("form.library-composer").getByRole("button", { name: "Upload video" })).toBeVisible();
  const menu = page.getByRole("button", { name: "Show the menu" });
  if ((page.viewportSize()?.width ?? 0) <= 860) {
    await expect(menu).toBeVisible({ timeout: 5000 });
    await menu.click();
  }
  await expect(page.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Collapse the sidebar" })).toBeVisible();
  // The rail no longer offers "Recent jobs": it was an anchor to a section already on this page, not a destination.
  // Asserting its ABSENCE keeps it from creeping back, and the section itself is still reached by scrolling.
  await expect(nav.getByRole("link", { name: "Recent jobs" })).toHaveCount(0);
  await page.getByRole("link", { name: /pilot\.mp4/ }).click();
  await expect(page.getByRole("heading", { name: "pilot.mp4" })).toBeVisible();
  await page.getByRole("button", { name: /^Open clip:/ }).click();
  await expect(page.getByRole("link", { name: "Download clip" })).toHaveAttribute("href", "/pilot-download");
});

test("hosted Home opens Google account choice and returns to Home after staging sign-in", async ({ page }) => {
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route(project + "/auth/v1/authorize?**", (route) => route.fulfill({ body: "Test provider" }));
  await page.goto("/");
  const destination = page.waitForRequest((request) => request.url().startsWith(project + "/auth/v1/authorize?"));
  await page.getByRole("button", { name: "Sign in with Google" }).click({ timeout: 5000 });
  const params = new URL((await destination).url()).searchParams;
  expect(params.get("redirect_to")).toBe(new URL("/staging/", test.info().project.use.baseURL).href);
  expect(params.get("provider")).toBe("google");
  expect(params.get("code_challenge_method")).toBe("s256");
  expect(params.get("prompt")).toBe("select_account");
  await page.waitForURL(project + "/auth/v1/authorize?**");
  const home = new URL("/", test.info().project.use.baseURL);
  await page.addInitScript(({ origin }) => {
    if (location.origin !== origin) return;
    sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
      access_token: "pilot-token", refresh_token: "pilot-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "pilot-user", email: "pilot@example.test" },
    }));
  }, { origin: home.origin });
  await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: { id: "pilot-space" } }));
  await page.route(`**${jobs}`, (route) => route.fulfill({ json: [] }));
  await page.goto("/staging/");
  await expect(page).toHaveURL(home.href);
  await expect(page.getByRole("heading", { name: "What do you want to clip today?" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("xoclip-hosted-home-return"))).toBeNull();

});

for (const quotaExempt of [true, false]) {
  test(`an active cloud job ${quotaExempt ? "allows the exempt admin" : "blocks a regular creator"} from making another`, async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
        access_token: "pilot-token", refresh_token: "pilot-refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: "pilot-user", email: "pilot@example.test" },
      }));
    });
    const running = { ...job, status: "running", stage: "Transcribing", progress: 0.4 };
    await page.route("**/staging/config", (route) => route.fulfill({
      json: { url: project, publishable_key: "sb_publishable_fixture" },
    }));
    await page.route("**/v1/workspaces/personal", (route) => route.fulfill({
      json: { id: "pilot-space", ...(quotaExempt ? { job_quota_exempt: true } : {}) },
    }));
    let jobOptions: unknown;
    await page.route("**/v1/workspaces/pilot-space/uploads", (route) => route.fulfill({
      json: { id: "recipe-source", status: "ready", source_seconds: 90 },
    }));
    await page.route(`**${jobs}`, (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: [running] });
      jobOptions = route.request().postDataJSON().options;
      return route.fulfill({ status: 202, json: running });
    });
    await page.route(`**${jobs}/pilot-job`, (route) => route.fulfill({ json: running }));
    await page.goto("/");
    await expect(page.getByRole("link", { name: /Transcribing/ })).toBeVisible();
    if (quotaExempt) {
      await page.getByLabel("Video files").setInputFiles({
        name: "next.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(8),
      }, { timeout: 5000 });
      await page.getByRole("button", { name: "Options" }).click();
      await page.getByRole("button", { name: "More: How many" }).click();
      await page.getByRole("button", { name: "Quick cuts" }).click();
      await page.getByRole("button", { name: "Make clips" }).click();
      await expect.poll(() => jobOptions).toMatchObject({ min_len: 10, max_len: 30, max_clips: 7 });
    } else {
      await expect(page.getByLabel("Video files")).toBeDisabled();
      await expect(page.getByRole("button", { name: "Make clips" })).toBeDisabled();
    }
  });
}

test("hosted Creator Clips uploads once and opens the saved video and clip in All videos", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
      access_token: "pilot-token", refresh_token: "pilot-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "pilot-user", email: "pilot@example.test" },
    }));
  });
  let used = 0;
  const uploads = "/v1/workspaces/pilot-space/uploads";
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: { id: "pilot-space" } }));
  await page.route("**/v1/me/processing-usage", (route) => route.fulfill({
    json: { used_seconds: used, remaining_seconds: 1200 - used, limit_seconds: 1200,
      resets_at: new Date(Date.now() + 3_600_000).toISOString() },
  }));
  const pending = { id: "source", status: "pending", part_size: 16, uploaded_parts: [] };
  let created = 0;
  let transfers = 0;
  let finalized = 0;
  await page.route(`**${uploads}`, (route) => {
    created++;
    return route.fulfill({ json: pending });
  });
  await page.route(`**${uploads}/source`, (route) => route.fulfill({ json: pending }));
  await page.route(`**${uploads}/source/parts/1`, (route) => route.fulfill({ json: { url: "/fixture-part", length: 8 } }));
  await page.route("**/fixture-part", (route) => {
    expect(route.request().method()).toBe("PUT");
    transfers++;
    return transfers === 1 ? route.abort("connectionreset") : route.fulfill({ status: 200 });
  });
  await page.route(`**${uploads}/source/finalize`, (route) => {
    finalized++;
    return route.fulfill({ json: { ...pending, status: "ready", source_seconds: 480 } });
  });
  const queued = { ...job, status: "queued", stage: "Queued", progress: 0 };
  const other = { ...job, id: "other-job", filename: "Other video.mp4", status: "failed" };
  const creatorId = "fixture-creator";
  await page.route("**/v1/workspaces/pilot-space/creators", (route) => route.fulfill({
    json: [{ id: creatorId, name: "Fixture creator", defaults: { style: "clean", max_clips: 4 } }],
  }));
  const firstPage = [job, ...Array.from({ length: 9 }, (_, index) => ({
    ...job, id: `fixture-${index}`, filename: `Creator video ${index}.mp4`,
  }))];
  await page.route(`**${jobs}?creator_id=${creatorId}`, (route) => route.fulfill({ json: submissions ? firstPage : [] }));
  await page.route(`**${jobs}?creator_id=${creatorId}&before=fixture-8`, (route) => route.fulfill({
    json: [{ ...job, id: "older-creator-job", filename: "Older creator video.mp4" }],
  }));
  let submissions = 0;
  await page.route(`**${jobs}`, (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: submissions ? [job, other] : [other] });
    expect(route.request().postDataJSON()).toMatchObject({
      source_id: "source", creator_id: creatorId, options: { style: "clean", max_clips: 5 },
    });
    submissions += 1;
    used = 480;
    return route.fulfill({ json: queued });
  });
  await page.route(`**${jobs}/pilot-job`, (route) => route.fulfill({ json: job }));
  await page.route(`**${jobs}/other-job/detail`, (route) => route.fulfill({ json: { job: other, clips: [] } }));
  await page.route(`**${jobs}/pilot-job/detail`, (route) => route.fulfill({
    json: { job, clips: [{ id: "clip01", title: "Pilot clip", start: 0, end: 5 }] },
  }));
  await page.route(`**${jobs}/pilot-job/clips/clip01/links`, (route) => route.fulfill({
    json: { preview_url: "/sample/xoclip-demo-clean.mp4", download_url: "/pilot-download" },
  }));
  await page.goto(`/creators/?id=${creatorId}`);
  await expect(page.getByText("20 min remaining today")).toBeVisible();
  await expect(page.getByRole("button", { name: "File under creator" })).toBeDisabled();
  await page.getByRole("button", { name: "List view" }).click();
  await page.getByRole("button", { name: "Options" }).click();
  await page.getByRole("button", { name: "More: How many" }).click();
  await page.getByLabel("Video files").setInputFiles({
    name: "next.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(8),
  });
  await page.getByRole("button", { name: "Make clips" }).click();
  await expect(page.locator("form.library-composer").getByRole("alert")).toContainText("Couldn’t send part 1 to storage");
  expect(submissions).toBe(0);
  await page.getByRole("button", { name: "Make clips" }).click();
  await page.locator(".saved-videos-list").getByRole("link", { name: /(?:next|pilot)\.mp4/ }).click();
  await expect(page).toHaveURL(/\/videos\/\?job=pilot-job$/);
  expect([created, transfers, finalized]).toEqual([1, 2, 1]);
  await expect(page.getByRole("button", { name: "Upload video" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "All videos", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("group", { name: "Clip layout" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "pilot.mp4" })).toBeVisible();
  await page.getByRole("button", { name: /^Open clip:/ }).click();
  await expect(page.getByRole("dialog", { name: "Pilot clip" }).getByRole("link", { name: "Download clip" }))
    .toHaveAttribute("href", "/pilot-download");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const projectDocument = await page.evaluate(() => performance.timeOrigin);
  await page.getByRole("link", { name: "Back to All videos" }).click();
  await expect(page).toHaveURL(/\/videos\/$/);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(projectDocument);
  await page.getByRole("button", { name: /Other video\.mp4/ }).click();
  await expect(page).toHaveURL(/job=other-job$/);
  await page.goBack();
  await page.getByRole("button", { name: /pilot\.mp4/ }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Open clip: Pilot clip" })).toBeVisible();
  expect(submissions).toBe(1);
  const menu = page.getByRole("button", { name: "Show the menu" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByText("12 min remaining today")).toBeVisible();
  await page.goto(`/creators/?id=${creatorId}`);
  await expect(page.getByRole("button", { name: "List view" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Load older videos" }).click();
  await expect(page.getByRole("link", { name: /Older creator video/ })).toBeVisible();
  await page.getByRole("link", { name: /pilot\.mp4/ }).click();
  await expect(page).toHaveURL(/job=pilot-job$/);
});

test("All videos loads older history without creating a job", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
      access_token: "pilot-token", refresh_token: "pilot-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "pilot-user", email: "pilot@example.test" },
    }));
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: { id: "pilot-space" } }));
  const firstPage = Array.from({ length: 10 }, (_, n) =>
    ({ ...job, id: `video-${n}`, filename: `Video ${n}.mp4`, status: "failed" }));
  await page.route(`**${jobs}`, (route) => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: firstPage });
  });
  await page.route(`**${jobs}/video-0/detail`, (route) => route.fulfill({ json: { job: firstPage[0], clips: [] } }));
  await page.route(`**${jobs}?before=video-9`, (route) => {
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    return route.fulfill({ json: [{ ...job, id: "older-video", filename: "Older video.mp4", status: "failed" }] });
  });
  await page.route(`**${jobs}/older-video/detail`, (route) => route.fulfill({
    json: { job: { ...job, id: "older-video", status: "failed" }, clips: [] },
  }));
  await page.goto("/videos/");
  await expect(page.getByRole("button", { name: /Video 9\.mp4/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Older video/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Load more videos" }).click();
  await expect(page.getByRole("button", { name: /Older video/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Load more videos" })).toHaveCount(0);
  await page.getByRole("button", { name: /Older video/ }).click();
  await expect(page.getByRole("region", { name: "Clip job" })).toBeFocused();
});

test("a direct project refresh loads clips without requesting recent videos", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
      access_token: "pilot-token", refresh_token: "pilot-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "pilot-user", email: "pilot@example.test" },
    }));
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: { id: "pilot-space" } }));
  let recentReads = 0;
  let releaseRecent!: () => void;
  const recentResponse = new Promise<void>(resolve => { releaseRecent = resolve; });
  await page.route(`**${jobs}`, async (route) => {
    recentReads += 1;
    await recentResponse;
    await route.fulfill({ json: [job] });
  });
  let linkReads = 0;
  await page.route(`**${jobs}/pilot-job/clips/*/links`, (route) => {
    linkReads += 1;
    return route.fulfill({ status: 500 });
  });
  let detailReads = 0;
  let separateReads = 0;
  await page.route(`**${jobs}/pilot-job`, (route) => {
    separateReads += 1;
    return route.fulfill({ json: job });
  });
  await page.route(`**${jobs}/pilot-job/clips`, (route) => {
    separateReads += 1;
    return route.fulfill({ json: [{ id: "clip01", title: "Pilot clip", start: 0, end: 5 }] });
  });
  let releaseDetail!: () => void;
  const detailResponse = new Promise<void>(resolve => { releaseDetail = resolve; });
  await page.route(`**${jobs}/pilot-job/detail`, async (route) => {
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    detailReads += 1;
    await detailResponse;
    await route.fulfill({ json: { job, clips: [{ id: "clip01", title: "Pilot clip", start: 0, end: 5 }] } });
  });
  try {
    await page.goto("/videos/?job=pilot-job");
    await expect(page.getByRole("status").filter({ hasText: "Loading video" })).toBeVisible();
    await expect(page.locator(".clip-loading-card").first()).toBeVisible();
    releaseDetail();
    await expect(page.getByRole("button", { name: "Open clip: Pilot clip" })).toBeVisible({ timeout: 5000 });
    await page.reload();
    await expect(page.getByRole("button", { name: "Open clip: Pilot clip" })).toBeVisible({ timeout: 5000 });
    expect(recentReads).toBe(0);
    expect(separateReads).toBe(0);
    expect(detailReads).toBe(2);
    expect(linkReads).toBe(0);
  } finally {
    releaseRecent();
    releaseDetail();
  }
});

for (const initial of ["queued", "running"] as const) {
  test(`a hosted ${initial} job can be stopped from its project`, async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
        access_token: "pilot-token", refresh_token: "pilot-refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: "pilot-user", email: "pilot@example.test" },
      }));
    });
    await page.route("**/staging/config", (route) => route.fulfill({
      json: { url: project, publishable_key: "sb_publishable_fixture" },
    }));
    await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: { id: "pilot-space" } }));
    let state: { status: string; stage: string; cancel_requested: boolean } = {
      status: initial, stage: initial === "queued" ? "Queued" : "Writing the transcript", cancel_requested: false,
    };
    let stops = 0;
    await page.route(`**${jobs}/pilot-job/detail`, (route) => route.fulfill({
      json: { job: { ...job, ...state, progress: 0.4 }, clips: [] },
    }));
    await page.route(`**${jobs}/pilot-job/cancel`, (route) => {
      expect(route.request().headers().authorization).toBe("Bearer pilot-token");
      expect(route.request().method()).toBe("POST");
      stops += 1;
      state = initial === "queued"
        ? { status: "cancelled", stage: "Cancelled", cancel_requested: true }
        : { ...state, cancel_requested: true };
      return route.fulfill({ json: { ...job, ...state, progress: 0.4 } });
    });

    await page.goto("/videos/?job=pilot-job");
    await page.getByRole("button", { name: "Stop generation", exact: true }).click();
    await expect(page.getByText("Reserved processing time still counts")).toBeVisible();
    await page.getByRole("button", { name: "Keep generating" }).click();
    expect(stops).toBe(0);
    await page.getByRole("button", { name: "Stop generation", exact: true }).click();
    await page.getByRole("button", { name: "Confirm stop" }).click();
    if (initial === "running") {
      await expect(page.getByRole("heading", { name: "Stopping generation…" })).toBeVisible();
      await page.reload();
      await expect(page.getByRole("heading", { name: "Stopping generation…" })).toBeVisible();
      state = { status: "cancelled", stage: "Cancelled", cancel_requested: true };
    }
    await expect(page.getByRole("heading", { name: "Generation cancelled" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop generation", exact: true })).toHaveCount(0);
    expect(stops).toBe(1);
  });
}

test("linked Twitch VODs preview in Creator Clips without starting a job", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
      access_token: "pilot-token", refresh_token: "pilot-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "pilot-user", email: "pilot@example.test" },
    }));
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: { id: "pilot-space" } }));
  let channel: { id: string; login: string } | null = null;
  let submissions = 0;
  const creator = () => ({ id: "creator-fixture", name: "Pilot creator", defaults: {}, twitch_channel: channel });
  const base = "/v1/workspaces/pilot-space/creators";
  await page.route(`**${base}`, (route) => route.fulfill({ json: [creator()] }));
  await page.route(`**${base}/creator-fixture/twitch-channel`, (route) => {
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    if (route.request().method() === "DELETE") channel = null;
    else {
      expect(route.request().postDataJSON().channel).toBe("fixture");
      channel = { id: "42", login: "fixture" };
    }
    return route.fulfill({ json: creator() });
  });
  await page.route(`**${jobs}**`, (route) => {
    if (route.request().method() === "POST") submissions++;
    return route.fulfill({ json: [] });
  });
  const thumbnail = "https://static-cdn.jtvnw.net/fixture/thumbnail-320x180.jpg";
  let pages = 0;
  let metadataReads = 0;
  let rangeReads = 0;
  let finishSlowPreview: () => void = () => {};
  const slowPreview = new Promise<void>((resolve) => { finishSlowPreview = resolve; });
  await page.route("https://static-cdn.jtvnw.net/fixture/**", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="purple"/></svg>' }));
  await page.route(`**${base}/creator-fixture/twitch-vods**`, (route) => {
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    expect(cursor).toBe(pages++ === 0 ? null : "page+2==");
    return route.fulfill({ json: {
      items: [{ video_id: cursor ? "12" : "10", title: cursor ? "Older archive" : "Latest archive",
        broadcaster_login: "fixture", thumbnail_url: thumbnail, created_at: "2026-12-01T10:00:00Z", duration_seconds: 300 }],
      next_cursor: cursor ? null : "page+2==",
    } });
  });
  await page.route(`**${base}/creator-fixture/twitch-vod/preview`, async (route) => {
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    const { url, source_range } = route.request().postDataJSON();
    if (source_range) {
      rangeReads++;
      expect(source_range).toEqual({ start_seconds: 45, end_seconds: 120 });
      return route.fulfill({ json: { video_id: "12", title: "Fixture replay", broadcaster_login: "fixture",
        duration_seconds: 300, source_range: { ...source_range, source_seconds: 75 } } });
    }
    metadataReads++;
    if (url.endsWith("/13")) {
      await slowPreview;
      return route.fulfill({ json: { video_id: "13", title: "Obsolete recording", broadcaster_login: "fixture", duration_seconds: 300 } });
    }
    return url.endsWith("/99")
      ? route.fulfill({ status: 422, json: { detail: "This video belongs to a different Twitch channel." } })
      : route.fulfill({ json: { video_id: "12", title: "Fixture replay", broadcaster_login: "fixture", thumbnail_url: thumbnail, duration_seconds: 300 } });
  });

  await page.goto("/creators/?id=creator-fixture&tab=setup");
  const channelField = page.getByRole("textbox", { name: "Twitch channel name or link" });
  await expect(channelField).toBeVisible();
  await expect(channelField).toHaveCSS("border-top-width", "1px");
  await expect(channelField).toHaveCSS("min-height", "44px");
  await expect(channelField).toHaveAttribute("placeholder", "e.g. https://www.twitch.tv/alois_nl");
  await channelField.fill("fixture");
  await page.getByRole("button", { name: "Connect channel" }).click();
  await expect(page.getByText("Connected to @fixture")).toBeVisible();
  await page.getByRole("link", { name: "Clips", exact: true }).click();
  const linkField = page.getByLabel("Twitch recorded video link");
  await linkField.fill("https://www.twitch.tv/videos/99");
  await expect(page.getByText("This video belongs to a different Twitch channel.")).toBeVisible();
  await linkField.fill("https://www.twitch.tv/videos/12");
  const card = page.getByRole("region", { name: "Twitch recording preview" });
  await expect(card.getByText("Fixture replay", { exact: true })).toBeVisible();
  await expect(card.locator("img")).toHaveAttribute("src", thumbnail);
  await expect(card.locator("img")).toHaveJSProperty("naturalWidth", 320);
  await expect(card.getByText("@fixture")).toBeVisible();
  await expect(card.getByText("05:00", { exact: true })).toBeVisible();
  expect(metadataReads).toBe(2);
  expect(pages).toBe(0);
  await card.getByLabel("Start time").fill("0:45");
  await card.getByLabel("End time").fill("5:01");
  await card.getByRole("button", { name: "Check range" }).click();
  await expect(card.getByRole("alert")).toContainText("End time must be within the recording");
  expect(rangeReads).toBe(0);
  await card.getByLabel("End time").fill("2:00");
  await card.getByRole("button", { name: "Check range" }).click();
  await expect(card.getByRole("status")).toContainText("Range checked. 1:15 selected.");
  expect(rangeReads).toBe(1);
  expect(submissions).toBe(0);
  await page.getByRole("button", { name: "Browse Twitch recordings" }).click();
  await expect(page.getByText("Latest archive", { exact: true })).toBeVisible();
  await expect(page.locator("time[datetime]")).toHaveCount(1);
  await page.getByRole("button", { name: "Load more recordings" }).click();
  await expect(page.getByText("Latest archive", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Older archive/ }).click();
  await expect(linkField).toHaveValue("https://www.twitch.tv/videos/12");
  await expect(card.getByText("Older archive", { exact: true })).toBeVisible();
  await expect(card.getByLabel("Start time")).toHaveValue("0:00");
  await expect(card.getByText("Range checked", { exact: false })).toHaveCount(0);
  await expect(card.locator("img")).toHaveAttribute("src", thumbnail);
  expect(metadataReads).toBe(2);
  await page.getByRole("button", { name: "Remove Twitch recording" }).click();
  await expect(card).toHaveCount(0);
  await expect(linkField).toHaveValue("");
  await linkField.fill("https://www.twitch.tv/videos/13");
  await expect.poll(() => metadataReads).toBe(3);
  await linkField.fill("");
  finishSlowPreview();
  await expect(page.getByText("Finding Twitch recording…")).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Load more recordings" })).toHaveCount(0);
  expect(pages).toBe(2);
  await expect(page.getByRole("button", { name: "Make clips" })).toBeDisabled();
  expect(submissions).toBe(0);
  await page.getByRole("link", { name: "Setup", exact: true }).click();
  await page.getByRole("button", { name: "Remove channel" }).click();
  await expect(page.getByRole("button", { name: "Connect channel" })).toBeVisible();
});

test("hosted AI Settings checks the recorded worker without Studio", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
      access_token: "pilot-token", refresh_token: "pilot-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "operator", email: "pilot@example.test" },
    }));
  });
  const studioRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    studioRequests.push(route.request().url());
    return route.abort();
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route("**/v1/me/profile", (route) => route.fulfill({
    json: { id: "operator", email: "pilot@example.test" },
  }));
  const ai = { ready: true, provider: "OpenRouter", models: ["fixture-model"], tested_model: null };
  let ready = false;
  await page.route("**/v1/ops/recorded-ai", (route) => {
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    return route.fulfill({ json: ready ? ai : { ready: false, provider: "", models: [], tested_model: null } });
  });
  let calls = 0;
  await page.route("**/v1/ops/recorded-ai/test", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    return ++calls === 1 ? route.fulfill({ json: { ...ai, tested_model: "fixture-model" } })
      : route.fulfill({ status: 503, json: { detail: "Couldn’t check the recorded AI worker. Try again." } });
  });
  let catalogCalls = 0;
  await page.route("**/v1/ops/recorded-ai/models", (route) => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    catalogCalls++;
    if (catalogCalls === 1) return route.fulfill({ status: 503,
      json: { detail: "Couldn’t find models from the configured provider." } });
    return route.fulfill({ json: { models: catalogCalls === 2 ? [] : ["fixture-model", "nvidia/another-model"] } });
  });
  let candidateCalls = 0;
  let saves = 0;
  await page.route("**/v1/ops/recorded-ai/default", (route) => {
    expect(route.request().method()).toBe("PUT");
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    expect(route.request().postDataJSON()).toEqual({ test_id: "fixture-test-id" });
    saves++;
    return route.fulfill({ json: { model: "nvidia/another-model" } });
  });
  await page.route("**/v1/ops/recorded-ai/test-candidate", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    const { model } = route.request().postDataJSON();
    if (model === "fixture-model") {
      return route.fulfill({ json: { start: 2, end: 18, score: 80, provider_latency_ms: 687, test_id: "other-test-id" } });
    }
    expect(model).toBe("nvidia/another-model");
    return ++candidateCalls === 1 ? route.fulfill({ json: { start: 2, end: 18, score: 83, provider_latency_ms: 2417, test_id: "fixture-test-id" } })
      : route.fulfill({ status: 422, json: { detail: "The model did not return a usable clip." } });
  });
  await page.goto("/settings/profile/");
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: /^AI/ }).click();
  await expect(page.getByText("The recorded worker has no AI provider configured.", { exact: false })).toBeVisible();
  expect(calls).toBe(0);
  ready = true;
  await page.reload();
  await expect(page.getByText("OpenRouter", { exact: true })).toBeVisible();
  expect(catalogCalls).toBe(0);
  await page.getByRole("button", { name: "Find models" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t find models" })).toBeVisible();
  await page.getByRole("button", { name: "Find models" }).click();
  await expect(page.getByText("The provider returned no models.")).toBeVisible();
  await page.getByRole("button", { name: "Refresh models" }).click();
  await expect(page.getByRole("list", { name: "Model results" }).getByRole("listitem")).toHaveCount(2);
  await page.getByRole("searchbox", { name: "Search models" }).fill("NVIDIA");
  await expect(page.getByRole("list", { name: "Model results" })).toHaveText("nvidia/another-model");
  await expect(page.getByRole("button", { name: "Save as default" })).toHaveCount(0);
  await page.getByRole("radio", { name: "nvidia/another-model" }).check();
  await page.getByRole("button", { name: "Test selected model" }).click();
  await expect(page.getByText("Passed in 2.4 s. The model found a clip from 2s to 18s and scored it 83/100.")).toBeVisible();
  await expect(page.getByText("fixture-model", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save as default" }).click();
  await expect(page.locator("dd").filter({ hasText: "nvidia/another-model" })).toBeVisible();
  await expect(page.getByText("Saved nvidia/another-model as the default for new jobs.")).toBeVisible();
  expect(saves).toBe(1);
  await page.getByRole("button", { name: "Test selected model" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The model did not return a usable clip." })).toBeVisible();
  expect(candidateCalls).toBe(2);
  await page.getByRole("searchbox", { name: "Search models" }).clear();
  await page.getByRole("radio", { name: "fixture-model" }).check();
  await page.getByRole("button", { name: "Test selected model" }).click();
  await expect(page.getByText("Last pass 687 ms")).toBeVisible();
  await expect(page.getByText("Last pass 2.4 s")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search models" }).fill("no matches");
  await expect(page.getByText("No models match your search.")).toBeVisible();
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText("fixture-model answered.")).toBeVisible();
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t check the recorded AI worker" })).toBeVisible();
  expect(calls).toBe(2);
  expect(studioRequests).toEqual([]);
});

test("Creator Activity shows scoped recorded jobs and loads older entries", async ({ page }) => {
  const creatorId = "activity-creator";
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-home-fixture-auth-token", JSON.stringify({
      access_token: "pilot-token", refresh_token: "pilot-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "pilot", email: "pilot@example.test" },
    }));
  });
  const studioRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    studioRequests.push(route.request().url());
    return route.abort();
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture", hosted: true },
  }));
  await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: { id: "pilot-space" } }));
  await page.route("**/v1/workspaces/pilot-space/creators", (route) => route.fulfill({
    json: [{ id: creatorId, name: "Activity creator", defaults: {} }, { id: "empty", name: "Empty creator", defaults: {} }],
  }));
  const base = { ...job, created_at: "2026-12-01T10:00:00Z", clip_count: 0 };
  const pageOne = [
    { ...base, id: "ready", filename: "Ready.mp4", clip_count: 2, attempt_count: 2 },
    { ...base, id: "no-clips", filename: "Quiet.mp4" },
    { ...base, id: "cancelled", filename: "Stopped.mp4", status: "cancelled" },
    ...Array.from({ length: 7 }, (_, index) => ({ ...base, id: `failed-${index}`, filename: `Failed ${index}.mp4`, status: "failed" })),
  ];
  let fail = true;
  await page.route(`**${jobs}?creator_id=**`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(route.request().headers().authorization).toBe("Bearer pilot-token");
    if (params.get("creator_id") === "empty") return route.fulfill({ json: [] });
    expect(params.get("creator_id")).toBe(creatorId);
    if (params.has("before")) {
      expect(params.get("before")).toBe("failed-6");
      return route.fulfill({ json: [pageOne[0], { ...base, id: "older", filename: "Older.mp4" }] });
    }
    if (fail) {
      fail = false;
      return route.fulfill({ status: 502 });
    }
    return route.fulfill({ json: pageOne });
  });

  await page.goto(`/creators/?id=${creatorId}&tab=activity`);
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t load creator activity" })).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("link", { name: "Activity (10)" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ready.mp4" })).toHaveAttribute("href", "/videos/?job=ready");
  await expect(page.getByText("2 clips ready · 2 attempts")).toBeVisible();
  await expect(page.getByText("Finished with no clips").first()).toBeVisible();
  await expect(page.getByText("Generation stopped")).toBeVisible();
  await page.getByRole("button", { name: "Load older activity" }).click();
  await expect(page.getByRole("link", { name: "Older.mp4" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ready.mp4" })).toHaveCount(1);
  await page.reload();
  await expect(page.getByRole("link", { name: "Ready.mp4" })).toBeVisible();
  await page.goto("/creators/?id=empty&tab=activity");
  await expect(page.getByText("Nothing has happened yet")).toBeVisible();
  await expect(page.getByRole("link", { name: "Ready.mp4" })).toHaveCount(0);
  expect(studioRequests).toEqual([]);
});
