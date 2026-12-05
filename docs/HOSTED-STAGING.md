# XOclip cloud API and local dashboard

Use [port 8769](http://127.0.0.1:8769/) for the dashboard. The Modal app publishes the API and worker functions.
Keep the bucket private and the database URL in the scoped Modal secrets.

## Deployment

- Export the public `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` into the build environment. Build from the repository root with `NEXT_PUBLIC_XOCLIP_HOSTED_PILOT=1 NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS=1 npm --prefix saas/web run build`. Cloud browser fixtures build without the two Supabase values so they can supply a simulated auth provider through `/staging/config`. The Studio flag remains for workflows awaiting cloud cutover.
- Set `XOCLIP_HOSTED_DB_CA_FILE` to the Supabase database CA and `XOCLIP_REVISION` to the verified source revision. Run `modal deploy --name xoclip-cloud-api --strategy rolling -m saas.workers.modal_api`. The API schedules work after admission commits. The deployed recovery function can redispatch queued work or recover expired leases.
- In the [8769 nginx config](../deploy/nginx-local-creator.conf), set the cloud route's `proxy_pass` to the deployed API origin. Run `docker exec xoclip-creator-local nginx -t` before reloading. The dashboard build uses relative API paths.
- Keep `http://127.0.0.1:8769/staging/` in Supabase's auth redirect allowlist and `http://127.0.0.1:8769` in the private R2 bucket's upload CORS rule. The current Google and R2 configuration works with the local browser origin.
- Verify API health, auth config, protected routes, and the 8769 dashboard. Confirm an invited session can reopen an existing job and submit an MP4. Roll back by redeploying a verified API-only release and reloading the prior verified proxy configuration as needed. Preserve the database and R2 objects.

For R2 troubleshooting, use a real signed part URL and send an OPTIONS request with the page origin and `Access-Control-Request-Method: PUT`. Record only its status and whether it permitted the origin. A successful command-line PUT supplies no CORS evidence. Keep signed URLs and tokens out of logs.

### Rolling back the dashboard export

`saas/web/out` is gitignored, so a frontend rollback cannot be a `git checkout`. Without a kept copy, the only way back is `git archive` plus a full install and build. Take a snapshot after every export you accept:

```
cd saas/web
npm run export:snapshot            # writes out-releases/<timestamp>-<commit>/
npm run export:snapshot -- list    # name, size, dirty flag, shared chunk
npm run export:snapshot -- restore <name>
```

The manifest records the commit **and** `dirty`, because an export can be built from uncommitted files — during the R1a baseline the serving build contained a `globals.css` change that `523a724` did not. A commit hash alone would overstate provenance. The manifest also records the shared chunk name, which is visible in the served HTML, so a restored export can be matched to what the browser loads.

`restore` moves the current `out/` aside instead of deleting it, then copies the snapshot back. **Restart the proxy container afterwards** — `xoclip-creator-local` holds the old directory inode and keeps serving the previous files, or an empty directory, until it restarts. That failure has already taken 8769 down twice.

Roll back proxy and export **together**. Reverting one without the other produces a pair that was never reviewed, and R2d's rehearsal showed the promoted pair and the old pair must be restored as a unit.

### Reviewed rollout pair

Recorded at R2b on 2026-12-05. Restore exactly this combination if the default has to be reverted:

| Part | Value |
| --- | --- |
| Proxy default | `xoclip_eu_api`, US East kept for `X-XOclip-API-Canary: us` |
| Export snapshot | `20261205T024351Z-f1036f3`, `dirty=no`, chunk `794-96ab5d7caefc5d69.js` |
| Source commit | `551cd22` on `clip/saas-foundation` |
| EU API | `xoclip-cloud-api-eu` **v7** (from `551cd22`, adds the 45 s minimum source length) |

Restore, in order:

```
cd saas/web && npm run export:snapshot -- restore 20261205T021019Z-5739c14
# proxy: set the map default back to xoclip_us_api and the opt-in back to eu
docker exec xoclip-creator-local nginx -t
docker restart xoclip-creator-local
```

Restart, do not reload. `nginx -s reload` leaves the container on the old config inode, and the same staleness affects the `out/` mount; both have already served 404s or an empty directory until a restart.

**Deferred decision: upstream connection reuse.** Measured at R5b, not changed. With `worker_processes auto` (12 workers) nginx opens a new upstream connection per request — `up_connect` 0.089–0.159 s on every sample — because its keepalive pool is per worker process. Pinning one worker gave `up_connect 0.000` and cut TTFB from 0.19–0.30 s to 0.081–0.127 s, and 30 parallel requests still succeeded, but it serialises across CPU cores and leaves no failover. That tradeoff is a deliberate open choice for a proxy serving many users, so the shipped configuration is unchanged. Revisit with the R5c rendering decision rather than as part of a release review.

### Rollback must be an EU revision, not a region switch

Owner decision, 2026-12-05: keep **one warm dashboard API in `eu-west`** and treat the US web endpoint as a cold manual
fallback only, until rolling back within the EU has been rehearsed.

The reason is that a region switch is not a rollback. The US endpoint is running an older build — it returns 404 for
bootstrap and sends no `Server-Timing` — and it has no region pin while the database is in `eu-west-1`, so it is slower
by construction (measured 1.7–1.8 s against 250 ms) rather than proving a recovery path. It also reads the **same EU
database**, so it provides no independent database failover.

```
modal app rollback xoclip-cloud-api-eu        # or: deploy the previous revision deliberately
cd saas/web && npm run export:snapshot -- restore <matching snapshot>
docker restart xoclip-creator-local           # restart, never reload
```

Pair the API revision with the export snapshot recorded in the same reviewed rollout entry — a mismatched pair is a
worse failure than either alone. Rehearse this **before** the US route is retired, and verify a real signed-in bootstrap
plus one recorded job afterwards.

**Do not stop the `xoclip-cloud-api` app to retire the web route.** The EU API resolves `render_attempt`,
`render_remake` and `check_recorded_ai` from it by name (`modal_api_eu.py:33`); stopping the app risks clip generation,
remakes and AI checks even though dashboard traffic routes to EU. Migrate or keep those functions deliberately, verify
recorded jobs, remakes and AI diagnostics through EU, and only then remove the old web route.

## EU API canary

The EU API deployment is `xoclip-cloud-api-eu`. It reuses the scoped API, database and R2 settings and references the existing `xoclip-cloud-api` worker functions by name. Both its web ingress and compute region are `eu-west`. Keep the old API deployed while verifying the canary. The 8769 proxy accepts `X-XOclip-API-Canary: eu` on GET and HEAD for comparison. Writes and requests without the header use the current dashboard upstream.

1. Check the pilot budget and live worker function availability. Set `XOCLIP_HOSTED_DB_CA_FILE` and `XOCLIP_REVISION` for the verified checkout. Set `XOCLIP_HOSTED_TRANSACTION_POOLER=1` when using shared transaction pooling so psycopg disables automatic prepared statements.
2. Run `modal deploy --strategy rolling -m saas.workers.modal_api_eu`. If the runtime budget supports only a short warm verification, set `XOCLIP_EU_API_MIN_CONTAINERS=0` for deployment and enable one warm container for the agreed measurement window. Run `modal function info xoclip-cloud-api-eu/api` to verify both regions and current configuration.
3. Validate nginx with `docker exec xoclip-creator-local nginx -t` before reload. Verify anonymous denial, off-origin write denial, and invited Profile, jobs, detail and signed preview links. Compare repeated requests in one browser session via port 8769, using `PerformanceResourceTiming` for first byte and total and the `Server-Timing` response header for the API phases. Keep bearer tokens and signed links out of logs. Run hosted write and dispatch smoke tests only in a budgeted test workspace.
4. To end a bounded warm run, use `modal function autoscaler update xoclip-cloud-api-eu/api --min-containers 0` and verify the setting. The current dashboard keeps its original upstream. Promote only after the release gate and a confirmed ongoing budget. If promotion needs rollback, restore the previous proxy route. Keep jobs, worker functions and media in place.

## Historical pilot verification

[Hosted dashboard](https://sanokhan22--xoclip-staging.us-east.modal.run/) · [Modal deployment](https://modal.com/apps/sanokhan22/main/deployed/xoclip-hosted-staging) · [Progress and run IDs](PROGRESS.md#hosted-staging)

- [x] Built the static export and ran TypeScript verification. Chromium desktop and phone fixtures covered multipart error recovery, skipping already received bytes, job progress, clip preview and the download link.
- [x] Passed hosted identity, uploads, admission and artifact checks with disposable PostgreSQL 17 in Docker.
- [x] Verified the live staging page and its assets, API health and anonymous denial. The staging API secret has a separate limited database role.
- [x] Used a synthetic identity fixture against the staging database, private R2 bucket and deployed Modal worker. Verified one dispatch on replay, a completed job, a ranged preview and a matching download length. The fixture used a direct signed PUT and recorded the actual browser-origin preflight separately.
- [x] Verify OAuth callback and authenticated API requests from an invited browser. Supabase recorded the Google sign-in and the staging API accepted the browser job.
- [x] Verify R2 CORS at the HTTP boundary. After the owner saved the rule, the signed preflight returned 204 for the exact staging origin and allowed PUT with Content-Type. The signed PUT returned 200 with the matching origin header.
- [x] Verify a live browser upload, job progress and clip publication. The owner submitted a real upload after Google sign-in. Staging confirmed one successful Modal attempt, one published clip, and HTTP 200 from the clip list and signed-link requests. [Run evidence](PROGRESS.md#hosted-staging)
- [x] Confirm playback and the saved download in the invited browser. The owner confirmed that Open clip played the video and Download clip saved the MP4. [Run evidence](PROGRESS.md#hosted-staging)

## Reopen recent jobs

- [x] Verify that the workspace job list is private and newest first in hosted API tests. It returns up to ten jobs with no-store caching.
- [x] In desktop and phone browser fixtures, refresh during processing and after completion. The page reopens the job, can request clip links, and does not upload or submit it again.
- [x] Verify the previously completed real job reopens after refreshing the live staging page under the invited Google account. The owner confirmed it opened from Recent Jobs.

## Worker interruption check

- [x] Admit a synthetic staging upload through the hosted API with a test identity. Replay its admission key and verify one job and one initial dispatch.
- [x] Exit the isolated Modal worker after it claims a live lease and reads the source from R2. Observe natural lease expiry. Keep the staging API and deployed worker available during the interruption.
- [x] Invoke the deployed staging dispatcher and verify a single replacement finishes the original job. Compare the database and logs for both attempts. Verify one published clip, an HTTP 206 preview, and an HTTP 200 download of the same size as the saved artifact.
- [ ] Exercise failure lookup for an invited job in the hosted ops view once that view is available. Recovery was exercised through the staging API and worker with a synthetic identity.

This staging deployment requires an operator to invoke recovery. The synthetic job spent 172.6 seconds from admission to confirmed media delivery, including the lease wait. [Run evidence](PROGRESS.md#hosted-staging)

## Operator controls

- Apply `0006_hosted_admission.sql` as the migration role. Grant the staging API role SELECT and table-column UPDATE on `paused`, `updated_at`, and `updated_by`. The worker role requires no new grant.
- The Modal API uses a separate `xoclip-staging-ops` secret with `XOCLIP_HOSTED_OPERATOR_EMAILS`. Put only approved, verified operator emails in that allowlist. The staging invite check still applies.
- Sign in at `/staging/`, then open `/staging/ops/` in the same tab. Lookup takes a job ID. Record the safe stage and attempt IDs, then correlate them to the worker logs. The pause switch changes new admission only.
- An older API revision predating the pause check can accept new jobs during rollback. If admission must remain paused, stop new traffic before switching revisions. Keep the additive table and verify its saved state after restoring a compatible release.
- The current Modal plan rejects `modal app rollback`. Use a rolling redeployment from the last verified source revision and its matching static export instead. Prepare both the target and current builds before starting. Confirm the staging queue is clear. For the current API-only deployment, use the command in [Deployment](#deployment). Verify health, creator routes, operator routes where supported, and the saved data after switching. Keep the database and R2 objects in place throughout.

- [x] Verify access control and pause/replay behavior against disposable PostgreSQL. Verify the operator controls and safe failed-job lookup in desktop and phone Chromium fixtures.
- [x] Deploy the page and verify live health, anonymous API denial and a read-only smoke against staging PostgreSQL. Run hosted browser fixture coverage against the live export. [Progress record](PROGRESS.md#hosted-staging)
- [ ] Confirm the invited operator can open the deployed page and read an existing job.
- [x] Rehearse pause and resume with the real staging database and worker using a synthetic API identity. An accepted job finished during the pause. A new job returned 503 and its key was accepted after resume. The operator lookup and Modal logs identified a separate injected render failure.
- [x] Run the previous API revision in isolation against upgraded staging data. Verify health, saved job readback and signed clip-link issuance.
- [x] Rehearse a live staging traffic switch using a previous-build redeployment. Verify creator health, preserved data, and the restored operator page and permission gate. [Run evidence](PROGRESS.md#hosted-staging)

## Historical hosted Home verification

Hosted Home uses the shared workspace layout and the verified cloud upload, recent jobs, preview and download components. Access to data and submission still requires an invited Google session. The hosted root has links only for the creator workflows enabled in this pilot. Google returns through the existing allowlisted staging callback, which brings creators back to Home when sign-in started there.

The Home composer opens the admitted job in `/videos/?job=<id>`. All Videos uses the same account and workspace. It shows recent files and status with a Load more action and uses the existing clip review dialog for playback and download. `/staging/` handles the Google callback and returns to the originating dashboard page. Platform link imports, hosted Live and any local library import have their own acceptance checks.

Open Profile at `/settings/profile/` and Processing Usage at `/usage/` from the hosted sidebar. Both use the same invited Google session and return to the requested screen after sign-in. Profile shows the verified email. Usage shows consumed, remaining, and daily source-video time.

Home, All Videos, Profile and Usage use the existing dashboard components on both port 8769 and HTTPS. Studio supplies local data, and FastAPI supplies hosted data. Controls such as cloud upload, local link clipping, and local AI call totals depend on what the backend supports. [Dashboard connection checks](EXECUTION.md#phases-2-and-3--learn-then-expand)

- [x] Verify the hosted Home navigation, previous-job playback controls, and Google callback return with desktop and phone browser fixtures.
- [x] Deploy hosted Home and verify the root route, preserved staging and ops pages, and the hosted Chromium fixtures against the deployed export. [Run evidence](PROGRESS.md#hosted-staging)
- [x] Verify access with an invited Google session and replay an existing clip on the deployed Home route. The owner confirmed playback from Recent jobs.

## Pilot usage limit

- Set `XOCLIP_STAGING_DAILY_JOBS` at deployment to change the staging default of 3 new jobs per workspace per UTC day. The hosted API reads `XOCLIP_HOSTED_MAX_DAILY_JOBS`. The workspace concurrency cap still applies independently.
- Store the single quota-exempt operator email in the `xoclip-staging-quota-owner` secret as `XOCLIP_HOSTED_JOB_QUOTA_EXEMPT_EMAIL`. It must already be in the operator allowlist. The API matches the verified email and returns an exemption flag to that account when opening its workspace. Keep the staging invite gate, global pause, media checks, and worker limits in force.
- Before deploying the source-minute allowance, apply `0007_source_usage.sql` and grant the staging API role `UPDATE (source_seconds)` on `xoclip.upload_sessions`. Its existing table-level SELECT and INSERT rights cover admission and usage reads. The worker role requires no new grant.
- The new staging build sets `XOCLIP_HOSTED_MAX_DAILY_SOURCE_SECONDS` to 1,200. Use the same signed-in account in any workspace to share the balance. Existing jobs with unknown duration remain visible, and the API measures older ready uploads when finalized again. The verified admin's usage is still counted for visibility.
- **Minimum source length.** `XOCLIP_HOSTED_MIN_SOURCE_SECONDS` defaults to **45**. A shorter video is refused at finalize, before a job is admitted, with "This video is only N seconds long. Upload a video that is at least 45 seconds long." The rejected object is deleted and the upload session is marked rejected. The composer also reads the file's own metadata and refuses a short file before sending any bytes, so the common case costs no bandwidth; the server check stays authoritative because a browser cannot always read a duration. Both sides word the message the same way. Raising the limit later does not invalidate uploads already marked ready, but re-finalizing one applies the current minimum.
- Keep hosted live clipping gated until the separate 600-second account allowance and worker deadline pass verification.
- Count UTC-day admissions regardless of outcome. A repeat with the same idempotency key and source still returns its original job, even at the quota. The counter resets at midnight UTC. The API reports retry time in seconds.
- [x] Verify quota enforcement with a limit of 2 in disposable PostgreSQL. Three concurrent requests yield two accepted jobs and one 429. Yesterday's job is excluded, cancelled jobs still count, and a replay reuses its existing result.
- [x] Verify the limit against the staging database without consuming the invited user's quota. The staged API image admitted 3 jobs, denied the fourth, and accepted replay. The synthetic jobs were cancelled before spawning a worker. [Run evidence](PROGRESS.md#hosted-staging)
- [x] Verify only the configured verified operator bypasses both app quotas. Verify regular accounts and other operators keep their quotas, an unverified email gets no exemption, and the pause still blocks the exempt account.
- [x] Check the staging exemption using four concurrent queued jobs in a synthetic workspace, then cancel them before worker dispatch. Verify the deployed submission form with admin and regular creator fixtures on desktop and phone. [Run evidence](PROGRESS.md#hosted-staging)
- [ ] Set and verify the provider spending guard and confirm the pilot cohort before issuing invites.
- In Modal Usage & Billing, the Workspace budget caps metered use before credits. The Workspace spend limit caps out-of-pocket charges after applicable credits and affects all apps in the workspace. Confirm the owner’s amount and existing workloads before changing it. [Modal budgets](https://modal.com/docs/guide/budgets)
