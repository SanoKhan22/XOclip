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
 *   --profile    prefetch-off | proposed-one | prefetch-on (required)
 *   --out        JSON output path
 *
 * Profiles reproduce the measured navigation mix from docs/baselines/route-baseline.json. They are named for what the
 * code actually does, because a profile name that no longer matches a policy silently produces numbers for the wrong
 * system:
 *
 *   prefetch-off    0.00 speculative reads per page  (2.95 calls/navigation)
 *   proposed-one   1 read per page                 (3.60) - NOT IMPLEMENTED, for comparison only
 *   prefetch-on    up to 3 reads, one at a time    (4.90) - what `PrefetchCompleted` ships today
 *
 * `--profile` is required. There is no default: a default silently measures whichever policy happens to be first.
 *
 * Uses anonymous requests by default, which exercise the same routing, nginx hop, Modal container and SQL path as a
 * signed-in read while returning 401 quickly. Signed-in runs need XOCLIP_LOAD_TOKEN, and are far more expensive per
 * request, so the anonymous profile is the default for a rate gate.
 */
import { request as httpRequest } from "node:http";
import { performance } from "node:perf_hooks";
import { writeFileSync, mkdirSync } from "node:fs";
import { verdict, describe } from "./load-verdict.mjs";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
// Read the flag first, then the environment, then the default. Before this, XOCLIP_LOAD_URL was silently ignored: a
// run labelled "direct to the API" or "tuned proxy" actually hit 8769, and three supposedly different paths produced
// nearly identical numbers for the obvious reason that they were the same path. Never let a target be implied.
const BASE = (arg("url", process.env.XOCLIP_LOAD_URL ?? "http://127.0.0.1:8769")).replace(/\/$/, "");
if (BASE.startsWith("https://")) {
  // node:http throws ERR_INVALID_PROTOCOL on https, so fail with the reason rather than a stack trace.
  console.error("This generator uses node:http and cannot target an https URL. Use the local proxy, or extend it to https.");
  process.exit(2);
}
// Same-origin value for writes: the API rejects cross-origin mutations with 403.
const ORIGIN = process.env.XOCLIP_LOAD_ORIGIN ?? BASE;
// Alternating write direction, so a run adds and removes rather than drifting.
let writeToggle = false;
const RATE = Number(arg("rate", "26"));
const DURATION = Number(arg("duration", "180"));
const WARMUP = Number(arg("warmup", "20"));
const MAX_IN_FLIGHT = Number(arg("concurrency", "32"));
const PROFILE = arg("profile", undefined);
const OUT = arg("out", "");

const TOKEN = process.env.XOCLIP_LOAD_TOKEN ?? "";
// Which status codes count as success. An anonymous probe EXPECTS 401, so treating 4xx as failure would report a
// 100% error rate on a healthy system. Default: 2xx/3xx when authenticated, plus 401 when anonymous.
const EXPECT = (arg("expect", TOKEN ? "2xx,3xx" : "401")).split(",").map((v) => v.trim());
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

/**
 * Speculative detail reads by policy.
 *
 * These must match `PrefetchCompleted` in saas/web/features/projects/local-videos.tsx, which warms up to THREE
 * completed projects and awaits each before starting the next. So the shipped policy is "up to 3, one at a time",
 * not "3 at once" — an earlier version of this generator fired all three together and overstated the concurrency
 * pressure. `proposed-one` is a policy that does not exist in the code yet; it is here so a future change can be
 * compared against what ships, and it is never reported as the current behaviour.
 */
const SPECULATIVE_BY_PROFILE = {
  "prefetch-off": { count: 0, sequential: true, shipped: false },
  "proposed-one": { count: 1, sequential: true, shipped: false },
  "prefetch-on": { count: SPECULATIVE, sequential: true, shipped: true },
};

// Write and poll shares, from R3a's model. A navigation occasionally saves a favourite, and a session with a queued or
// running job polls status. Both are real traffic the read-only profiles never generated, which is why R3b and R3c could
// not be run before this. Kept as explicit numbers rather than hidden constants so a caller can see the mix.
const WRITE_SHARE = Number(arg("write-share", "0.05"));   // fraction of navigations that also toggle a favourite
const POLL_SHARE = Number(arg("poll-share", "0.10"));     // fraction of sessions polling a status endpoint

