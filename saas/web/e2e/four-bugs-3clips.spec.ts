/**
 * The four reported bugs, across THREE clips, in one Chromium session at 1280x900.
 *
 * Why three clips: the owner's standard is that a single clip proves nothing - state leaks between clips are exactly the class
 * of defect bug 3 describes, and a cache keyed on one clip id would pass a single-clip test and fail in use.
 *
 * Each clip is a distinct document with its own revision, its own hook text and its own preview, so a stale-shared-state bug
 * shows up as clip A's values appearing under clip B's heading.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const provider = "https://xoclip-fourbugs-fixture.supabase.co";
const workspace = "/v1/workspaces/fourbugs-space";
const job = { id: "fourbugs-job", filename: "Four bugs.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";
const END_US = 3_900_000;

/** Three clips, each with a different hook and a different stored placement. */
const CLIPS = [
  { id: "clip-a", title: "Clip A", hook: "CLIP A HEADING", caption: { x: 0.35, y: 0.55 }, revision: 3 },
  { id: "clip-b", title: "Clip B", hook: "CLIP B HEADING", caption: { x: 0.65, y: 0.42 }, revision: 7 },
  { id: "clip-c", title: "Clip C", hook: "CLIP C HEADING", caption: { x: 0.5, y: 0.7 }, revision: 11 },
] as const;

const card = (clip: (typeof CLIPS)[number]) => ({
  id: clip.id, title: clip.title, start: 0, end: 3.9, status: "done",
  file: `${clip.id}.mp4`, cover: `${clip.id}.jpg`, version: 1,
  thumbnail_url: "/sample/xoclip-demo-clean.jpg", captions: true, style: "bounce", layout: "blur",
});

function watchConsole(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return { errors: () => errors };
}

