/**
 * R4a route baseline. Measures the dashboard routes named in the rollout task and writes a committed JSON artifact.
 *
 * This exists so performance claims have a reproducible source instead of numbers retyped from a chat. Run it against
 * the production-style export on 8769 with a signed-in profile, then diff the artifact between revisions.
 *
 *   node scripts/route-baseline.mjs --profile /path/to/chromium-profile --out docs/baselines/route-baseline.json
 *
 * Options:
 *   --url      dashboard origin (default http://127.0.0.1:8769)
 *   --session  sessionStorage JSON for the Supabase token, read from XOCLIP_BASELINE_SESSION when set. The dashboard
 *              keeps the session in sessionStorage, which a persistent profile does not carry, so a signed-in run
 *              needs this. Never pass a real token on the command line: use the environment variable.
 *   --out      artifact path (default docs/baselines/route-baseline.json)
 *   --runs     repeat count for the navigation loops (default 3)
 *   --headed   show the browser
 *
 * What it records per route: time to the reusable shell, time to real content, whether a loading state appeared,
 * whether the document was replaced, and every /v1 request with its Server-Timing phases when the server sends them.
 * Routes it cannot measure are written as `skipped` with a reason rather than silently omitted.
 */
import { chromium } from "playwright";

import { p95 } from "./percentile.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildFromHeaders, compareBuilds } from "./build-identity.mjs";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const BASE = (arg("url", "http://127.0.0.1:8769")).replace(/\/$/, "");
const OUT = arg("out", "docs/baselines/route-baseline.json");
const PROFILE = arg("profile", undefined);
const SESSION = arg("session", process.env.XOCLIP_BASELINE_SESSION);
const RUNS = Number(arg("runs", "3"));
const HEADED = args.includes("--headed");
// Only for `--url` runs against a local issuer with a throwaway certificate.
const INSECURE_LOCAL = args.includes("--insecure-local");

