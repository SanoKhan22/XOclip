# Recorded clipping capacity and test budget

## Local estimates

Run `python3 scripts/simulate_recorded_capacity.py --help` from the repository root. The simulator makes no network requests and starts no renders. It models first-come, first-served slots, one outstanding job per account, daily job and source limits, optional full retries, and a batch budget. Defaults use the two recorded worker slots, two configured vCPUs per worker, no GPU, and an assumed 150 seconds per job for a 300-second source.

| Scenario | Command arguments | Result |
|---|---|---|
| 200 jobs evenly spread over an hour | `--workers 2` | 95% finish within about 181 minutes of submission |
| Same hour with more capacity | `--workers 10` | 95% finish within 150 seconds |
| 10,000 jobs submitted together | `--users 10000 --arrival-window 0 --workers 10` | 95% finish within about 39.6 hours |
| One account tries five jobs after each earlier job has time to finish | `--users 1 --jobs-per-user 5 --arrival-window 0 --repeat-interval 180` | Three admitted and two rejected by the modeled daily job limit |

These are scenario outputs. The two-worker and ten-worker hourly examples use the same 30,000 busy worker seconds. More worker slots change how quickly the work finishes. Cold starts, idle time, retries, and provider limits can change real cost and time. The configured vCPU-seconds and GPU-seconds describe requested resources during modeled work. Use Modal's measured billable usage to calculate actual cost.

`--input-mb` estimates upload volume and worker source reads from an assumed file size. R2 part requests, retries, output writes, playback and retained storage need separate measurements. Status request totals assume one open browser polls continuously per admitted job until completion. They estimate load for a test scenario. Actual API traffic and Postgres connections depend on dashboard polling, tab visibility, API behavior and the database connection path. The model omits mixed runtimes, mid-run worker scaling, upload time, and external API limits. Keep simulations within one UTC allowance day.

## Running the suites in this worktree

The host has no `ffmpeg` and `python3 -m venv` fails (no `ensurepip`), so `python tests/run.py` cannot run natively:
every video-dependent section returns `503 "XOclip needs ffmpeg"`. Dependencies are installed into `.audit/pylibs`
(system `pip install --target`) and the suites run in a container with ffmpeg available:

    .audit/run_tests.sh

Expected baseline in this worktree: **28 of 29 sections pass**. The exception is `the new-version notice`:
`XOclip/.git` is a worktree pointer file rather than a directory, so `updates.current()` returns `""`. Treat any
other failure as a real regression.

## A run reports a verdict, not only numbers

`scripts/load-generator.mjs` now ends with a pass/fail decision and a non-zero exit code when it fails, so a
result cannot be read as passing because it had few errors. The rule lives in `scripts/load-verdict.mjs` and is
pinned by `node --test scripts/load-verdict.test.mjs`.

A run passes only when all of these hold:

- it identifies a target and a profile, so it is evidence at all;
- it exercised the **authenticated** path — an authenticated run that expected no `2xx`/`3xx` never measured
  anything, and an anonymous run covers the unauthenticated path only;
- it completed, with the reason printed when it did not;
- it sustained at least 95% of the offered rate. The 5% absorbs timer drift; 1% was measured failing a healthy
  run at 98.85 of 100. The earlier reading of 300 offered against 199 achieved is still caught;
- no request failed.

Measured 2026-12-06, one variable changed per run, `--profile prefetch-off`, anonymous:

| Offered | Concurrency | Achieved | Failed | Scheduler lag | p95 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 32 | 101.28 | 0 | 8 ms | — |
| 200 | 32 | 198.89 | 0 | 8 ms | — |
| 300 | 32 | 183.33 | 0 | 8 ms | 305 ms |
| 300 | 64 | 263.11 | 0 | 8 ms | 502 ms |
| 300 | **128** | **300.61** | **0** | 7 ms | **902 ms** |

**The limiter is the generator's own concurrency, not the server.** At a fixed 300 offered, throughput rises with
`--concurrency` while server-side latency stays flat and nothing fails. That is why the earlier "300 req/s"
figure is an observation and not a result: it was produced at concurrency 128, which was raised during the
session rather than held fixed, and it is the only setting under which 300 is sustainable here.