// Refuse an unknown profile. Falling back to a default would label a run with a policy it did not use, which is the
// exact failure this file exists to avoid: a plausible number attached to the wrong system.
//
// Uses hasOwn, not `in`. `in` walks the prototype chain, so names like "constructor", "toString" or "__proto__" would
// pass the check and then behave as an inherited function rather than a policy.
// Parsed once, above every guard that needs it.
const JOB_IDS = (process.env.XOCLIP_LOAD_JOB_IDS ?? "").split(",").map((v) => v.trim()).filter(Boolean);
const KNOWN_PROFILES = Object.keys(SPECULATIVE_BY_PROFILE);
if (!PROFILE || !Object.hasOwn(SPECULATIVE_BY_PROFILE, PROFILE)) {
  console.error(`Unknown --profile ${PROFILE ? `"${PROFILE}"` : "(missing)"}.\nUse one of: ${KNOWN_PROFILES.join(", ")}.`);
  process.exit(2);
}
const policyFor = SPECULATIVE_BY_PROFILE[PROFILE];

// Validate the parsed ids, not the raw string. `XOCLIP_LOAD_JOB_IDS=,` trims to a truthy "," but splits to zero
// ids, so a speculative profile would report its own name while emitting the prefetch-off chain.
if (policyFor.count > 0 && JOB_IDS.length === 0) {
  console.error(`--profile ${PROFILE} warms project details, so it needs XOCLIP_LOAD_JOB_IDS.\n` +
    `Without real job ids it would measure the prefetch-off policy while reporting this one.`);
  process.exit(2);
}
/** Pages that warm a project list at all. Home and All Videos do; the rest do not. */
const speculativeFor = (kind) => ((kind === "home" || kind === "videos") ? policyFor.count : 0);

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

/**
 * Build one navigation as its two real parts.
 *
 * `base` is everything the page fetches on load and may run in parallel. `chain` is the speculative warm-up, which
 * `PrefetchCompleted` issues one at a time: it awaits each request before starting the next. Modelling the chain as a
 * single sequential group is what keeps the generator's concurrency honest.
 */
function navigation() {
  const kind = pickKind();
  const base = [...BASE_CALLS[kind]];
  const spec = speculativeFor(kind);
  // Real completed job ids, so a speculative read exercises the same detail query and signing path a person hits.
  // Fabricated ids return 404 quickly and would make the speculative profiles look cheaper than they are.
  const ids = JOB_IDS;
  const chain = [];
  for (let i = 0; i < spec && ids.length; i++) chain.push(W(`/jobs/${ids[i % ids.length]}/detail`));
  // A favourite toggle: the write path R3c needs. Uses a stable key so repeats exercise the same row rather than
  // growing the library without bound.
  if (ids.length && Math.random() < WRITE_SHARE) {
    // Alternate deterministically instead of randomly. A run then exercises both PUT and DELETE and nets out to the
    // library's starting state, so repeating the profile does not slowly mutate the account it is pointed at.
    writeToggle = !writeToggle;
    base.push({ path: `${W("/favourites/job/")}${ids[0]}`, method: writeToggle ? "PUT" : "DELETE" });
  }
  // A status poll: what a session with an active job issues in the background.
  if (Math.random() < POLL_SHARE) base.push(`${W("/jobs")}?limit=1`);
  return { base, chain };
}

