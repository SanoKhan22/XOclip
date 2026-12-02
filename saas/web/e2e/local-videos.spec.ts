import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

test("All videos opens saved results and keeps the selected layout", async ({ page }) => {
  const jobs = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/jobs" && response.ok(),
  );
  await page.goto("/");
  if (await page.getByRole("button", { name: "Show the menu" }).isVisible()) {
    await page.getByRole("button", { name: "Show the menu" }).click();
  }
  await page.getByRole("link", { name: "All videos", exact: true }).click();
  await expect(page).toHaveURL(/\/videos\/$/);
  const items: { id: string; status: string; clips: { status: string; file: string; cover: string }[] }[] = await (await jobs).json();
  const finished = items.find((item) => item.status === "done");
  expect(finished, "The local test requires a completed video").toBeDefined();
  const link = page.locator(`a[href="/project/?localJob=${encodeURIComponent(finished!.id)}"]`);
  await expect(link).toBeVisible();
  await page.getByRole("button", { name: "List view" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "List view" })).toHaveAttribute("aria-pressed", "true");
  await link.click();
  await expect(page.getByRole("region", { name: "Project clips" }).getByRole("listitem")).toHaveCount(finished!.clips.length);
  await page.getByRole("link", { name: "Back to All videos" }).click();
  await expect(link).toBeVisible();
});

test("All videos can filter, sort, and reset a no-match view", async ({ page }) => {
  await page.route("**/api/jobs", (route) => route.fulfill({ json: [
    { id: "sample-one", title: "Short recording", status: "done", duration: 30, created: 2, clips: [{ status: "queued" }] },
    { id: "sample-two", title: "Long recording", status: "done", duration: 60, created: 1, clips: [{ status: "queued" }] },
  ] }));
  await page.goto("/videos/");
  const cards = page.locator(".saved-video-card");
  await expect(cards.first()).toContainText("Short recording");
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitem", { name: "Longest" }).click();
  await expect(cards.first()).toContainText("Long recording");
  await page.getByRole("button", { name: /^Filter/ }).click();
  await page.locator(".vopt", { hasText: "No clips yet" }).click();
  await expect(page.getByText("Nothing matches those filters")).toBeVisible();
  await page.getByRole("button", { name: "Show everything" }).click();
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Long recording");
});

test("the library has the original sections and submits the pasted link in place", async ({ page }) => {
  const job = { id: "sample-queued", title: "Queued recording", status: "queued", stage: "Waiting in line", clips: [] };
  let queued = false;
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ url: "https://www.youtube.com/watch?v=example", creator: "" });
      queued = true;
      return route.fulfill({ json: job });
    }
    return route.fulfill({ json: queued ? [job] : [] });
  });
  await page.route("**/api/preview?*", (route) => route.fulfill({ json: { title: "Video preview", duration: 24 } }));
  await page.route("**/api/library", (route) => route.fulfill({ json: {
    favourites: [], collections: [{ id: "col_demo", name: "Highlights", clips: [] }],
  } }));
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Collections", exact: true }).click();
  await page.getByRole("button", { name: /Highlights/ }).click();
  await expect(page.getByRole("heading", { name: "Highlights" })).toBeVisible();
  await expect(page.getByText("Nothing saved here yet.")).toBeVisible();
  await page.getByRole("button", { name: "Favourites", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Favourites" })).toBeVisible();
  await page.getByRole("textbox", { name: "Video link" }).fill("https://www.youtube.com/watch?v=example");
  await page.getByRole("button", { name: "Make clips", exact: true }).click();
  await expect(page.getByText("Video queued. Follow its progress in Videos.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Queued recording/ })).toContainText("Waiting in line");
});

test("video favourites and collection membership use the existing library endpoints", async ({ page }) => {
  const job = { id: "sample-saved", title: "Saved recording", status: "done", clips: [] };
  const key = "j:sample-saved";
  const collection = { id: "col_demo", name: "Highlights", clips: [] as string[] };
  const library = { favourites: [] as string[], collections: [collection] };
  await page.route("**/api/jobs", (route) => route.fulfill({ json: [job] }));
  await page.route("**/api/library", (route) => route.fulfill({ json: library }));
  await page.route("**/api/library/favourite", (route) => {
    expect(route.request().postDataJSON()).toEqual({ add: [key] });
    library.favourites.push(key);
    return route.fulfill({ json: library });
  });
  await page.route("**/api/collections/col_demo/clips", (route) => {
    expect(route.request().postDataJSON()).toEqual({ add: [key] });
    collection.clips.push(key);
    return route.fulfill({ json: library });
  });
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Add to favourites" }).click();
  await expect(page.getByRole("button", { name: "Remove from favourites" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Add to a collection" }).click();
  await page.getByRole("menuitem", { name: "Add to Highlights" }).click();
  await expect(page.getByRole("button", { name: "Add to a collection" })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Collections", exact: true }).click();
  await page.getByRole("button", { name: /Highlights/ }).click();
  await expect(page.getByRole("link", { name: /Saved recording/ })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Favourites", exact: true }).click();
  await expect(page.getByRole("link", { name: /Saved recording/ })).toBeVisible();
});