**Not measured: the authenticated path.** No `XOCLIP_LOAD_TOKEN` exists in this worktree, so every run above is
anonymous and its verdict reads `the run was anonymous`. A passing authenticated profile still requires a real
token against a staging origin.

## The authenticated profile, measured locally

The generator's authenticated mode had never been exercised because no session token exists in this worktree.
`scripts/serve_authenticated.py` starts the **real** app — same `create_app`, same `CreatorSessions.verify`,
same membership checks — against a local JWKS over TLS, and mints a genuine ES256 token, so the measured path is
the one a signed-in creator takes rather than a bypass.

Measured 2026-12-06, `--profile prefetch-off`, concurrency 32, against the locally served API:

| Offered | Achieved | Failed | p95 | Verdict |
| ---: | ---: | ---: | ---: | --- |
| 100 | 100.87 | 0 | — | **PASS** |
| 200 | 199.17 | 0 | — | pass |
| 200 | 199.83 | 0 | — | pass |
| 200 | 202.27 | 1 (`503`) | 1101 ms | fail — one request |
| 300 | 226.8 | 0 | 1090 ms | fail — did not sustain 300 |

**The single `503` did not reproduce.** Two clean repeats at 200 offered returned `{'200': 2390}` and
`{'200': 2398}` with zero failures, so it is a one-off rather than a capacity limit and should not be read as a
saturation finding — the same lesson this project has had to learn repeatedly. The 300 reading is a genuine
shortfall on this local server and is reported as such rather than rounded into a pass.

**What this does not establish.** It is not the live gate: the API ran on this machine, not the Modal
deployment, and latency is dominated by a local Postgres rather than a regional round trip. The gate still needs
a real invited account through 8769. It does establish that the authenticated path is measurable end to end and
that the verdict logic accepts a good run and rejects a bad one.

## Local API and database load check

Run `python -m scripts.check_hosted_capacity --backlog 10000 --submissions 200 --concurrency 10` in the hosted test environment. Set `XOCLIP_CAPACITY_DATABASE_URL` to a fresh local `xoclip_capacity_*` database with the migrations and test grants from the hosted CI job. The script refuses populated databases and expects a local connection. The role needs the same table and column privileges as the hosted test role.

The harness exercises real FastAPI routes and PostgreSQL. Supabase Auth is mocked, upload rows are seeded as ready, and the dispatcher and storage are fixtures. The preexisting backlog is inserted directly in one synthetic workspace, outside admission, and its attempts are deferred while new requests are tested across separate personal workspaces. Status reads run in a burst after admission. The harness advances the simulated failed dispatch and expired lease in Postgres to make recovery eligible without sleeping for the production schedule. Recovery duration measures one local pass once eligible.

### Dashboard saturation ramp (R3b), 2026-12-05

Fixed arrival rate, authenticated, against the shipped proxy on 8769 with the EU API default. Mixed traffic: navigation
(prefetch on, as shipped) plus Favourites writes (`--write-share`) and status polls (`--poll-share`). Each sustained step
held 180 s after a 20 s warm-up, so the drain deadline was never the whole story.

| Offered | Duration | Achieved | Complete | `api` p95 | wall p95 | Failures |
| ---: | ---: | ---: | --- | ---: | ---: | --- |
| 50 req/s | 180 s | **50.0** | yes | 147 ms | — | 0 |
| 50 req/s (repeat) | 60 s | **49.5** | yes | 129 ms | — | 0 |
| **75 req/s** | 180 s | **66.8** | **no** — 1,058 queued at drain | 150 ms | **2,455 ms** | 0 |
| 100 req/s | 180 s | **63.0** | **no** — 3,676 queued at drain | 149 ms | **3,104 ms** | 0 |
| 150 req/s, 10 s burst | 10 s | **157.0** | yes | 155 ms | 3,106 ms | 0 |
| 75 req/s **direct to API** | 90 s | **74.6** | **yes** | 140 ms | 2,329 ms | 0 |