/** Read the page's own resource timeline, so the numbers come from the browser rather than a wrapper timer. */
const collect = () => ({
  // Time to the first painted frame. A1 names this separately from navigation because a document can arrive
  // long before anything is on screen.
  firstFrame: (() => {
    const paints = performance.getEntriesByType("paint");
    const first = paints.find((p) => p.name === "first-paint");
    const content = paints.find((p) => p.name === "first-contentful-paint");
    return {
      firstPaint: first ? Math.round(first.startTime) : null,
      firstContentfulPaint: content ? Math.round(content.startTime) : null,
    };
  })(),
  nav: (() => {
    const n = performance.getEntriesByType("navigation")[0];
    return n ? { domContentLoaded: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : null;
  })(),
  api: performance.getEntriesByType("resource")
    // Exclude the auth provider: `/auth/v1/user` matches a naive `/v1/` test and is not dashboard traffic.
    .filter((r) => (r.name.includes("/v1/") || r.name.includes("/api/")) && !/\/auth\/v1\//.test(r.name))
    .map((r) => ({
      path: r.name.replace(location.origin, "").replace(/\/v1\/workspaces\/[0-9a-f-]+\//, "/v1/w/").replace(/\?.*/, ""),
      start: Math.round(r.startTime),
      ttfb: Math.round(r.responseStart - r.requestStart),
      duration: Math.round(r.duration),
      status: r.responseStatus,
      // Phase breakdown the API already sends. Read from the entry, since response headers are not exposed here.
      serverTiming: (r.serverTiming ?? []).map((t) => ({ name: t.name, ms: Math.round(t.duration) })),
    })),
});

/** API timing across every route, which is the "p95 API" figure A1 asks for. */
function apiSummary(routes) {
  const entries = routes.flatMap((r) => r.timeline?.api ?? []);
  const durations = entries.map((e) => e.duration).filter((n) => typeof n === "number");
  const ttfb = entries.map((e) => e.ttfb).filter((n) => typeof n === "number");
  return {
    requests: entries.length,
    p95DurationMs: p95(durations),
    p95TtfbMs: p95(ttfb),
    // A percentile over a handful of calls says very little, so the count travels with it.
    sample: durations.length,
    // A 2xx from the app's own namespace is the only proof the session was accepted; a 401 is a signed-out run.
    ok: entries.some((e) => e.status >= 200 && e.status < 300),
    // A null percentile because nothing was requested is not the same as one that could not be measured.
    note: durations.length ? undefined : "no API responses were observed; an anonymous run makes none",
  };
}

/** Wait for a condition and report how long it took, or null when it never arrived. */
async function until(page, text, timeout = 15000) {
  const t0 = Date.now();
  try {
    await page.waitForFunction((t) => new RegExp(t, "i").test(document.querySelector("main")?.innerText || ""), text, { timeout });
    return Date.now() - t0;
  } catch {
    return null;
  }
}

async function measureRoute(page, path, label, { settle = 6000 } = {}) {
  const record = { label, path, startedUtc: new Date().toISOString() };
  const t0 = Date.now();
  await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 30000 }).catch((e) => { record.navigateError = String(e).slice(0, 200); });
  record.shellMs = Date.now() - t0;
  record.sawLoading = false;
  // Poll for a loading state while the route settles, then take the final reading.
  for (let i = 0; i < Math.floor(settle / 100); i++) {
    await page.waitForTimeout(100);
    const loading = await page.evaluate(() => /\bloading\b/i.test(document.querySelector("main")?.innerText || "")).catch(() => false);
    if (loading) record.sawLoading = true;
  }
  record.timeline = await page.evaluate(collect).catch(() => null);
  // Deliberately store no page text. An earlier version captured a 160-character snippet as a "did it render"
  // signal and a truncated address slipped through redaction into a committed artifact. The signal does not need the
  // words: length plus a heading check is enough, and nothing identifying can leak from text that is not written.
  const summary = await page.evaluate(() => {
    const main = document.querySelector("main");
    const text = main?.innerText || "";
    return { length: text.length, firstHeading: (main?.querySelector("h1, h2")?.innerText || "").slice(0, 60) };
  }).catch(() => ({ length: 0, firstHeading: "" }));
  record.contentLength = summary.length;
  record.heading = summary.firstHeading;
  return record;
}

/** A client-side navigation loop: proves whether the document survives and how fast content appears. */
async function measureLoop(page, steps, label) {
  const record = { label, steps, visits: [] };
  for (let run = 0; run < RUNS; run++) {
    for (const step of steps) {
      const visits = (await page.evaluate(() => performance.getEntriesByType("navigation").length).catch(() => -1));
      const t0 = Date.now();
      if (step.click) {
        await page.locator(step.click).first().click({ timeout: 10000 }).catch(() => {});
      } else if (step.back) {
        await page.goBack({ timeout: 10000 }).catch(() => {});
      } else if (step.path) {
        await page.goto(`${BASE}${step.path}`, { waitUntil: "domcontentloaded", timeout: 20000 }).catch(() => {});
      }
      const contentMs = await until(page, step.expect);
      const after = await page.evaluate(() => performance.getEntriesByType("navigation").length).catch(() => -1);
      record.visits.push({ run, step: step.name, contentMs, documentReloaded: visits !== after, navBefore: visits, navAfter: after });
      await page.waitForTimeout(400);
    }
  }
  return record;
}

// A persistent profile has to arrive as `userDataDir`, not as a `--user-data-dir` arg: Playwright rejects the arg
// form outright, which made every profiled run fail before the browser ever opened.
const launchOptions = { headless: !HEADED, ignoreHTTPSErrors: INSECURE_LOCAL, viewport: { width: 1440, height: 900 } };
const context = PROFILE
  ? await chromium.launchPersistentContext(PROFILE, launchOptions)
  : await (await chromium.launch({ headless: !HEADED })).newContext(launchOptions);
// `browser` is only used to close everything and to open the touch viewport; a persistent context owns its own.
const browser = PROFILE ? { close: () => context.close(), newContext: async (options) => {
  const page = await context.newPage();
  await page.close();
  return context;
} } : context.browser();
// Seed the session the same way the dashboard reads it, so a signed-in run works without a persistent profile.
/** Seed the dashboard's sessionStorage session into any context, so signed-in runs work without a profile. */
async function seedSession(target) {
  if (!SESSION) return;
  await target.addInitScript((raw) => {
    try {
      const parsed = JSON.parse(raw);
      for (const [key, value] of Object.entries(parsed.storage ?? parsed)) {
        sessionStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
      }
    } catch { /* a malformed session just produces an anonymous run */ }
  }, SESSION);
}
await seedSession(context);
const page = await context.newPage();
const artifact = { generatedUtc: new Date().toISOString(), base: BASE, profile: PROFILE ?? "(anonymous)", runs: RUNS, routes: [], loops: [], skipped: [] };

// Which build answered. Without this a report describes timings from a deployment nobody can name, which is
// how earlier results in this project went unattributed (Goals.md G0.1, G0.4).
let apiIdentity = null;
page.on("response", (response) => {
  if (apiIdentity || !response.url().includes("/v1/")) return;
  const headers = response.headers();
  if (headers["x-xoclip-build"]) apiIdentity = buildFromHeaders(headers);
});

let servedBuild = "unknown";
let seeded = null;
let signedInGuess = null;
try {
  // Hard loads. Home twice so the second is a repeat inside the 30 s freshness window.
  artifact.routes.push(await measureRoute(page, "/", "home-cold"));
  // Captured here because by the time the artifact is written the page has moved on to another route.
  // Read from sessionStorage rather than the seed argument: this is whether the value actually landed.
  seeded = await page.evaluate((raw) => {
    try {
      const parsed = JSON.parse(raw);
      const wanted = Object.keys(parsed.storage ?? parsed);
      return wanted.length && wanted.every((k) => sessionStorage.getItem(k) !== null);
    } catch { return null; }
  }, SESSION ?? "null").catch(() => null);
  servedBuild = await page.evaluate(() => document.documentElement.dataset.build
    ?? document.querySelector('meta[name="xoclip-build"]')?.content ?? "").catch(() => "") || "unknown";
  await page.waitForTimeout(500);
  artifact.routes.push(await measureRoute(page, "/", "home-repeat-warm"));

  const routes = [
    ["/videos/", "all-videos"],
    ["/creators/", "creators"],
    ["/usage/", "usage"],
    ["/settings/profile/", "settings-profile"],
    ["/staging/ops/", "staging-ops"],
  ];
  for (const [path, label] of routes) {
    const rec = await measureRoute(page, path, label);
    if (rec.contentLength < 20) artifact.skipped.push({ label, reason: "no visible main content; likely gated or unavailable for this profile" });
    artifact.routes.push(rec);
  }

  // A completed project opened directly, which is the deep-link path.
  await page.goto(`${BASE}/videos/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  // On All Videos the cards are buttons that push history, not anchors, so click once and read the resulting URL.
  let projectHref = await page.evaluate(() => {
    const link = [...document.querySelectorAll("a.saved-video-card")].find((a) => /\/videos\/\?job=/.test(a.getAttribute("href") || ""));
    return link ? link.getAttribute("href") : null;
  });
  if (!projectHref) {
    const clicked = await page.locator("button.saved-video-card").first().click({ timeout: 8000 }).then(() => true).catch(() => false);
    if (clicked) {
      await page.waitForTimeout(2500);
      projectHref = await page.evaluate(() => location.pathname + location.search).catch(() => null);
      if (projectHref && !/job=/.test(projectHref)) projectHref = null;
    }
  }
  if (projectHref) {
    artifact.routes.push(await measureRoute(page, projectHref, "project-direct"));
    // Home -> video -> Home uses a button card on All Videos, so the loop clicks rather than navigates.
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    artifact.loops.push(await measureLoop(page, [
      { name: "home-to-video", click: "a.saved-video-card, button.saved-video-card", expect: "clips of this video" },
      { name: "video-to-home", back: true, expect: "what do you want to clip" },
    ], "home-video-home"));
  } else {
    artifact.skipped.push({ label: "project-direct", reason: "no completed project card found for this profile" });
    artifact.skipped.push({ label: "home-video-home", reason: "depends on a completed project card" });
  }

  // Creator tab loop: the case R4b fixed. Measures document survival and tab content time.
  await page.goto(`${BASE}/creators/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  let hasTabs = await page.locator(".creator-workspace-tabs a").count();
  if (!hasTabs) {
    // No creator selected yet: open the first profile the workspace lists, then tabs should appear.
    const pick = page.locator('a[href*="/creators/?id="], button:has-text("New creator")').first();
    if (await pick.count()) {
      await pick.click({ timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(3500);
      hasTabs = await page.locator(".creator-workspace-tabs a").count();
    }
  }
  if (hasTabs) {
    artifact.loops.push(await measureLoop(page, [
      { name: "to-clips", click: '.creator-workspace-tabs a:has-text("Clips")', expect: "clips" },
      { name: "to-setup", click: '.creator-workspace-tabs a:has-text("Setup")', expect: "." },
      { name: "to-activity", click: '.creator-workspace-tabs a:has-text("Activity")', expect: "." },
      { name: "back-to-clips", click: '.creator-workspace-tabs a:has-text("Clips")', expect: "clips" },
    ], "creator-tabs"));
  } else {
    artifact.skipped.push({ label: "creator-tabs", reason: "no creator workspace tabs; select a creator first" });
  }

  // Touch without hover: pointer-free input is the case speculation exists for.
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await seedSession(touch);
  const tp = await touch.newPage();
  await tp.goto(`${BASE}/videos/`, { waitUntil: "domcontentloaded" });
  await tp.waitForTimeout(7000);
  const touchCards = await tp.locator("button.saved-video-card, a.saved-video-card").count();
  if (touchCards) {
    const t0 = Date.now();
    await tp.locator("button.saved-video-card, a.saved-video-card").first().click();
    const tapToClips = await until(tp, "clips of this video");
    artifact.touch = { tapToClips: tapToClips ?? Date.now() - t0, cards: touchCards, viewport: "390x844" };
  } else {
    artifact.skipped.push({ label: "touch", reason: "no project cards at 390x844 for this profile" });
  }
  await touch.close();
} finally {
  await browser.close();
}

mkdirSync(dirname(OUT), { recursive: true });
// Read the stamp off the served page, not the environment: the env var says what an operator believed they
// deployed, while the page says what actually answered. A stale image or a bad copy makes those disagree, and
// the disagreement is the thing worth catching.
const frontendBuild = servedBuild;
// Whether the session actually took effect. A seed that silently fails and a genuinely anonymous run produce
// the same skips, so the report has to say which it was - otherwise nine missing routes look like a product
// problem when they are a credential problem.
const api = apiSummary(artifact.routes);
artifact.auth = {
  seedProvided: Boolean(SESSION),
  seedParsed: seeded !== null,
  // Decided from observed behaviour, not from the DOM: a signed-in dashboard calls /v1/me/bootstrap, and an
  // anonymous one issues no /v1/ request at all. This build renders an empty `main` before hydration, so every
  // text and button probe returned nothing and both earlier guesses were wrong.
  signedIn: api.ok,
  note: !SESSION ? "no session was provided, so authenticated routes were skipped by design"
    : seeded === null ? "the session value was not valid JSON, so nothing was seeded"
    : api.ok ? "a session was seeded and the dashboard made authenticated API calls"
    : "a session was seeded but every API call was rejected: the token was invalid, expired, or refused",
};
artifact.api = api;
artifact.firstFrame = artifact.routes.map((r) => ({
  label: r.label, ...(r.timeline?.firstFrame ?? { firstPaint: null, firstContentfulPaint: null }),
}));
artifact.build = {
  ...compareBuilds({ frontend: frontendBuild, api: apiIdentity?.api ?? "unknown" }),
  region: apiIdentity?.region,
};
writeFileSync(OUT, JSON.stringify(artifact, null, 2));
const summary = artifact.routes.map((r) => `${r.label}: shell ${r.shellMs}ms, ${r.timeline?.api.length ?? 0} api`);
console.log(`wrote ${OUT}`);
for (const line of summary) console.log("  " + line);
if (artifact.touch) console.log(`  touch tap-to-clips: ${artifact.touch.tapToClips}ms`);
for (const s of artifact.skipped) console.log(`  skipped ${s.label}: ${s.reason}`);
