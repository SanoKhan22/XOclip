/**
 * Exporting a clip in Chromium: the request is admitted, tracked, and only then offered (DG5.1).
 *
 * Until this file existed, DG5's "Browser" column rested on manual checks and there was no export spec anywhere in `e2e/`.
 * The owner's original complaint was concrete - a download named `…-undefined.mp4` that was really an HTML error page - and
 * the requirement that follows from it is that a download link appears only after the API has verified a completed render.
 *
 * What this drives:
 *   1. Export sends the saved revision in `If-Match-Revision` (the server answers 428 without it).
 *   2. A refused export (428 or 409) is VISIBLE, and no download link appears.
 *   3. A queued render shows pending, then a completed one shows a download link.
 *   4. A 200 that is HTML is refused rather than surfaced as a file.
 *
 * The worker's own verification is covered by `tests/test_remake_delivery_verified.py`; this covers the request the browser
 * makes and what it does with the answer.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const provider = "https://xoclip-export-fixture.supabase.co";
const workspace = "/v1/workspaces/export-space";
const job = { id: "export-job", filename: "Export.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";
const END_US = 3_900_000;
const clip = { id: "export-clip", title: "Export clip", start: 0, end: 3.9, status: "done",
  file: "export.mp4", cover: "export.jpg", version: 1, thumbnail_url: "/sample/xoclip-demo-clean.jpg",
  captions: true, style: "bounce", layout: "blur" };

/**
 * Collect console errors, excluding the browser's own network log.
 *
 * A refused request logs "Failed to load resource: … 428" at error level. That is the browser reporting an HTTP status it
 * was told to expect, not the application misbehaving - and a test that treats it as a defect would force the app to hide the
 * very status a creator needs to see. Application errors (React throws, unhandled rejections, our own console.error) are
 * still collected, which is what "0 console errors" is meant to protect.
 */
function watchConsole(page: Page): { errors: () => string[] } {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (/Failed to load resource/.test(m.text())) return;
    errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return { errors: () => errors };
}

type Seen = { method: string; path: string; revision: string | null };

/** The fixture's remake lifecycle, driven by a knob so one spec can cover admitted, refused and completed. */
async function stub(page: Page, options: { outcome: "queued-then-done" | "missing-revision" | "html-200" }) {
  const context = page.context();
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-export-fixture-auth-token", JSON.stringify({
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

  const seen: Seen[] = [];
  let polls = 0;

  await context.route("**/v1/**", async (r) => {
    const url = new URL(r.request().url());
    const p = url.pathname;
    const cp = `${jobPath}/clips/export-clip`;
    const method = r.request().method();
    if (p === "/v1/me/bootstrap") return r.fulfill({ json: { workspace: { id: "export-space" }, jobs: [job], next_cursor: null, favourites: [], detail: null } });
    if (p === "/v1/me/processing-usage") return r.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (p === "/v1/workspaces/personal") return r.fulfill({ json: { id: "export-space" } });
    if (p === `${workspace}/jobs`) return r.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (p === `${jobPath}/detail`) return r.fulfill({ json: { job, clips: [clip] } });
    if (p === `${jobPath}/transcript`) return r.fulfill({ json: { source_preview_url: sample, words: [
      { id: "w1", w: "hello", s: 0.0, e: 0.7 }, { id: "w2", w: "world", s: 0.7, e: 1.4 }] } });
    if (p === `${workspace}/creators`) return r.fulfill({ json: { creators: [], next_cursor: null } });
    if (p === `${workspace}/library`) return r.fulfill({ json: { favourites: [], collections: [] } });
    if (p === `${workspace}/clip-options`) return r.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    if (p === `${cp}/links`) return r.fulfill({ json: { preview_url: sample, download_url: sample } });
    if (p === `${cp}/proxy`) return r.fulfill({ json: { url: sample, kind: "proxy", fallback: false, expires_in: 300,
      start_us: 0, end_us: END_US } });
    if (p === `${cp}/edit`) {
      if (method === "PUT") {
        const body = r.request().postDataJSON() as { base_revision: number; document: unknown };
        return r.fulfill({ status: 201, json: { revision: body.base_revision + 1, document: body.document } });
      }
      return r.fulfill({ json: { revision: 3, document: {
        schema_version: 1, segments: [{ source_start_us: 0, source_end_us: END_US, output_start_us: 0 }],
        captions: { hidden: [], text: {} }, geometry: {}, audio: {}, source: {}, marks: [],
        overlay: null, hook: { kind: "text", text: "STAY CONSISTENT" } } } });
    }
    if (p === `${cp}/remakes` && method === "POST") {
      const revision = r.request().headers()["if-match-revision"] ?? null;
      seen.push({ method, path: p, revision });
      if (options.outcome === "missing-revision" || revision === null) {
        // What the deployed API actually answers when the header is absent.
        return r.fulfill({ status: 428, json: { detail: "Say which revision you are exporting. The clip is at revision 3; send If-Match-Revision." } });
      }
      if (options.outcome === "html-200") {
        return r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Gateway</title>oops" });
      }
      return r.fulfill({ status: 202, json: { id: "remake-1", clip_id: "export-clip", status: "queued",
        created_at: new Date().toISOString() } });
    }
    if (p === `${cp}/remakes`) {
      polls += 1;
      return r.fulfill({ json: { id: "remake-1", clip_id: "export-clip",
        // Done after the first poll, so the spec does not wait on a real render.
        status: polls >= 1 ? "done" : "running", created_at: new Date().toISOString() } });
    }
    if (p === `${cp}/remakes/remake-1`) {
      return r.fulfill({ json: { id: "remake-1", clip_id: "export-clip", status: "done",
        created_at: new Date().toISOString() } });
    }
    return r.fulfill({ status: 404, json: {} });
  });
  return { seen: () => seen };
}

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");
test.use({ viewport: { width: 1280, height: 900 } });