/** One HTTP request, timed. Resolves rather than rejecting: a failure is data, not an exception. */
function once(path, method = "GET", body = null) {
  return new Promise((resolve) => {
    const started = performance.now();
    const headers = { "X-XOclip-API-Canary": "" };
    if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
    // Writes are origin-checked: without a same-origin Origin header every PUT/DELETE returns 403. The app is right to
    // refuse; a load generator that omits the header measures the rejection path, not the write path.
    headers.Origin = ORIGIN;
    let payload = null;
    if (body !== null) {
      payload = typeof body === "string" ? body : JSON.stringify(body);
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = httpRequest(`${BASE}${path}`, { method, headers, timeout: 30000 }, (res) => {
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
      res.on("end", () => resolve({ path, method, status: res.statusCode, ms: performance.now() - started, phase: "body", phases }));
    });
    req.on("timeout", () => { req.destroy(); resolve({ path, status: 0, ms: performance.now() - started, phase: "timeout" }); });
    req.on("error", () => resolve({ path, status: 0, ms: performance.now() - started, phase: "error" }));
    req.end(payload ?? undefined);
  });
}

const results = [];
let inFlight = 0;
const queue = [];
let offered = 0;
let refused = 0;

function pump() {
  while (inFlight < MAX_IN_FLIGHT && queue.length) {
    const item = queue.shift();
    inFlight++;
    const work = item.chain
      ? runChain(item)
      : once(item.path, item.method ?? "GET").then((r) => { results.push({ ...r, phase: item.phase }); });
    work.then(() => { inFlight--; pump(); });
  }
}

/** Offer one navigation's work at the current moment, tagged with the phase it belongs to. */
function offerNavigation(phase) {
  const { base, chain } = navigation();
  if (phase === "measure") offered += base.length + chain.length;
  for (const call of base) {
    // A base entry is either a path string (a plain GET) or { path, method } for a write.
    const entry = typeof call === "string" ? { path: call, method: "GET" } : call;
    queue.push({ path: entry.path, method: entry.method, phase });
  }
  // The whole speculative chain is one queue entry, so the pump issues its reads one after another.
  if (chain.length) queue.push({ chain, phase });
  if (queue.length > MAX_IN_FLIGHT * 40) {
    // The offered rate is beyond what this generator can sustain. Drop rather than silently falling behind, and
    // record it: a dropped call is a real signal that the client is the bottleneck, not the server.
    const drop = queue.splice(0, queue.length - MAX_IN_FLIGHT * 40).length;
    refused += drop;
  }
  pump();
}

/** Issue a speculative chain sequentially, matching the browser's await loop. Resolves when the whole chain settles. */
async function runChain(item) {
  // Deliberately does NOT check `stopping`. A chain that has begun must finish, or the drain loses it and the
  // reported rate is deflated by work that was offered and then quietly discarded.
  for (const path of item.chain) {
    const r = await once(path);
    results.push({ ...r, phase: item.phase });
  }
}

const totalSeconds = WARMUP + DURATION;
const start = performance.now();
const startUtc = new Date().toISOString();
let navigationInterval = 0;
let lagMax = 0;

// The arrival rate is expressed in *navigations* per second here, derived from the profile's calls-per-navigation, so
// every profile offers the same total request rate. That is what makes the three runs comparable.
// Write and poll traffic are emitted conditionally, so the expected rate contribution is the share, not 1.
// Counting them matters: pacing on reads alone made the generator offer 25% more traffic than requested.
const hasWrites = JOB_IDS.length > 0;
const callsPerNav = NARRATIVE_MIX.reduce((sum, [kind, w]) => {
  // Speculative reads are only emitted when real job ids are supplied; otherwise the chain is empty.
  const spec = JOB_IDS.length ? speculativeFor(kind) : 0;
  const write = hasWrites ? WRITE_SHARE : 0;
  const poll = POLL_SHARE;
  return sum + w * (BASE_CALLS[kind].length + spec + write + poll);
}, 0);
const navRate = RATE / callsPerNav;
navigationInterval = 1000 / navRate;

let scheduled = 0;
let stopping = false;
// What the drain actually achieved. A run that gives up waiting is INCOMPLETE and must not read as a pass.
let drainOutcome = null;
const timer = setInterval(() => {
  const elapsed = performance.now() - start;
  const target = Math.floor(elapsed / navigationInterval) + 1;
  while (scheduled < target) {
    const dueAt = start + scheduled * navigationInterval;
    lagMax = Math.max(lagMax, performance.now() - dueAt);
    const phase = elapsed < WARMUP * 1000 ? "warmup" : "measure";
    scheduled++;
    offerNavigation(phase);
  }
  if (!stopping && elapsed > totalSeconds * 1000) {
    // Stop OFFERING new work, then let everything already in flight finish. Reporting a snapshot taken while requests
    // are outstanding drops the slowest tail, which is precisely the part a capacity gate needs to see.
    stopping = true;
    clearInterval(timer);
    drainThenFinish();
  }
}, 5);

async function drainThenFinish() {
  const drainStart = performance.now();
  const deadline = drainStart + 60_000;
  while ((inFlight > 0 || queue.length > 0) && performance.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  drainOutcome = {
    finished: inFlight === 0 && queue.length === 0,
    abandonedInFlight: inFlight,
    abandonedQueued: queue.length,
    drainMs: Math.round(performance.now() - drainStart),
  };
  finish();
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function finish() {
  const elapsedS = (performance.now() - start) / 1000;
  // Rate is over the measurement window only. Including drain time would deflate the achieved rate exactly when the
  // tail is slow, hiding the effect the gate is trying to measure.
  const measureWindowS = Math.max(DURATION, 1);
  // Exclude warm-up by construction (each call is tagged when offered), not by trimming a completion-ordered array.
  const measuredAll = results.filter((r) => r.phase === "measure");
  // A failed request has no meaningful latency: it either never connected or was rejected by a proxy. Mixing those
  // into the percentiles hides slow successes behind fast failures, so success latency is reported separately.
  const ok = (r) => EXPECT.some((want) => {
      if (want === "2xx") return r.status >= 200 && r.status < 300;
      if (want === "3xx") return r.status >= 300 && r.status < 400;
      return String(r.status) === want;
    });
  const measured = measuredAll.filter(ok);
  const failed = measuredAll.filter((r) => !ok(r));
  const latencies = measured.map((r) => r.ms);
  const byPath = {};
  for (const r of measured) {
    (byPath[r.path] ??= []).push(r.ms);
  }
  const statuses = {};
  for (const r of measuredAll) statuses[r.status] = (statuses[r.status] ?? 0) + 1;

  const report = {
    generatedUtc: new Date().toISOString(),
    startedUtc: startUtc,
    base: BASE,
    profile: PROFILE,
    speculativePolicy: { count: policyFor.count, sequential: policyFor.sequential, shipped: policyFor.shipped },
    authenticated: Boolean(TOKEN),
    expectedStatuses: EXPECT,
    offeredRatePerSecond: RATE,
    callsPerNavigation: Number(callsPerNav.toFixed(2)),
    navigationsPerSecond: Number(navRate.toFixed(3)),
    durationSeconds: Number(elapsedS.toFixed(1)),
    warmupSeconds: WARMUP,
    warmupExcluded: true,
    drain: drainOutcome,
    // A run is complete only when every offered measurement-phase request produced a result. Reported explicitly so
    // a caller cannot mistake a truncated run - slow tail dropped at the deadline - for a full one.
    complete: drainOutcome?.finished === true,
    incompleteReason: drainOutcome?.finished === true ? null
      : `${drainOutcome?.abandonedInFlight ?? 0} in flight and ${drainOutcome?.abandonedQueued ?? 0} queued at the drain deadline`,
    measuredRequests: measuredAll.length,
    successfulRequests: measured.length,
    failedRequests: failed.length,
    errorRate: measuredAll.length ? Number((failed.length / measuredAll.length).toFixed(4)) : null,
    concurrencyCap: MAX_IN_FLIGHT,
    scheduledNavigations: scheduled,
    offeredCalls: offered,
    droppedCalls: refused,
    completed: measured.length,
    achievedRatePerSecond: Number((measuredAll.length / measureWindowS).toFixed(2)),
    schedulerLagMaxMs: Math.round(lagMax),
    latencyMs: {
      p50: Math.round(percentile(latencies, 50) ?? 0),
      p75: Math.round(percentile(latencies, 75) ?? 0),
      p95: Math.round(percentile(latencies, 95) ?? 0),
      p99: Math.round(percentile(latencies, 99) ?? 0),
      max: Math.round(Math.max(...latencies, 0)),
    },
    statuses,
    writeStatuses: (() => {
      const counts = {};
      for (const r of measuredAll) if ((r.method ?? "GET") !== "GET") counts[r.status] = (counts[r.status] ?? 0) + 1;
      return counts;
    })(),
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
    // Reads and writes reported apart: a write's p95 is not comparable to a read's, and R3c asks specifically whether
    // expected writes were applied exactly once.
    byMethod: (() => {
      const out = {};
      for (const r of measuredAll) {
        const m = r.method ?? "GET";
        (out[m] ??= []).push(r);
      }
      return Object.fromEntries(Object.entries(out).map(([m, list]) => {
        const okList = list.filter(ok).map((r) => r.ms);
        return [m, { count: list.length, ok: okList.length, failed: list.length - okList.length,
          p50: okList.length ? Math.round(percentile(okList, 50)) : null,
          p95: okList.length ? Math.round(percentile(okList, 95)) : null }];
      }));
    })(),
    perPath: Object.fromEntries(
      Object.entries(byPath).map(([path, list]) => [path, {
        count: list.length,
        p50: Math.round(percentile(list, 50)),
        p95: Math.round(percentile(list, 95)),
      }]),
    ),
  };
  // A run yields a decision, not only numbers. Without this a reader can take a high achieved rate with a dead
  // token, or a truncated drain, as a passing result - which is how an observation became a claimed result.
  report.verdict = verdict(report);
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(`wrote ${OUT}`);
  }
  console.log(JSON.stringify(report, null, 2));
  // Printed last so it is what a person sees when the output is long.
  console.error(describe(report.verdict));
  process.exit(report.verdict.pass ? 0 : 1);
}
