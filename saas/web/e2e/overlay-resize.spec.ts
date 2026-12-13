/**
 * Dragging a corner handle resizes the text layer, and one undo puts it back (DG4.1, DG4.2).
 *
 * The unit tests pin the geometry and the wiring. This drives the real component in Chromium because the question the owner
 * will ask is "does dragging the corner actually change the size" - and a handle that is drawn but unreachable is precisely
 * the defect DG4 exists to remove.
 *
 * Reads the size through the slider's `value`, which is the stored document value, so the assertion is about the document
 * and not about a rendered pixel count.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { handleBoxes } from "../features/projects/overlay-handles.ts";

const FRAME_W = 1080;
const FRAME_H = 1920;

const provider = "https://xoclip-resize-fixture.supabase.co";
const workspace = "/v1/workspaces/resize-space";
const job = { id: "resize-job", filename: "Resize sample.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";
const START_US = 0;
const END_US = 3_900_000;

/** The layer the fixture document carries. Used to compute where its handles actually are. */
const LAYER = { kind: "text" as const, text: "HEADLINE", x: 0.5, y: 0.2, size: 0.08, colour: "#FFFFFF",
                from_us: 0, to_us: END_US };

const clip = { id: "resize-clip", title: "Resize clip", start: 0, end: END_US / 1_000_000, status: "done",
  file: "resize-clip.mp4", cover: "resize-clip.jpg", version: 1, thumbnail_url: "/sample/xoclip-demo-clean.jpg",
  captions: true, style: "bounce", layout: "blur" };

