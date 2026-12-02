# XOclip hosted staging check

Use this check alongside the [execution plan](EXECUTION.md#cloud-dashboard-cutover). Port 8769 and the hosted HTTPS origin serve the same Next.js dashboard shell. The hosted deployment also runs the FastAPI backend used by both origins and dispatches jobs to Modal. Use an allowlisted Google account and a synthetic MP4 with video and audio. Keep the bucket private and the database URL in a staging secret.

- [ ] Verify Google OAuth can start from the exact staging HTTPS URL and return to it. Verify an anonymous, expired, uninvited and unverified session cannot provision a workspace. Test genuine browser sign-in once the test account is available.
- [ ] Deploy the hosted API with one active job per staging workspace and a separate limited database role. Verify upload session creation, exact-origin R2 PUT preflight, transfer and part retry, and finalization.
- [ ] Verify the API passes the committed job and attempt to Modal. Use the existing worker with private R2 storage and a checked database certificate. Record disposition and timing with IDs.
- [ ] Poll status through the API. Verify the browser can play a private clip, download it and refresh expired links. Verify a repeated admission key yields one job. Leave live acceptance open until those checks run.
- [ ] Record the deployed revision, timings, any provider actions still needed, and which observed evidence came from local fixtures versus staging. Roll back by rolling out the last verified revision and its static export. Preserve database records and private objects from completed runs.

## Deployment

- Build the hosted static Next.js export with `NEXT_PUBLIC_XOCLIP_HOSTED_PILOT=1` and with `XOCLIP_REVIEW_FIXTURE` and `NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS` unset. Set `XOCLIP_STAGING_WEB_EXPORT` to an isolated build output directory when working next to a running local preview.
- Keep the existing worker secrets separate from `xoclip-staging-api`. The latter contains the API role's pooler URL, Supabase URL and publishable key, `XOCLIP_STAGING_GOOGLE_EMAILS`, and `XOCLIP_HOSTED_MAX_ACTIVE_JOBS=1`. The API role uses the same table permissions described in the execution plan. The API does not require access to the Auth schema or permission to write clip artifacts.
- Set `XOCLIP_HOSTED_DB_CA_FILE` to the Supabase database CA and `XOCLIP_REVISION` to the verified source revision. Run `modal deploy --name xoclip-hosted-staging -m saas.workers.modal_staging`. This deploys the page/API and the recorded worker. The API dispatches each newly accepted job after its admission transaction commits. The staging recovery function is available for manual dispatch of queued or expired work.
- Allow the exact Google return URLs for each origin in Supabase Auth, including `http://127.0.0.1:8769/staging/` for the preview. Allow the corresponding **origins** without paths in the upload bucket's CORS PUT rule. Preserve other active origins and keep the bucket private.
- Check `GET /healthz`, Home at `/`, the Google return route at `/staging/`, and that `GET /v1/me` without a session returns HTTP 401. Check that Google returns to `/staging/` and then resumes the screen where sign-in began. An invited user can provision a workspace and submit an MP4. A browser without an invited verified Google session cannot provision, upload or submit.

For R2 troubleshooting, use a real signed part URL and send an OPTIONS request with the page origin and `Access-Control-Request-Method: PUT`. Record only its status and whether it permitted the origin. A successful command-line PUT supplies no CORS evidence. Never record the signed URL or session token.

## Latest verification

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
- The current Modal plan rejects `modal app rollback`. Use a rolling redeployment from the last verified source revision and its matching static export instead. Prepare both the target and current builds before starting. Confirm the staging queue is clear. Deploy with `modal deploy --name xoclip-hosted-staging --strategy rolling -m saas.workers.modal_staging` and the corresponding `XOCLIP_REVISION` and `XOCLIP_STAGING_WEB_EXPORT`. Verify health, creator routes, operator routes where supported, and the saved data after switching. Keep the database and R2 objects in place throughout.

- [x] Verify access control and pause/replay behavior against disposable PostgreSQL. Verify the operator controls and safe failed-job lookup in desktop and phone Chromium fixtures.
- [x] Deploy the page and verify live health, anonymous API denial and a read-only smoke against staging PostgreSQL. Run hosted browser fixture coverage against the live export. [Progress record](PROGRESS.md#hosted-staging)
- [ ] Confirm the invited operator can open the deployed page and read an existing job.
- [x] Rehearse pause and resume with the real staging database and worker using a synthetic API identity. An accepted job finished during the pause. A new job returned 503 and its key was accepted after resume. The operator lookup and Modal logs identified a separate injected render failure.
- [x] Run the previous API revision in isolation against upgraded staging data. Verify health, saved job readback and signed clip-link issuance.
- [x] Rehearse a live staging traffic switch using a previous-build redeployment. Verify creator health, preserved data, and the restored operator page and permission gate. [Run evidence](PROGRESS.md#hosted-staging)

## Hosted Home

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
- Keep hosted live clipping gated until the separate 600-second account allowance and worker deadline pass verification.
- Count UTC-day admissions regardless of outcome. A repeat with the same idempotency key and source still returns its original job, even at the quota. The counter resets at midnight UTC. The API reports retry time in seconds.
- [x] Verify quota enforcement with a limit of 2 in disposable PostgreSQL. Three concurrent requests yield two accepted jobs and one 429. Yesterday's job is excluded, cancelled jobs still count, and a replay reuses its existing result.
- [x] Verify the limit against the staging database without consuming the invited user's quota. The staged API image admitted 3 jobs, denied the fourth, and accepted replay. The synthetic jobs were cancelled before spawning a worker. [Run evidence](PROGRESS.md#hosted-staging)
- [x] Verify only the configured verified operator bypasses both app quotas. Verify regular accounts and other operators keep their quotas, an unverified email gets no exemption, and the pause still blocks the exempt account.
- [x] Check the staging exemption using four concurrent queued jobs in a synthetic workspace, then cancel them before worker dispatch. Verify the deployed submission form with admin and regular creator fixtures on desktop and phone. [Run evidence](PROGRESS.md#hosted-staging)
- [ ] Set and verify the provider spending guard and confirm the pilot cohort before issuing invites.
- In Modal Usage & Billing, the Workspace budget caps metered use before credits. The Workspace spend limit caps out-of-pocket charges after applicable credits and affects all apps in the workspace. Confirm the owner’s amount and existing workloads before changing it. [Modal budgets](https://modal.com/docs/guide/budgets)
