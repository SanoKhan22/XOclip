import { expect, test } from "@playwright/test";

const jobId = "043b2493-bde7-4c9e-8802-240cd4498640";

test("staging operators can pause admission and inspect a failed attempt", async ({ page }) => {
  let paused = false;
  let queueRequests = 0;
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-ops-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "operator-user", email: "fixture@example.test" },
    }));
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: "https://xoclip-ops-fixture.supabase.co", publishable_key: "sb_publishable_fixture" },
  }));
  await page.route("**/v1/ops/admission", (route) => {
    expect(route.request().headers().authorization).toBe("Bearer fixture-token");
    if (route.request().method() === "PUT") paused = route.request().postDataJSON().paused;
    return route.fulfill({ json: { paused } });
  });
  await page.route("**/v1/ops/queue", (route) => {
    expect(route.request().headers().authorization).toBe("Bearer fixture-token");
    queueRequests++;
    if (queueRequests === 2) return route.fulfill({ status: 503, json: { detail: "Queue temporarily unavailable." } });
    return route.fulfill({ json: queueRequests === 3
      ? { queued: 0, running: 0, oldest_queued_seconds: null, failures: [] }
      : { queued: 2, running: 1, oldest_queued_seconds: 90,
        failures: [{ job_id: jobId, attempt_id: "fixture-attempt", stage: "Render failed", category: "render" }] },
    });
  });
  await page.route(`**/v1/ops/jobs/${jobId}`, (route) => route.fulfill({
    json: {
      id: jobId, status: "failed", stage: "Render failed", progress: 0.6,
      attempts: [{ id: "fixture-attempt", attempt_no: 1, status: "failed", lease_expires_at: null }],
    },
  }));

  await page.goto("/staging/ops/");
  const queue = page.getByRole("region", { name: "Recorded job queue" });
  await expect(queue.getByText("1 min 30 sec")).toBeVisible();
  await queue.getByRole("button", { name: "Inspect failed job" }).click();
  await expect(page.getByRole("region", { name: "Job result" })).toContainText("fixture-attempt");
  await queue.getByRole("button", { name: "Refresh queue" }).click();
  await expect(queue.getByRole("alert")).toContainText("Queue temporarily unavailable");
  await queue.getByRole("button", { name: "Refresh queue" }).click();
  await expect(queue.getByText("No failed jobs in this window.")).toBeVisible();
  await page.getByRole("button", { name: "Pause new jobs", exact: true }).click();
  await expect(page.getByText("New jobs are paused.", { exact: true })).toBeVisible();
  expect(paused).toBe(true);
  await page.reload();
  await expect(page.getByText("New jobs are paused.", { exact: true })).toBeVisible();
  await page.getByLabel("Job ID").fill(jobId);
  await page.getByRole("button", { name: "Find job" }).click();
  await expect(page.getByRole("region", { name: "Job result" })).toContainText("fixture-attempt");
  await page.getByRole("button", { name: "Resume new jobs" }).click();
  await expect(page.getByText("Accepting new jobs.", { exact: true })).toBeVisible();
  expect(paused).toBe(false);
});