async function stub(page: Page) {
  const context = page.context();
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-resize-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-user", email: "fixture@example.test" },
    }));
  });
  const media = await readFile(resolve(__dirname, "../../../tests/fixtures/media/plain.mp4"));
  await context.route(`**${sample}*`, (route) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    if (!range) return route.fulfill({ contentType: "video/mp4", body: media, headers: { "accept-ranges": "bytes" } });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1;
    return route.fulfill({
      status: 206, contentType: "video/mp4", body: media.subarray(start, end + 1),
      headers: { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${media.length}` },
    });
  });
  await context.route("**/staging/config", (route) => route.fulfill({
    json: { url: provider, publishable_key: "sb_publishable_fixture" } }));
  await context.route(`${provider}/auth/v1/**`, (route) => route.fulfill({
    json: { id: "fixture-user", email: "fixture@example.test" }, headers: { "access-control-allow-origin": "*" } }));
  await context.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const clipPath = `${jobPath}/clips/resize-clip`;
    if (path === "/v1/me/bootstrap") return route.fulfill({ json: {
      workspace: { id: "resize-space" }, jobs: [job], next_cursor: null, favourites: [], detail: null } });
    if (path === "/v1/me/processing-usage") return route.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "resize-space" } });
    if (path === `${workspace}/jobs`) return route.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (path === `${jobPath}/detail`) return route.fulfill({ json: { job, clips: [clip] } });
    if (path === `${jobPath}/transcript`) return route.fulfill({ json: { source_preview_url: sample, words: [
      { id: "w1", w: "title", s: 0.1, e: 0.5 } ] } });
    if (path === `${workspace}/creators`) return route.fulfill({ json: { creators: [], next_cursor: null } });
    if (path === `${workspace}/library`) return route.fulfill({ json: { favourites: [], collections: [] } });
    if (path === `${workspace}/clip-options`) return route.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    if (path === `${clipPath}/links`) return route.fulfill({ json: { preview_url: sample, download_url: sample } });
    if (path === `${clipPath}/remakes`) return route.fulfill({ json: null });
    if (path === `${clipPath}/proxy`) return route.fulfill({ json: {
      url: sample, kind: "proxy", fallback: false, expires_in: 300, start_us: START_US, end_us: END_US } });
    if (path === `${clipPath}/edit`) return route.fulfill({ json: { revision: 1, document: {
      schema_version: 1,
      segments: [{ source_start_us: START_US, source_end_us: END_US, output_start_us: 0 }],
      captions: { hidden: [], text: {} },
      // A text layer is present and near the top, so its corner handles are well clear of the transport controls.
      geometry: {}, audio: {}, source: {}, marks: [],
      overlay: { kind: "text", text: "HEADLINE", x: 0.5, y: 0.2, size: 0.08, colour: "#FFFFFF",
                 from_us: 0, to_us: END_US },
    } } });
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
}


/**
 * Collect console errors for the life of a page, so "the console is clean" is asserted rather than eyeballed.
 *
 * A Chromium pass that ignores the console can be green while the app throws on every render: the captions still paint, the
 * assertions still hold, and the errors stay invisible. These slices are meant to close with a clean console.
 */
function watchConsole(page: Page): { errors: () => string[] } {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return { errors: () => errors };
}

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");

test("dragging a corner handle grows the text, and one undo restores it", async ({ page }) => {
  const console_ = watchConsole(page);
  await stub(page);
  await page.goto("/videos/?job=resize-job&clip=resize-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  await page.getByRole("tab", { name: "Text" }).click();

  const size = page.getByLabel("Text size");
  await expect(size).toBeVisible();
  // The control renders as soon as the Text tab opens, but its value only arrives with the overlay. Reading it while the
  // document is still loading yields NaN, which then makes every later comparison meaningless.
  await expect.poll(() => size.inputValue()).toMatch(/^0\.\d+$/);
  const before = Number(await size.inputValue());

  const canvas = page.locator(".clip-player-captions");
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;

  // Derived from what the CANVAS drew, not from a computed box. `handleBoxes` measures the text with whatever measure it is
  // given, and the player measures with the real font; a box computed here from an estimate is a few pixels off, which is
  // enough to miss a 22 px handle and land on the layer instead - a test that silently stopped testing the handle.
  const corner = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d")!;
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    // The handles are solid squares of the selection colour, drawn last and outside the ring. The bottom-right-most painted
    // pixel belongs to that corner handle.
    let best = null as null | { x: number; y: number };
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (data[(y * width + x) * 4 + 3] === 0) continue;
        if (!best || x + y > best.x + best.y) best = { x, y };
      }
    }
    // Normalised by the CANVAS backing-store size, which is not 1080x1920 - it is the device-pixel size of the element.
    return best ? { x: best.x / width, y: best.y / height } : null;
  });
  expect(corner, "the selected overlay must paint something").not.toBeNull();
  const handle = { cx: corner!.x, cy: corner!.y };
  const toCss = (fx: number, fy: number) => ({
    x: box.x + (fx / FRAME_W) * box.width,
    y: box.y + (fy / FRAME_H) * box.height,
  });
  // `corner` is already a fraction of the canvas, so it maps straight onto the box.
  const grab = { x: box.x + handle.cx * box.width, y: box.y + handle.cy * box.height };

  // Drag the bottom-right corner outwards: down and to the right, which grows the box symmetrically about its anchor.
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + box.width * 0.15, grab.y + box.height * 0.10, { steps: 10 });
  await page.mouse.up();

  // Read the value directly rather than through `expect.poll`: inside a poll an element that re-renders between calls can
  // surface as a non-numeric sample, which reports as NaN and hides the real number.
  const after = await page.evaluate(() =>
    Number((document.querySelector('input[aria-label="Text size"]') as HTMLInputElement).value));
  console.log("AFTER_SIZE", after, "BEFORE", before);
  expect(after, `dragging the corner must grow the text, got ${after} from ${before}`).toBeGreaterThan(before);

  // The drag is ONE undo step (DG4.2): a single press must return the original size, not step back a pixel.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(size).toHaveValue(String(before));

  // A clean console is part of the acceptance, not a nicety.
  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});

test("the slider accepts the whole range the server does", async ({ page }) => {
  const console_ = watchConsole(page);
  // The slider was hard-coded to 0.03..0.25 while the schema accepts 0.02..0.4, so it silently refused legal sizes.
  await stub(page);
  await page.goto("/videos/?job=resize-job&clip=resize-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  await page.getByRole("tab", { name: "Text" }).click();
  const size = page.getByLabel("Text size");
  await expect(size).toHaveAttribute("min", "0.02");
  await expect(size).toHaveAttribute("max", "0.4");

  // A clean console is part of the acceptance, not a nicety.
  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});
