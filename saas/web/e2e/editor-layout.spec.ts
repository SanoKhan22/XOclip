/**
 * DG6.1 — the editor must be usable at the two documented desktop sizes.
 *
 * The owner's size is 1280x900; 1024x768 is the smallest size the product claims to support. Both are tested because a layout
 * that survives one and fails the other is the normal outcome of a fixed-width panel: `.studio-full-editor-body` is
 * `minmax(0, 1fr) minmax(380px, 30%)` at EVERY width, so the panel takes 380px of roughly 1008 usable pixels and the picture
 * gets whatever is left. Measured live at 1440 wide, the stage was 314px.
 *
 * What is asserted, and why each one matters:
 *
 *   - No page-level horizontal overflow. A sideways-scrolling page hides content with no way to reach it, and it is invisible
 *     in a screenshot because the screenshot shows the viewport, not the document.
 *   - The stage keeps a usable width. Below ~240px a 9:16 preview is too small to judge a caption's position, which is the
 *     whole reason the editor exists.
 *   - The tool rail is reachable without scrolling. It is the only route to Captions/Text/Layout/Audio.
 *   - Panels do not intersect. Two panels drawn over each other make both unusable and read as a broken app.
 *   - The primary actions are visible: Save changes and Export, plus the four tool tabs.
 *
 * Console errors and failed requests are asserted at zero. A layout change that breaks the paint loop or a media grant would
 * otherwise pass every geometry assertion above.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const provider = "https://xoclip-dg6-fixture.supabase.co";
const workspace = "/v1/workspaces/dg6-space";
const job = { id: "dg6-job", filename: "DG6 layout.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";
const END_US = 3_900_000;
const clip = { id: "dg6-clip", title: "DG6 layout", start: 0, end: 3.9, status: "done", file: "dg6.mp4",
  cover: "dg6.jpg", version: 1, thumbnail_url: "/sample/xoclip-demo-clean.jpg", captions: true, style: "bounce", layout: "blur" };

/** A transcript long enough to be the real case: 900 words of running text is what a 15-minute clip produces. */
const words = Array.from({ length: 900 }, (_, i) => ({
  id: `w${i}`, w: `word${i}`, s: i * 0.004, e: i * 0.004 + 0.0035,
}));

export type LayoutMeasurement = {
  /** How far the document overflows horizontally, in pixels. 0 is correct. */
  overflowX: number;
  /** The painted preview's CSS width. */
  stageWidth: number;
  /** True when the tool tabs can be reached without scrolling the page. */
  railReachable: boolean;
  /** True when two panels overlap each other. */
  panelsIntersect: boolean;
  /** True when the whole timeline strip sits inside the viewport, so its lanes can be seen and grabbed. */
  timelineInView: boolean;
  /** True when the split/merge control, the only real button in the strip, is inside the viewport. */
  timelineActionReachable: boolean;
  /** Labels of the primary controls that are visible in the viewport right now. */
  visiblePrimaryActions: string[];
};

