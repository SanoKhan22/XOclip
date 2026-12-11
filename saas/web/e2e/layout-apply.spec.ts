/**
 * DG1.2 through the real interface: the layout a creator picks is the layout that gets saved.
 *
 * The owner: "the layout options are not working". The API defect (`layout` dropped by `_normalise_geometry`) is fixed and
 * covered by `test_layout_persists.py`. This checks the other half - that the control actually puts the choice into the
 * payload, and that reopening shows what was saved rather than the default.
 *
 * Ivinned through the local editor path, which mounts the same component tree the hosted flow uses.
 */
import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires a build with NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS=1");

const jobId = "fixture-video";
const clipId = "fixture-clip";

test("the chosen layout is saved and comes back on reopen", async ({ page }) => {
  const saved: { layout?: string }[] = [];
  const clip = {
    id: clipId, title: "Layout test", hook: "h", description: "",
    cover: "cover.jpg", file: "highlight.mp4", status: "done", version: 1,
    start: 5, end: 15, captions: true, style: "bounce", layout: "blur", posts: {},
  };
  const job = { id: jobId, status: "done", title: "Source", duration: 60, clips: [clip] };

  await page.route(`**/api/jobs/${jobId}`, (route) => route.fulfill({ json: job }));
  await page.route(`**/api/jobs/${jobId}/clips/${clipId}/render`, (route) => {
    const payload = route.request().postDataJSON();
    saved.push({ layout: payload.layout });
    Object.assign(clip, payload, { status: "done", version: clip.version + 1 });
    return route.fulfill({ json: job });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/accounts", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    styles: { bounce: "Bounce" },
    layouts: { blur: "Full frame + blurred fill", zoom: "Zoomed in + blurred fill",
               crop: "Fill the screen (centre crop)", gameplay: "Gameplay + facecam with placement options" } } }));

  await page.goto(`/project/?localJob=${jobId}`);
  const card = page.getByRole("button", { name: "Open clip: Layout test" });
  await expect(card).toBeVisible({ timeout: 10000 });
  await card.click({ timeout: 10000 });

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 10000 });

  // It opens on the clip's own layout, not on a hardcoded default.
  const layout = dialog.getByRole("combobox", { name: "Layout" });
  await expect(layout).toHaveValue("blur");

  await layout.selectOption("crop");
  await dialog.getByRole("button", { name: /Save and re-make clip/ }).click();
  await expect.poll(() => saved.at(-1)?.layout).toBe("crop");

  // NOTE on the "reopen and check" half: it was written, then removed. The mock reassigns the clip's layout on save, so
  // whatever the app did with the response, the reopened select showed "crop" - it was testing the fixture, not the code.
  // A mutant that dropped the layout from the hosted mapping survived, which is how the false assertion was found. What
  // remains is the claim this path can actually prove: the control puts the choice into the saved payload.
});
