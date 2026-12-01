import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const jobId = "fixture-video";
const clipId = "fixture-clip";
const jobPath = `/api/jobs/${jobId}`;

function fixture() {
  const clip = {
    id: clipId, title: "Test highlight", hook: "Start here", description: "Test description",
    cover: "cover.jpg", file: "highlight.mp4", status: "done", version: 1,
    start: 5, end: 15, captions: true, style: "bounce", layout: "blur",
    posts: {} as Record<string, { status: string; account_name: string; due_at?: number }>,
  };
  return { clip, job: { id: jobId, status: "done", title: "Test source", duration: 60, clips: [clip] } };
}

test("clip editor saves an extended range and waits for the new render", async ({ page }) => {
  const { clip, job } = fixture();
  await page.route(`**${jobPath}`, (route) => {
    if (clip.status === "queued") { clip.status = "done"; clip.version = 2; }
    return route.fulfill({ json: job });
  });
  await page.route(`**${jobPath}/clips/${clipId}/render`, (route) => {
    const payload = route.request().postDataJSON();
    expect(payload).toMatchObject({
      start: 2.5, end: 22.5, style: "clean", layout: "gameplay",
      facecam_mode: "split", facecam_ratio: "50", hook: "New hook", title: "New title",
    });
    clip.status = "queued";
    Object.assign(clip, payload);
    return route.fulfill({ json: job });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.goto(`/project/?localJob=${jobId}`);
  await page.getByRole("button", { name: "Open clip: Test highlight" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Start (seconds)").fill("2.5");
  await dialog.getByLabel("End (seconds)").fill("22.5");
  await dialog.getByLabel("Big text").fill("New hook");
  await dialog.getByLabel("Title", { exact: true }).fill("New title");
  await dialog.getByRole("combobox", { name: "Caption style" }).selectOption("clean");
  await dialog.getByRole("combobox", { name: "Layout" }).selectOption("gameplay");
  await dialog.getByRole("combobox", { name: "Facecam arrangement" }).selectOption("split");
  await dialog.getByRole("combobox", { name: "Facecam / gameplay" }).selectOption("50");
  await dialog.getByRole("button", { name: "Save and re-make clip" }).click();
  await expect(dialog.getByText("Re-making the clip…", { exact: true })).toBeVisible();
  await expect(dialog.locator("video")).toHaveAttribute("src", /\?v=2$/);
  await expect(dialog.getByRole("link", { name: "Download" })).toBeVisible();
});

test("clip editor posts to checked accounts and saves a clip to a collection", async ({ page }) => {
  const { clip, job } = fixture();
  await page.route(`**${jobPath}`, (route) => route.fulfill({ json: job }));
  await page.route("**/api/accounts", (route) => route.fulfill({ json: [
    { id: "fixture-account", name: "First channel", label: "YouTube" },
    { id: "other-account", name: "Other channel", label: "Instagram" },
  ] }));
  const requests: boolean[] = [];
  await page.route("**/api/posts", (route) => {
    const payload = route.request().postDataJSON();
    expect(payload).toEqual({ job: jobId, clip: clipId, accounts: ["fixture-account"], now: requests.length > 0 });
    requests.push(payload.now);
    clip.posts["fixture-post"] = { account_name: "First channel", status: payload.now ? "posted" : "scheduled", due_at: 1704067200 };
    return route.fulfill({ json: { queued: 1 } });
  });
  const collection = { id: "fixture-collection", name: "Highlights", clips: [] as string[] };
  const library = { favourites: [] as string[], collections: [collection] };
  await page.route("**/api/library", (route) => route.fulfill({ json: library }));
  await page.route("**/api/collections/fixture-collection/clips", (route) => {
    expect(route.request().postDataJSON()).toEqual({ add: [`c:${jobId}.${clipId}`] });
    collection.clips.push(`c:${jobId}.${clipId}`);
    return route.fulfill({ json: library });
  });
  await page.goto(`/project/?localJob=${jobId}&clip=${clipId}`);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add to queue" }).click();
  await expect(dialog.getByText("Tick at least one account first.")).toBeVisible();
  await dialog.getByRole("checkbox", { name: /First channel/ }).check();
  await dialog.getByRole("button", { name: "Add to queue" }).click();
  await expect(dialog.getByText("Added to the queue.")).toBeVisible();
  await dialog.getByRole("button", { name: "Post now", exact: true }).click();
  expect(requests).toEqual([false]);
  await dialog.getByRole("button", { name: "Confirm post now" }).click();
  await expect(dialog.getByText("First channel · posted")).toBeVisible();
  await dialog.getByRole("button", { name: "Add to a collection" }).click();
  await dialog.getByRole("checkbox", { name: "Highlights" }).check();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog.getByText("Clip collections saved.")).toBeVisible();
});
