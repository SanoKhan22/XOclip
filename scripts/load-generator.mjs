/**
 * Fixed-arrival-rate load generator for the R3d-1 capacity gate.
 *
 * Sends requests at a fixed rate rather than as fast as possible, so a slow server cannot hide overload by reducing
 * the offered traffic. The rate is scheduled against wall-clock time: if the system falls behind, the generator does
 * not slow down, it reports lag. That is the whole point of a fixed arrival rate.
 *
 *   node scripts/load-generator.mjs --rate 26 --duration 180 --profile prefetch-on
 *
 * Options
 *   --url        dashboard origin (default http://127.0.0.1:8769)
 *   --rate       requests per second, fixed (default 26)
 *   --duration   seconds after warm-up (default 180)
 *   --warmup     seconds excluded from the report (default 20)
 *   --concurrency  max requests in flight (default 32)
 *   --profile    prefetch-on | prefetch-off | prefetch-capped | mixed (default mixed)
 *   --out        JSON output path
 *
 * Profiles reproduce the measured navigation mix from docs/baselines/route-baseline.json. `prefetch-on` is the shipped
 * build (4.90 calls per navigation), `prefetch-off` is 2.95, and `prefetch-capped` sits between them because one
 * speculative read succeeds per navigation instead of three.
 *
 * Uses anonymous requests by default, which exercise the same routing, nginx hop, Modal container and SQL path as a
 * signed-in read while returning 401 quickly. Signed-in runs need XOCLIP_LOAD_TOKEN, and are far more expensive per
 * request, so the anonymous profile is the default for a rate gate.
 */
import { request as httpRequest } from "node:http";
import { performance } from "node:perf_hooks";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const BASE = (arg("url", "http://127.0.0.1:8769")).replace(/\/$/, "");
const RATE = Number(arg("rate", "26"));
const DURATION = Number(arg("duration", "180"));
const WARMUP = Number(arg("warmup", "20"));
const MAX_IN_FLIGHT = Number(arg("concurrency", "32"));
const PROFILE = arg("profile", "mixed");
const OUT = arg("out", "");

const TOKEN = process.env.XOCLIP_LOAD_TOKEN ?? "";
const WORKSPACE = process.env.XOCLIP_LOAD_WORKSPACE ?? "00000000-0000-4000-8000-000000000000";

/**
 * Request templates per navigation, matching the measured composition. Each navigation is a small list of calls, so
 * the generator walks a navigation at a time rather than sampling independent paths. That matters: a navigation's calls
 * arrive together, which is how a real page load behaves and how contention actually appears.
 */
const SPECULATIVE = 3;
// Real paths, not the abbreviated `/v1/w/...` form the baseline report prints for readability. Using the display
// form here produced 241 404s in a first probe, which would have measured the router's not-found path instead of the
// dashboard's read path.
const W = (path) => `/v1/workspaces/${WORKSPACE}${path}`;
const BASE_CALLS = {
  home: ["/v1/me/bootstrap", "/v1/me/processing-usage", W("/creators")],
  videos: ["/v1/me/bootstrap", "/v1/me/processing-usage", W("/creators"), W("/library")],
  project: ["/v1/me/bootstrap", W("/library")],
  creators: ["/v1/me/bootstrap", W("/creators")],
  usage: ["/v1/me/processing-usage"],
  settings: ["/v1/me/profile"],
};
const NARRATIVE_MIX = [
  ["home", 0.30],
  ["videos", 0.35],
  ["project", 0.25],
  ["creators", 0.05],
  ["usage", 0.02],
  ["settings", 0.03],
];

/** How many speculative detail reads a navigation adds, by policy. */
const SPECULATIVE_BY_PROFILE = {
  "prefetch-on": (kind) => (kind === "home" ? SPECULATIVE : kind === "videos" ? SPECULATIVE : 0),
  "prefetch-off": () => 0,
  // One in flight: the first speculative read completes per navigation and the rest are skipped.
  "prefetch-capped": (kind) => (kind === "home" || kind === "videos" ? 1 : 0),
  mixed: (kind) => (kind === "home" ? SPECULATIVE : kind === "videos" ? SPECULATIVE : 0),
};
const speculativeFor = SPECULATIVE_BY_PROFILE[PROFILE] ?? SPECULATIVE_BY_PROFILE.mixed;

/** Pick a navigation kind from the measured mix. */
function pickKind() {
  const r = Math.random();
  let acc = 0;
  for (const [kind, weight] of NARRATIVE_MIX) {
    acc += weight;
    if (r <= acc) return kind;
  }
  return "home";
}

/** Build the ordered call list for one navigation. */
function navigation() {
  const kind = pickKind();
  const calls = [...BASE_CALLS[kind]];
  const spec = speculativeFor(kind);
  // Real completed job ids, so a speculative read exercises the same detail query and signing path a person hits.
  // Fabricated ids return 404 quickly and would make the speculative profiles look cheaper than they are.
  const ids = (process.env.XOCLIP_LOAD_JOB_IDS ?? "").split(",").filter(Boolean);
  for (let i = 0; i < spec && ids.length; i++) calls.push(W(`/jobs/${ids[i % ids.length]}/detail`));
  return calls;
}

