/**
 * DG3.1/4.2 through the real interface: turning captions off, and the style choice that depends on them.
 *
 * The owner's second report is about captions. The timeline drag is one half of that; this covers the other - whether the
 * caption switch reaches the saved clip, and whether the style control behaves when captions are off. A style select that
 * stays enabled while captions are off lets a creator pick a style for something that will not be drawn.
 */
import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires a build with NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS=1");

const jobId = "fixture-video";
const clipId = "fixture-clip";

test("captions can be turned off and the style follows", async ({ page }) => {
  const saved: { captions: boolean; style?: string }[] = [];
  const clip = {
    id: clipId, title: "Caption test", hook: "h", description: "",
    cover: "cover.jpg", file: "highlight.mp4", status: "done", version: 1,
    start: 5, end: 15, captions: true, style: "bounce", layout: "blur", posts: {},
  };
  const job = { id: jobId, status: "done", title: "Source", duration: 60, clips: [clip] };

  await page.route(`**/api/jobs/${jobId}`, (route) => route.fulfill({ json: job }));
  await page.route(`**/api/jobs/${jobId}/clips/${clipId}/render`, (route) => {
    const payload = route.request().postDataJSON();
    saved.push({ captions: payload.captions, style: payload.style });
    Object.assign(clip, payload, { status: "done", version: clip.version + 1 });
    return route.fulfill({ json: job });
  });
  await page.route("**/api/library", (route) => route.fulfill({ json: { favourites: [], collections: [] } }));
  await page.route("**/api/creators", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/accounts", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    styles: { bounce: "Bounce", hype: "Hype", clean: "Clean" },
    layouts: { blur: "Full frame + blurred fill", crop: "Fill the screen (centre crop)" } } }));

  await page.goto(`/project/?localJob=${jobId}`);
  const card = page.getByRole("button", { name: "Open clip: Caption test" });
  await expect(card).toBeVisible({ timeout: 10000 });
  await card.click({ timeout: 10000 });

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 10000 });

  // With captions on, the style can be changed.
  const captions = dialog.getByLabel("Generate captions");
  const style = dialog.getByRole("combobox", { name: "Caption style" });
  await expect(captions).toBeChecked();
  await expect(style).toBeEnabled();
  await style.selectOption("hype");

  // Turn captions off: the style must become unavailable, because nothing will be drawn.
  await captions.uncheck();
  await expect(style).toBeDisabled();

  await dialog.getByRole("button", { name: /Save and re-make clip/ }).click();
  await expect.poll(() => saved.at(-1)?.captions).toBe(false);

  // And back on again, with a style - the round trip must not lose the choice.
  await captions.check();
  await expect(style).toBeEnabled();
  await dialog.getByRole("button", { name: /Save and re-make clip/ }).click();
  await expect.poll(() => saved.at(-1)?.captions).toBe(true);
  expect(saved.at(-1)?.style, "the caption style was lost across the round trip").toBeTruthy();
});
