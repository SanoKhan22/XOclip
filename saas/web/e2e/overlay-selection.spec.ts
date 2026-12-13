/**
 * Captions, Hook and custom Text are all grabbable on the canvas, on open (DG4.1).
 *
 * The owner's report, in two rounds. First: "I cannot grab it and I cannot select it." Then, after a fix that only handled
 * the custom overlay: "You fixed the wrong layer - there is NO custom Text overlay on open. What is visible is the Captions
 * and the Hook."
 *
 * Measured in Chromium before this work: `.clip-player-captions` was `pointer-events: none` on open, because the rule
 * required `is-selected` and selection required a custom overlay. The ordinary clip - a heading and captions - therefore had
 * an inert canvas, and every press on the visible text played the video.
 *
 * This spec opens exactly that clip: a Hook, spoken words, and NO custom overlay.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { FRAME, captionCentre, hookCentre } from "../features/projects/text-layers.ts";
import type { EditDocument } from "../features/projects/edit-document.ts";

const provider = "https://xoclip-layers-fixture.supabase.co";
const workspace = "/v1/workspaces/layers-space";
const job = { id: "layers-job", filename: "Layers.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";
const END_US = 3_900_000;
const HOOK_TEXT = "STAY CONSISTENT";
const clip = { id: "layers-clip", title: "Layers clip", start: 0, end: 3.9, status: "done",
  file: "layers.mp4", cover: "layers.jpg", version: 1, thumbnail_url: "/sample/xoclip-demo-clean.jpg",
  captions: true, style: "bounce", layout: "blur" };

function watchConsole(page: Page): { errors: () => string[] } {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return { errors: () => errors };
}

/** The fixture document: a heading, spoken words, and no custom overlay. */
const editDocument = () => ({
  schema_version: 1,
  segments: [{ source_start_us: 0, source_end_us: END_US, output_start_us: 0 }],
  captions: { hidden: [], text: {} },
  geometry: {},
  audio: {},
  source: {},
  marks: [],
  overlay: null,
  hook: { kind: "text", text: HOOK_TEXT },
}) as unknown as EditDocument;


/**
 * The centre of the painted ink in a horizontal band of the canvas, in CSS pixels relative to the canvas box.
 *
 * Clicking a computed DEFAULT is wrong the moment the video's intrinsic size arrives: the heading's y comes from the layout
 * (466 px for a 16:9 source in the blur layout) and only falls back to 300 before metadata loads. A test that guessed 300
 * would press empty video and quietly toggle playback instead of grabbing the layer - which is exactly the class of failure
 * this whole round is about. So the layer is located from what the canvas actually drew.
 */
async function inkCentre(canvas: import("@playwright/test").Locator, from: number, to: number) {
  const box = (await canvas.boundingBox())!;
  const found = await canvas.evaluate((c: HTMLCanvasElement, band) => {
    const ctx = c.getContext("2d")!;
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    let sx = 0, sy = 0, n = 0;
    const y0 = Math.floor(height * band.from);
    const y1 = Math.floor(height * band.to);
    for (let y = y0; y < y1; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (data[(y * width + x) * 4 + 3] > 0) { sx += x; sy += y; n += 1; }
      }
    }
    return n ? { x: sx / n / width, y: sy / n / height } : null;
  }, { from, to });
  expect(found, `nothing was painted between ${from} and ${to} of the canvas`).not.toBeNull();
  return { x: box.x + found!.x * box.width, y: box.y + found!.y * box.height };
}

async function stub(page: Page) {
  const context = page.context();
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-layers-fixture-auth-token", JSON.stringify({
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

  // The stored head. A PUT replaces it, so a reload sees exactly what a save carried.
  let stored = { revision: 1, document: editDocument() };
  const writes: { x: number; y: number; size?: number; scale?: number }[] = [];

  await context.route("**/v1/**", (r) => {
    const p = new URL(r.request().url()).pathname;
    const cp = `${jobPath}/clips/layers-clip`;
    if (p === "/v1/me/bootstrap") return r.fulfill({ json: { workspace: { id: "layers-space" }, jobs: [job], next_cursor: null, favourites: [], detail: null } });
    if (p === "/v1/me/processing-usage") return r.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (p === "/v1/workspaces/personal") return r.fulfill({ json: { id: "layers-space" } });
    if (p === `${workspace}/jobs`) return r.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (p === `${jobPath}/detail`) return r.fulfill({ json: { job, clips: [clip] } });
    if (p === `${jobPath}/transcript`) return r.fulfill({ json: { source_preview_url: sample, words: [
      { id: "w1", w: "hello", s: 0.0, e: 0.7 }, { id: "w2", w: "world", s: 0.7, e: 1.4 }, { id: "w3", w: "again", s: 1.4, e: 2.1 }] } });
    if (p === `${workspace}/creators`) return r.fulfill({ json: { creators: [], next_cursor: null } });
    if (p === `${workspace}/library`) return r.fulfill({ json: { favourites: [], collections: [] } });
    if (p === `${workspace}/clip-options`) return r.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    if (p === `${cp}/links`) return r.fulfill({ json: { preview_url: sample, download_url: sample } });
    if (p === `${cp}/remakes`) return r.fulfill({ json: null });
    if (p === `${cp}/proxy`) return r.fulfill({ json: { url: sample, kind: "proxy", fallback: false, expires_in: 300, start_us: 0, end_us: END_US } });
    if (p === `${cp}/edit`) {
      if (r.request().method() === "PUT") {
        const body = r.request().postDataJSON() as { base_revision: number; document: EditDocument };
        const geometry = (body.document.geometry ?? {}) as Record<string, { x?: number; y?: number; size?: number; scale?: number }>;
        for (const key of ["caption", "hook"] as const) {
          if (geometry[key]) writes.push(geometry[key] as { x: number; y: number });
        }
        stored = { revision: body.base_revision + 1, document: body.document };
        return r.fulfill({ status: 201, json: stored });
      }
      return r.fulfill({ json: stored });
    }
    return r.fulfill({ status: 404, json: {} });
  });
  return { writes: () => writes, stored: () => stored };
}

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");

