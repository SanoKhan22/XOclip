import { expect, test } from "@playwright/test";

/**
 * The whole Twitch path in a real browser: preview → fetch → make clips.
 *
 * Written because the owner could not make clips and the production API log showed **no `POST /twitch-vod/jobs`
 * and no `POST /jobs` at all** — the request never left the page. A mocked API lets every state be forced, so
 * the card is tested where it actually failed rather than only in unit tests of its decision rules.
 */

const PROJECT = "https://xoclip-twitch-fixture.supabase.co";
const REF = "xoclip-twitch-fixture";
const W = "space-1", C = "creator-1";
const VOD = "https://www.twitch.tv/videos/123456789";

async function signIn(page: import("@playwright/test").Page) {
  await page.addInitScript((ref: string) => {
    sessionStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify({
      access_token: "fixture-token", refresh_token: "r",
      expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "fixture-owner", email: "f@example.test" },
    }));
  }, REF);
}

/** Records every write the page attempts, so "nothing was sent" is observable rather than inferred. */
async function mockApi(page: import("@playwright/test").Page, sent: string[], status: (videoId: string) => object) {
  await page.route("**/staging/config", (r) => r.fulfill({ json: { url: PROJECT, publishable_key: "sb_publishable_fixture" } }));
  await page.route(PROJECT + "/auth/v1/**", (r) => r.fulfill({
    json: { id: "fixture-owner", email: "f@example.test" }, headers: { "access-control-allow-origin": "*" },
  }));
  await page.route((u) => u.pathname.startsWith("/v1/"), async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname, method = route.request().method();
    if (method !== "GET") sent.push(`${method} ${p}`);
    if (p === "/v1/workspaces/personal") return route.fulfill({ json: { id: W } });
    if (p === "/v1/me/processing-usage") return route.fulfill({ json: {
      remaining_seconds: 1200, used_seconds: 300, resets_at: "2026-12-08T00:00:00Z" } });
    if (p === "/v1/me/bootstrap") return route.fulfill({ json: { workspace: { id: W, job_quota_exempt: false },
      jobs: [], next_cursor: null, favourites: [], detail: null } });
    if (p.endsWith(`/creators`)) return route.fulfill({ json: [
      { id: C, name: "Creator", twitch_channel: { id: "1", login: "creator" } }] });
    if (p.endsWith(`/creators/${C}`)) return route.fulfill({ json: {
      id: C, name: "Creator", twitch_channel: { id: "1", login: "creator" } } });
    if (p.endsWith("/twitch-vod/preview")) {
      // Echo the id from the pasted URL. A fixed id made a two-recording test unable to tell which one the card
      // was polling, so it passed regardless of the bug it was meant to catch.
      let body: Record<string, string> = {};
      try { body = JSON.parse(route.request().postData() || "{}"); } catch { body = {}; }
      const vid = (body.url || "").match(/videos\/(\d+)/)?.[1] || "123456789";
      return route.fulfill({ json: {
        video_id: vid, title: "Sunday stream", broadcaster_login: "creator",
        duration_seconds: 3600, thumbnail_url: "/xoclip-mark.svg" } });
    }
    if (p.endsWith("/twitch-vod/status")) {
      const vid = url.searchParams.get("video_id") || "";
      return route.fulfill({ json: status(vid) });
    }
    if (p.endsWith("/twitch-vods")) return route.fulfill({ json: { items: [
      { video_id: "111", title: "First recording", broadcaster_login: "creator", duration_seconds: 3600,
        created_at: "2026-12-06T00:00:00Z", thumbnail_url: "/xoclip-mark.svg" },
      { video_id: "222", title: "Second recording", broadcaster_login: "creator", duration_seconds: 3600,
        created_at: "2026-12-03T00:00:00Z", thumbnail_url: "/xoclip-mark.svg" },
    ], next_cursor: null } });
    if (p.endsWith("/twitch-vod/jobs")) return route.fulfill({ status: 202, json: {
      id: "s1", status: "pending", source_kind: "twitch_vod", source_ref: "123", source_seconds: null } });
    if (p.endsWith("/jobs") && method === "POST") return route.fulfill({ status: 201, json: { id: "job-1", status: "queued" } });
    return route.fulfill({ json: {} });
  });
}

