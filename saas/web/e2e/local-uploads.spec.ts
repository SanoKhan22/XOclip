import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

test("local file drafts support pick, drop, remove, and upload in place", async ({ page }) => {
  const job = { id: "local-upload-example", title: "Uploaded recording", status: "done", clips: [] };
  let queued = false;
  await page.route("**/api/jobs", (route) => route.fulfill({ json: queued ? [job] : [] }));
  await page.route("**/api/upload", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["content-type"]).toMatch(/^multipart\/form-data/);
    const body = route.request().postData();
    expect(body).toContain('filename="first.mp4"');
    expect(body).not.toContain('filename="discard.mp4"');
    queued = true;
    return route.fulfill({ json: job });
  });

  await page.goto("/videos/");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload video" }).click();
  await (await chooser).setFiles({ name: "first.mp4", mimeType: "video/mp4", buffer: Buffer.from([1, 2, 3]) });
  await expect(page.getByText("first.mp4", { exact: true })).toBeVisible();
  expect(queued).toBe(false);
  const dropped = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([0, 1])], "discard.mp4", { type: "video/mp4" }));
    return data;
  });
  await page.locator("body").dispatchEvent("drop", { dataTransfer: dropped });
  await expect(page.getByText("discard.mp4", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove discard.mp4" }).click();
  await page.getByRole("button", { name: "Make clips", exact: true }).click();
  await expect(page.getByText("Video queued. Follow its progress in Videos.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Uploaded recording/ })).toBeVisible();
  await expect(page.getByText("first.mp4", { exact: true })).toHaveCount(0);
});

test("multipart upload retries only the failed part", async ({ page }) => {
  const part = 1024 * 1024;
  const job = { id: "local-multipart-example", title: "Large recording", status: "done", clips: [] };
  await page.route("**/api/status", async (route) => {
    const response = await route.fetch();
    return route.fulfill({ json: { ...await response.json(), upload_part_mb: 1 } });
  });
  await page.route("**/api/upload/start", (route) => {
    expect(route.request().postDataJSON()).toEqual({ name: "large.mp4", size: part + 4, creator: "", options: {} });
    return route.fulfill({ json: { id: "a1b2c3", part, parts: 2 } });
  });
  const attempts = [0, 0];
  await page.route("**/api/upload/a1b2c3/*", (route) => {
    const end = route.request().url().split("/").at(-1);
    if (end === "finish") {
      expect(attempts).toEqual([1, 2]);
      return route.fulfill({ json: job });
    }
    const index = Number(end);
    expect(route.request().postDataBuffer()?.length).toBe(index === 0 ? part : 4);
    attempts[index]++;
    if (index === 1 && attempts[index] === 1) return route.fulfill({ status: 503, json: { detail: "Retry" } });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/videos/");
  const input = page.locator('input[aria-label="Video files"]');
  await input.setInputFiles({ name: "large.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(part + 4, 1) });
  await expect(page.getByText("large.mp4", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Make clips", exact: true }).click();
  await expect(page.getByRole("link", { name: /Large recording/ })).toBeVisible();
});