/** Everything the layout assertions read, measured from the live DOM. */
export async function measureLayout(page: Page): Promise<LayoutMeasurement> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const stage = document.querySelector(".studio-full-editor-stage .clip-player, .studio-full-editor-stage video");
    const stageRect = stage?.getBoundingClientRect();
    const tabs = [...document.querySelectorAll("[role='tab']")];

    // "Reachable" means: inside the viewport vertically, and not clipped to zero by an ancestor's overflow.
    const railReachable = tabs.length > 0 && tabs.every((tab) => {
      const r = tab.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1;
    });

    // Panels must not overlap. Compared pairwise on the visible rectangles of the stage and the side panel.
    const panels = [".studio-full-editor-stage", ".studio-editor-side", ".studio-editor-timeline"]
      .map((selector) => document.querySelector(selector)?.getBoundingClientRect())
      .filter((r): r is DOMRect => Boolean(r) && r!.width > 0 && r!.height > 0);
    let panelsIntersect = false;
    for (let i = 0; i < panels.length; i += 1) {
      for (let j = i + 1; j < panels.length; j += 1) {
        const a = panels[i];
        const b = panels[j];
        const overlapX = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const overlapY = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        // A few pixels of shared border is not an overlap; a real one is at least 8px on both axes.
        if (overlapX > 8 && overlapY > 8) panelsIntersect = true;
      }
    }

    const named = ["Save changes", "Export", "Captions", "Text", "Layout", "Audio"];
    const visiblePrimaryActions = named.filter((label) => {
      const el = [...document.querySelectorAll("button, [role='tab']")]
        .find((node) => (node.textContent ?? "").trim() === label || node.getAttribute("aria-label") === label);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1;
    });

    // The timeline strip must be fully visible. Counting its buttons was the first idea and it was worthless: the lane body
    // holds one absolutely-positioned block per caption word - 1302 of them on a real clip - so a count is always true and can
    // never fail. What DG6.1 actually cares about is whether a creator can SEE and reach the strip.
    const strip = document.querySelector(".studio-editor-timeline");
    const stripRect = strip?.getBoundingClientRect();
    const timelineInView = Boolean(stripRect && stripRect.height > 0
      && stripRect.top >= 0 && stripRect.bottom <= window.innerHeight + 1);

    // The one real control in the strip: split/merge. Absent is legitimate (a clip with no room to split); out of view is not.
    const action = document.querySelector(".clip-timeline-split");
    const actionRect = action?.getBoundingClientRect();
    const timelineActionReachable = !action
      || Boolean(actionRect && actionRect.width > 0 && actionRect.height > 0
        && actionRect.top >= 0 && actionRect.bottom <= window.innerHeight + 1);

    return {
      overflowX: Math.max(0, doc.scrollWidth - doc.clientWidth),
      stageWidth: Math.round(stageRect?.width ?? 0),
      railReachable,
      panelsIntersect,
      timelineInView,
      timelineActionReachable,
      visiblePrimaryActions,
    };
  });
}

function watchConsole(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return { errors: () => errors };
}

function watchNetwork(page: Page) {
  const failed: string[] = [];
  page.on("requestfailed", (r) => {
    if (/\.(mp4|jpg)/.test(r.url())) return;
    failed.push(`${r.method()} ${r.url()} ${r.failure()?.errorText ?? ""}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 500) failed.push(`${r.request().method()} ${r.url()} -> ${r.status()}`);
  });
  return { failed: () => failed };
}

async function stub(page: Page) {
  const context = page.context();
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-dg6-fixture-auth-token", JSON.stringify({
      access_token: "t", refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "u", email: "u@example.test" } }));
  });
  const media = await readFile(resolve(__dirname, "../../../tests/fixtures/media/plain.mp4"));
  await context.route(`**${sample}*`, (r) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(r.request().headers().range ?? "");
    if (!range) return r.fulfill({ contentType: "video/mp4", body: media, headers: { "accept-ranges": "bytes" } });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1;
    return r.fulfill({ status: 206, contentType: "video/mp4", body: media.subarray(start, end + 1),
      headers: { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${media.length}` } });
  });
  await context.route("**/staging/config", (r) => r.fulfill({ json: { url: provider, publishable_key: "k" } }));
  await context.route(`${provider}/auth/v1/**`, (r) => r.fulfill({ json: { id: "u", email: "u@example.test" },
    headers: { "access-control-allow-origin": "*" } }));

  await context.route("**/v1/**", (r) => {
    const p = new URL(r.request().url()).pathname;
    const cp = `${jobPath}/clips/dg6-clip`;
    if (p === "/v1/me/bootstrap") return r.fulfill({ json: { workspace: { id: "dg6-space" }, jobs: [job],
      next_cursor: null, favourites: [], detail: null } });
    if (p === "/v1/me/processing-usage") return r.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (p === "/v1/workspaces/personal") return r.fulfill({ json: { id: "dg6-space" } });
    if (p === `${workspace}/jobs`) return r.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (p === `${jobPath}/detail`) return r.fulfill({ json: { job, clips: [clip] } });
    if (p === `${jobPath}/transcript`) return r.fulfill({ json: { source_preview_url: sample, words } });
    if (p === `${workspace}/creators`) return r.fulfill({ json: { creators: [], next_cursor: null } });
    if (p === `${workspace}/library`) return r.fulfill({ json: { favourites: [], collections: [] } });
    if (p === `${workspace}/clip-options`) return r.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    if (p === `${cp}/links`) return r.fulfill({ json: { preview_url: sample, download_url: sample } });
    if (p === `${cp}/proxy`) return r.fulfill({ json: { url: sample, kind: "proxy", fallback: false, expires_in: 300,
      start_us: 0, end_us: END_US } });
    if (p === `${cp}/edit`) return r.fulfill({ json: { revision: 3, document: {
      schema_version: 1, segments: [{ source_start_us: 0, source_end_us: END_US, output_start_us: 0 }],
      captions: { hidden: [], text: {} }, geometry: { caption_style: "bounce", layout: "blur" },
      audio: {}, overlay: null, source: {}, marks: [], hook: { kind: "text", text: "A HEADING" } } } });
    return r.fulfill({ status: 404, json: {} });
  });
}