**Superseded 2026-12-06.** The 50 req/s figure below was measured with `keepalive 4` on the upstream, which held only
four idle sockets and made nginx open a fresh TLS connection to Modal per request. Raising the pool to `keepalive 32`
removed the `502`s entirely and moved the measured ceiling to **300 req/s with zero failures** (400 offered → 383
achieved). The queue growth described below was connection churn, not request handling. Re-measure before quoting this
section; the method is sound but the numbers describe the old pool. See the 2026-12-06 entry in [PROGRESS](PROGRESS.md#decision-log).

**Highest passing sustained profile: 50 req/s.** The ceiling is between 50 and 75 offered; at 75 it served 66.8 req/s and
the queue grew without bound.

**First bottleneck: the nginx proxy, not the API.** The decisive comparison is the same 75 req/s offered twice — through
the proxy it completed **66.8 of 75** with 1,058 calls still queued after a 60 s drain; offered **directly to the EU API**
it completed **74.6 of 75** in full. Server-side `api` p95 stayed at **140–155 ms** in every run, including the runs that
queued, so the handler was never the constraint.

**Why the proxy is the constraint.** The container runs `worker_processes auto` on 12 CPUs with `keepalive 4` per worker
and no `proxy_cache`, and each request performs a fresh TLS handshake to Modal. Wall p95 reached 2.5–3.1 s while `api`
p95 stayed near 150 ms, so the time is spent in connection setup and transport rather than in the application — the same
term R5c identified as 76% of the interactive path.

**Pass conditions, against R4e:**

| Condition | Result |
| --- | --- |
| Offered rate sustained | **pass at 50 req/s**, fail at 75 and 100 |
| Playwright warm transition p75 under 200 ms | **pass — 47 ms p75 (p95 83, max 83), 10 transitions, 0 failed** while 50 req/s was running |
| Warm interactive p95 under 300 ms | `api` p95 147–155 ms passes; **wall p95 2.4–3.1 s fails** once the proxy queues |
| Writes neither lost nor duplicated | **pass** — 77 writes at 50 req/s, 0 failed, every response 200; library state restored afterwards |
| No unexpected 5xx | **pass** — 0 in every sustained step |

**One transient worth recording.** An early 50 req/s run produced **97 × 502 and 1 × 504**, with nginx logging
`connect() failed (113: Host is unreachable)`. All three resolved upstream IPs answered normally from the host and from
inside the container minutes later, so this was a transient egress window, not a capacity limit. The repeat at the same
rate had zero errors. A single 502 sample should not be read as a saturation finding — a lesson this project has had to
learn repeatedly.

**What this does not establish:** a 1,000-session profile (S2 at 200 req/s was never reached), byte volume, R2 transfer,
Modal render cost, or provider scheduling. The 150 req/s burst completing in full while 100 req/s sustained queued is
consistent with a proxy that absorbs short bursts but cannot hold a sustained connection rate.

### Correction: the three-path comparison never took three paths, 2026-12-05

**The R3b bottleneck conclusion is withdrawn.** Two successive claims were wrong, and the second was only possible
because the first was never verified.

**1. The comparison did not compare.** R3b concluded the nginx proxy was the bottleneck by comparing 75 req/s through the
proxy with 75 req/s "direct to the API". Review found that all three saved artifacts record the same `base`:

```
ab2-baseline.json   base http://127.0.0.1:8769
ab2-tuned.json      base http://127.0.0.1:8769
ab2-direct.json     base http://127.0.0.1:8769
```

`XOCLIP_LOAD_URL` was **never read** — `BASE` came only from `--url`, and the variable appeared nowhere in the file. The
runs labelled "tuned proxy" and "direct" were three measurements of port 8769. Their near-identical results were evidence
that they were the same path, and I read it as evidence that the proxy was not the bottleneck. It supported neither
conclusion.

The generator also could not have reached the API directly: it imports `node:http`, which throws
`ERR_INVALID_PROTOCOL` on an `https:` target. So the "no proxy" arm was impossible as written.

**2. Eight slots is verified; the ceiling number is not.** The live config is `max_containers=2` with
`@modal.concurrent(max_inputs=4)`, so **8 concurrent requests is a read fact**. But `8 ÷ 0.112 = 71.4 req/s` is an
estimate, and Little's Law requires average occupancy and average time in the same part of the system. The 0.112 s is a
median of the `api` phase, and the 71.6 divides completions collected through the drain by the original offer window. The
honest statement: **75 req/s overloaded the tested setup, with Modal concurrency the leading candidate.** Confirming it
means changing one Modal limit and checking whether sustained throughput moves without worsening pool waits.

**3. 50 req/s completed, but did not pass the latency gate.** The mixed run with 77 successful writes and zero response
errors recorded **wall p95 3,887 ms** and spent **28 s draining**. The PRD target is under **300 ms end to end**, so a
147–150 ms `api` phase does not close it. What that run does support: completions were not lost, writes were not
duplicated, and no unexpected 5xx appeared.

**What survives as measured:** warm navigation in a browser during load, **p75 47 ms** (p95 83, 10 transitions, 0
failures) — a good result, and a different measurement from the API latency gate. And the read fact that the EU API is
deployed with 8 concurrent slots.

**Status:** 50 req/s is a **completed smoke, not a passing profile**. The latency gate stays open. `max_containers` and
`max_inputs` are left unchanged, since the current capacity is sufficient for a pilot and an exact saturation number is
not required to proceed.

**Generator fixed:** `BASE` now reads `--url`, then `XOCLIP_LOAD_URL`, then the default, and an `https:` target exits with
a clear reason instead of a protocol stack trace. A target should never be implied by a default while a caller believes
it set one.

### Backlog profile re-run with the documented environment, 2026-12-05

Reproduced on a fresh disposable PostgreSQL 17 built from all 20 migrations with the restricted `xoclip_api_test` role,
using the same grants as the hosted CI job. Each configuration started from a freshly recreated database, since the
harness refuses a populated one.

| Backlog | Concurrency | Admission p95 | Admissions/s | Status p95 | Peak conns | Recovery pass | Unexpected statuses |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 10 | **155.1 ms** | 80.1 | 71.0 ms | 10 | 25.2 ms | 0 |
| 10,000 | 10 | **167.1 ms** | 75.5 | 74.7 ms | 10 | 33.0 ms | 0 |
| 10,000 | 20 | **314.5 ms** | 78.8 | 145.5 ms | 20 | 26.3 ms | 0 |

**A 10,000-job backlog costs about 12 ms of admission p95** at concurrency 10 (155.1 → 167.1 ms). Doubling concurrency to
20 roughly doubles admission and status latency while throughput barely moves (75.5 → 78.8 admissions/s), which is the
limit landing in the caller, not the queue.

**Correctness held in every run.** After the 10,000-backlog run the database held **10,200 jobs, 10,201 attempts and
10,200 distinct idempotency keys** — every key mapped to exactly one job, so 20 replays created no duplicates. The single
job with two attempts is the deliberate lease-expiry replacement (`failed` then `running`), which is the recovery path
being tested rather than a duplicate reservation. `expired_claim_replaced` was true in all three runs.

**What this does not cover:** dashboard browsing or saves alongside the synthetic load. The harness drives the API
directly, so R3c's requirement that *"browsing and saves keep their R3b budgets"* still needs R3b's budgets and the
mixed-traffic profile the load generator now supports. Recorded as the remaining gap rather than claimed.

### Baseline on disposable PostgreSQL 17

Each run submitted 200 distinct accounts' jobs, replayed 20 keys, attempted 20 fresh keys while those accounts already had a queued job, and read 600 job statuses. The database used the restricted hosted test role. Each phase was measured separately from the others. Admission timing includes the in-process FastAPI client and simulated dispatch callback.

| Starting backlog | Concurrent callers | Admission p95 | Admissions/s | Status p95 | Peak sampled DB connections | Eligible dispatch recovery pass |
|---:|---:|---:|---:|---:|---:|---:|
| 0 | 10 | 422.4 ms | 30.2 | 178.6 ms | 10 | 63.3 ms |
| 10,000 | 10 | 383.0 ms | 31.7 | 179.6 ms | 10 | 84.8 ms |
| 10,000 | 20 | 768.7 ms | 30.4 | 355.4 ms | 20 | 95.8 ms |

All three runs returned the expected statuses, rejected cross-workspace lookups, created no duplicate attempts on replay, and replaced an expired worker claim. The queue summary saw 10,200 jobs in each large-backlog run. At the same backlog depth, 20 callers increased latency and the sampled connection count with little change in admission throughput. This identifies where to investigate with profiling. The test does not measure hosted Supabase limits, signed R2 transfers, dashboard polling in real browsers, provider scheduling delay or render capacity.

### Mixed traffic in the load generator

`scripts/load-generator.mjs` can now issue the writes and polls that R3a's model includes, which the read-only profiles
could not:

```
node scripts/load-generator.mjs --rate 26 --duration 180 --profile prefetch-on \
  --write-share 0.05 --poll-share 0.10
```

`--write-share` is the fraction of navigations that also toggle a favourite (a real PUT or DELETE), and `--poll-share` the
fraction that read job status. Results report `byMethod` (count, p50, p95 per HTTP method) and `writeStatuses` separately,
because write latency is not comparable to read latency and R3c asks whether writes were applied exactly once.

Both shares are included in the pacing calculation. That matters: an earlier version emitted writes without counting them,
so a 20 req/s request offered 24.9. Verify `achievedRatePerSecond` against `offeredRatePerSecond` after any change to the
mix.

## Dashboard workload in requests per second (R3a)

Every figure below is tagged **measured** or **assumed**. The measured ones come from
[the route baseline](baselines/route-baseline.json), captured from the browser's own resource timeline. A model built
on one measured number and four assumed ones is a model, not a capacity result, and this section exists so R3b and R3d-1
test the right thing rather than a guess hidden inside a test script.

### Measured: what one navigation costs

| Route | API calls | Composition |
| --- | ---: | --- |
| Home | 6 | bootstrap, usage, creators, 3 speculative project details |
| All Videos | 7 | the above plus saved library |
| Direct project | 2 | bootstrap, library |
| Creators | 2 | bootstrap, creators |
| Usage | 1 | processing usage |
| Settings profile | 1 | profile |
| Ops admission | 2 | admission, queue |

The three speculative detail reads on Home and All Videos are the prefetch R4c added and R4c-2 bounded. They are a
real share of the total, not a rounding error: see the mix below.

### Assumed: how people move through it

**Assumption A1 — navigation mix.** 30% Home, 35% All Videos, 25% direct project, 5% Creators, 2% Usage, 3% Settings.
Anything else is equally defensible; a product with more returning users will skew toward the project view, and one with
more new users will skew toward Home.

Applying A1 to the measured counts gives the mean calls per navigation:

| Build | Mean API calls per navigation |
| --- | ---: |
| Prefetch on (shipped) | **4.90** |
| Prefetch off | **2.95** |

**Speculative prefetch raises requested work by 66%.** That is the number R3d-1 exists to test, and it is why the
capacity gate runs the same profile three ways rather than once.

**Assumption A2 — click rate.** One navigation per session every 30 seconds while active. The rollout task already uses
this figure, so it is kept for comparability rather than re-derived.

**Assumption A3 — polling only happens with an active job.** Measured from the code: both pollers are gated on a
queued or running job (`hosted-library.ts:103`, `hosted-library.ts:204`). The list poll runs every 3 s and an open
project poll every 2.5 s. A signed-in tab with nothing processing issues **zero** poll requests. This matters because
treating every tab as polling overstates the load by up to 2.5×.

**A3 is the least certain assumption here, and the model compounds it.** The scenarios above assume both pollers run for
every processing session — that is, either the list poll fires alongside the project poll, or one suffices. Neither is
established: a session can be processing with no project open (list poll only, 1 request per 3 s rather than
1/3 + 1/2.5), and a session can sit on a project while nothing new is queued. The **22.3%** crossover figure inherits
that assumption directly. Measure the list and project polling shares independently before treating any of these
numbers as sizing, and treat them as upper bounds until then.

### Derived scenarios

**S1, light**, 100 active sessions, 1% processing at any moment:

| Source | req/s |
| --- | ---: |
| Navigation, 100 ÷ 30 s × 4.90 | 16.3 |
| Polling, 1 tab × (1/3 + 1/2.5) | 0.7 |
| **Total** | **17.1** |

**S2, typical**, 1,000 sessions, 5% processing:

| Source | req/s |
| --- | ---: |
| Navigation, 1,000 ÷ 30 s × 4.90 | 163.3 |
| Polling, 50 tabs | 36.7 |
| **Total** | **200.0** |

**S3, processing-heavy**, 1,000 sessions, 25% processing:

| Source | req/s |
| --- | ---: |
| Navigation | 163.3 |
| Polling, 250 tabs | 183.3 |
| **Total** | **346.7** |

**Sensitivity, which is the point of writing this down.** At 1,000 sessions the total ranges from **170.7 to 346.7
req/s** depending only on the share of tabs processing — a **2× spread from one assumption**. Polling overtakes
navigation at about **22% of sessions processing** (some 223 active tabs at 1,000 sessions); below that the navigation
mix dominates, above it the pollers do. Any single figure quoted without that share is not honest.

### The first rung to actually run

R3d-1 runs **100 active sessions** because it is cheap, it can be repeated three times inside a budget window, and it
still spans every action that matters. Profile to offer, with the arrival rate fixed so a slow server cannot hide
overload by reducing offered traffic:

| Component | Rate | Notes |
| --- | ---: | --- |
| Navigation | 16.3 req/s | mix A1, prefetch on, as shipped |
| Polling | 7.3 req/s | 10% of sessions processing, the mid case |
| Startup | ~2 req/s | new sign-ins, bootstrap each |
| **Offered total** | **~26 req/s** | sustained for at least 3 minutes after warm-up |

Run it three times — prefetch on, off, and capped — at the **same** 26 req/s. Pass condition, from R4e: interactive API
p95 **under 300 ms**, Playwright warm transition p75 **under 200 ms**, no lost or duplicated writes, no unexpected 5xx.
Then raise to 50% and 100% of S2 (100 and 200 req/s) before attempting anything near S3.

**What this does not establish.** Byte volume, R2 transfer, and Modal render cost are absent by design; this section
sizes the interactive dashboard only. R3b measures the real saturation point, and a queue backlog is a separate
profile (R3c) rather than a higher request rate.

## Verification sequence

- [x] Run the local simulator at 200 jobs per hour and a 10,000-job burst. Check repeat submissions, quota limits, retries, and decimal budget accounting.
- [x] Use local FastAPI and disposable Postgres with a fake dispatcher. Seed ready uploads and separate workspaces, then exercise submission, repeated idempotency keys, fresh repeat submissions, progress polling, failed dispatch, lease expiry and recovery. Increase queue depth and request rate independently. Log API p95, timeouts, database connections, oldest queued job, duplicates and recovery time.
- [ ] Use local upload fixtures and a storage substitute to test multipart retries, bad objects and worker reads. Exercise a short private R2 upload separately to confirm the real signed transfer.
- [ ] Before any live compute run, check remaining workspace usage and spend limits and agree a small batch ceiling within the monthly allowance. Record a small CPU baseline with representative inputs and correlate job and attempt logs. Measure billed CPU and memory, queue wait, render time, and cold starts. Test GPU only if a measured stage is a candidate for acceleration, then compare total cost per usable output.
- [ ] Feed measured cost per attempt into `--cost-per-attempt` and the available batch allocation into `--budget`. Keep pilot renders, internal tests and expected retries visible in the budget. The simulator's budget rejection is hypothetical. Production controls remain the configured provider budget, pilot allowances and the admission pause.
- [ ] Use the measured service time and spend to propose a worker cap and queue-wait target. Verify automatic recovery and the result of a small live burst before increasing the cap.

Use fixture IDs, durations, rates, and error categories in test logs. Keep private media, signed URLs and credentials out of the evidence.
