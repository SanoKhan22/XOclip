import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { EditDocument, Revision } from "../features/projects/edit-document";

/**
 * DG1.1.4 — the editor DOOR, not the editor's contents.
 *
 * The defect this guards was reported as "Edit view does nothing": the full editor dialog is a second dialog mounted only when
 * the editor clip id matches the selected clip, and getting that condition wrong fails in two opposite ways that look
 * identical to a user. Too eager and a full editor is mounted in review, so clicks land on an invisible overlay and audio
 * plays twice. Too shy and the button opens nothing at all. Neither can be seen from a unit test - both are mount counts.
 *
 * Every assertion here is about how many editors exist at a moment, plus the focus and playback consequences of the door
 * opening and closing. What the editor then CONTAINS is DG1.2/DG3/DG4 territory and deliberately not covered.
 *
 * The fixture is a two-clip job on purpose: one clip cannot show the "changing clips clears prior state" half, which was a
 * separate reported symptom (the previous clip's preview and timeline surviving the switch).
 */
const provider = "https://xoclip-editor-door-fixture.supabase.co";
const workspace = "/v1/workspaces/door-space";
const job = { id: "door-job", filename: "Door sample.mp4", status: "done", stage: "Ready", progress: 1 };
const jobPath = `${workspace}/jobs/${job.id}`;
const sample = "/sample/xoclip-demo-clean.mp4";
const poster = "/sample/xoclip-demo-clean.jpg";

const fixture: EditDocument = {
  schema_version: 1,
  segments: [{ source_start_us: 0, source_end_us: 2_000_000, output_start_us: 0 }],
  captions: { hidden: [], text: {} },
  geometry: { layout: "blur", caption_style: "bounce" },
  audio: {},
  overlay: null,
  source: {},
  marks: [],
};

/**
 * Two clips, so switching between them is expressible.
 *
 * The fields are not decoration: `playable()` needs `status`/`file`, the stage poster needs `thumbnail_url`, and without
 * them the dialog renders with NO preview and the editor's `localPreview` never publishes - which is a fixture fault that
 * presents as "no player mounted", the very thing this spec is meant to measure.
 */
const clips = [
  { id: "door-one", title: "First door clip", start: 0, end: 2, status: "done", file: "door-one.mp4",
    cover: "door-one.jpg", version: 1, thumbnail_url: poster, captions: true, style: "bounce", layout: "blur" },
  { id: "door-two", title: "Second door clip", start: 2, end: 4, status: "done", file: "door-two.mp4",
    cover: "door-two.jpg", version: 1, thumbnail_url: poster, captions: true, style: "bounce", layout: "blur" },
];

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the hosted dashboard build.");

/** Every fixture request the dashboard makes on the way to the review dialog. */
async function stub(page: Page, context: import("@playwright/test").BrowserContext) {
  await context.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-editor-door-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-user", email: "fixture@example.test" },
    }));
  });
  const media = await readFile(resolve(__dirname, "../../../tests/fixtures/media/plain.mp4"));
  await context.route(`**${sample}*`, (route) => {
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
  await context.route(`${provider}/auth/v1/**`, (route) => route.fulfill({
    json: { id: "fixture-user", email: "fixture@example.test" }, headers: { "access-control-allow-origin": "*" },
  }));
  await context.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    // `/v1/me/bootstrap` is the ONE call that decides whether the dashboard has a workspace at all, and it returns the
    // workspace AND the first job page together. Answering it without `workspace` makes the client call
    // `/v1/workspaces/personal` again and then re-request bootstrap, which never settles - the page renders signed-in with
    // an empty list, and the failure reads as "no videos" rather than "fixture wrong".
    if (path === "/v1/me/bootstrap") {
      return route.fulfill({ json: {
        workspace: { id: "door-space" }, jobs: [job], next_cursor: null, favourites: [], detail: null,
      } });
    }
    if (path === "/v1/me/processing-usage") return route.fulfill({ json: { used_seconds: 0, limit_seconds: 7200 } });
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "door-space" } });
    if (path === `${workspace}/jobs`) return route.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (path === `${jobPath}/detail`) return route.fulfill({ json: { job, clips } });
    if (path === `${jobPath}/transcript`) return route.fulfill({ json: { source_preview_url: sample, words: [
      { id: "w1", w: "Door", s: 0.2, e: 0.6 },
      { id: "w2", w: "way", s: 0.6, e: 1.0 },
    ] } });
    if (path === `${workspace}/library`) return route.fulfill({ json: { favourites: [], collections: [] } });
    if (path === `${workspace}/clip-options`) return route.fulfill({ json: { available: true, styles: {}, layouts: {} } });
    for (const clip of clips) {
      const clipPath = `${jobPath}/clips/${clip.id}`;
      if (path === `${clipPath}/links`) return route.fulfill({ json: { preview_url: sample, download_url: sample } });
      if (path === `${clipPath}/remakes`) return route.fulfill({ json: null });
      if (path === `${clipPath}/proxy`) {
        return route.fulfill({ json: { url: sample, kind: "proxy", start_us: 0, end_us: 2_000_000 } });
      }
      if (path === `${clipPath}/edit`) {
        if (route.request().method() === "GET") return route.fulfill({ json: { revision: 1, document: fixture } as Revision });
        return route.fulfill({ status: 201, json: { revision: 2, document: fixture } as Revision });
      }
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto("/videos/");
  await page.getByRole("button", { name: /Door sample/ }).click();
}

