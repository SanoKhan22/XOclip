import { expect, test } from "@playwright/test";

/**
 * Job progress arrives over one held connection, not a poll every few seconds.
 *
 * Every poll pays a TLS handshake, an auth check and a proxy round trip; at scale that traffic, not the rendering,
 * is what saturates the dashboard. These cases count actual requests: a running job must be opened once and then
 * left alone, and the polled status route must not be hit at all while the stream is healthy.
 *
 * The last case is the important one: when streaming is unavailable the screen must still update, by falling back
 * to the polling it shipped with. A dashboard that stops updating because an optimisation failed is worse than a
 * dashboard that is merely slower.
 */

const project = "https://xoclip-events-fixture.supabase.co";
const workspace = { id: "events-space", job_quota_exempt: false };
const jobId = "33333333-3333-4333-8333-333333333333";

const runningJob = {
  id: jobId,
  source_id: "44444444-4444-4444-8444-444444444444",
  filename: "Slow video.mp4",
  status: "running",
  stage: "Finding the best moments",
  progress: 0.4,
  clip_count: 0,
  pos_in_queue: null,
  created_at: "2026-12-06T04:00:00Z",
  cancel_requested: false,
};

test.skip(process.env.XOCLIP_TEST_HOSTED_HOME !== "1", "Requires the hosted pilot dashboard build.");

async function seed(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-events-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token",
      refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "events-owner", email: "fixture@example.test" },
    }));
  });
  await page.route("**/staging/config", (route) => route.fulfill({ json: { url: project, publishable_key: "fixture" } }));
  await page.route("**/v1/me/bootstrap*", (route) =>
    route.fulfill({ json: { workspace, jobs: [runningJob], favourites: [], next_cursor: null, detail: null } }));
  await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: workspace }));
}

test("a running job is watched over one held connection and is not polled", async ({ page }) => {
  await seed(page);
  const streams: string[] = [];
  const polls: string[] = [];

  await page.route(`**/v1/workspaces/*/jobs/${jobId}/events`, async (route) => {
    streams.push(route.request().url());
    // One status frame, then hold the connection open the way a real running job does.
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" },
      body: `event: status\ndata: ${JSON.stringify({ ...runningJob, stage: "Writing the transcript", progress: 0.62 })}\n\n`,
    });
  });
  await page.route(`**/v1/workspaces/*/jobs/${jobId}`, async (route) => {
    polls.push(route.request().url());
    await route.fulfill({ json: runningJob });
  });

  await page.goto("/");
  await expect(page.getByText("Writing the transcript")).toBeVisible({ timeout: 15_000 });

  // Give the poll interval (3 s) time to fire if the fallback were wrongly active.
  await page.waitForTimeout(7_000);

  expect(streams.length, "one stream opened for the active job").toBeGreaterThanOrEqual(1);
  expect(streams.length, "the job is not streamed repeatedly").toBeLessThanOrEqual(2);
  expect(polls.length, "the polled status route is not used while streaming works").toBe(0);
});

test("a browser that cannot stream still updates by polling", async ({ page }) => {
  await seed(page);
  // The realistic failure: the browser supports streaming but the endpoint does not answer it. Deleting
  // TextDecoder would prove nothing -- it breaks the whole page, not the stream.
  let polls = 0;
  await page.route(`**/v1/workspaces/*/jobs/${jobId}/events`, (route) =>
    route.fulfill({ status: 503, body: "" }));
  await page.route(`**/v1/workspaces/*/jobs/${jobId}`, async (route) => {
    polls += 1;
    await route.fulfill({ json: { ...runningJob, stage: polls > 1 ? "Finishing the clips" : "Finding the best moments" } });
  });

  await page.goto("/");
  await expect(page.getByText("Finding the best moments")).toBeVisible({ timeout: 15_000 });
  // The fallback polls every 3 s; one interval is enough to prove it is alive.
  await expect(page.getByText("Finishing the clips")).toBeVisible({ timeout: 15_000 });
  expect(polls, "the fallback polled after the first read").toBeGreaterThan(1);
});
