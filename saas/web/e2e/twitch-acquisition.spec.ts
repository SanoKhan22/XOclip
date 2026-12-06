import { expect, test } from "@playwright/test";

/**
 * The Twitch acquisition card, rendered (Goals.md G1.3 D5).
 *
 * This closes the gap recorded in PROGRESS.md: the decision logic was tested in Node and the markup was not
 * tested at all. The API is mocked here, so no signed-in session is needed — the card is the part a creator
 * sees, and it must be right in every state they can meet.
 *
 * The failure this guards against is a card that looks right and does the wrong thing: offering a second
 * submit while a download runs, or leaving no way forward after a failure.
 */

const WORKSPACE = "space-1";
const CREATOR = "creator-1";

const preview = {
  video_id: "123456789",
  title: "Sunday stream highlights",
  broadcaster_login: "creator",
  thumbnail_url: "/xoclip-mark.svg",
  duration_seconds: 3600,
};

async function signIn(page: import("@playwright/test").Page) {
  // The Supabase client stores its session under `sb-<project-ref>-auth-token`; a made-up key would leave the
  // card signed out and the test would pass while asserting nothing.
  await page.addInitScript((ref: string) => {
    sessionStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-owner", email: "fixture@example.test" },
    }));
  }, REF);
}

const PROJECT = "https://xoclip-twitch-fixture.supabase.co";
const REF = "xoclip-twitch-fixture";

async function mockApi(page: import("@playwright/test").Page, acquisition: (url: URL) => object) {
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: PROJECT, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route(PROJECT + "/auth/v1/**", (route) => route.fulfill({
    json: { id: "fixture-owner", email: "fixture@example.test" },
    headers: { "access-control-allow-origin": "*" },
  }));
  await page.route((url) => url.pathname.startsWith("/v1/"), async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: WORKSPACE } });
    if (path === "/v1/me/bootstrap") {
      return route.fulfill({ json: { workspace: { id: WORKSPACE, job_quota_exempt: false }, jobs: [],
        next_cursor: null, favourites: [], detail: null } });
    }
    if (path === `/v1/workspaces/${WORKSPACE}/creators`) {
      return route.fulfill({ json: [{ id: CREATOR, name: "Creator", twitch_channel: { id: "1", login: "creator" } }] });
    }
    if (path.endsWith("/twitch-vod/preview")) {
      const body = route.request().postData() ?? "";
      const asked = /"start_seconds":(\d+)/.exec(body);
      // Echo a verified span only when the request carried a range, which is what the real endpoint does.
      return route.fulfill({ json: asked ? { ...preview, source_range: { source_seconds: 600 } } : preview });
    }
    if (path.endsWith("/twitch-vod/jobs")) return route.fulfill({ status: 202, json: acquisition(url) });
    if (path.endsWith("/twitch-vod/status")) return route.fulfill({ json: acquisition(url) });
    if (path.endsWith("/bootstrap")) return route.fulfill({ json: { jobs: [], limits: {}, needsJobs: true } });
    return route.fulfill({ json: {} });
  });
}

test("a checked range is what gets submitted", async ({ page }) => {
  // The defect this pins: the card confirmed a range and then sent the whole recording. It shares `mockApi` so
  // the auth and bootstrap wiring cannot drift from the other cases.
  await signIn(page);
  const bodies: string[] = [];
  await mockApi(page, (url) => {
    if (url.pathname.endsWith("/twitch-vod/jobs")) return { id: "s1", status: "pending", source_kind: "twitch_vod" };
    return { state: "empty" };
  });
  await page.route((url) => url.pathname.endsWith("/twitch-vod/jobs"), async (route) => {
    bodies.push(route.request().postData() ?? "");
    await route.fallback();
  });

  await page.goto("/creators/?id=" + CREATOR);
  await page.getByLabel("Twitch recorded video link").fill("https://www.twitch.tv/videos/123456789");
  await page.getByLabel("Start time").fill("0:00");
  await page.getByLabel("End time").fill("10:00");
  await page.getByRole("button", { name: /check/i }).click();
  await expect(page.getByText(/Range checked/i)).toBeVisible();

  await page.getByRole("button", { name: "Fetch from Twitch" }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toContain("source_range");
  expect(bodies[0]).toContain("600");
});

test("the card shows progress and cannot be submitted twice", async ({ page }) => {
  await signIn(page);
  await mockApi(page, () => ({ id: "s1", status: "pending", state: "pending", source_kind: "twitch_vod" }));
  await page.goto("/creators/?id=" + CREATOR);
  await page.getByLabel("Twitch recorded video link").fill("https://www.twitch.tv/videos/123456789");

  // While fetching there must be no submit control at all: a second click would start a second download.
  await expect(page.getByText(/Fetching from Twitch/i).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Fetch from Twitch" })).toHaveCount(0);
});

test("a failed acquisition offers a retry and says why", async ({ page }) => {
  await signIn(page);
  await mockApi(page, () => ({
    state: "failed", id: "s1", retryable: true,
    reason: "This recording could not be fetched from Twitch. Try again, or upload an MP4 instead.",
  }));
  await page.goto("/creators/?id=" + CREATOR);
  await page.getByLabel("Twitch recorded video link").fill("https://www.twitch.tv/videos/123456789");

  await expect(page.getByRole("region", { name: "Twitch recording preview" })
    .getByRole("alert").filter({ hasText: /could not be fetched/i })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try fetching again" })).toBeEnabled();
});

test("nothing started shows the submit and no error", async ({ page }) => {
  await signIn(page);
  await mockApi(page, () => ({ state: "empty" }));
  await page.goto("/creators/?id=" + CREATOR);
  await page.getByLabel("Twitch recorded video link").fill("https://www.twitch.tv/videos/123456789");

  await expect(page.getByRole("button", { name: "Fetch from Twitch" })).toBeEnabled();
  // Scoped to the card: Next.js keeps a route announcer with role="alert" on every page.
  await expect(page.getByRole("region", { name: "Twitch recording preview" })
    .getByRole("alert")).toHaveCount(0);
});