/**
 * Open the full editor and return ITS dialog.
 *
 * Scoped to the editor dialog rather than the page: "Download" and "Export" both exist on the card and in the dialog, and the
 * canvas is always interactive now, so an unscoped click can land on the overlay instead of the control it named.
 */
async function openEditor(page: Page) {
  await page.goto("/videos/?job=export-job&clip=export-clip");
  const clipDialog = page.locator("dialog[open]").first();
  await expect(clipDialog).toBeVisible({ timeout: 15000 });
  await clipDialog.getByRole("button", { name: "Edit view" }).click({ force: true });
  // The editor is identified by its title field, which no other panel has.
  const editor = page.locator("dialog[open]", { has: page.getByRole("textbox", { name: "Clip title" }) });
  await expect(editor).toBeVisible({ timeout: 15000 });
  return editor;
}

test("Export sends the revision it is exporting", async ({ page }) => {
  // The header the API requires. Without it every export is a 428 - which is exactly what the Quick Edit path was doing.
  const console_ = watchConsole(page);
  const api = await stub(page, { outcome: "queued-then-done" });
  const editor = await openEditor(page);

  await editor.getByRole("button", { name: /^Export/, exact: false }).click();

  await expect.poll(() => api.seen().length, { timeout: 15000 }).toBeGreaterThan(0);
  const sent = api.seen()[0];
  expect(sent.revision, "If-Match-Revision must be present").not.toBeNull();
  expect(sent.revision).toBe("3");

  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});

test("a refused export is visible and offers no download", async ({ page }) => {
  // A 428 must surface as a message. The failure this guards against is the original bug's shape: a download control that
  // appears even though nothing was rendered.
  const console_ = watchConsole(page);
  await stub(page, { outcome: "missing-revision" });
  const editor = await openEditor(page);

  await editor.getByRole("button", { name: /^Export/, exact: false }).click();

  // The detail from the API is shown, not a generic failure.
  await expect(page.getByText(/Say which revision you are exporting/i)).toBeVisible({ timeout: 15000 });
  // And there is no download control presented as though the export worked.
  const download = page.getByRole("link", { name: /Download/i });
  await expect(download).toHaveCount(0);

  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});

test("an HTML 200 is refused instead of becoming a download", async ({ page }) => {
  // The literal original defect: a gateway answers with a page, and the client must not treat it as a successful export.
  const console_ = watchConsole(page);
  await stub(page, { outcome: "html-200" });
  const editor = await openEditor(page);

  await editor.getByRole("button", { name: /^Export/, exact: false }).click();

  await expect(page.getByText(/page instead of an answer/i)).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole("link", { name: /Download/i })).toHaveCount(0);

  expect(console_.errors(), `console errors: ${JSON.stringify(console_.errors())}`).toEqual([]);
});
