import { expect, test } from "@playwright/test";

const project = "https://xoclip-choice-fixture.supabase.co";
const base = "/v1/workspaces/fixture-space/jobs";
const job = { id: "fixture-job", filename: "Grade source.mp4", status: "done", stage: "Ready", progress: 1 };
const sample = "/sample/xoclip-demo-clean.mp4";

test.skip(process.env.XOCLIP_TEST_CLOUD_LIBRARY !== "1", "Requires the shared cloud library.");

test("the score panel shows a letter per dimension and one for the total", async ({ page }) => {
  // The owner asked for the four explanation lines to become grades, because they took too much room. The colours and the
  // tooltips are the parts that could silently rot: a grade is still a grade if its colour is wrong, and the explanation is
  // only reachable by pointing at the row, so a test that only counted letters would miss both.
  await page.addInitScript(() => {
    sessionStorage.setItem("sb-xoclip-choice-fixture-auth-token", JSON.stringify({
      access_token: "fixture-token", refresh_token: "fixture-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "fixture-user", email: "fixture@example.test" },
    }));
  });
  await page.route("**/staging/config", (route) => route.fulfill({
    json: { url: project, publishable_key: "sb_publishable_fixture" },
  }));
  await page.route(project + "/auth/v1/**", (route) => route.fulfill({
    json: { id: "fixture-user", email: "fixture@example.test" }, headers: { "access-control-allow-origin": "*" },
  }));

  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    // 404 on bootstrap makes the client use the paged `/jobs` endpoint below.
    if (path === "/v1/me/bootstrap") return route.fulfill({ status: 404, json: { detail: "Not found" } });
    if (path === "/v1/workspaces/personal") return route.fulfill({ json: { id: "fixture-space" } });
    if (path === base) return route.fulfill({ json: { jobs: [job], next_cursor: null } });
    if (path === `${base}/fixture-job`) return route.fulfill({ json: job });
    if (path === `${base}/fixture-job/detail`) return route.fulfill({ json: { job, clips: [
      // The real numbers for clip02 of job 1eee8654, so the expected letters are the ones the live panel shows:
      // 86 total -> B, and hook 9 / coherence 9 / connection 6 / trend 8 -> A / A / C / B.
      { id: "graded", title: "Graded", start: 0, end: 20, score: 86, media_revision: "a".repeat(32),
        reason: "Cube poop is instantly weird.", breakdown: "complete",
        dimensions: {
          hook: { score: 9, comment: "Cube poop is bizarre and grabs attention immediately." },
          coherence: { score: 9, comment: "Explains what, why, and ends with a punchline." },
          connection: { score: 6, comment: "Not gaming content, but strong standalone short-form." },
          trend: { score: 8, comment: "Gross animal facts trend well on TikTok and Reels." },
        } },
    ] } });
    if (path.endsWith("/clip-choices")) return route.fulfill({ status: 204 });
    if (path.endsWith("/links")) return route.fulfill({ json: { preview_url: sample, download_url: sample } });
    if (path.endsWith("/library")) return route.fulfill({ json: { favourites: [], collections: [] } });
    if (path.endsWith("/remakes")) return route.fulfill({ json: null });
    return route.fulfill({ status: 404, json: { detail: "Not found" } });
  });

  await page.goto("/videos/");
  await page.getByRole("button", { name: /Grade source/ }).click();
  await page.getByRole("button", { name: "Open clip: Graded" }).click();

  const dialog = page.locator("dialog[open]").first();
  await expect(dialog).toBeVisible({ timeout: 15000 });

  // Four rows, each label + letter, and nothing left of the old "/10" fraction.
  const rows = dialog.locator(".studio-inspector-breakdown li");
  await expect(rows).toHaveCount(4);
  const shown = await rows.evaluateAll((items) => items.map((li) => ({
    label: li.querySelector(".studio-inspector-dim-label")?.textContent?.trim(),
    grade: li.querySelector(".studio-inspector-dim-grade")?.textContent?.trim(),
    note: li.querySelector(".studio-inspector-dim-note")?.textContent ?? null,
    title: li.getAttribute("title"),
  })));

  // The tooltip now carries the NUMBER as well as the sentence, because the letter replaced the "/10" fraction on screen and
  // 8/10 and 9/10 are the same letter. Asserted in full so a later edit cannot quietly drop the score back out.
  // A dimension of n/10 is n*10 on the total's scale, so the rows land on 90, 90, 60 and 80 - which on the five-point
  // ladder are A+, A+, D+ and B+. The 60 row is the one that catches a missing /10 -> /100 conversion.
  expect(shown).toEqual([
    { label: "Hook", grade: "A+", note: null, title: "Hook: A+ (9/10) - Cube poop is bizarre and grabs attention immediately." },
    { label: "Flow", grade: "A+", note: null, title: "Flow: A+ (9/10) - Explains what, why, and ends with a punchline." },
    { label: "Value", grade: "D+", note: null, title: "Value: D+ (6/10) - Not gaming content, but strong standalone short-form." },
    { label: "Trend", grade: "B+", note: null, title: "Trend: B+ (8/10) - Gross animal facts trend well on TikTok and Reels." },
  ]);

  // The explanations are not deleted, they moved to the tooltip: the row must still carry its sentence.
  for (const row of shown) expect(row.title, `${row.label} lost its explanation`).toBeTruthy();

  // The total carries its own letter, which is what gives a grade to the 74 clips that predate the four dimensions.
  // 86 sits in the A band (85-89), so the total reads A. Under the earlier "top five of each wider band" rule it read B+,
  // which is exactly the boundary the ladder moved.
  await expect(dialog.locator(".studio-inspector-total-grade")).toHaveText("A");

  // Colour is the only thing that distinguishes the bands at a glance, so each band must actually differ.
  const colours = await rows.evaluateAll((items) => items.map((li) => {
    const el = li.querySelector(".studio-inspector-dim-grade");
    return el ? getComputedStyle(el).color : "none";
  }));
  // A+ and B+ are green and ink, D+ is orange - three distinct colours.
  expect(new Set(colours).size, `A+/D+/B+ should not all paint the same colour: ${colours.join(", ")}`).toBe(3);
});
