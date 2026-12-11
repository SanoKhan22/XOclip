import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { EditDocument, Revision } from "../features/projects/edit-document";

const provider = "https://xoclip-layout-fixture.supabase.co";
const workspace = "/v1/workspaces/layout-space";
const job = { id: "layout-job", filename: "Layout sample.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = workspace + "/jobs/" + job.id;
const clipPath = jobPath + "/clips/layout-clip";
const sample = "/sample/xoclip-demo-clean.mp4";
const poster = "/sample/xoclip-demo-clean.jpg";
const original: EditDocument = {
  schema_version: 1,
  segments: [
    { source_start_us: 100_000, source_end_us: 900_000, output_start_us: 0 },
    { source_start_us: 1_000_000, source_end_us: 2_000_000, output_start_us: 800_000 },
  ],
  captions: { hidden: ["hidden"], text: { first: "Corrected" } },
  geometry: { layout: "crop", caption_style: "bounce", crop: { x: 0, y: 0, w: 0.9, h: 0.9 } },
  audio: { gain_db: -2 },
  overlay: { kind: "text", text: "Existing overlay", x: 0.5, y: 0.15, size: 0.08, colour: "#FFFFFF", from_us: 0, to_us: 1_800_000 },
  source: {},
  marks: [500_000],
};

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted fixture build.");

test("Quick Edit saves only layout and handles retries and competing tabs", async ({ context, page }) => {
  let head: Revision = { revision: 3, document: original };
  let loseReply = false;
  const mutations = new Map<string, Revision>();
  const writes: { base_revision: number; mutation_id: string; document: EditDocument }[] = [];
  const renderRequests: string[] = [];
  let releaseLinks = () => {};
  const linksReady = new Promise<void>((resolve) => { releaseLinks = resolve; });
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-layout-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-user", email: "fixture@example.test" },
    }));
  });
  const media = await readFile(resolve(__dirname, "../../../tests/fixtures/media/plain.mp4"));
  await context.route("**" + sample + "*", (route) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    if (!range) return route.fulfill({ contentType: "video/mp4", body: media });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1;
    return route.fulfill({
      status: 206, contentType: "video/mp4", body: media.subarray(start, end + 1),
      headers: { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${media.length}` },
    });
  });
  await context.route("**/staging/config", (route) => route.fulfill({
    json: { url: provider, publishable_key: "sb_publishable_fixture" },
  }));
  await context.route(provider + "/auth/v1/**", (route) => route.fulfill({
    json: { id: "fixture-user", email: "fixture@example.test" }, headers: { "access-control-allow-origin": "*" },
  }));
  await context.route("**/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "layout-space" } });
    if (path === workspace + "/jobs") return route.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (path === jobPath + "/detail") return route.fulfill({ json: { job, clips: [
      { id: "layout-clip", title: "Layout test clip", start: 0, end: 2, thumbnail_url: poster },
    ] } });
    if (path === jobPath + "/transcript") return route.fulfill({ json: { source_preview_url: sample, words: [
      { id: "first", w: "Caption", s: 1.1, e: 1.6 },
    ] } });
    if (path === workspace + "/library") return route.fulfill({ json: { favourites: [], collections: [] } });
    if (path === workspace + "/clip-options") return route.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    if (path === clipPath + "/links") {
      await linksReady;
      return route.fulfill({ json: { preview_url: sample + "?rendered", download_url: sample } });
    }
    if (path === clipPath + "/remakes") {
      if (req.method() !== "GET") renderRequests.push("remake");
      return route.fulfill({ json: null });
    }
    if (path === clipPath + "/proxy") {
      renderRequests.push("proxy");
      return route.fulfill({ json: { url: sample, kind: "proxy", start_us: 0, end_us: 2_000_000 } });
    }
    if (path !== clipPath + "/edit") return route.fulfill({ status: 404 });
    if (req.method() === "GET") return route.fulfill({ json: head });
    expect(req.method()).toBe("PUT");
    const write = req.postDataJSON();
    writes.push(write);
    const previous = mutations.get(write.mutation_id);
    if (previous) return route.fulfill({ status: 201, json: previous });
    if (write.base_revision !== head.revision) return route.fulfill({ status: 409, json: { head } });
    head = { revision: head.revision + 1, document: write.document };
    mutations.set(write.mutation_id, head);
    if (loseReply) {
      loseReply = false;
      return route.abort("connectionreset");
    }
    return route.fulfill({ status: 201, json: head });
  });

  async function openClip(tab: Page) {
    await tab.goto("/videos/");
    await tab.getByRole("button", { name: /Layout sample/ }).click();
    await tab.getByRole("button", { name: "Open clip: Layout test clip" }).click();
    return tab.getByRole("dialog");
  }

  const quick = await openClip(page);
  const layout = quick.getByRole("combobox", { name: "Layout", exact: true });
  const apply = quick.getByRole("button", { name: "Apply", exact: true });
  const stage = quick.getByRole("region", { name: "Clip preview" });
  await expect(layout).toHaveValue("crop");
  await expect(apply).toBeDisabled();
  const thumbnail = stage.locator("img");
  await expect(thumbnail).toBeVisible();
  await expect(thumbnail).toHaveAttribute("src", poster);
  releaseLinks();
  const rendered = stage.getByLabel("Preview Layout test clip");
  await expect(rendered).toHaveAttribute("src", sample + "?rendered");
  await rendered.evaluate(async (video: HTMLVideoElement) => {
    video.muted = true;
    await video.play();
  });
  await expect.poll(() => rendered.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0.1);

  const otherTab = await context.newPage();
  const other = await openClip(otherTab);
  const otherLayout = other.getByRole("combobox", { name: "Layout", exact: true });
  await expect(otherLayout).toHaveValue("crop");
  await otherLayout.selectOption("zoom");

  await layout.selectOption("blur");
  await apply.click();
  await expect(quick.getByText("Layout saved.")).toBeVisible();
  await expect(stage.locator(".clip-player-fill")).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(head.document).toEqual({ ...original, geometry: { ...original.geometry, layout: "blur" } });
  expect(renderRequests).toEqual([]);

  await other.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(other.getByRole("alert")).toContainText("Another tab saved");
  await expect(otherLayout).toHaveValue("zoom");
  expect(mutations.size).toBe(1);

  await quick.getByRole("button", { name: "Edit view" }).click();
  const full = page.locator(".studio-full-editor");
  await full.getByRole("tab", { name: "Layout", exact: true }).click();
  const fill = full.getByRole("combobox", { name: "Fill", exact: true });
  await expect(fill).toBeEnabled();
  await expect(fill).toHaveValue("blur");
  await expect(full.locator(".clip-player-fill")).toBeVisible();
  const player = full.locator(".clip-player-band video");
  const canvas = full.locator(".clip-player-captions");
  await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThanOrEqual(2);
  const captionInk = () => canvas.evaluate((element: HTMLCanvasElement) => {
    const top = Math.floor(element.height / 2);
    const pixels = element.getContext("2d")!.getImageData(0, top, element.width, element.height - top).data;
    return pixels.some((channel, index) => index % 4 === 3 && channel !== 0);
  });
  await player.evaluate((video: HTMLVideoElement) => { video.currentTime = 1.3; });
  await expect.poll(captionInk).toBe(true);
  await player.evaluate((video: HTMLVideoElement) => { video.currentTime = 0.6; });
  await expect.poll(captionInk).toBe(false);
  expect(renderRequests).toContain("proxy");
  expect(renderRequests).not.toContain("remake");
  const editorRequests = renderRequests.length;
  await full.getByRole("button", { name: "Back to the clips" }).click();
  await page.reload();
  await expect(layout).toHaveValue("blur");
  await expect(rendered).toBeVisible();

  await other.getByRole("button", { name: "Load latest version" }).click();
  await expect(otherLayout).toHaveValue("zoom");
  const otherApply = other.getByRole("button", { name: "Apply", exact: true });
  loseReply = true;
  await otherApply.click();
  await expect(other.getByRole("alert")).toContainText("Couldn’t save");
  await expect(otherLayout).toHaveValue("zoom");
  await otherApply.click();
  await expect(other.getByText("Layout saved.")).toBeVisible();
  expect(writes.slice(-2).map((write) => write.mutation_id)).toEqual([
    writes.at(-1)?.mutation_id, writes.at(-1)?.mutation_id,
  ]);
  expect(mutations.size).toBe(2);
  expect(renderRequests).toHaveLength(editorRequests);
});
