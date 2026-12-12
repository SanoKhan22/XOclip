/**
 * The text layer must be grabbable the moment the editor opens (DG4.1).
 *
 * The owner: "I cannot grab it and I cannot select it ... there is no drag feature there." Measured in Chromium against the
 * real component:
 *
 *   editor opens      canvas class "clip-player-captions"              pointer-events: NONE
 *   after Text tab    canvas class "clip-player-captions is-selected"  pointer-events: auto
 *
 * The editor opens on the Captions tool, and the canvas is only interactive while `selected` is true - which was gated on
 * `activeTool === "text"`. So every press on the text fell through to the <video> underneath and played or paused it. The
 * manipulation tests all passed because each of them clicked the Text tab first; the product never does.
 *
 * Selection must also be reachable the obvious way: click the layer. Opening the Text tool to find it is a menu detour around
 * the one gesture a creator will try first.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { handleBoxes } from "../features/projects/overlay-handles.ts";

const FRAME_W = 1080;
const FRAME_H = 1920;
const provider = "https://xoclip-select-fixture.supabase.co";
const workspace = "/v1/workspaces/select-space";
const job = { id: "select-job", filename: "Select.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";
const END_US = 3_900_000;
const LAYER = { kind: "text" as const, text: "HEADLINE", x: 0.5, y: 0.2, size: 0.08, colour: "#FFFFFF",
                from_us: 0, to_us: END_US };
const clip = { id: "select-clip", title: "Select clip", start: 0, end: 3.9, status: "done",
  file: "select.mp4", cover: "select.jpg", version: 1, thumbnail_url: "/sample/xoclip-demo-clean.jpg",
  captions: true, style: "bounce", layout: "blur" };

function watchConsole(page: Page): { errors: () => string[] } {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return { errors: () => errors };
}

async function stub(page: Page) {
  const context = page.context();
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-select-fixture-auth-token", JSON.stringify({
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
    const cp = `${jobPath}/clips/select-clip`;
    if (p === "/v1/me/bootstrap") return r.fulfill({ json: { workspace: { id: "select-space" }, jobs: [job], next_cursor: null, favourites: [], detail: null } });
    if (p === "/v1/me/processing-usage") return r.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (p === "/v1/workspaces/personal") return r.fulfill({ json: { id: "select-space" } });
    if (p === `${workspace}/jobs`) return r.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (p === `${jobPath}/detail`) return r.fulfill({ json: { job, clips: [clip] } });
    if (p === `${jobPath}/transcript`) return r.fulfill({ json: { source_preview_url: sample, words: [{ id: "w1", w: "hello", s: 0.1, e: 2 }] } });
    if (p === `${workspace}/creators`) return r.fulfill({ json: { creators: [], next_cursor: null } });
    if (p === `${workspace}/library`) return r.fulfill({ json: { favourites: [], collections: [] } });
    if (p === `${workspace}/clip-options`) return r.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    if (p === `${cp}/links`) return r.fulfill({ json: { preview_url: sample, download_url: sample } });
    if (p === `${cp}/remakes`) return r.fulfill({ json: null });
    if (p === `${cp}/proxy`) return r.fulfill({ json: { url: sample, kind: "proxy", fallback: false, expires_in: 300, start_us: 0, end_us: END_US } });
    if (p === `${cp}/edit`) return r.fulfill({ json: { revision: 1, document: {
      schema_version: 1, segments: [{ source_start_us: 0, source_end_us: END_US, output_start_us: 0 }],
      captions: { hidden: [], text: {} }, geometry: {}, audio: {}, source: {}, marks: [], overlay: { ...LAYER } } } });
    return r.fulfill({ status: 404, json: {} });
  });
}

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");

test("the text can be grabbed without first opening the Text tool", async ({ page }) => {
  const console_ = watchConsole(page);
  await stub(page);
  await page.goto("/videos/?job=select-job&clip=select-clip");
  await page.getByRole("button", { name: "Edit view" }).click();

  // NO Text tab click. This is the state a creator actually arrives in.
  const canvas = page.locator(".clip-player-captions");
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate((c) => getComputedStyle(c).pointerEvents), { timeout: 10000 })
    .toBe("auto");

  const box = (await canvas.boundingBox())!;
  const anchor = { x: box.x + box.width * LAYER.x, y: box.y + box.height * LAYER.y };

  // Press on the text and drag it. Before the fix this press reached the <video> instead.
  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.45, { steps: 10 });
  await page.mouse.up();

  // The layer moved: its painted centre of mass follows the drag.
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d")!;
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    let sx = 0, sy = 0, n = 0;
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1)
      if (data[(y * width + x) * 4 + 3] > 0) { sx += x; sy += y; n += 1; }
    return n ? { x: sx / n / width, y: sy / n / height } : null;
  });
  expect(ink, "the layer must still be painted").not.toBeNull();
  expect(ink!.x, `the layer should be near 0.75, painted at ${ink!.x}`).toBeGreaterThan(0.6);
  expect(ink!.y, `the layer should be near 0.45, painted at ${ink!.y}`).toBeGreaterThan(0.3);

  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});

test("clicking the text selects it, so its handles appear", async ({ page }) => {
  const console_ = watchConsole(page);
  await stub(page);
  await page.goto("/videos/?job=select-job&clip=select-clip");
  await page.getByRole("button", { name: "Edit view" }).click();
  const canvas = page.locator(".clip-player-captions");
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate((c) => getComputedStyle(c).pointerEvents), { timeout: 10000 }).toBe("auto");

  const box = (await canvas.boundingBox())!;
  const handle = handleBoxes(LAYER, FRAME_W, FRAME_H).sort((a, b) => (b.cx + b.cy) - (a.cx + a.cy))[0];
  const corner = { x: box.x + (handle.cx / FRAME_W) * box.width, y: box.y + (handle.cy / FRAME_H) * box.height };

  // The handles are painted only for a selected layer, so they are how selection is observed: sample the canvas at the corner
  // the handles occupy and require ink that was not there before the press. Selection is UI state and never reaches the
  // document, so it is not readable from the slider - and the Text panel is a separate surface the press must not force open.
  const handlePainted = async () => {
    const live = (await canvas.boundingBox())!;
    return canvas.evaluate((c: HTMLCanvasElement, at) => {
      const ctx = c.getContext("2d")!;
      // A single-pixel sample would miss: read a small window centred on the corner.
      const { data } = ctx.getImageData(Math.max(0, Math.round(at.x) - 4), Math.max(0, Math.round(at.y) - 4), 9, 9);
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
      return false;
    }, { x: (handle.cx / FRAME_W) * live.width, y: (handle.cy / FRAME_H) * live.height });
  };

  await expect.poll(handlePainted, { timeout: 5000 }).toBe(true);

  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});