/**
 * Count what is actually ON SCREEN, which is what the user experiences.
 *
 * Every count is filtered by visibility, not just presence. An earlier version counted visible editors but timelines by DOM
 * presence, and that asymmetry made a test fail on a real transition: a closed `<dialog>` is `display: none` immediately,
 * while React unmounts its subtree a moment later, so for one frame the helper reported "0 editors, 1 timeline" and looked
 * exactly like a leaked timeline. Measuring two things differently produced a defect that did not exist.
 */
async function mounted(page: Page) {
  return page.evaluate(() => {
    const visible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      return r.width > 0 || r.height > 0;
    };
    return {
      editors: [...document.querySelectorAll(".studio-full-editor")].filter(visible).length,
      timelines: [...document.querySelectorAll(".clip-timeline")].filter(visible).length,
      playButtons: [...document.querySelectorAll('button[aria-label="Play"], button[aria-label="Pause"]')].filter(visible).length,
      bandVideos: [...document.querySelectorAll(".clip-player-band video")].filter(visible).length,
      dialogs: document.querySelectorAll("dialog[open]").length,
    };
  });
}

test("review mounts no editor, and Edit view mounts exactly one", async ({ page, context }) => {
  await stub(page, context);

  // 1. Review: the clip list is up and NO full editor exists. A mounted-but-hidden editor here is the "blocked clicks"
  //    symptom - it sits over the cards and swallows pointer events.
  const review = await mounted(page);
  expect(review.editors, "no full editor before a clip is opened").toBe(0);
  expect(review.timelines).toBe(0);

  // 2. Opening a clip opens the QUICK dialog only.
  await page.getByRole("button", { name: "Open clip: First door clip" }).click();
  const quick = page.getByRole("dialog");
  await expect(quick).toBeVisible();
  expect((await mounted(page)).editors, "opening a clip must not mount the full editor").toBe(0);

  // 3. Edit view mounts exactly one, and it carries exactly one timeline and one player. More than one of either is
  //    "duplicate audio", which was a reported symptom of two players running at once.
  await quick.getByRole("button", { name: "Edit view" }).click();
  await expect.poll(async () => (await mounted(page)).editors).toBe(1);
  // The stage publishes its preview asynchronously - the editor fetches /edit, then /proxy, and only then does
  // `localPreview` reach ClipPlayer. Asserting the mounts immediately after the dialog opens measured a moment when the
  // editor existed but its player did not yet, which is not a defect and made this test lie once already.
  await expect.poll(async () => (await mounted(page)).bandVideos, { timeout: 15000 }).toBe(1);
  const open = await mounted(page);
  expect(open.timelines, "one timeline, not one per clip").toBe(1);
  expect(open.playButtons, "one play control, so audio cannot double").toBe(1);

  // 4. Escape closes it and leaves the review dialog behind, with no editor and no timeline surviving.
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await mounted(page)).editors).toBe(0);
  const closed = await mounted(page);
  expect(closed.timelines, "the timeline must unmount with the editor").toBe(0);
  expect(closed.dialogs, "back to the quick dialog, not the clip list").toBe(1);

  // 5. Focus returns to the control that opened the door. Without this a keyboard user is dropped at the top of the page
  //    and has to tab through the whole review to get back.
  const focus = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  expect(focus, "focus returns to Edit view").toContain("Edit view");
});

test("Back closes the editor and switching clips clears the previous one", async ({ page, context }) => {
  await stub(page, context);
  await page.getByRole("button", { name: "Open clip: First door clip" }).click();
  const quick = page.getByRole("dialog");
  await quick.getByRole("button", { name: "Edit view" }).click();
  await expect.poll(async () => (await mounted(page)).editors).toBe(1);

  // Back is the header arrow, which is how the reference leaves the editor.
  await page.getByRole("button", { name: "Back to the clips" }).click();
  await expect.poll(async () => (await mounted(page)).editors).toBe(0);
  // The dialog's close is asynchronous (the `close` event is what clears `editorClipId`), so the timeline goes a beat
  // after the editor frame. Polling is measuring the unmount, not excusing it.
  await expect.poll(async () => (await mounted(page)).timelines).toBe(0);

  // Now switch to the OTHER clip. The previous clip's editor, timeline and playhead must not survive: a stale preview is
  // what made a creator think their edit had been applied to the wrong clip.
  await page.getByRole("button", { name: "Close" }).first().click();
  await page.getByRole("button", { name: "Open clip: Second door clip" }).click();
  const second = page.getByRole("dialog");
  await expect(second).toBeVisible();
  await expect(second).toContainText("Second door clip");
  expect((await mounted(page)).editors, "switching clips must not inherit the editor").toBe(0);

  await second.getByRole("button", { name: "Edit view" }).click();
  await expect.poll(async () => (await mounted(page)).editors).toBe(1);
  // The title is an editable INPUT, not text, so `toContainText` cannot see it - assert the value instead. This is the
  // check that the editor really opened on the SECOND clip rather than reusing the first one's mounted state.
  await expect(page.locator(".studio-full-editor input").first()).toHaveValue("Second door clip");
});

test("the editor is reachable from a direct URL and survives a refresh", async ({ page, context }) => {
  await stub(page, context);

  // A deep link must land on the same clip with the quick dialog already open - creators share these URLs.
  await page.goto("/videos/?job=door-job&clip=door-two");
  const quick = page.getByRole("dialog");
  await expect(quick).toBeVisible();
  await expect(quick).toContainText("Second door clip");

  await quick.getByRole("button", { name: "Edit view" }).click();
  await expect.poll(async () => (await mounted(page)).editors).toBe(1);

  // A refresh while the editor is open must not leave a half-mounted editor behind. The editor is state, not a route, so
  // after reload we are back in review with zero editors - the important half is that zero is a real zero and not a
  // second editor stacked behind the first.
  await page.reload();
  await expect.poll(async () => (await mounted(page)).editors).toBe(0);
});
