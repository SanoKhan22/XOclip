/**
 * DG2.2 through the real interface: a trim you can undo by typing the original range back.
 *
 * The local editor path is used because it needs two mocks rather than a dozen, and because it exercises the SAME
 * `LocalClipControls` component the hosted flow mounts. A trim that only ever narrows is what the owner reported; typing
 * 5-15, then 8-15, then 5-15 again must give back 5-15.
 *
 * Ivinned through the localResults route, which mounts the real component tree.
 */
import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires a build with NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS=1");

const jobId = "fixture-video";
const clipId = "fixture-clip";

test("a trim set from the fields is what the editor keeps", async ({ page }) => {
  const saved: { start: number; end: number }[] = [];
  const clip = {
    id: clipId, title: "Trim test", hook: "h", description: "",
    cover: "cover.jpg", file: "highlight.mp4", status: "done", version: 1,
    start: 5, end: 15, captions: true, style: "bounce", layout: "blur", posts: {},
  };
  const job = { id: jobId, status: "done", title: "Source", duration: 60, clips: [clip] };

  await page.route(`**/api/jobs/${jobId}`, (route) => route.fulfill({ json: job }));
  await page.route(`**/api/jobs/${jobId}/clips/${clipId}/render`, (route) => {
    const payload = route.request().postDataJSON();
    saved.push({ start: payload.start, end: payload.end });
    Object.assign(clip, payload, { status: "done", version: clip.version + 1 });
    return route.fulfill({ json: job });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    styles: { bounce: "Bounce", hype: "Hype", clean: "Clean" },
    layouts: { blur: "Full frame + blurred fill", zoom: "Zoomed in + blurred fill",
               crop: "Fill the screen (centre crop)", gameplay: "Gameplay + facecam with placement options" } } }));
  await page.route("**/api/accounts", (route) => route.fulfill({ json: [] }));

  await page.goto(`/project/?localJob=${jobId}`);
  const card = page.getByRole("button", { name: "Open clip: Trim test" });
  await expect(card).toBeVisible({ timeout: 10000 });
  await card.click({ timeout: 10000 });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 10000 });

  // The fields carry the clip's own range when it opens.
  await expect(dialog.getByLabel("Start (seconds)")).toHaveValue("5");
  await expect(dialog.getByLabel("End (seconds)")).toHaveValue("15");

  // Narrow it, then widen it back. The second write is the one that used to be impossible.
  await dialog.getByLabel("Start (seconds)").fill("8");
  await dialog.getByRole("button", { name: /Save and re-make clip/ }).click();
  await expect.poll(() => saved.at(-1)).toEqual({ start: 8, end: 15 });

  await dialog.getByLabel("Start (seconds)").fill("5");
  await dialog.getByRole("button", { name: /Save and re-make clip/ }).click();
  await expect.poll(() => saved.at(-1)).toEqual({ start: 5, end: 15 });
});
