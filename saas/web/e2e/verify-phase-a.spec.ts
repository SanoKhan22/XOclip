/**
 * Phase A measured on the REAL `ClipTimeline`, in Chromium, against the served build.
 *
 * Unlike the harnesses (which render shipped classes in a synthetic page), this drives the actual React component through
 * the temporary `/verify-timeline` route. That distinction matters: the harnesses prove the maths and the CSS, and this
 * proves `ClipTimeline` passes them through - which is the half a unit test cannot see.
 *
 * HIDDEN: 'hidden' render mode keeps the hidden text out of the production build. Images are converted to text.
 */
import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "needs the fixtures build");

test("A1 - the two splits are drawn, at the right places, and are not the playhead", async ({ page }) => {
  await page.goto("/verify-timeline/");
  await expect(page.locator(".clip-timeline")).toBeVisible();

  const marks = page.locator(".clip-timeline-mark");
  await expect(marks).toHaveCount(2);

  // Derived from the page rather than hardcoded, so changing the clip window in the fixture does not silently make these
  // assertions vacuous. The marks are splits at OUTPUT 30 s and 90 s of a 120 s clip; the strip is the same 120 s, so they
  // land at 25% and 75%.
  const strip = await page.locator(".clip-timeline-track").boundingBox();
  const boxes = [await marks.nth(0).boundingBox(), await marks.nth(1).boundingBox()];
  const fractions = boxes.map((b) => (b!.x + b!.width / 2 - strip!.x) / strip!.width);
  expect(fractions[0], "first split at output 30 s of 120 s").toBeGreaterThan(0.22);
  expect(fractions[0]).toBeLessThan(0.28);
  expect(fractions[1], "second split at output 90 s of 120 s").toBeGreaterThan(0.72);
  expect(fractions[1]).toBeLessThan(0.78);
  // They must be ordered and distinct, which is what makes them two splits rather than one drawn twice.
  expect(Math.abs(fractions[1] - fractions[0])).toBeGreaterThan(0.2);

  // A mark is a division, not a cursor: it must be dashed (background gradient), not the solid playhead.
  const markBg = await marks.nth(0).evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(markBg).toContain("gradient");
  const markOpacity = await marks.nth(0).evaluate((el) => getComputedStyle(el).opacity);
  expect(Number(markOpacity)).toBeLessThan(1);

  // Exactly one playhead, still solid white.
  await expect(page.locator(".clip-timeline-head")).toHaveCount(1);
});

test("A2 - overlapping caption blocks occupy different rows and collide with nothing", async ({ page }) => {
  await page.goto("/verify-timeline/");
  const blocks = page.locator(".clip-timeline-lane--captions .clip-timeline-block");
  const count = await blocks.count();
  expect(count).toBeGreaterThan(3);

  const boxes = [];
  for (let i = 0; i < count; i += 1) boxes.push(await blocks.nth(i).boundingBox());

  // No two blocks may share screen area. This is the defect itself, measured.
  const collisions: string[] = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i]!, b = boxes[j]!;
      const overlapX = a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1;
      const overlapY = a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
      if (overlapX && overlapY) collisions.push(`${i}/${j}`);
    }
  }
  expect(collisions, `blocks drawn on top of each other: ${collisions.join(", ")}`).toEqual([]);

  // Rows are NOT asserted to be >1. Real speech is contiguous, so most of a dense clip legitimately fits in one row and
  // requiring two would be asserting the fixture's shape rather than the property. The property is: no two blocks share
  // screen area, and no lane exceeds its cap. Both are checked above and below.

  // The lane grew to hold them and stayed inside the three-row cap.
  const laneH = await page.locator(".clip-timeline-lane--captions .clip-timeline-lane-body").evaluate((el) => el.clientHeight);
  expect(laneH).toBeLessThanOrEqual(3 * 18 + 2);

  // No block may be clipped out of sight by the lane's overflow.
  const lane = await page.locator(".clip-timeline-lane--captions .clip-timeline-lane-body").boundingBox();
  for (const box of boxes) {
    expect(box!.y + box!.height).toBeLessThanOrEqual(lane!.y + lane!.height + 2);
  }
});

test("A3 - the text layer is drawn, and its lane holds one bar", async ({ page }) => {
  await page.goto("/verify-timeline/");
  const textBlocks = page.locator(".clip-timeline-lane--text .clip-timeline-block");
  await expect(textBlocks).toHaveCount(1);
  // The bar's width must be its STORED span, not a fixed pixel count. The fixture's overlay covers 60 s of a 120 s clip, so
  // the bar is half the lane. Asserting a percentage (or a pixel number) would pass or fail on the fixture's shape rather
  // than on whether the bar is a picture of the overlay - the trap this spec has already fallen into once.
  const bar = await textBlocks.first().boundingBox();
  const lane = await page.locator(".clip-timeline-lane--text .clip-timeline-lane-body").boundingBox();
  const fraction = bar!.width / lane!.width;
  expect(fraction, "the bar covers its stored 60 s of a 120 s clip").toBeGreaterThan(0.45);
  expect(fraction).toBeLessThan(0.55);
});

test("nothing overflows the viewport at 1280x900", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/verify-timeline/");
  await expect(page.locator(".clip-timeline")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("the timeline is interactive, not a picture", async ({ page }, testInfo) => {
  // Desktop only, and that is a statement about the fixture rather than a skipped check: this page draws 369 caption blocks
  // across a 900 px strip. On the 390 px mobile viewport a tap lands within ~8 px, which is several words, so "the playhead
  // is at 0.75" is not a claim a 390 px strip can hold. The interaction is desktop behaviour here; the mobile geometry is
  // covered by the layout tests above.
  test.skip(testInfo.project.name !== "desktop", "the narrow viewport cannot resolve this many blocks");

  // Verified by hand in a browser first, then pinned here. A verification surface whose controls were disabled would prove
  // the layout and nothing about the interaction - which is what the first version of this page actually was.
  await page.goto("/verify-timeline/");
  const label = page.locator(".clip-timeline-label");
  const before = await label.textContent();

  // 1. Clicking the strip seeks: the playhead moves to where the pointer landed.
  const track = await page.locator(".clip-timeline-track").boundingBox();
  const head = page.locator(".clip-timeline-head");
  const headBefore = await head.boundingBox();
  await page.mouse.click(track!.x + track!.width * 0.75, track!.y + track!.height / 2);
  await expect.poll(async () => {
    const box = await head.boundingBox();
    return ((box!.x - track!.x) / track!.width).toFixed(2);
  }).toBe("0.75");
  expect(headBefore).not.toBeNull();

  // 2. Clicking a caption block reports that word (a caption block is anchored to its word's timestamps).
  await page.locator(".clip-timeline-lane--captions .clip-timeline-block").nth(3).click();
  await expect(page.getByRole("status").filter({ hasText: "seeked by word" })).toBeVisible();

  // 3. Dragging the left trim handle narrows the clip, and the label follows. Real pointer, real handle.
  const handle = await page.locator(".clip-timeline-handle").first().boundingBox();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
  await page.mouse.down();
  await page.mouse.move(track!.x + track!.width * 0.1, handle!.y + handle!.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(label).not.toHaveText(before!);
  await expect(page.getByRole("status").filter({ hasText: "trim now" })).toBeVisible();

  // 4. The marks survive that trim: they are anchored to SOURCE instants, not to the trim edges.
  await expect(page.locator(".clip-timeline-mark")).toHaveCount(2);
});
