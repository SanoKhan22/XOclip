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

## Local API and database load check

Run `python -m scripts.check_hosted_capacity --backlog 10000 --submissions 200 --concurrency 10` in the hosted test environment. Set `XOCLIP_CAPACITY_DATABASE_URL` to a fresh local `xoclip_capacity_*` database with the migrations and test grants from the hosted CI job. The script refuses populated databases and expects a local connection. The role needs the same table and column privileges as the hosted test role.

The harness exercises real FastAPI routes and PostgreSQL. Supabase Auth is mocked, upload rows are seeded as ready, and the dispatcher and storage are fixtures. The preexisting backlog is inserted directly in one synthetic workspace, outside admission, and its attempts are deferred while new requests are tested across separate personal workspaces. Status reads run in a burst after admission. The harness advances the simulated failed dispatch and expired lease in Postgres to make recovery eligible without sleeping for the production schedule. Recovery duration measures one local pass once eligible.

### Baseline on disposable PostgreSQL 17

Each run submitted 200 distinct accounts' jobs, replayed 20 keys, attempted 20 fresh keys while those accounts already had a queued job, and read 600 job statuses. The database used the restricted hosted test role. Each phase was measured separately from the others. Admission timing includes the in-process FastAPI client and simulated dispatch callback.

| Starting backlog | Concurrent callers | Admission p95 | Admissions/s | Status p95 | Peak sampled DB connections | Eligible dispatch recovery pass |
|---:|---:|---:|---:|---:|---:|---:|
| 0 | 10 | 422.4 ms | 30.2 | 178.6 ms | 10 | 63.3 ms |
| 10,000 | 10 | 383.0 ms | 31.7 | 179.6 ms | 10 | 84.8 ms |
| 10,000 | 20 | 768.7 ms | 30.4 | 355.4 ms | 20 | 95.8 ms |

All three runs returned the expected statuses, rejected cross-workspace lookups, created no duplicate attempts on replay, and replaced an expired worker claim. The queue summary saw 10,200 jobs in each large-backlog run. At the same backlog depth, 20 callers increased latency and the sampled connection count with little change in admission throughput. This identifies where to investigate with profiling. The test does not measure hosted Supabase limits, signed R2 transfers, dashboard polling in real browsers, provider scheduling delay or render capacity.

## Verification sequence

- [x] Run the local simulator at 200 jobs per hour and a 10,000-job burst. Check repeat submissions, quota limits, retries, and decimal budget accounting.
- [x] Use local FastAPI and disposable Postgres with a fake dispatcher. Seed ready uploads and separate workspaces, then exercise submission, repeated idempotency keys, fresh repeat submissions, progress polling, failed dispatch, lease expiry and recovery. Increase queue depth and request rate independently. Log API p95, timeouts, database connections, oldest queued job, duplicates and recovery time.
- [ ] Use local upload fixtures and a storage substitute to test multipart retries, bad objects and worker reads. Exercise a short private R2 upload separately to confirm the real signed transfer.
- [ ] Before any live compute run, check remaining workspace usage and spend limits and agree a small batch ceiling within the monthly allowance. Record a small CPU baseline with representative inputs and correlate job and attempt logs. Measure billed CPU and memory, queue wait, render time, and cold starts. Test GPU only if a measured stage is a candidate for acceleration, then compare total cost per usable output.
- [ ] Feed measured cost per attempt into `--cost-per-attempt` and the available batch allocation into `--budget`. Keep pilot renders, internal tests and expected retries visible in the budget. The simulator's budget rejection is hypothetical. Production controls remain the configured provider budget, pilot allowances and the admission pause.
- [ ] Use the measured service time and spend to propose a worker cap and queue-wait target. Verify automatic recovery and the result of a small live burst before increasing the cap.

Use fixture IDs, durations, rates, and error categories in test logs. Keep private media, signed URLs and credentials out of the evidence.