/** Open the full editor on the fixture clip and wait for it to be interactive. */
async function openEditor(page: Page) {
  // No `?clip=` here on purpose. That parameter opens the clip dialog as a MODAL on load, which then intercepts the card
  // press - the click hangs rather than failing, because Playwright keeps retrying against an occluded element.
  console.log("STEP goto");
  await page.goto("/videos/?job=dg6-job");
  console.log("STEP goto-done");
  const card = page.getByRole("button", { name: "Open clip: DG6 layout" });
  await expect(card).toBeVisible({ timeout: 20000 });
  console.log("STEP card-visible");
  await card.click();
  console.log("STEP card-clicked");
  const dialog = page.locator("dialog[open]").first();
  await expect(dialog).toBeVisible({ timeout: 15000 });
  console.log("STEP dialog-visible");
  await dialog.getByRole("button", { name: "Edit view" }).click({ force: true });
  console.log("STEP editview-clicked");
  const editor = page.locator("dialog[open]", { has: page.getByRole("textbox", { name: "Clip title" }) });
  // Diagnostic first: if the editor does not mount, say which dialogs DID open rather than timing out an opaque locator.
  await page.waitForFunction(() => document.querySelectorAll(".studio-full-editor[open]").length > 0, undefined,
    { timeout: 30000 }).catch(async () => {
    const open = await page.evaluate(() => [...document.querySelectorAll("dialog")].map((d) => d.className + ":" + d.open));
    throw new Error(`the editor dialog never opened; open dialogs were ${JSON.stringify(open)}`);
  });
  await expect(editor).toBeVisible({ timeout: 15000 });
  await expect(editor.locator(".studio-full-editor-stage")).toBeVisible({ timeout: 15000 });
}

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");

// A 900-word transcript is the realistic case and it takes the dialog a moment to lay out. The default 30 s is measured against
// a small fixture and times out before the editor is interactive, which would look like a layout failure.
test.setTimeout(90_000);

