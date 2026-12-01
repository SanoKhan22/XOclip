import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const jobs = [
  { id: "job-a", status: "done", creator: "", title: "Video A", created: 1764700000, duration: 300, clips: [
    { id: "a1", status: "done", file: "a1.mp4", cover: "a1.jpg", version: 1, start: 0, end: 10, title: "Clip one" },
  ] },
  { id: "job-b", status: "done", creator: "", title: "Video B", created: 1764700100, duration: 200, clips: [] },
];

type Call = { path: string; method: string; body: unknown };

async function stub(page: Page, calls: Call[], collection = { id: "col_1", name: "Highlights", clips: ["j:job-a", "c:job-a.a1"] }) {
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs**", (route) => {
    const single = new URL(route.request().url()).pathname.match(/\/api\/jobs\/([^/]+)$/);
    if (single) {
      const found = jobs.find((job) => job.id === decodeURIComponent(single[1]));
      return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: {} });
    }
    return route.fulfill({ json: jobs });
  });
  const library = { favourites: [], collections: [collection] };
  await page.route("**/api/library", (route) => route.fulfill({ json: library }));
  await page.route("**/api/collections/col_1", (route) => {
    calls.push({ path: "collection", method: route.request().method(), body: route.request().postDataJSON() });
    if (route.request().method() === "DELETE") return route.fulfill({ json: { favourites: [], collections: [] } });
    return route.fulfill({ json: { favourites: [], collections: [{ ...collection, name: "Renamed" }] } });
  });
  await page.route("**/api/collections/col_1/clips", (route) => {
    calls.push({ path: "membership", method: route.request().method(), body: route.request().postDataJSON() });
    return route.fulfill({ json: { favourites: [], collections: [{ ...collection, clips: ["j:job-a"] }] } });
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    max_upload_mb: 100, upload_part_mb: 40, max_batch: 5, styles: { bounce: "Bounce" }, layouts: { blur: "Blurred fill" },
  } }));
}

async function openCollections(page: Page) {
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Collections", exact: true }).click();
}

test("a collection card carries Open, Rename and Delete like the built-in menu", async ({ page }) => {
  await stub(page, []);
  await openCollections(page);
  const card = page.locator(".colcard").first();
  await card.getByRole("button", { name: "More for this collection" }).click();
  await expect(page.getByRole("menuitem", { name: "Open" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
});

test("renaming a collection sends PATCH with the new name", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await openCollections(page);
  await page.locator(".colcard").first().getByRole("button", { name: "More for this collection" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();

  const dialog = page.getByRole("dialog", { name: "Rename collection" });
  await expect(dialog).toBeVisible();
  const field = dialog.getByLabel("Name");
  await expect(field).toHaveValue("Highlights");
  await field.fill("Best bits");
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => calls.filter((c) => c.path === "collection").length).toBe(1);
  expect(calls.find((c) => c.path === "collection")).toMatchObject({ method: "PATCH", body: { name: "Best bits" } });
  await expect(page.getByText("Collection renamed")).toBeVisible();
});

test("renaming to the same name or to nothing sends nothing", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await openCollections(page);
  await page.locator(".colcard").first().getByRole("button", { name: "More for this collection" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const dialog = page.getByRole("dialog", { name: "Rename collection" });

  // Saving the unchanged name closes the dialog and sends nothing.
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  // An emptied name closes it the same way.
  await page.locator(".colcard").first().getByRole("button", { name: "More for this collection" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("dialog", { name: "Rename collection" }).getByLabel("Name").fill("   ");
  await page.getByRole("dialog", { name: "Rename collection" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog", { name: "Rename collection" })).toBeHidden();

  expect(calls.filter((c) => c.path === "collection")).toHaveLength(0);
});

test("deleting a collection confirms and keeps the videos and clips inside it", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await openCollections(page);
  await page.locator(".colcard").first().getByRole("button", { name: "More for this collection" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();

  // The built-in wording is explicit that the contents survive, so the dialog must say so.
  const dialog = page.getByRole("dialog", { name: "Delete this collection?" });
  await expect(dialog).toContainText("is removed. The videos and clips in it are not deleted.");
  await dialog.getByRole("button", { name: "Delete" }).click();

  await expect.poll(() => calls.filter((c) => c.path === "collection").length).toBe(1);
  expect(calls.find((c) => c.path === "collection")?.method).toBe("DELETE");
  await expect(page.getByText("Collection deleted")).toBeVisible();
});

test("a clip can be taken out of a collection without deleting it", async ({ page }) => {
  const calls: Call[] = [];
  await stub(page, calls);
  await openCollections(page);
  await page.getByRole("button", { name: /Highlights/ }).click();
  await page.getByRole("button", { name: "Take out of this collection" }).first().click();
  await expect.poll(() => calls.filter((c) => c.path === "membership").length).toBe(1);
  expect(calls.find((c) => c.path === "membership")?.body).toEqual({ remove: ["j:job-a"] });
  await expect(page.getByText("Taken out of the collection")).toBeVisible();
});
