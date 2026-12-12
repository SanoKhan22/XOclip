/**
 * A dragged text layer is in the same place after Save and a reload (DG4.1, DG4.2).
 *
 * The manipulation tests prove the preview moves. They cannot prove the move was STORED, and a layer that springs back to its
 * default position is the same class of defect as one that never moved - the owner's report earlier in this round was exactly
 * that shape ("I change it in Quick Edit and it does not appear in the editor").
 *
 * Two assertions, and the second is the one that catches a regression:
 *
 *   1. the document the PUT carried has the dragged fractions;
 *   2. reloading and reopening shows those same values, because the stored document is what the editor reads.
 *
 * Plus the gesture-specific case from the plan's Review Focus: undo after a Save must revert the WHOLE drag in one press.
 * History is deliberately kept across a save, so this is where a gesture boundary that leaks shows up.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { handleBoxes } from "../features/projects/overlay-handles.ts";

const FRAME_W = 1080;
const FRAME_H = 1920;
const START_US = 0;
const END_US = 3_900_000;

/** The layer the fixture document carries: known position and size, so the drag target is arithmetic rather than a guess. */
const LAYER = { kind: "text" as const, text: "HEADLINE", x: 0.5, y: 0.2, size: 0.08, colour: "#FFFFFF",
                from_us: 0, to_us: END_US };

const provider = "https://xoclip-persist-fixture.supabase.co";
const workspace = "/v1/workspaces/persist-space";
const job = { id: "persist-job", filename: "Persist sample.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";

const clip = { id: "persist-clip", title: "Persist clip", start: 0, end: END_US / 1_000_000, status: "done",
  file: "persist-clip.mp4", cover: "persist-clip.jpg", version: 1, thumbnail_url: "/sample/xoclip-demo-clean.jpg",
  captions: true, style: "bounce", layout: "blur" };

const editDocument = () => ({
  schema_version: 1,
  segments: [{ source_start_us: START_US, source_end_us: END_US, output_start_us: 0 }],
  captions: { hidden: [], text: {} },
  geometry: {}, audio: {}, source: {}, marks: [],
  overlay: { ...LAYER },
});

async function stub(page: Page) {
  const context = page.context();
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-persist-fixture-auth-token", JSON.stringify({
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

  // The stored head. A PUT replaces it, so the reload sees exactly what the save carried - which is the whole point.
  let stored = { revision: 1, document: editDocument() };
  let written: { x: number; y: number; size: number } | null = null;

  await context.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const clipPath = `${jobPath}/clips/persist-clip`;
    if (path === "/v1/me/bootstrap") return route.fulfill({ json: {
      workspace: { id: "persist-space" }, jobs: [job], next_cursor: null, favourites: [], detail: null } });
    if (path === "/v1/me/processing-usage") return route.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "persist-space" } });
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
    if (path === `${clipPath}/edit`) {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() as { base_revision: number; document: typeof stored.document };
        written = body.document.overlay as unknown as { x: number; y: number; size: number };
        stored = { revision: body.base_revision + 1, document: body.document };
        return route.fulfill({ status: 201, json: stored });
      }
      return route.fulfill({ json: stored });
    }
    return route.fulfill({ status: 404, json: { detail: "not stubbed" } });
  });
  return {
    written: () => written,
    stored: () => stored,
  };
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

test("a dragged layer is in the same place after Save and a reload", async ({ page }) => {
  const console_ = watchConsole(page);
  const api = await stub(page);
  await page.goto("/videos/?job=persist-job&clip=persist-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  await page.getByRole("tab", { name: "Text" }).click();

  const canvas = page.locator(".clip-player-captions");
  await expect(canvas).toBeVisible();
  await expect(page.getByLabel("Text size")).toHaveValue(String(LAYER.size));
  const box = (await canvas.boundingBox())!;

  // Drag the text itself (not a corner) to a known place: from its anchor to 70% across and 40% down.
  const from = { x: box.x + box.width * LAYER.x, y: box.y + box.height * LAYER.y };
  const to = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.4 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();

  await page.getByRole("button", { name: "Save changes" }).click();

  // 1. The saved document carries the dragged fractions.
  await expect.poll(() => api.written(), { timeout: 10000 }).not.toBeNull();
  const saved = api.written()!;
  expect(saved.x, `stored x was ${saved.x}`).toBeCloseTo(0.7, 1);
  expect(saved.y, `stored y was ${saved.y}`).toBeCloseTo(0.4, 1);

  // 2. Reload and reopen: the editor must DRAW the layer where it was saved. Reading the stub would only prove the stub holds
  // it; reading the canvas proves the reloaded document reached the component. The layer's ink is found by sampling the
  // canvas for non-transparent pixels and taking their centre of mass, which is the stored anchor.
  await page.reload();
  await page.getByRole("button", { name: "Edit view" }).click();
  await page.getByRole("tab", { name: "Text" }).click();
  const reopened = page.locator(".clip-player-captions");
  await expect(reopened).toBeVisible();
  // Wait for the repaint: the canvas is blank until the document arrives.
  await expect.poll(() => reopened.evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext("2d")!;
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted += 1;
    return painted;
  }), { timeout: 10000 }).toBeGreaterThan(0);

  const ink = await reopened.evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext("2d")!;
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    let sx = 0, sy = 0, n = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (data[(y * width + x) * 4 + 3] > 0) { sx += x; sy += y; n += 1; }
      }
    }
    return n ? { x: sx / n / width, y: sy / n / height } : null;
  });
  expect(ink, "the layer must be painted after the reload").not.toBeNull();
  expect(ink!.x, `painted x ${ink!.x} must match the saved ${saved.x}`).toBeCloseTo(saved.x, 1);
  expect(ink!.y, `painted y ${ink!.y} must match the saved ${saved.y}`).toBeCloseTo(saved.y, 1);

  // A clean console is part of the acceptance, not a nicety.
  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});

test("undo after a Save reverts the whole drag in one press", async ({ page }) => {
  const console_ = watchConsole(page);
  // History is deliberately kept across a save, so this is where a gesture boundary that leaks shows up: if the drag were
  // recorded per pointer move, one undo would step back a pixel and the value would not return to where it started.
  const api = await stub(page);
  await page.goto("/videos/?job=persist-job&clip=persist-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  await page.getByRole("tab", { name: "Text" }).click();
  const canvas = page.locator(".clip-player-captions");
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;

  const from = { x: box.x + box.width * LAYER.x, y: box.y + box.height * LAYER.y };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.4, { steps: 12 });
  await page.mouse.up();

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => api.written(), { timeout: 10000 }).not.toBeNull();
  const dragged = api.written()!;
  expect(dragged.x).toBeCloseTo(0.7, 1);

  // Undo reverts the OPEN document; the stored row changes only on the next save, so reading the store alone would wait for
  // a write that is not coming. Saving again is the honest measurement: what the ONE undo press left in the document is what
  // the second PUT carries. A per-move history would need hundreds of presses for x to climb back to 0.5.
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => api.written()?.x, { timeout: 10000 }).toBeCloseTo(LAYER.x, 1);

  // A clean console is part of the acceptance, not a nicety.
  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});