for (const size of [{ width: 1280, height: 900 }, { width: 1024, height: 768 }]) {
  test(`the editor is fully usable at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    const console_ = watchConsole(page);
    const net = watchNetwork(page);
    await stub(page);
    await openEditor(page);

    const m = await measureLayout(page);
    // Printed so a failing run and a passing run both leave the numbers in the report.
    console.log(`LAYOUT ${size.width}x${size.height}`, JSON.stringify(m));

    expect(m.overflowX, `the page scrolls ${m.overflowX}px sideways`).toBeLessThanOrEqual(1);
    expect(m.stageWidth, "the picture is squeezed too far to judge a caption position").toBeGreaterThanOrEqual(240);
    expect(m.railReachable, "the tool rail is below the fold, so a tool cannot be chosen").toBe(true);
    expect(m.panelsIntersect, "two editor panels are drawn over each other").toBe(false);
    for (const label of ["Save changes", "Export", "Captions", "Text", "Layout", "Audio"]) {
      expect(m.visiblePrimaryActions, `${label} is not reachable without scrolling`).toContain(label);
    }
    expect(m.timelineInView, "the timeline strip is pushed out of the viewport").toBe(true);
    expect(m.timelineActionReachable, "the split/merge control is out of the viewport").toBe(true);

    // DG6.1 asks for before/after screenshots at both sizes. Written next to the spec's evidence so a reviewer can see what
    // the numbers describe, in the same commit as the numbers.
    await page.screenshot({ path: `../../docs/research/screenshots/editor-${size.width}x${size.height}.png` });

    expect(console_.errors(), `console: ${JSON.stringify(console_.errors())}`).toEqual([]);
    expect(net.failed(), `failed requests: ${JSON.stringify(net.failed())}`).toEqual([]);
  });
}

/**
 * The stage is sized by HEIGHT, and that is the right call — but it means the panel width is not what limits it.
 *
 * This asserts the actual relationship rather than the assumed one. `.studio-full-editor-stage .clip-player` is `height: 62vh`
 * with `aspect-ratio: 9/16`, so the width is a CONSEQUENCE: 62% of 900 is 558px tall, which is 314px wide; at 768 it is 476
 * tall and 268 wide. The 628px of column left over at 1024 is largely empty.
 *
 * Written down because the first version of the DG6 plan assumed the panel's `minmax(380px, 30%)` floor was squeezing the
 * stage and planned to widen it. That premise was wrong: the measurement showed 628px available and 268 used. A plan that
 * "fixes" this by shrinking the panel would have changed nothing and reported success.
 */
test("the stage width follows the height cap, not the panel width", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await stub(page);
  await openEditor(page);
  const relation = await page.evaluate(() => {
    const el = document.querySelector(".studio-full-editor-stage .clip-player, .studio-full-editor-stage video");
    const stage = document.querySelector(".studio-full-editor-stage");
    const panel = document.querySelector(".studio-editor-side");
    const r = el?.getBoundingClientRect();
    const s = stage?.getBoundingClientRect();
    const p = panel?.getBoundingClientRect();
    return {
      heightFraction: r && window.innerHeight ? +(r.height / window.innerHeight).toFixed(3) : null,
      stageColumnWidth: Math.round(s?.width ?? 0),
      panelWidth: Math.round(p?.width ?? 0),
      spentOfColumn: r && s ? +(r.width / s.width).toFixed(3) : null,
    };
  });
  console.log("STAGE-RELATION", JSON.stringify(relation));
  // Height-driven: the cap in globals.css (68%), plus the stage's own padding.
  expect(relation.heightFraction).toBeGreaterThan(0.60);
  expect(relation.heightFraction).toBeLessThan(0.74);
  // And the picture does not fill the column, which is what proves the panel is not the constraint.
  expect(relation.spentOfColumn, "the stage fills its column, so the panel IS the constraint after all")
    .toBeLessThan(0.9);
});


/**
 * DG6.1: one dialog owns the screen.
 *
 * On live data the editor opened with TWO `dialog[open]` elements - the clip dialog (`clip-dialog studio-surface
 * studio-inspector`) and the full editor (`clip-dialog studio-full-editor`). Both are modal, so both are focusable and both
 * receive pointer events in their own stacking band. That is an accessibility fault (a screen reader sees two modals) and a
 * source of "my click did nothing" when the press lands in the lower one.
 */
test("only the editor dialog is open while editing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const console_ = watchConsole(page);
  await stub(page);
  await openEditor(page);

  const count = await page.locator("dialog[open]").count();
  expect(count, "two modals are open at once, so focus and pointer events are split between them").toBe(1);

  // And the one that is open is the editor - a press near the top must reach it, not something behind it.
  const owner = await page.evaluate(() => {
    const el = document.elementFromPoint(60, 400);
    return el?.closest("dialog")?.className ?? null;
  });
  expect(owner).toContain("studio-full-editor");

  // Closing the editor must hand the screen BACK to the clip dialog. Suppressing the clip dialog while the editor is open is
  // easy to write in a way that also suppresses it afterwards, which would strand the creator on the clip grid.
  await page.getByRole("button", { name: "Back to the clips" }).click({ force: true });
  await expect(page.locator(".studio-full-editor[open]")).toHaveCount(0, { timeout: 10000 });
  await expect(page.locator("dialog[open]").first()).toBeVisible({ timeout: 10000 });
  expect(await page.locator("dialog[open]").count(), "the clip dialog did not come back").toBe(1);

  expect(console_.errors(), `console: ${JSON.stringify(console_.errors())}`).toEqual([]);
});

test("the hook is the same apparent size on the clip card and in the editor", async ({ page }) => {
  // The owner reported the heading showing at one size on the clips list and a different size in the editor. The geometry
  // was never wrong: Pillow and Canvas both measure "THREE HEARTS STOP" at 966px at 96px, so the renderer and the preview
  // agree to the pixel. What differed was how much of the 1080x1920 frame each surface SHOWED. A square cover with
  // `object-fit: cover` crops 44% of the frame away and magnifies the rest by 1.78x, so the same fixed 96px heading read as
  // 14.4% of the thumbnail's height against 8.1% of the editor's.
  //
  // The invariant asserted here is the one that cannot drift: both surfaces must show the WHOLE frame, so the heading
  // occupies the same share of each. Checking two magic percentages would pass while both were wrong together.
  await page.setViewportSize({ width: 1280, height: 900 });
  const console_ = watchConsole(page);
  await stub(page);

  await page.goto("/videos/?job=dg6-job");
  await expect(page.getByRole("button", { name: "Open clip: DG6 layout" })).toBeVisible({ timeout: 20000 });

  // Measure the card in BOTH layouts, because the list was the square one.
  const measureCover = async () => page.evaluate(() => {
    const img = document.querySelector(".clip-cover img") as HTMLImageElement | null;
    if (!img) return null;
    const r = img.getBoundingClientRect();
    const cs = getComputedStyle(img);
    const natural = { w: img.naturalWidth || 1080, h: img.naturalHeight || 1920 };
    const scale = cs.objectFit === "cover"
      ? Math.max(r.width / natural.w, r.height / natural.h)
      : Math.min(r.width / natural.w, r.height / natural.h);
    // The share of the source frame the box actually shows. 1 means the whole frame, which is the invariant.
    return { box: `${r.width}x${r.height}`, aspect: cs.aspectRatio, fit: cs.objectFit,
      frameShown: (r.height / scale) / natural.h };
  });

  const grid = await measureCover();
  expect(grid, "the clip card had no cover to measure").not.toBeNull();
  expect(grid!.frameShown, `grid cover shows only ${(grid!.frameShown * 100).toFixed(0)}% of the frame, so the heading is cropped and magnified`)
    .toBeGreaterThan(0.99);

  await page.getByRole("button", { name: "List view" }).click();
  const list = await measureCover();
  expect(list, "the clip card had no cover to measure in list view").not.toBeNull();
  expect(list!.frameShown, `list cover shows only ${(list!.frameShown * 100).toFixed(0)}% of the frame, so the heading is cropped and magnified`)
    .toBeGreaterThan(0.99);

  // And the editor shows the whole frame too, so the two agree by construction rather than by matching constants.
  await openEditor(page);
  const editorFrameShown = await page.evaluate(() => {
    const canvas = document.querySelector("dialog[open] .clip-player-captions") as HTMLCanvasElement | null;
    if (!canvas) return null;
    const r = canvas.getBoundingClientRect();
    const ratio = canvas.width / canvas.height;
    // The canvas backing store is the 1080x1920 frame scaled uniformly; a mismatch would mean it is being stretched.
    return { aspect: r.width / r.height, backingAspect: ratio };
  });
  expect(editorFrameShown, "the editor canvas was not found").not.toBeNull();
  expect(editorFrameShown!.aspect, "the editor canvas is not 9:16, so it is not showing the whole frame")
    .toBeCloseTo(9 / 16, 1);

  expect(console_.errors(), `console: ${JSON.stringify(console_.errors())}`).toEqual([]);
});
