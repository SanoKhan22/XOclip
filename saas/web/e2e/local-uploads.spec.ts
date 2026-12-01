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

test("the composer previews multiple links and applies clip options to each one", async ({ page }) => {
  const submitted: string[] = [];
  await page.route("**/api/preview?*", (route) => {
    const url = new URL(route.request().url()).searchParams.get("url") || "";
    const title = url.includes("abcdefghijk") ? "First recording" : "Second recording";
    return route.fulfill({ json: { title, uploader: "Fixture creator", duration: 90 } });
  });
  await page.route("**/api/jobs", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] });
    const body = route.request().postDataJSON();
    expect(body.options).toMatchObject({
      max_clips: 7, min_len: 15, max_len: 60, captions: false,
      layout: "gameplay", quality: 1080, range_start: 90, range_end: 180,
      facecam_mode: "split", facecam_side: "bottom", facecam_ratio: 50,
    });
    submitted.push(body.url);
    return route.fulfill({ json: { id: `option-job-${submitted.length}`, title: `Queued ${submitted.length}`, status: "done", clips: [] } });
  });
  await page.goto("/videos/");
  const link = page.getByRole("textbox", { name: "Video link" });
  await link.fill("https://www.youtube.com/watch?v=abcdefghijk");
  await expect(page.getByText("First recording", { exact: true })).toBeVisible();
  await link.fill("https://www.youtube.com/watch?v=lmnopqrstuv");
  await expect(page.getByText("Second recording", { exact: true })).toBeVisible();
  expect(submitted).toHaveLength(0);
  await page.getByRole("button", { name: "Options" }).click();
  await page.getByRole("button", { name: "More: How many" }).click();
  await page.getByRole("checkbox", { name: "Generate captions" }).uncheck();
  await expect(page.getByRole("group", { name: "Caption style" }).getByRole("button").first()).toBeDisabled();
  await page.getByRole("button", { name: "Gameplay + facecam", exact: true }).click();
  await page.getByRole("combobox", { name: "Facecam arrangement" }).selectOption("split");
  await page.getByRole("combobox", { name: "Facecam panel", exact: true }).selectOption("bottom");
  await page.getByRole("combobox", { name: "Facecam / gameplay" }).selectOption("50");
  await page.getByRole("button", { name: /^1080p/ }).click();
  await page.getByLabel("From minute").fill("1.5");
  await page.getByLabel("Up to minute").fill("3");
  await page.getByRole("button", { name: "Options" }).click();
  await page.getByRole("button", { name: "Make clips (2)", exact: true }).click();
  await expect(page.getByText("2 videos queued. Follow their progress in Videos.")).toBeVisible();
  expect(submitted).toEqual(["https://www.youtube.com/watch?v=abcdefghijk", "https://www.youtube.com/watch?v=lmnopqrstuv"]);
});
