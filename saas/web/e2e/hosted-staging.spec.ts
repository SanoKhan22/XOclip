import { expect, test } from "@playwright/test";

const project = "https://xoclip-staging-fixture.supabase.co";
const uploadPath = "/v1/workspaces/workspace/uploads/upload";
const jobPath = "/v1/workspaces/workspace/jobs/job";

const entryPoints = process.env.XOCLIP_TEST_HOSTED_HOME === "1"
  ? { staging: "/staging/", "hosted Home": "/" }
  : {};

for (const [label, entry] of Object.entries(entryPoints)) {
  test(`${label} resumes a failed upload part and opens a published clip`, async ({ page }) => {
    const partRequests: string[] = [];
    let secondAttempt = 0;
    let admitted = 0;
    let complete = false;
    await page.addInitScript(() => {
      sessionStorage.setItem("sb-xoclip-staging-fixture-auth-token", JSON.stringify({
        access_token: "fixture-token", refresh_token: "fixture-refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: "fixture-user", email: "fixture@example.test" },
      }));
    });
    await page.route("**/staging/config", (route) => route.fulfill({
      json: { url: project, publishable_key: "sb_publishable_fixture" },
    }));
    await page.route("**/v1/workspaces/personal", (route) => route.fulfill({ json: { id: "workspace" } }));
    await page.route("**/v1/workspaces/workspace/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      const upload = { id: "upload", part_size: 4, status: "pending", uploaded_parts: [] };
      const job = complete
        ? { id: "job", status: "done", stage: "Ready", progress: 1 }
        : { id: "job", status: "running", stage: "Transcribing", progress: 0.4 };
      if (path === "/v1/workspaces/workspace/uploads") return route.fulfill({ json: upload });
      if (path === uploadPath) return route.fulfill({ json: { ...upload, uploaded_parts: [1] } });
      if (path.startsWith(`${uploadPath}/parts/`)) {
        const part = path.split("/").at(-1)!;
        return route.fulfill({ json: { url: `/${part}.staging-test-part`, length: 4 } });
      }
      if (path.endsWith("/finalize")) return route.fulfill({ json: { ...upload, status: "ready" } });
      if (path === "/v1/workspaces/workspace/jobs") {
        if (route.request().method() === "GET") {
          return route.fulfill({ json: admitted ? [{ ...job, filename: "fixture.mp4" }] : [] });
        }
        expect(route.request().headers()["idempotency-key"]).toBeTruthy();
        admitted++;
        return route.fulfill({ json: { ...job, status: "queued", stage: "Waiting for a worker" } });
      }
      if (path.endsWith("/library")) return route.fulfill({ json: { favourites: [], collections: [] } });
      if (path.endsWith("/clip-options")) return route.fulfill({ json: { available: true, styles: {}, layouts: {} } });
      if (path.endsWith("/remakes")) return route.fulfill({ json: null });
      if (path === jobPath) return route.fulfill({ json: job });
      if (path === jobPath + "/detail") return route.fulfill({
        json: { job, clips: complete ? [{ id: "clip01", title: "Test clip", start: 0, end: 5 }] : [] },
      });
      if (path.endsWith("/clips")) return route.fulfill({ json: [{ id: "clip01", title: "Test clip", start: 0, end: 5 }] });
      return route.fulfill({ json: { preview_url: "/sample/xoclip-demo-clean.mp4", download_url: "/fixture-download" } });
    });
    await page.route("**/sample/xoclip-demo-clean.mp4", (route) => route.fulfill({
      path: "public/sample/xoclip-demo-clean.mp4", contentType: "video/mp4",
    }));
    await page.route("**/*.staging-test-part", (route) => {
      const part = new URL(route.request().url()).pathname;
      partRequests.push(part);
      return route.fulfill({ status: part.startsWith("/2") && ++secondAttempt === 1 ? 503 : 200 });
    });

    await page.goto(entry);
    if (entry === "/staging/") await expect(page).toHaveURL(new URL("/", page.url()).href);
    await expect(page.getByRole("button", { name: "Upload video" })).toBeEnabled();
    await page.getByLabel("Video files").setInputFiles({ name: "fixture.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(8) });
    await page.getByRole("button", { name: "Make clips" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Upload part 2 failed (503).");
    expect(admitted).toBe(0);
    await page.getByRole("button", { name: "Make clips" }).click();
    await expect(page.getByRole("heading", { name: "Transcribing", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Transcribing", exact: true })).toBeVisible();
    expect(admitted).toBe(1);
    complete = true;
    await expect(page.getByRole("button", { name: "Open clip: Test clip" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Open clip: Test clip" })).toBeVisible();
    expect(admitted).toBe(1);
    expect(partRequests).toEqual(["/1.staging-test-part", "/2.staging-test-part", "/2.staging-test-part"]);
    await page.getByRole("button", { name: "Open clip: Test clip" }).click();
    await expect(page.locator("video")).toHaveAttribute("src", "/sample/xoclip-demo-clean.mp4");
    await expect.poll(() => page.locator("video").evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThan(0);
    await expect(page.getByRole("link", { name: "Download clip" })).toHaveAttribute("href", "/fixture-download");
  });
}
