import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const project = "https://xoclip-library-fixture.supabase.co";
const clipPath = "/sample/xoclip-demo-clean.mp4";
const job = {
  id: "owner-job", filename: "Owner video.mp4", status: "done", stage: "Ready", progress: 1,
  thumbnail_url: "/sample/xoclip-demo-clean.jpg", clip_count: 1, source_seconds: 96,
};

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the shared cloud library.");

test("signs in from All videos, keeps an empty account separate, and plays and downloads its owner's clip", async ({ page }, testInfo) => {
  test.setTimeout(95_000);
  let account = "owner";
  let requested = false;
  let deleted = false;
  let creator: { id: string; name: string; defaults: { min_len: number; max_len: number; max_clips: number; captions: boolean; style: string; layout: string } } | undefined;
  let videoDeleted = false;
  let videoDeleteAttempts = 0;
  let signedPreviews = false;
  let clipLinkReads = 0;
  let signedDetailsRead = 0;
  let previewLifetime = 60;
  const measurements: Record<string, number> = {};
  let editedTitle = "Owner clip";
  let editedDescription = "The post";
  let firstOptionsRead = true;
  const remakeKeys: string[] = [];
  let ready = false;
  const revision = () => ({ id: "fixture-remake", status: ready ? "done" : "running" });
  const favourites = ["j:older-job"];
  const favouriteWrites: string[] = [];
  let releaseFavourite!: () => void;
  const favouriteGate = new Promise<void>(resolve => { releaseFavourite = resolve; });
  const clipFavouriteWrites: string[] = [];
  let releaseClipFavourite!: () => void;
  const clipFavouriteGate = new Promise<void>(resolve => { releaseClipFavourite = resolve; });
  let collection: { id: string; name: string; clips: string[] } | undefined;
  const older = { ...job, id: "older-job", filename: "Older saved video.mp4" };
  const studioRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.port === "8768" || /^\/(api|media)\//.test(url.pathname)) studioRequests.push(url.pathname);
  });
  const session = () => ({
    access_token: account, refresh_token: account + "-refresh", token_type: "bearer", expires_in: 3600,
    user: { id: account, email: account + "@example.test" },
  });

  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route(project + "/auth/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: {
        "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
      } });
    }
    if (url.pathname.endsWith("/authorize")) {
      expect(url.searchParams.get("provider")).toBe("google");
      expect(url.searchParams.get("code_challenge_method")).toBe("s256");
      const redirect = new URL(url.searchParams.get("redirect_to")!);
      expect(redirect.origin).toBe(new URL(page.url()).origin);
      redirect.searchParams.set("code", "fixture-code");
      return route.fulfill({ status: 302, headers: { location: redirect.href } });
    }
    if (url.searchParams.get("grant_type") === "pkce") {
      expect(route.request().postDataJSON().code_verifier).toBeTruthy();
      return route.fulfill({ json: session(), headers: { "access-control-allow-origin": "*" } });
    }
    expect(url.pathname.endsWith("/logout")).toBe(true);
    return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } });
  });

  await page.route((url) => url.pathname.startsWith("/v1/"), async (route) => {
    const path = new URL(route.request().url()).pathname;
    expect(route.request().headers().authorization).toBe("Bearer " + account);
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: account + "-space" } });
    const jobs = "/v1/workspaces/" + account + "-space/jobs";
    const library = "/v1/workspaces/" + account + "-space";
    if (path === library + "/creators") {
      if (route.request().method() === "GET") return route.fulfill({ json: account === "owner" && creator ? [creator] : [] });
      expect(account).toBe("owner");
      creator = { id: "fixture-creator", name: route.request().postDataJSON().name,
        defaults: { min_len: 15, max_len: 60, max_clips: 6, captions: true, style: "bounce", layout: "blur" } };
      return route.fulfill({ status: 201, json: creator });
    }
    if (path === library + "/creators/fixture-creator" && account === "owner" && creator) {
      expect(route.request().method()).toBe("PATCH");
      Object.assign(creator.defaults, route.request().postDataJSON().defaults);
      return route.fulfill({ json: creator });
    }
    if (path === library + "/clip-options") {
      if (firstOptionsRead) {
        firstOptionsRead = false;
        return route.fulfill({ status: 502 });
      }
      return route.fulfill({ json: { available: true, styles: { bounce: "Bounce", clean: "Clean" }, layouts: { blur: "Blur" } } });
    }
    if (path === "/v1/me/processing-usage") {
      const used = account === "owner" && requested ? 7 : 0;
      return route.fulfill({
        json: { used_seconds: used, limit_seconds: 1200, remaining_seconds: 1200 - used,
          resets_at: "2099-01-01T00:00:00Z" },
      });
    }
    if (account === "owner" && path === jobs + "/owner-job/clips/clip-one/details") {
      expect(route.request().method()).toBe("PATCH");
      const body = route.request().postDataJSON();
      expect(body).toEqual({ title: "Updated clip", description: "Updated description" });
      editedTitle = body.title;
      editedDescription = body.description;
      return route.fulfill({ json: { title: editedTitle, description: editedDescription } });
    }
    if (account === "owner" && path === jobs + "/owner-job/clips/clip-one" && route.request().method() === "DELETE") {
      deleted = true;
      return route.fulfill({ json: { deleted: true } });
    }
    const remakes = jobs + "/owner-job/clips/clip-one/remakes";
    if (account === "owner" && path === remakes) {
      if (route.request().method() === "GET") return route.fulfill({ json: requested && !ready ? revision() : null });
      const key = route.request().headers()["idempotency-key"];
      expect(key).toBeTruthy();
      remakeKeys.push(key);
      expect(route.request().postDataJSON().end).toBe(7);
      requested = true;
      if (remakeKeys.length === 1) return route.fulfill({ status: 504 });
      return route.fulfill({ status: 202, json: revision() });
    }
    if (path === remakes + "/fixture-remake" && account === "owner") return route.fulfill({ json: revision() });
    if (path === library + "/library") {
      return route.fulfill({ json: { favourites: account === "owner" ? favourites : [], collections: account === "owner" && collection ? [collection] : [] } });
    }
    if (account === "owner" && path === library + "/favourites/job/owner-job") {
      const method = route.request().method();
      favouriteWrites.push(method);
      if (method === "DELETE") return route.fulfill({ status: 500, json: { detail: "Couldn’t remove favourite." } });
      expect(method).toBe("PUT");
      await favouriteGate;
      measurements.favouriteConfirmedMs = Date.now() - favouriteStart;
      if (!favourites.includes("j:owner-job")) favourites.push("j:owner-job");
      return route.fulfill({ json: { favourites, collections: collection ? [collection] : [] } });
    }
    if (account === "owner" && path === library + "/favourites/clip/owner-job.clip-one") {
      const method = route.request().method();
      clipFavouriteWrites.push(method);
      const key = "c:owner-job.clip-one";
      if (method === "PUT") {
        await clipFavouriteGate;
        favourites.push(key);
      } else {
        expect(method).toBe("DELETE");
        favourites.splice(favourites.indexOf(key), 1);
      }
      return route.fulfill({ json: { favourites, collections: collection ? [collection] : [] } });
    }
    const collections = library + "/collections";
    if (account === "owner" && path.startsWith(collections)) {
      const method = route.request().method();
      if (path === collections && method === "POST") {
        collection = { id: "fixture-collection", name: route.request().postDataJSON().name, clips: [] };
      } else if (collection && path === collections + "/" + collection.id) {
        if (method === "PATCH") collection.name = route.request().postDataJSON().name;
        else if (method === "DELETE") collection = undefined;
      } else if (collection && path === collections + "/" + collection.id + "/items/clip/owner-job.clip-one") {
        collection.clips = method === "PUT" ? ["c:owner-job.clip-one"] : [];
      }
      return route.fulfill({ json: { favourites, collections: collection ? [collection] : [] } });
    }
    if (path === jobs + "/older-job" && account === "owner") return route.fulfill({ json: older });
    if (path === jobs + "/older-job/clips" && account === "owner") return route.fulfill({ json: [] });
    if (path === jobs) return route.fulfill({ json: account === "owner" && !videoDeleted ? [job] : [] });
    if (path === jobs + "/owner-job" && account === "owner" && route.request().method() === "DELETE") {
      videoDeleteAttempts++;
      if (videoDeleteAttempts === 1) return route.fulfill({ status: 500, json: { detail: "Couldn’t delete this video." } });
      videoDeleted = true;
      return route.fulfill({ json: { deleted: true } });
    }
    if (path === jobs + "/owner-job" && account === "owner") return route.fulfill({ json: job });
    if (account === "owner" && !videoDeleted && (path === jobs + "/owner-job/detail" || path === jobs + "/owner-job/clips")) {
      const clips = [{ id: "clip-one", title: editedTitle, start: 0, end: ready ? 7 : 5, score: 88, reason: "A complete thought", thumbnail_url: "/sample/xoclip-demo-clean.jpg", description: editedDescription, hashtags: ["sample"], style: "bounce", layout: "blur" }];
      if (signedPreviews && path.endsWith("/detail")) signedDetailsRead++;
      const detailClips = signedPreviews ? clips.map(clip => ({
        ...clip, preview_url: clipPath + "?signed=1", preview_expires_at: Math.floor(Date.now() / 1000) + previewLifetime,
      })) : clips;
      return route.fulfill({ json: path.endsWith("/detail") ? { job, clips: deleted ? [] : detailClips } : deleted ? [] : clips });
    }
    if (path === jobs + "/owner-job/clips/clip-one/links" && account === "owner") {
      clipLinkReads++;
      return route.fulfill({ json: {
        preview_url: ready ? clipPath + "?remake=1" : clipPath, download_url: clipPath + "?download=1",
      } });
    }
    return route.fulfill({ status: 404, json: { detail: "Job not found" } });
  });

  const signIn = page.getByRole("banner").getByRole("button", { name: "Sign in with Google" });
  await page.goto("/videos/");
  await expect(page.getByRole("heading", { name: "All videos" })).toBeVisible();
  await expect(page.getByText("No videos yet")).toHaveCount(0);
  await signIn.click();
  await expect(page).toHaveURL(/\/videos\/$/);
  await expect(page.getByText("Signed in as owner@example.test", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Owner video/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Owner video/ })).toHaveCSS("color", "rgb(249, 235, 222)");
  await expect(page.getByRole("button", { name: /Owner video/ }).getByText("Ready", { exact: true })).toBeVisible();
  if (process.env.XOCLIP_STUDIO_SCREENSHOTS) await page.screenshot({ path: testInfo.outputPath("all-videos.png") });
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(8)], "dropped.mp4", { type: "video/mp4" }));
    document.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  });
  const removeDrop = page.getByRole("button", { name: "Remove dropped.mp4" });
  await expect(removeDrop).toBeVisible();
  await removeDrop.click();
  await page.getByText("Make clips from a video", { exact: true }).click();
  const favouriteStart = Date.now();
  await page.getByRole("button", { name: "Add to favourites", exact: true }).click({ timeout: 5000 });
  const addFavourite = page.getByRole("button", { name: "Add to favourites", exact: true });
  const removeFavourite = page.getByRole("button", { name: "Remove from favourites", exact: true });
  try {
    await expect(removeFavourite).toHaveAttribute("aria-pressed", "true", { timeout: 2000 });
    measurements.favouriteFeedbackMs = Date.now() - favouriteStart;
    await expect.poll(() => favouriteWrites).toEqual(["PUT"]);
    const navigation = page.getByRole("navigation", { name: "Workspace" });
    const showMenu = page.getByRole("button", { name: "Show the menu" });
    const documentStart = await page.evaluate(() => performance.timeOrigin);
    if (await showMenu.isVisible()) await showMenu.click({ timeout: 5000 });
    await navigation.getByRole("link", { name: "Home", exact: true }).click({ timeout: 5000 });
    await expect(page).toHaveURL(url => url.pathname === "/");
    await page.getByRole("button", { name: "Quick cuts" }).click();
    await page.getByRole("button", { name: "Options" }).click();
    await expect(page.getByRole("spinbutton", { name: "Longest" })).toHaveValue("30");
    await expect(page.getByRole("button", { name: "Quick cuts" })).toHaveAttribute("aria-pressed", "true");
    if (process.env.XOCLIP_STUDIO_SCREENSHOTS) {
      await page.getByRole("button", { name: "Options" }).click();
      await page.screenshot({ path: testInfo.outputPath("home.png") });
    }
    if (await showMenu.isVisible()) await showMenu.click({ timeout: 5000 });
    await navigation.getByRole("link", { name: "All videos", exact: true }).click({ timeout: 5000 });
    await expect(removeFavourite).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart);
    await removeFavourite.click();
    await expect(addFavourite).toHaveAttribute("aria-pressed", "false");
    expect(favouriteWrites).toEqual(["PUT"]);
  } finally {
    releaseFavourite();
  }
  await expect(page.getByText("Couldn’t remove favourite.", { exact: true })).toBeVisible();
  await expect(removeFavourite).toHaveAttribute("aria-pressed", "true");
  expect(favouriteWrites).toEqual(["PUT", "DELETE"]);
  await page.reload();
  await page.getByRole("button", { name: "Favourites", exact: true }).click();
  await expect(page.getByRole("button", { name: /Older saved video/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Owner video/ })).toBeVisible();
  await page.getByRole("button", { name: "Videos", exact: true }).click();
  const layout = page.getByRole("group", { name: "Video layout" });
  await layout.getByRole("button", { name: "List view" }).click();
  await expect(page.locator(".saved-videos-list")).toBeVisible();
  await page.reload();
  await expect(page.locator(".saved-videos-list")).toBeVisible();
  await layout.getByRole("button", { name: "Grid view" }).click();
  await expect(page.locator(".saved-videos-grid")).toBeVisible();
  await page.getByRole("button", { name: /Owner video/ }).click();
  await expect(page.getByLabel("AI score 88")).toBeVisible();
  await expect(page.locator(".clip-cover img")).toHaveAttribute("src", "/sample/xoclip-demo-clean.jpg");
  const quickDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download clip" }).click();
  await quickDownload;
  await page.getByRole("button", { name: "Open clip: Owner clip" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("A complete thought")).toBeVisible();
  await expect(dialog.getByRole("navigation", { name: "Clips in this video" })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Clip preview" })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Clip details" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "View transcript" })).toBeVisible();
  if (process.env.XOCLIP_STUDIO_SCREENSHOTS) {
    await expect(dialog.getByRole("region", { name: "Clip preview" }).locator("video")).toHaveAttribute("src", clipPath);
    await page.screenshot({ path: testInfo.outputPath("clip-inspector.png") });
  }
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(dialog.getByRole("button", { name: "Save and re-make clip" })).toBeEnabled({ timeout: 5000 });
  await expect(dialog.getByRole("button", { name: "Post now" })).toBeDisabled();
  const clipHeart = (name: string) => dialog.getByRole("button", { name, exact: true });
  await clipHeart("Add to favourites").click();
  try {
    await expect(clipHeart("Remove from favourites")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => clipFavouriteWrites).toEqual(["PUT"]);
    await expect(clipHeart("Remove from favourites")).toBeEnabled({ timeout: 2000 });
    await clipHeart("Remove from favourites").click();
    await expect(clipHeart("Add to favourites")).toHaveAttribute("aria-pressed", "false");
    expect(clipFavouriteWrites).toEqual(["PUT"]);
  } finally {
    releaseClipFavourite();
  }
  await expect.poll(() => clipFavouriteWrites).toEqual(["PUT", "DELETE"]);
  await dialog.getByRole("button", { name: "Add to a collection" }).click();
  await dialog.getByLabel("New collection name").fill("Highlights");
  await dialog.getByRole("button", { name: "New collection" }).click();
  await expect(dialog.getByText("Collection created and clip added.")).toBeVisible();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {value: {
    writeText: async (value: string) => { document.documentElement.dataset.copied = value; }
  }}));
  await dialog.getByRole("button", {name: "Copy post text"}).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", "Owner clip\n\nThe post\n\n#sample");
  const video = dialog.locator("video");
  await video.evaluate(async (element) => {
    const player = element as HTMLVideoElement;
    player.muted = true;
    await player.play();
  });
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
  const downloaded = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Download clip" }).click();
  const clipDownload = await downloaded;
  expect(await readFile(await clipDownload.path())).toEqual(await readFile("public" + clipPath));
  await dialog.getByLabel("Title", { exact: true }).fill("Updated clip");
  await dialog.locator("textarea[name=description]").fill("Updated description");
  await dialog.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("dialog", { name: "Updated clip" })).toBeVisible();
  expect(requested).toBe(false);
  await expect(page.getByRole("dialog").locator("video")).toHaveAttribute("src", clipPath);
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Updated clip" })).toBeVisible();
  await expect(dialog.getByText("Estimated remake: 5 sec")).toBeVisible();
  await dialog.getByLabel("End (seconds)").fill("7");
  await expect(dialog.getByText("Estimated remake: 7 sec")).toBeVisible();
  await expect(dialog.getByText("20 min remaining today", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Save and re-make clip" }).click();
  await expect(dialog.getByText("Remaking clip…")).toBeVisible();
  expect(remakeKeys).toEqual([remakeKeys[0], remakeKeys[0]]);
  await expect(video).toHaveAttribute("src", clipPath);
  await expect(dialog.getByText("19 min 53 sec remaining today", { exact: true })).toBeVisible();
  await page.reload();
  await expect(dialog.getByText("Remaking clip…")).toBeVisible();
  ready = true;
  await expect(dialog.getByText("Replacement clip ready.")).toBeVisible({ timeout: 8000 });
  await expect(video).toHaveAttribute("src", clipPath + "?remake=1");
  await expect(dialog.getByLabel("End (seconds)")).toHaveValue("7");
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Back to All videos" }).click();
  await page.getByRole("button", { name: "Collections", exact: true }).click();
  await page.getByRole("button", { name: "More for this collection" }).click();
  await page.getByRole("menuitem", { name: /Rename/ }).click();
  const rename = page.getByRole("dialog", { name: "Rename collection" });
  await rename.getByLabel("Name", { exact: true }).fill("Best clips");
  await rename.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Open Best clips" }).click();
  await page.getByRole("button", { name: /Updated clip.*Owner video/ }).click();
  await expect(page.getByRole("dialog", { name: "Updated clip" })).toBeVisible();
  await page.getByRole("dialog", { name: "Updated clip" }).getByRole("button", { name: "Close" }).click();
  await page.getByRole("link", { name: "Back to All videos" }).click();
  await page.getByRole("button", { name: "Collections", exact: true }).click();
  await page.getByRole("button", { name: "Open Best clips" }).click();
  await page.getByRole("button", { name: "Remove saved clip" }).click();
  await expect(page.getByText("Nothing saved here yet.")).toBeVisible();
  await page.getByRole("button", { name: "All collections" }).click();
  await page.getByRole("button", { name: "More for this collection" }).click();
  await page.getByRole("menuitem", { name: /Delete/ }).click();
  await page.getByRole("dialog", { name: "Delete this collection?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(/No collections yet. Create one/)).toBeVisible();
  signedPreviews = true;
  await page.goto("/videos/");
  const ownerVideo = page.getByRole("button", { name: /Owner video/ });
  await ownerVideo.focus();
  await expect.poll(() => signedDetailsRead).toBe(1);
  await ownerVideo.click();
  const openUpdatedClip = page.getByRole("button", { name: "Open clip: Updated clip" });
  await expect(openUpdatedClip).toBeVisible();
  const linkReadsBeforeOpen = clipLinkReads;
  const previewStart = Date.now();
  await openUpdatedClip.click();
  await expect(dialog.locator("video")).toHaveAttribute("src", clipPath + "?signed=1", { timeout: 2000 });
  await expect.poll(() => dialog.locator("video").evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2);
  measurements.signedPreviewFirstFrameReadyMs = Date.now() - previewStart;
  expect(clipLinkReads).toBe(linkReadsBeforeOpen);
  expect(signedDetailsRead).toBe(1);
  await page.keyboard.press("Escape");
  let rejectedPreviewRequests = 0;
  await page.route(/xoclip-demo-clean\.mp4\?signed=1$/, route => {
    rejectedPreviewRequests++;
    return route.fulfill({ status: 403 });
  });
  await page.reload();
  await openUpdatedClip.click();
  await expect(dialog.locator("video")).toHaveAttribute("src", clipPath + "?remake=1");
  expect(clipLinkReads).toBe(linkReadsBeforeOpen + 1);
  await page.keyboard.press("Escape");
  expect(rejectedPreviewRequests).toBeGreaterThan(0);
  const previousRejections = rejectedPreviewRequests;
  previewLifetime = -60;
  await page.reload();
  await openUpdatedClip.click();
  await expect(dialog.locator("video")).toHaveAttribute("src", clipPath + "?remake=1");
  expect(clipLinkReads).toBe(linkReadsBeforeOpen + 2);
  expect(rejectedPreviewRequests).toBe(previousRejections);
  await page.keyboard.press("Escape");
  console.log("Hosted library fixture timings", JSON.stringify(measurements));
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: "Delete this clip" }).click();
  expect(deleted).toBe(false);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete this clip" }).click();
  await expect(page.getByText("1 clip deleted")).toBeVisible();
  expect(deleted).toBe(false);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open clip: Updated clip" })).toBeVisible();
  expect(deleted).toBe(false);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete this clip" }).click();
  await expect(page.getByText("No finished clips in this video.")).toBeVisible({ timeout: 12_000 });
  await page.reload();
  await expect(page.getByText("No finished clips in this video.")).toBeVisible();
  await page.getByRole("link", { name: "Back to All videos" }).click();
  await page.goto("/creators/");
  await page.getByRole("main").getByRole("button", { name: "New creator" }).click();
  await page.getByRole("dialog").getByRole("textbox", { name: "Name" }).fill("Pilot creator");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { name: "Pilot creator" })).toBeVisible();
  await page.getByLabel("Shortest clip (seconds)").fill("20");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Shortest clip (seconds)")).toHaveValue("20");
  await page.goto("/videos/");
  await page.getByRole("button", { name: /Owner video/ }).click();
  await expect(page.getByText("No finished clips in this video.")).toBeVisible();
  await page.getByRole("link", { name: "Back to All videos" }).click();
  const deleteVideo = page.getByRole("button", { name: "Delete this video" });
  const workspace = page.getByRole("navigation", { name: "Workspace" });
  async function navigate(name: string, pathname: string) {
    const menu = page.getByRole("button", { name: "Show the menu" });
    if (await menu.isVisible()) await menu.click();
    await workspace.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === pathname);
  }
  page.once("dialog", dialog => dialog.accept());
  await deleteVideo.click();
  await expect(page.getByText("1 video deleted")).toBeVisible();
  await navigate("Home", "/");
  await expect(page.getByText("1 video deleted")).toBeVisible({ timeout: 2000 });
  await expect(page.locator("a.saved-video-card").filter({ hasText: "Owner video" })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await navigate("All videos", "/videos/");
  expect(videoDeleted).toBe(false);
  await expect(deleteVideo).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await deleteVideo.click();
  await navigate("Usage", "/usage/");
  await expect(page.getByText("1 video deleted")).toBeVisible({ timeout: 2000 });
  expect(videoDeleteAttempts).toBe(0);
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t delete this video." })).toBeVisible({ timeout: 12_000 });
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await navigate("All videos", "/videos/");
  await expect(deleteVideo).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await deleteVideo.click();
  await navigate("Usage", "/usage/");
  await expect.poll(() => videoDeleted, {timeout: 12_000}).toBe(true);
  await navigate("All videos", "/videos/");
  await expect(page.getByText("No videos yet")).toBeVisible();
  await page.evaluate(() => history.pushState(null, "", "/videos/?job=owner-job"));
  await expect(page.getByRole("region", { name: "Clip job" }).getByRole("alert")).toHaveText("Job not found");
  await page.goBack();
  await page.reload();
  await expect(page.getByText("No videos yet")).toBeVisible();
  await page.getByRole("banner").getByRole("button", { name: "Sign out" }).click();
  await expect(signIn).toBeEnabled();
  await expect(page.getByText("Owner video.mp4")).toHaveCount(0);
  account = "empty";
  await signIn.click();
  await expect(page.getByText("No videos yet")).toBeVisible();
  await expect(page.getByText("Signed in as empty@example.test", { exact: true })).toBeVisible();
  await page.goto("/videos/?job=owner-job&clip=clip-one");
  await expect(page.getByRole("region", { name: "Clip job" }).getByRole("alert")).toHaveText("Job not found");
  await expect(page.getByText("Owner clip")).toHaveCount(0);
  expect(studioRequests).toEqual([]);
});