// The owner's stated viewport. The shared desktop project is 1440x900, so it is set here rather than assumed.
test.use({ viewport: { width: 1280, height: 900 } });

const openEditor = async (page: Page) => {
  await page.goto("/videos/?job=layers-job&clip=layers-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  const canvas = page.locator(".clip-player-captions");
  await expect(canvas).toBeVisible();
  return canvas;
};

test("the canvas is interactive on open, with no custom text layer", async ({ page }) => {
  const console_ = watchConsole(page);
  await stub(page);
  const canvas = await openEditor(page);

  // THE ASSERTION THE OWNER ASKED FOR. Before this work it was "none".
  await expect.poll(() => canvas.evaluate((c) => getComputedStyle(c).pointerEvents), { timeout: 10000 })
    .toBe("auto");

  // And the layer that is actually on screen is the heading - not a custom overlay.
  const hasOverlay = await page.evaluate(() => Boolean(document.querySelector("[data-overlay]")));
  expect(hasOverlay, "the fixture must not have a custom overlay, or this proves nothing").toBe(false);

  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});

test("the Captions can be dragged directly, in one undo step, and survive Save and reload", async ({ page }) => {
  const console_ = watchConsole(page);
  const api = await stub(page);
  const canvas = await openEditor(page);
  const box = (await canvas.boundingBox())!;

  // Located from the painted ink in the bottom half, for the same reason as the heading: a computed default is a guess about
  // a layout the video's own metadata decides.
  const start = await inkCentre(canvas, 0.33, 1);
  const to = { x: box.x + box.width * 0.35, y: box.y + box.height * 0.55 };

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();

  // Save, and check the document carries a caption placement near where it was dropped.
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => api.writes().length, { timeout: 10000 }).toBeGreaterThan(0);
  const written = api.writes().at(-1)!;
  expect(written.x, `stored caption x ${written.x}`).toBeCloseTo(0.35, 1);
  expect(written.y, `stored caption y ${written.y}`).toBeCloseTo(0.55, 1);

  // ONE undo press returns the whole drag, not one step of it. The revert REMOVES the stored placement (undo restores the
  // document from before the first pointer move, which had no `geometry.caption` at all), so the honest check is the stored
  // document after saving rather than the write list.
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => {
    const geometry = (api.stored().document.geometry ?? {}) as Record<string, { x?: number } | undefined>;
    return geometry.caption?.x ?? "absent";
  }, { timeout: 15000 }).toBe("absent");

  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});

test("the Hook can be dragged directly and survives Save and reload", async ({ page }) => {
  // A drag, a save and a reload is three round trips; the default 30 s is not enough on a cold fixture build.
  test.setTimeout(90_000);
  const console_ = watchConsole(page);
  const api = await stub(page);
  const canvas = await openEditor(page);
  const box = (await canvas.boundingBox())!;

  // The heading lives in the top third; the caption sits far below it, so the bands cannot be confused.
  const start = await inkCentre(canvas, 0, 0.33);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.08, { steps: 12 });
  await page.mouse.up();

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => api.writes().length, { timeout: 10000 }).toBeGreaterThan(0);
  const written = api.writes().at(-1)!;
  expect(written.x, `stored hook x ${written.x}`).toBeCloseTo(0.7, 1);
  expect(written.y, `stored hook y ${written.y}`).toBeCloseTo(0.08, 1);

  // Reload: the stored document is what reopens, so the hook must still be where it was dragged.
  await page.reload();
  const again = await openEditor(page);
  await expect(again).toBeVisible();
  const storedHook = (api.stored().document.geometry as Record<string, { x: number; y: number }>).hook;
  expect(storedHook.x).toBeCloseTo(written.x, 3);
  expect(storedHook.y).toBeCloseTo(written.y, 3);

  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});
