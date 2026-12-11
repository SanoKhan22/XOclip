/**
 * DG6.1 — the editor must not force a page-level horizontal scrollbar, and its primary actions must stay visible.
 *
 * Page-level horizontal overflow is the failure that makes an app feel broken on a laptop: the whole page slides sideways
 * and the toolbar drifts out of reach. It is also invisible in a screenshot, because the screenshot shows the viewport
 * rather than the document.
 *
 * Checked at 1280x900 (the owner's size) and 1024x768 (the smallest documented size).
 */
import { expect, test } from "@playwright/test";

for (const size of [{ width: 1280, height: 900 }, { width: 1024, height: 768 }]) {
  test(`the project page has no horizontal overflow at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.route("**/api/**", (route) => route.fulfill({ json: [] }));
    await page.goto("/project/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(600);

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));

    // A page that scrolls sideways at a supported size hides content off-screen with no way to reach it.
    expect(
      overflow.scrollWidth,
      `the page is ${overflow.scrollWidth}px wide at a ${size.width}px viewport, so it scrolls sideways`,
    ).toBeLessThanOrEqual(overflow.clientWidth + 1);
  });
}
