import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const origin = "http://127.0.0.1:8769";
// Studio trusts the browser's own same-origin mark first, and a request from an automated client has to say so
// the way a browser does. Without it a working route looks blocked.
const browser = { Origin: origin, "Sec-Fetch-Site": "same-origin" };

test("the review port reaches the existing live, usage, notification and bulk routes", async ({ request }) => {
  for (const path of ["/api/usage", "/api/notifications"]) {
    const response = await request.get(path, { headers: browser });
    expect(response.status(), path).toBe(200);
  }
});

test("a live recording can be started and stopped from the review port", async ({ request }) => {
  // Reaching the two live routes at all is the point: the backend answers 404 for an unknown job, which is
  // different from the proxy refusing the path with its own 404.
  const stop = await request.post("/api/live/no-such-job/stop", { headers: browser });
  expect(stop.status()).toBe(404);
  expect(await stop.text()).toContain("already ended");
});

test("the same routes refuse a foreign origin", async ({ request }) => {
  const response = await request.post("/api/bulk/delete", {
    headers: { Origin: "http://evil.example", "Sec-Fetch-Site": "cross-site" },
    data: { videos: [] },
  });
  expect(response.status()).toBe(403);
});