test("a ready recording offers Make clips and it submits a job", async ({ page }) => {
  const sent: string[] = [];
  await signIn(page);
  await mockApi(page, sent, () => ({ state: "ready", source_id: "src-1" }));
  await page.goto(`/creators/?id=${C}`);
  await page.getByLabel("Twitch recorded video link").fill(VOD);

  const card = page.getByRole("region", { name: "Twitch recording preview" });
  // Ready is announced in the card, and exactly one Make clips control exists - the composer's.
  await expect(card.getByText(/Ready\. Press/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Make clips" })).toHaveCount(1);
  await page.getByRole("button", { name: "Make clips" }).click();
  await expect.poll(() => sent.filter((s) => s.endsWith("/jobs") && !s.includes("twitch-vod"))).toHaveLength(1);
});

function cardOf(page: import("@playwright/test").Page) {
  return page.getByRole("region", { name: "Twitch recording preview" });
}

test("a pending fetch shows progress and offers no Make clips", async ({ page }) => {
  const sent: string[] = [];
  await signIn(page);
  await mockApi(page, sent, () => ({ state: "pending", source_id: "src-1" }));
  await page.goto(`/creators/?id=${C}`);
  await page.getByLabel("Twitch recorded video link").fill(VOD);
  await expect(page.getByText(/Fetching from Twitch/i).first()).toBeVisible();
  await expect(cardOf(page).getByText(/Ready\. Press/i)).toHaveCount(0);
});

test("an empty state submits the fetch and sends the recording", async ({ page }) => {
  const sent: string[] = [];
  await signIn(page);
  await mockApi(page, sent, () => ({ state: "empty" }));
  await page.goto(`/creators/?id=${C}`);
  await page.getByLabel("Twitch recorded video link").fill(VOD);

  await page.getByRole("button", { name: "Fetch from Twitch" }).click();
  await expect.poll(() => sent.filter((s) => s.endsWith("/twitch-vod/jobs"))).toHaveLength(1);
});

test("after a fetch starts the card does not offer to fetch again", async ({ page }) => {
  // The exact defect the owner saw: the submit returned `status`, the card read `state`, so it fell through to
  // "start a fetch" and kept showing Fetch from Twitch while a download was already running.
  const sent: string[] = [];
  await signIn(page);
  await mockApi(page, sent, () =>
    sent.some((x) => x.endsWith("/twitch-vod/jobs")) ? { state: "pending", source_id: "src-1" } : { state: "empty" });
  await page.goto(`/creators/?id=${C}`);
  await page.getByLabel("Twitch recorded video link").fill(VOD);

  const card = page.getByRole("region", { name: "Twitch recording preview" });
  await card.getByRole("button", { name: "Fetch from Twitch" }).click();
  await expect.poll(() => sent.filter((s) => s.endsWith("/twitch-vod/jobs"))).toHaveLength(1);
  await expect(card.getByRole("button", { name: "Fetch from Twitch" })).toHaveCount(0);
  await expect(card.getByText(/Fetching from Twitch/i).first()).toBeVisible();
});

test("a browsed recording that becomes ready is noticed by the card", async ({ page }) => {
  // The owner's report: after browsing a recording and pressing Fetch, the card stayed on "Fetching from
  // Twitch…" while the source had already become ready in the database. The status poll's effect keyed only on
  // `video_id`, so pressing Fetch never re-armed it - no poll was ever scheduled, and the card could not learn
  // that the download had finished. This drives the transition the poll exists to catch.
  const sent: string[] = [];
  await signIn(page);
  let polls = 0;
  await mockApi(page, sent, () =>
    sent.some((x) => x.endsWith("/twitch-vod/jobs")) && ++polls >= 1
      ? { state: "ready", source_id: "src-1" }
      : sent.some((x) => x.endsWith("/twitch-vod/jobs")) ? { state: "pending", source_id: "src-1" } : { state: "empty" });
  await page.goto(`/creators/?id=${C}`);
  await page.getByLabel("Twitch recorded video link").fill(VOD);

  const card = page.getByRole("region", { name: "Twitch recording preview" });
  await card.getByRole("button", { name: "Fetch from Twitch" }).click();

  // The card must move off "fetching" on its own, without a reload.
  await expect(card.getByText(/Ready\. Press/i)).toBeVisible({ timeout: 20_000 });
  await expect(card.getByText(/Fetching from Twitch/i)).toHaveCount(0);
});

test("picking a browsed recording does not adopt another recording's acquisition", async ({ page }) => {
  // Regression guard for the card reading `draft.recording` while the poll read `result` only.
  //
  // HONEST LIMIT: this case also passes against the unfixed code (verified by mutation), because `changeDraft`
  // clears `result` when a browsed recording is chosen, so the stale-id path is not reachable through this
  // sequence. It guards the invariant - the card never shows another recording's acquisition - but it is NOT
  // the proof that the reported symptom is fixed. The live browse-and-fetch run recorded in docs/DEBUG_AUDIT.md
  // is that proof.
  const sent: string[] = [];
  await signIn(page);
  await mockApi(page, sent, (videoId) => (videoId === "111"
    ? { state: "ready", source_id: "src-first" }
    : { state: "empty" }));
  await page.goto(`/creators/?id=${C}`);

  // Preview recording 111 and let the poll settle it as `ready` BEFORE choosing 222. That ordering is what the
  // real failure had: the previous recording was already acquired, so a stale poll had a `ready` state to adopt.
  await page.getByLabel("Twitch recorded video link").fill("https://www.twitch.tv/videos/111");
  const cardFirst = page.getByRole("region", { name: "Twitch recording preview" });
  await expect(cardFirst.getByText(/Ready\. Press/i)).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: "Browse recordings" }).click();
  await page.getByRole("button", { name: /Second recording/ }).click();

  const card = page.getByRole("region", { name: "Twitch recording preview" });
  // The chosen recording is fresh, so the card must offer a fetch - not inherit ready state from 111.
  await expect(card.getByRole("button", { name: "Fetch from Twitch" })).toBeVisible();
  await expect(card.getByText(/Ready\. Press/i)).toHaveCount(0);
});