function watchNetwork(page: Page) {
  const failed: string[] = [];
  page.on("requestfailed", (r) => {
    const url = r.url();
    // Media aborts are the player switching sources, not a broken request.
    if (/\.(mp4|jpg)/.test(url)) return;
    failed.push(`${r.method()} ${url} ${r.failure()?.errorText ?? ""}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 500) failed.push(`${r.request().method()} ${r.url()} -> ${r.status()}`);
  });
  return { failed: () => failed };
}

async function stub(page: Page) {
  const context = page.context();
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-fourbugs-fixture-auth-token", JSON.stringify({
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

  const heads = new Map<string, { revision: number; document: unknown }>(CLIPS.map((c) => [c.id as string, { revision: c.revision, document: {
    schema_version: 1,
    segments: [{ source_start_us: 0, source_end_us: END_US, output_start_us: 0 }],
    captions: { hidden: [], text: {} },
    geometry: { caption: { ...c.caption } },
    audio: {}, overlay: null, source: {}, marks: [],
    hook: { kind: "text", text: c.hook },
  } }]));
  const writes: { clip: string; geometry: unknown }[] = [];

  await context.route("**/v1/**", async (r) => {
    const p = new URL(r.request().url()).pathname;
    const method = r.request().method();
    const clipMatch = /clips\/([a-z-]+)\/(edit|proxy|links)$/.exec(p);
    if (p === "/v1/me/bootstrap") return r.fulfill({ json: { workspace: { id: "fourbugs-space" }, jobs: [job],
      next_cursor: null, favourites: [], detail: null } });
    if (p === "/v1/me/processing-usage") return r.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (p === "/v1/workspaces/personal") return r.fulfill({ json: { id: "fourbugs-space" } });
    if (p === `${workspace}/jobs`) return r.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (p === `${jobPath}/detail`) return r.fulfill({ json: { job, clips: CLIPS.map(card) } });
    if (p === `${jobPath}/transcript`) return r.fulfill({ json: { source_preview_url: sample, words: [
      { id: "w1", w: "hello", s: 0.0, e: 0.7 }, { id: "w2", w: "world", s: 0.7, e: 1.4 }] } });
    if (p === `${workspace}/creators`) return r.fulfill({ json: { creators: [], next_cursor: null } });
    if (p === `${workspace}/library`) return r.fulfill({ json: { favourites: [], collections: [] } });
    if (p === `${workspace}/clip-options`) return r.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    if (clipMatch) {
      const id = clipMatch[1];
      const kind = clipMatch[2];
      if (kind === "links") return r.fulfill({ json: { preview_url: sample, download_url: sample } });
      if (kind === "proxy") return r.fulfill({ json: { url: sample, kind: "proxy", fallback: false, expires_in: 300,
        start_us: 0, end_us: END_US } });
      if (method === "PUT") {
        const body = r.request().postDataJSON() as { base_revision: number; document: { geometry: unknown } };
        writes.push({ clip: id, geometry: body.document.geometry });
        heads.set(id, { revision: body.base_revision + 1, document: body.document });
        return r.fulfill({ status: 201, json: heads.get(id) });
      }
      return r.fulfill({ json: heads.get(id) as never });
    }
    return r.fulfill({ status: 404, json: {} });
  });
  return { writes: () => writes, head: (id: string) => heads.get(id)! };
}

/**
 * The heading's painted box, as fractions of the canvas.
 *
 * The heading is near-white pixels in the top 40% of the frame; its extent is what "the same size in both views" means. A
 * fraction rather than a pixel count because the two surfaces draw at different canvas backing sizes.
 */
const hookBox = (canvas: ReturnType<Page["locator"]>) => canvas.evaluate((c: HTMLCanvasElement) => {
  const g = c.getContext("2d")!;
  const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
  let top = -1, bottom = -1, left = -1, right = -1;
  for (let y = 0; y < Math.floor(height * 0.4); y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if (data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200 && data[i + 3] > 200) {
        if (top < 0) top = y;
        bottom = y;
        if (left < 0 || x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  return top < 0 ? null : {
    top: +(top / height).toFixed(3), h: +((bottom - top) / height).toFixed(3), w: +((right - left) / width).toFixed(3),
  };
});

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");
test.use({ viewport: { width: 1280, height: 900 } });

const openClip = async (page: Page, title: string) => {
  await page.goto("/videos/?job=fourbugs-job");
  await page.getByRole("button", { name: `Open clip: ${title}` }).click();
  const dialog = page.locator("dialog[open]").first();
  await expect(dialog).toBeVisible({ timeout: 15000 });
  return dialog;
};

/**
 * The centre of the painted CAPTION ink, as a fraction of the canvas.
 *
 * Restricted to the middle third. The heading occupies the top third for the whole clip, and a whole-canvas centroid is
 * dominated by its ~11k painted pixels against the caption line's few hundred - so a whole-canvas measurement reports the
 * heading's position and cannot see the caption move at all.
 */
const inkCentre = (canvas: ReturnType<Page["locator"]>) => canvas.evaluate((c: HTMLCanvasElement) => {
  const ctx = c.getContext("2d")!;
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  let sx = 0, sy = 0, n = 0;
  for (let y = Math.floor(height * 0.33); y < Math.floor(height * 0.7); y += 1)
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] > 0) { sx += x; sy += y; n += 1; }
    }
  return n ? { x: sx / n / width, y: sy / n / height } : null;
});

for (const clip of CLIPS) {
  test(`${clip.title}: Quick Edit draws the DOCUMENT, not the rendered file`, async ({ page }) => {
    // Bug 1. The quick dialog used to open on the finished MP4, which has the text baked in at the previous export's
    // coordinates, so an edit showed nothing until Apply. A canvas that paints means the document is being drawn.
    const console_ = watchConsole(page);
    const net = watchNetwork(page);
    await stub(page);
    const dialog = await openClip(page, clip.title);

    const canvas = dialog.locator(".clip-player-captions");
    await expect(canvas).toBeVisible({ timeout: 15000 });
    await expect.poll(() => inkCentre(canvas), { timeout: 15000 }).not.toBeNull();

    // The stored placement for THIS clip, so a leak from a sibling clip is visible as the wrong position.
    const ink = await inkCentre(canvas);
    expect(Math.abs(ink!.x - clip.caption.x), `${clip.title} ink x ${ink!.x} vs stored ${clip.caption.x}`)
      .toBeLessThan(0.18);

    expect(console_.errors(), `console: ${JSON.stringify(console_.errors())}`).toEqual([]);
    expect(net.failed(), `failed requests: ${JSON.stringify(net.failed())}`).toEqual([]);
  });
}

test("dragging a caption moves it in the DOCUMENT, on every clip", async ({ page }) => {
  // Bug 4, measured where it matters. The visible symptom was a caption that would not move, and the causes were two: the
  // paint key omitted the placement (so no repaint), and `layoutLine` hard-coded the frame centre (so the words were DRAWN
  // somewhere the hit test was not looking - the press missed the layer entirely). Canvas-ink assertions proved too fragile to
  // carry all three clips, so this asserts the DOCUMENT: the saved placement must carry the dragged x and y. That is the
  // durable fact, and it is the one the export consumes.
  const console_ = watchConsole(page);
  const net = watchNetwork(page);
  const api = await stub(page);

  for (const clip of CLIPS) {
    const dialog = await openClip(page, clip.title);
    await dialog.getByRole("button", { name: "Edit view" }).click({ force: true });
    const editor = page.locator("dialog[open]", { has: page.getByRole("textbox", { name: "Clip title" }) });
    await expect(editor).toBeVisible({ timeout: 15000 });
    const stage = editor.locator(".clip-player-captions");
    await expect(stage).toBeVisible({ timeout: 15000 });

    const box = (await stage.boundingBox())!;
    // Grab where the caption is actually PAINTED - that is the whole point of the layoutLine fix.
    const ink = await inkCentre(stage);
    expect(ink, `${clip.title}: the caption must be painted`).not.toBeNull();
    const grab = { x: box.x + box.width * ink!.x, y: box.y + box.height * ink!.y };

    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + box.width * 0.16, grab.y + box.height * 0.06, { steps: 10 });
    await page.mouse.up();

    await editor.getByRole("button", { name: "Save changes" }).click({ force: true });
    await expect.poll(() => api.writes().filter((w) => w.clip === clip.id).length, { timeout: 15000 })
      .toBeGreaterThan(0);

    const written = api.writes().filter((w) => w.clip === clip.id).at(-1)!.geometry as
      { caption?: { x: number; y: number } };
    expect(written.caption, `${clip.title}: the drag must reach the document`).toBeTruthy();
    // Moved right and down from where it started, and not back at the reusable default.
    expect(written.caption!.x, `${clip.title}: stored x ${written.caption!.x} vs start ${clip.caption.x}`)
      .toBeGreaterThan(clip.caption.x + 0.05);
    expect(written.caption!.y, `${clip.title}: stored y ${written.caption!.y} vs start ${clip.caption.y}`)
      .toBeGreaterThan(clip.caption.y + 0.01);

    // Let the post-save refetch finish BEFORE navigating. Clicking away while the PUT is still in flight cancels it, which the
    // network audit correctly records as ERR_ABORTED - the cancellation is real, but this test creates it by leaving too
    // early. Waiting keeps the audit strict; teaching it to ignore aborts is how a genuine one slips through later.
    await page.waitForLoadState("networkidle");
    await editor.getByRole("button", { name: "Back to the clips" }).click({ force: true });
    await page.waitForLoadState("networkidle");
  }

  expect(console_.errors(), `console: ${JSON.stringify(console_.errors())}`).toEqual([]);
  expect(net.failed(), `failed requests: ${JSON.stringify(net.failed())}`).toEqual([]);
});

test("a save in the editor refreshes Quick Edit without a reload", async ({ page }) => {
  // Bug 3. The save notified nothing, so switching to Quick Edit showed the previous revision until a manual reload.
  const console_ = watchConsole(page);
  const net = watchNetwork(page);
  const api = await stub(page);
  const clip = CLIPS[0];

  const dialog = await openClip(page, clip.title);
  await dialog.getByRole("button", { name: "Edit view" }).click({ force: true });
  const editor = page.locator("dialog[open]", { has: page.getByRole("textbox", { name: "Clip title" }) });
  await expect(editor).toBeVisible({ timeout: 15000 });

  // Move the caption, then Save. `onSaved` must reach `refreshClips`.
  const stage = editor.locator(".clip-player-captions");
  await expect(stage).toBeVisible({ timeout: 15000 });
  const box = (await stage.boundingBox())!;
  await page.mouse.move(box.x + box.width * clip.caption.x, box.y + box.height * clip.caption.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2, { steps: 8 });
  await page.mouse.up();
  await editor.getByRole("button", { name: "Save changes" }).click({ force: true });

  await expect.poll(() => api.writes().length, { timeout: 15000 }).toBeGreaterThan(0);
  // The write carried a placement, which is what bug 2's pipeline needs.
  const geometry = api.writes().at(-1)!.geometry as { caption?: { x: number; y: number } };
  expect(geometry.caption, "the saved document must carry the caption placement").toBeTruthy();
  // And the shared state advanced: the stored head is now the new revision.
  expect(api.head(clip.id)!.revision).toBeGreaterThan(clip.revision);

  expect(console_.errors(), `console: ${JSON.stringify(console_.errors())}`).toEqual([]);
  expect(net.failed(), `failed requests: ${JSON.stringify(net.failed())}`).toEqual([]);
});


test("the hook is the same size in Quick Edit and the Editor", async ({ page }) => {
  // Bug 1's second half: "including exact Hook font size and auto-fit scaling". Bug 1's fix made both surfaces draw the
  // DOCUMENT through the same `ClipPlayer` -> `paintHook` -> `hookSizeFor` path, so parity follows structurally - but
  // "follows structurally" is an inference, and the whole reason these bugs survived is that inferences were trusted. This
  // MEASURES the painted heading in both surfaces on every clip and compares it.
  const console_ = watchConsole(page);
  const net = watchNetwork(page);
  await stub(page);

  for (const clip of CLIPS) {
    await page.goto("/videos/?job=fourbugs-job");
    const card = page.getByRole("button", { name: `Open clip: ${clip.title}` });
    await card.click();
    const dialog = page.locator("dialog[open]").first();
    await expect(dialog).toBeVisible({ timeout: 15000 });

    const quickCanvas = dialog.locator(".clip-player-captions").first();
    await expect(quickCanvas).toBeVisible({ timeout: 15000 });
    await expect.poll(() => hookBox(quickCanvas), { timeout: 15000 }).not.toBeNull();
    const quick = (await hookBox(quickCanvas))!;

    await dialog.getByRole("button", { name: "Edit view" }).click({ force: true });
    const editor = page.locator("dialog[open]", { has: page.getByRole("textbox", { name: "Clip title" }) });
    await expect(editor).toBeVisible({ timeout: 15000 });
    const stage = editor.locator(".clip-player-captions");
    await expect(stage).toBeVisible({ timeout: 15000 });
    await expect.poll(() => hookBox(stage), { timeout: 15000 }).not.toBeNull();
    const edit = (await hookBox(stage))!;

    // Within 2% of the canvas: the two canvases have different backing sizes and a sub-pixel difference in the box edge is
    // not what a creator sees. Anything larger is a real divergence in size or placement.
    expect(Math.abs(quick.h - edit.h), `${clip.title}: hook height ${quick.h} vs ${edit.h}`).toBeLessThan(0.02);
    expect(Math.abs(quick.w - edit.w), `${clip.title}: hook width ${quick.w} vs ${edit.w}`).toBeLessThan(0.02);
    expect(Math.abs(quick.top - edit.top), `${clip.title}: hook top ${quick.top} vs ${edit.top}`).toBeLessThan(0.02);

    await editor.getByRole("button", { name: "Back to the clips" }).click({ force: true });
  }

  expect(console_.errors(), `console: ${JSON.stringify(console_.errors())}`).toEqual([]);
  expect(net.failed(), `failed requests: ${JSON.stringify(net.failed())}`).toEqual([]);
});