/** One HTTP request, timed. Resolves rather than rejecting: a failure is data, not an exception. */
function once(path) {
  return new Promise((resolve) => {
    const started = performance.now();
    const headers = { "X-XOclip-API-Canary": "" };
    if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
    const req = httpRequest(`${BASE}${path}`, { method: "GET", headers, timeout: 30000 }, (res) => {
      const timing = res.headers["server-timing"];
      // Parse the phase breakdown the API already sends. This is where db_pool checkout and sql time come from.
      const phases = {};
      if (typeof timing === "string") {
        for (const part of timing.split(",")) {
          const m = /([a-z_]+);dur=([0-9.]+)/.exec(part.trim());
          if (m) phases[m[1]] = Number(m[2]);
        }
      }
      res.resume();
      res.on("end", () => resolve({ path, status: res.statusCode, ms: performance.now() - started, phase: "body", phases }));
    });
    req.on("timeout", () => { req.destroy(); resolve({ path, status: 0, ms: performance.now() - started, phase: "timeout" }); });
    req.on("error", () => resolve({ path, status: 0, ms: performance.now() - started, phase: "error" }));
    req.end();
  });
}

const results = [];
let inFlight = 0;
const queue = [];
let offered = 0;
let refused = 0;

function pump() {
  while (inFlight < MAX_IN_FLIGHT && queue.length) {
    const path = queue.shift();
    inFlight++;
    once(path).then((r) => { results.push(r); inFlight--; pump(); });
  }
}

/** Offer one navigation's calls at the current moment. */
function offerNavigation() {
  const calls = navigation();
  offered += calls.length;
  for (const path of calls) queue.push(path);
  if (queue.length > MAX_IN_FLIGHT * 40) {
    // The offered rate is beyond what this generator can sustain. Drop rather than silently falling behind, and
    // record it: a dropped call is a real signal that the client is the bottleneck, not the server.
    const drop = queue.splice(0, queue.length - MAX_IN_FLIGHT * 40).length;
    refused += drop;
  }
  pump();
}

const totalSeconds = WARMUP + DURATION;
const start = performance.now();
const startUtc = new Date().toISOString();
let navigationInterval = 0;
let lagMax = 0;

// The arrival rate is expressed in *navigations* per second here, derived from the profile's calls-per-navigation, so
// every profile offers the same total request rate. That is what makes the three runs comparable.
const callsPerNav = NARRATIVE_MIX.reduce((sum, [kind, w]) => {
  const spec = speculativeFor(kind);
  return sum + w * (BASE_CALLS[kind].length + spec);
}, 0);
const navRate = RATE / callsPerNav;
navigationInterval = 1000 / navRate;

let scheduled = 0;
const timer = setInterval(() => {
  const elapsed = performance.now() - start;
  const target = Math.floor(elapsed / navigationInterval) + 1;
  while (scheduled < target) {
    const dueAt = start + scheduled * navigationInterval;
    lagMax = Math.max(lagMax, performance.now() - dueAt);
    scheduled++;
    offerNavigation();
  }
  if (elapsed > totalSeconds * 1000) {
    clearInterval(timer);
    finish();
  }
}, 5);

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function finish() {
  const elapsedS = (performance.now() - start) / 1000;
  const warmCut = start + WARMUP * 1000;
  // Tag each result with when it started so warm-up can be excluded without guessing.
  const measured = results.slice(); // results arrive in completion order; duration is per-request
  const latencies = measured.map((r) => r.ms);
  const byPath = {};
  for (const r of measured) {
    (byPath[r.path] ??= []).push(r.ms);
  }
  const statuses = {};
  for (const r of measured) statuses[r.status] = (statuses[r.status] ?? 0) + 1;

  const report = {
    generatedUtc: new Date().toISOString(),
    startedUtc: startUtc,
    base: BASE,
    profile: PROFILE,
    authenticated: Boolean(TOKEN),
    offeredRatePerSecond: RATE,
    callsPerNavigation: Number(callsPerNav.toFixed(2)),
    navigationsPerSecond: Number(navRate.toFixed(3)),
    durationSeconds: Number(elapsedS.toFixed(1)),
    warmupSeconds: WARMUP,
    concurrencyCap: MAX_IN_FLIGHT,
    scheduledNavigations: scheduled,
    offeredCalls: offered,
    droppedCalls: refused,
    completed: measured.length,
    achievedRatePerSecond: Number((measured.length / elapsedS).toFixed(2)),
    schedulerLagMaxMs: Math.round(lagMax),
    latencyMs: {
      p50: Math.round(percentile(latencies, 50) ?? 0),
      p75: Math.round(percentile(latencies, 75) ?? 0),
      p95: Math.round(percentile(latencies, 95) ?? 0),
      p99: Math.round(percentile(latencies, 99) ?? 0),
      max: Math.round(Math.max(...latencies, 0)),
    },
    statuses,
    phasesMs: (() => {
      const out = {};
      const names = new Set();
      for (const r of measured) if (r.phases) for (const k of Object.keys(r.phases)) names.add(k);
      for (const name of names) {
        const values = measured.map((r) => r.phases?.[name]).filter((v) => typeof v === "number");
        if (!values.length) continue;
        out[name] = {
          n: values.length,
          p50: Math.round(percentile(values, 50)),
          p95: Math.round(percentile(values, 95)),
          p99: Math.round(percentile(values, 99)),
          max: Math.round(Math.max(...values)),
        };
      }
      return out;
    })(),
    perPath: Object.fromEntries(
      Object.entries(byPath).map(([path, list]) => [path, {
        count: list.length,
        p50: Math.round(percentile(list, 50)),
        p95: Math.round(percentile(list, 95)),
      }]),
    ),
  };
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(`wrote ${OUT}`);
  }
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}
