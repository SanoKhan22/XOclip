# XOclip engineering execution plan

> Work through one task at a time. Use the harness's planning, debugging, test, and verification skills when available. The commands and acceptance checks in this guide also work without those skills.

**Goal** — Get a creator from upload to a playable, captioned clip with clear progress and a recoverable job. Use that workflow to learn what creators keep, how long it takes, and what it costs.

**Architecture** — The single Next.js app calls hosted FastAPI with Supabase Auth. Supabase Postgres owns account, workspace and job data. Modal runs the shared Python engine and private Cloudflare R2 holds media. Port 8769 previews the same cloud frontend. Port 8768 is a temporary migration source.

**Tech stack** — Next.js, TypeScript, Tailwind and shadcn/ui for the dashboard. The hosted Python services use FastAPI and the shared FFmpeg-based engine. Use the PRD for provider boundaries.

**Source of truth** — [PRD](PRD.md) for what we build and why. [Progress log](PROGRESS.md) for current status and dated decisions. This guide describes how to implement, verify, diagnose, and hand off the work.

## Start here in any coding agent

Follow the [delivery checklist](ROADMAP.md) across sections. A–E group checks by subject. Record the active ID and evidence in [Progress](PROGRESS.md#up-next). Reconcile historical checks against later releases before writing code. Use the checklist’s interruption procedure for scope changes.

1. Read [AGENTS.md](../AGENTS.md), then the [PRD](PRD.md), [PROGRESS.md](PROGRESS.md), and the section for the next unchecked task here. Use [CONTRIBUTING.md](../CONTRIBUTING.md) for the repository workflow.
2. Run the preflight below from the XOclip repository root. Confirm the worktree and branch before editing. The integration branch is `clip/saas-foundation`.
3. Inspect the files for the selected task and their callers. Note any existing edits. If two sessions are changing the same files, coordinate ownership before either rewrites the other's work.
4. State the task, acceptance check, and expected files. Verify a baseline before changing `studio/`. For a behavior change, reproduce the failing case, make the smallest fix, then rerun the case and the repository suite.
5. Update [PROGRESS.md](PROGRESS.md) with the actual outcome and next step. Update the [PRD](PRD.md) and add a dated decision if the agreed design changes. Record the evidence in the handoff so the next agent can pick up from Git.

Use `[ ]` for pending tasks and checks. Change a box to `[x]` after you observe its expected result. A task is complete when its required checks pass and the progress log records the commands, results, and environment. Record any skipped or blocked check beside its unchecked box.

```bash
git status --short --branch
git worktree list
git log -5 --oneline
git diff --stat
```

This applies to Codex, DeepSeek-based tools, Copilot, Antigravity, and other agents. Use the host's supported skill and instruction mechanisms. If it expects a different instruction filename, point it to `AGENTS.md` and these three docs. Keep reusable instructions and decisions in the repo so switching agents needs only a short handoff.

### Use skills where they add value

| Situation | Workflow |
|---|---|
| Small known change | Read the relevant code, add a focused regression check when behavior changes, and verify. |
| New component or cross-component change | Use brainstorming and writing-plans for interfaces, dependencies, and acceptance checks. Use the existing PRD for agreed decisions. |
| Unexplained failure | Use systematic debugging. Reproduce and trace the first failing boundary before choosing a fix. |
| Feature or bug fix | Use test-driven development where available. Run the focused check first and the repository suite before declaring success. |
| Auth, billing, recovery, or release | Review the diff for failure and rollback behavior. Use verification-before-completion and verify from a clean checkout in the appropriate environment. |

When frontend and backend work proceed in parallel, agree on the existing screen and action, API method/path, required fields and workspace ownership before either side calls the workflow complete. Record UI parity against Studio, backend verification in staging, and signed-in verification through the actual dashboard as separate checks. A successful smoke page or a mocked response proves only the part it exercises. [Integration history](FRONTEND-BACKEND-GAP.md#how-the-two-workflows-diverged)

Use one implementer per task as the normal workflow. Use separate worktrees when work needs isolation, and delegate only when the user requests it or the active instructions call for it. Avoid running multiple planning or review workflows over the same small change.

## Repository layout and ownership

| Path | Role |
|---|---|
| [studio/](../studio/) | Shared Python engine and retiring testbed runtime. The recorded entry point is [recorded.py](../studio/recorded.py). Local state, queueing, and notices are in [jobs.py](../studio/jobs.py) and [job_queue.py](../studio/job_queue.py). |
| [web/](../web/) | Historical dashboard behavior reference. |
| `saas/api/`, `saas/workers/`, `saas/web/` | Hosted API and workers, and the only Next.js dashboard. The workers call the shared engine. The web app consumes FastAPI contracts. |
| [tests/](../tests/), [CI workflow](../.github/workflows/ci.yml) | Local regression suite and GitHub checks. Add component checks as hosted entry points ship. |
| [deploy/](../deploy/), [Dockerfile](../Dockerfile) | Deployment configuration and images. Keep credentials and user media outside Git. |
| [PRD](PRD.md), [progress log](PROGRESS.md), [execution guide](EXECUTION.md) | Requirements, status and decisions, and implementation and operations instructions. |

## Phase 0 — Engine foundation

Use the [progress log](PROGRESS.md#up-next) to identify the active work. The original release, repo setup, and reusable recorded-job boundary are already in the branch history. Confirm the behaviour at the target revision before changing it.

### 0.2 — Verify transcript-cache failure paths

**Files** — [studio/transcripts.py](../studio/transcripts.py) and [tests/test_transcript_cache.py](../tests/test_transcript_cache.py). The cache is keyed by the audio block and recognizer fingerprint within one owner's directory. The job still has its own transcript checkpoint.

At revision `550970f`, a disposable Docker check reproduced two cases. Reading an expired entry returned its old words, and reading a cache file containing `[]` raised `AttributeError`. These are follow-ups to the initial cache implementation.

- [x] In a scratch data folder, test a repeat hit, a different owner or model, truncated JSON, a valid JSON array where an entry object is expected, and a read after expiry without a write. Invalid and expired entries trigger normal transcription.
- [x] Fix entry validation and expiry at the cache read boundary. Verify that write limits and deletion behavior still pass. Keep cache failure recoverable and preserve saved job transcripts.
- [x] Run `python tests/test_transcript_cache.py` and `python tests/run.py`. See the [progress log](PROGRESS.md#completed) for the recorded results.

### 0.3 — Filter overlapping recorded clips

**Files** — [studio/brain.py](../studio/brain.py) for candidate selection and [studio/recorded.py](../studio/recorded.py) for offsets and delivery. Add `tests/test_clip_overlap.py` and register it in [tests/run.py](../tests/run.py).

- [x] Test recorded candidate pairs covering no intersection, touching bounds, identical bounds, a nested short clip, exactly 0.35, and just over 0.35. Include an invalid or zero-length span that cannot cause division by zero. Assert rejection is symmetric and the stronger valid candidate wins.
- [x] Use intersection length divided by the shorter positive duration. Allow exactly 0.35. Apply the rule after snapping bounds in the AI and loudness paths, while candidates are ranked and before submitting to render. Compare against clips already saved by an interrupted job.
- [x] Test candidates from distinct selection windows and around recorded block boundaries. Confirm final displayed timestamps and clip count. Run `python tests/test_clip_overlap.py`, `python tests/run.py`, and one recorded upload through the dashboard. See the [progress log](PROGRESS.md#completed) for the observed results.

### 0.4 — Place captions clear of source captions

**Files** — [studio/quality.py](../studio/quality.py) or a focused detector beside it, [studio/recorded.py](../studio/recorded.py) for source and clip metadata, and [studio/render.py](../studio/render.py) for caption geometry. Add `tests/test_source_caption_bands.py`.

- [x] Build repeatable fixtures for captioned and clean footage, a changing gameplay HUD, persistent lower-thirds, sparse text, and unreadable input.
- [x] Sample up to five frames per recorded clip. Keep the detected band in source coordinates until rendering. Move captions away from the band when there is a clear slot, and respect the caption-off setting.
- [x] Check the gap between the source and generated text in decoded crop, blur, gameplay overlay, and gameplay split frames. Check dashboard playback on a normal upload. Run `python tests/test_source_caption_bands.py` and `python tests/run.py`, which also runs `tests/test_captions.py`. See the [progress log](PROGRESS.md#phase-0-exit-verification) for fixture and playback results.

### Phase 0 exit check

- [x] Run the full regression suite.
- [x] Generate a playable MP4 through the normal local upload route. Check decoding and caption placement using a known short sample.
- [x] Record the base commit and local engine diff, source class, elapsed time, output dimensions, and observed result. [Verification record](PROGRESS.md#phase-0-exit-verification)

Phase 0 uses local tools and fixtures. Provider credentials enter the work when Phase 1 reaches staging.

## Phase 1 — Hosted upload to playable clip

Start with one working vertical slice. Keep proposed entry points under the directories named above. Record exact schemas, route names, and worker interfaces in the PRD when the task chooses them.

### 1.1a Identity and workspace

- [x] Add a PostgreSQL migration for personal workspaces and membership in `saas/data/migrations/`. Test a clean database and an upgrade alongside existing data.
- [x] Add the hosted FastAPI entry point in `saas/api/`. Verify bearer tokens with the configured Supabase project and derive identity from the verified user. Provide a user lookup, idempotent personal workspace creation, and membership-scoped workspace lookup.
- [x] Test invalid and expired bearer tokens, authentication service failure, simultaneous workspace creation, and cross-workspace reads against PostgreSQL with a Supabase HTTP fixture.
- [x] Configure Supabase Google OAuth and verify a real Google sign-in and bearer request in staging. [Staging record](PROGRESS.md#hosted-staging)

Run `python -m pip install -r saas/api/requirements.txt` in the hosted API environment. Set `XOCLIP_HOSTED_DATABASE_URL`, `XOCLIP_SUPABASE_URL`, and `XOCLIP_SUPABASE_PUBLISHABLE_KEY` through environment settings. Apply [the migration](../saas/data/migrations/0001_identity.sql) once with `psql -X -v ON_ERROR_STOP=1 -1` using the migration role. Give the API role schema `USAGE` and table `SELECT` and `INSERT` on the two hosted tables. Keep the schema out of Supabase's exposed Data API schemas. Start with `python -m uvicorn saas.api.app:create_app --factory`.

The [hosted CI job](../.github/workflows/ci.yml) runs `python tests/test_hosted_identity.py` against a disposable migrated PostgreSQL database. The test substitutes the Supabase HTTP endpoint. The migration is additive. On code rollback, retain the two tables and their memberships.

### 1.1b Upload session

- [x] Add PostgreSQL upload session records and workspace-scoped endpoints to create a session, inspect received parts, sign individual parts, and finalize.
- [x] Use private R2 multipart storage. Bind each URL to the generated key, upload ID, part number and expected size. Verify committed object ownership, exact byte count, video and audio streams before a source is ready.
- [x] Test resuming with received parts, repeated finalization, recovery after completion, expiry, oversized or unapproved media, and cross-workspace access. Include the checks in the hosted CI job.
- [x] Verify a browser upload against the staging R2 bucket using its scoped credentials and CORS policy. [Staging record](PROGRESS.md#hosted-staging)
- [x] Verify interrupted multipart transfer and retry in real Chromium against staging R2. The browser sent a 20 MiB synthetic file as 16 MiB and 4 MiB parts. Only the interrupted second part was resent. The browser used fixture identity and API metadata with real signed R2 PUTs and real part listing. [Run evidence](PROGRESS.md#hosted-staging)
- [x] Verify an invited browser can upload and finalize a file larger than one part and get exactly one job. The 51,828,336-byte file used four parts and produced six clips. [Run evidence](PROGRESS.md#hosted-staging)
- [ ] Run that interrupted upload through an invited Google session and the live staging finalize and admission endpoints.

Apply [the upload migration](../saas/data/migrations/0002_upload_sessions.sql) with the migration role. Grant the API role `SELECT` and `INSERT` on `xoclip.upload_sessions` and `UPDATE` on `status` and `object_etag`. Install FFmpeg so the hosted API can use `ffprobe` for stream inspection. Reverting API code leaves existing sessions and the migration in place.

Set `XOCLIP_R2_ENDPOINT` to the R2 account's HTTPS S3 endpoint and `XOCLIP_R2_BUCKET` to the private bucket. Put the bucket-scoped credentials in `XOCLIP_R2_ACCESS_KEY_ID` and `XOCLIP_R2_SECRET_ACCESS_KEY`. Allow `PUT` from the exact staging dashboard origin in the bucket CORS policy. Configure expiration for incomplete multipart uploads. If finalization returns HTTP 503 after R2 commits the object, retry the same session before it expires. For an expired session whose object was already committed, check its upload ID metadata before removing the orphan, so a ready source is preserved. [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/) · [R2 object lifecycle](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)

### 1.1c Durable admission

- [x] Add `0003_job_admission.sql` and `saas/data/jobs.py` for jobs and attempts. Reference a ready upload in the same workspace and create the job and its first attempt in one transaction. Expose a database query for queued attempts that can be dispatched again.
- [x] Add `POST /v1/workspaces/{workspace_id}/jobs` with a UUID `Idempotency-Key`, plus status and cancellation endpoints. Serialize admission per workspace and count only queued or running jobs toward the active limit. A repeated key for the same source returns the original job. Reusing the key for a different source returns HTTP 409.
- [x] Verify duplicate submissions, concurrent quota enforcement, cross-workspace isolation, dispatch failure after commit, and queued and running cancellation in `tests/test_hosted_jobs.py`. Test the migration from clean and existing databases and add the tests to hosted CI.

The pilot default is three active jobs per workspace. Set `XOCLIP_HOSTED_MAX_ACTIVE_JOBS` to adjust it. Apply [the admission migration](../saas/data/migrations/0003_job_admission.sql) before starting this API version. Grant the API role `SELECT` and `INSERT` on both job tables, `UPDATE` on `jobs.status`, `jobs.stage`, `jobs.cancel_requested_at`, and `job_attempts.status`.

A dispatch timeout leaves the accepted job queued. Use the job and attempt IDs from the API log to find the records. The Phase 1.2a dispatcher uses `saas.data.jobs.pending_attempts()` to find work. The worker claims the attempt atomically before processing. Claim and cancellation lock the job before the attempt. For a code rollback, keep the job and attempt tables and the upload constraint so queued jobs can be recovered after restoring a compatible API and worker.

### 1.2a Worker claim

- [x] Add `0004_worker_leases.sql` and `saas/data/attempts.py` for atomic claims, heartbeats, progress, and expiry recovery. All worker writes must verify the live lease. Recovery cancels a cancelled job or creates a replacement attempt, up to three attempts.
- [x] Add the worker runner and on-demand Modal entry point in `saas/workers/`. Stage the verified R2 source by its saved ETag and byte count. Run the shared engine in workspace context and report checkpoint summaries. Keep scratch files until the run ends so Phase 1.2b can deliver them.
- [x] Test simultaneous claims, an expired lease, stale progress and completion, cancellation, and a real local render using the worker runner in Docker. Add the reproducible lease and runner checks to hosted CI.
- [x] Run one prepared upload through Modal staging and interrupt the first attempt to exercise expiry recovery. Verified that the replacement read the R2 upload, rendered one clip, and completed the same job. [Staging record](PROGRESS.md#hosted-staging)

Apply [the worker lease migration](../saas/data/migrations/0004_worker_leases.sql) before deploying the worker or enabling the new API job response. The worker role needs schema `USAGE`, `SELECT` on `upload_sessions`, `jobs`, and `job_attempts`, `INSERT` on `job_attempts`, and `UPDATE` on `jobs.status`, `jobs.stage`, `jobs.progress`, `job_attempts.status`, `job_attempts.lease_token`, `job_attempts.lease_expires_at`, and `job_attempts.checkpoint`.

The Modal app reads `XOCLIP_HOSTED_DATABASE_URL` from the `xoclip-worker-db` secret and the four R2 settings from `xoclip-worker-r2`. For Phase 1.2a, use a bucket-scoped read credential for the worker. From the repository root, `modal deploy -m saas.workers.modal_app` registers the worker. Invoke `render_attempt` for a known staging job or `dispatch_pending` to recover expired leases and dispatch up to two queued attempts. The worker has no automatic schedule in this phase. Keep queued records and migrations during rollback. Stop new dispatch and let leases expire before restoring a worker that knows how to recover them. [Modal functions](https://modal.com/docs/guide/functions)

For Supabase, use a session-pooler connection URL with `sslmode=verify-full`. Before running or deploying the Modal app, set `XOCLIP_HOSTED_DB_CA_FILE` locally to the downloaded Supabase database CA certificate. The app copies it into the Modal database and render images and sets `PGSSLROOTCERT` for both. [Supabase SSL configuration](https://supabase.com/docs/guides/platform/ssl-enforcement)

### 1.2b Deliver output

- [x] Store rendered MP4s in private, attempt-scoped R2 keys. Retry a lost storage response without overwriting existing bytes. Publish clip metadata in the same PostgreSQL transaction that finishes the live attempt.
- [x] Expose clips and short-lived preview and download links to workspace members. Verify cancellation, expired leases, failed staging, duplicate delivery, playback, download, URL expiry, and workspace isolation.
- [x] Log admission, claim, staging, render stages, delivery retry, publication, and link issuance with job and attempt IDs. Verify the logs and record the commands and results.
- [x] Run the linked job against staging R2 and Supabase, then fetch the published clip through the signed links. Verify matching object metadata, ranged playback, the download checksum, FFmpeg decode, private access, and link expiry. [Staging record](PROGRESS.md#hosted-staging)

Apply [the clip artifact migration](../saas/data/migrations/0005_clip_artifacts.sql). Grant the worker `INSERT` and the API role `SELECT` on `xoclip.clip_artifacts`. The worker now needs bucket-scoped R2 write access. For rollback, retain the metadata and files and stop running the new worker before restoring an earlier API. A stopped attempt can leave private objects under its attempt prefix. Check the attempt row and its published metadata before any cleanup.

### 1.3a Creator dashboard

Use the [cloud dashboard cutover](#cloud-dashboard-cutover) for active implementation. The entries below record prior UI work and verification against the Studio testbed. Use the [dashboard migration handoff](DASHBOARD-MIGRATION-HANDOFF.md) and [creator dashboard plan](CREATOR-DASHBOARD.md) as behavior references.

- [x] Stage A implementation and checks. Serve the static prototype with sample projects, processing, failure, empty, upload selection, and playable results.
- [x] Port the built-in results read and playback flow into `saas/web`. Use the source summary, Geist, portrait cards, and separate clip dialog from the built-in dashboard.
  - [x] Verify playback, Close and Escape, focus return, Grid and List, copy of title/description/hashtags, and direct MP4 downloads in both layouts.
  - [x] Compare the running six-clip project on desktop and narrow mobile. Record the current limits of the port.
  - [x] Record owner approval to apply the browsing and playback slice.
- [x] Connect completed local projects to the Next.js results page through a loopback-only read proxy. Verify live playback, copy, download, missing projects, and access back to the full dashboard.
- [x] Apply local Next.js Home and sidebar. Connect the activity and AI cards to the existing XOclip read endpoints. Verify desktop and mobile layout, retry after a failed request, return from real clip results, and access to the built-in Settings.
- [x] Record owner approval of the Home and sidebar slice.
- [x] Migrate All videos browsing. Verify saved covers and clip counts, Grid and List persistence, filters, sorting, and navigation to local clip results and back.
- [x] Apply owner feedback to the library. Keep Videos, Favourites, Collections, and the paste-link composer on the same Next.js page. Verify link validation and the queued UI, plus favourite and collection membership requests.
- [x] Migrate the local Settings entry and Storage. Verify navigation and reload on port 8769, parity with the existing storage readout, and scheduling and undo with a browser fixture.
- [x] Migrate local AI Settings. Verify saved provider/model readback, model discovery, keeping an existing key, and save/test failure handling.
- [x] Migrate Connected apps. Verify same-port navigation, existing account and app metadata, setup, disconnect confirmation, and TikTok posting mode. Keep the existing provider OAuth callback URLs.
- [x] Migrate Profile and Security with account-enabled test data.
  - [x] Map the legacy shell in `web/index.html` and `setTabs`, `drawSettings`, `meAvatar`, `askTyped`, and the account action handlers in `web/dashboard.js`. Profile preserves avatar, email, confirmation badge, sign-in method, role, and member date. Security preserves set/change password, Forgot it?, Sign out, and typed confirmation before account deletion.
  - [x] Verify that the profile and security controls are hidden when sign-in is off. Verify current-session retention and other-session revocation after password change, sign-out, and deletion against an isolated account-enabled XOclip instance.
- [x] Port local file selection, page-wide drag and drop, attachment previews, removal, progress, and multipart retry. Mapped the hidden picker in `web/index.html` and `attach`, `drawAtt`, drag/drop listeners, `sendFile`, `sendBig`, and `makeClips` in `web/dashboard.js`. Verified the direct and multipart paths against an isolated backend.
- [x] Apply library multi-link preview and advanced clip options. Mapped `drawAdd`, `jobOptions`, `gameplayFields`, `takeLink`, `lookUp`, and `makeClips` in `web/dashboard.js`. Verified preview before submission, batch options, and options readback on an isolated local-file job.
- [x] Apply the shared composer to Home and keep separate Home and All videos attachments when navigating within the tab. Verify successful Home submission opens the appropriate results listing and failures stay in the composer.
- [x] Port the completed-video clip dialog. Match `drawClipDlg`, `gameplayFields`, `postPills`, the remake and posting handlers, and `collectionsDialog` in `web/dashboard.js`. Verify trim/extend, caption and layout fields, post text, remake status, account selection and Post now confirmation, and collection membership.

#### Creator workspace

The [creator workspace migration](CREATOR-WORKSPACE-MIGRATION.md) records the existing controls and prior review. Use the cloud cutover checklist for backend integration.

- [x] C1. Creator navigation, picker and New creator flow. Verify browser and isolated data checks.
- [x] C2. Creator Clips tab, composer, draft isolation and results navigation. Verified build, type check, nginx configuration and 66 Chromium checks. Isolated Studio created two creators with different saved defaults; each job saved under the creator chosen at submission, an unassigned job stayed unassigned, and settings and jobs survived a restart. A read-only check of the running app listed that creator's two videos and kept the built-in fallback for an unfinished one. Owner review remains open.
- [x] C3. Setup, Activity, posting defaults and typed deletion. Verified build, type check and 82 Chromium checks (68 prior plus 14 new). Isolated Studio round-tripped every Setup field through `PUT /api/creators/{cid}`, confirmed channel connect/remove/primary selection, refused a mismatched platform link with 400, saw out-of-range numbers clamped by the server, kept a second creator intact through a deletion, returned 404 for a repeat deletion, and preserved non-default settings across a restart. A read-only check of the running app rendered the real creator's saved values and its three Activity entries with no handoff links left. Owner review remains open.
- [x] C4. Live recording and parity review. The Live tab ports the player, stream identity, multi-platform switch, numeric-host guard, start with the captured creator, confirmed stop, 30s/60s clips and the live card with loudness and chat sparklines, AI verdicts, transcript and interval picker. Verified build, type check and 104 Chromium checks (18 new). An isolated Studio on a controlled synthetic stream recorded for real: status live, stage Recording, 60 loudness samples, a real AI verdict skipping silence, manual clips accepted, invalid lengths clamped, and stop handled. Cutover and rollback comparison remain open.


### 1.3b Operations and release

- [x] Restore recent hosted jobs after reload. Verify desktop and phone reload without a duplicate admission, plus workspace isolation and cache controls. [Staging checks](HOSTED-STAGING.md#reopen-recent-jobs)
- [x] Reopen the prior real job as the invited creator after staging deployment. [Owner confirmation](HOSTED-STAGING.md#reopen-recent-jobs)
- [x] Add an operator-only job lookup and pause/resume switch. Verify ordinary and anonymous accounts are denied and accepted jobs remain available while paused.
- [x] Deploy the operator page, record correlated logs, and add GitHub Actions checks for both hosted entry points. The checks passed locally and in browser fixtures against staging. The GitHub workflow has not run on the remote branch yet.
- [ ] Verify the operator page with the invited operator on staging. Record the deployment revision and correlated logs.
- [x] Rehearse the admission switch and failed-job lookup with synthetic staging jobs. Confirm rollback compatibility with the prior API revision in isolation. [Staging evidence](PROGRESS.md#hosted-staging)
- [x] Rehearse a live staging traffic switch to the previous verified build and restore the operator-enabled build. [Staging evidence](PROGRESS.md#hosted-staging)
- [ ] Exercise failure lookup from the invited operator browser.
- [x] Add hosted Home to the shared Next.js dashboard. Reuse cloud sign-in, upload, recent jobs, playback and download in the invited build. [Hosted Home checks](HOSTED-STAGING.md#hosted-home)
- [x] Review hosted Home with an invited account and verify a previously saved clip opens from the new root route. [Owner confirmation](HOSTED-STAGING.md#hosted-home)
- [x] Connect the main Home composer to hosted file uploads and All Videos. Verify admission, quota readback, reload without duplicate submission, paged history, and clip preview and download on desktop and phone.
- [ ] Review the hosted Home and All Videos slice with the owner. Compare its dashboard layout and playback with the built-in reference before continuing to recorded link inputs or hosted Live.

For a task that changes job state, record what happens on retry, timeout, cancellation, and rollback. Changes to PostgreSQL schemas need a migration, a clean-database test, and an upgrade test on existing data where applicable. Keep actual staging credentials in provider settings. Record the presence of configuration in the handoff and keep the values private.

### Phase 1 exit check

Use the [hosted staging runbook](HOSTED-STAGING.md) for the staging page, provider settings, and verification evidence.

- [x] Sign in from a fresh browser session, upload privately, see real progress, and download a playable clip. [Staging record](PROGRESS.md#hosted-staging)
- [x] Interrupt the worker on a synthetic staging job and verify one published result after manually invoking the deployed recovery dispatcher. [Recovery evidence](HOSTED-STAGING.md#worker-interruption-check)
- [x] Record deployment revision, run date, job IDs, and admission-to-publication or media-verification times for the invited browser run and synthetic recovery run. [Staging record](PROGRESS.md#hosted-staging)

## Phases 2 and 3 — Learn, then expand

- [ ] **2.1 Private pilot cohort.** Invite 5–10 creators, cap usage and spend, and record consent before saving any clip samples for review. Test invite admission and pausing.
  - [x] Add a UTC daily job limit with idempotent replay and concurrent admission checks. Use 3 as the starting staging value. [Pilot usage checks](HOSTED-STAGING.md#pilot-usage-limit)
  - [x] Add an exemption from both pilot job quotas for the single verified operator designated by the owner. Verify API admission and the hosted form.
  - [x] Enforce 1,200 verified source seconds per account per UTC day. Store the duration at upload verification, reserve it with job admission, and expose used and remaining time to the signed-in creator.
    - [x] Verify forged or missing duration, concurrent submissions across workspaces, replay, UTC reset, cancellation accounting, and the admin exemption.
    - [x] Verify the hosted dashboard shows the allowance and refreshes it after admission.
    - [x] Apply the migration and verify in hosted staging before expanding invites. [Run evidence](PROGRESS.md#hosted-staging)
  - [ ] Gate hosted live clipping on a separate 600-second daily allowance per verified account. Persist the reservation, stop ingestion at the funded deadline, and verify that reconnects, simultaneous sessions and worker restarts cannot extend it. Local Studio has a separate Live workflow.
  - [x] Verify configured limits against staging with a synthetic workspace. [Pilot usage checks](HOSTED-STAGING.md#pilot-usage-limit)
  - [ ] Set and verify the owner-selected $25 monthly Modal workspace usage cap before expanding invites. Modal shows a $1 provider-set cap and requires a payment method to raise it. [Staging runbook](HOSTED-STAGING.md#pilot-usage-limit)
- [ ] **2.2 Measure creator outcomes.** Review first-playable time, jobs that finish, clips downloaded or kept, missed moments, repeat submissions, and compute cost. Report sample size and group by source length. Use feedback to order improvements.
  - [x] Run a read-only aggregate over the last seven days of hosted recorded jobs and record coverage and sample limitations. Follow the [recorded pilot runbook](RECORDED-PILOT.md#weekly-measurement) for creator outcomes and cost.
- [ ] **2.3 Hosted account views.** Add Profile and Processing Usage to the hosted dashboard using the current Google session.
  - [x] Verify that separate accounts see only their own verified email and processing balance in the API and browser.
  - [x] Verify the deployed Profile and Usage pages and anonymous API denial.
  - [ ] Review both pages with the signed-in owner as checks of the hosted endpoints.
- [ ] **2.4 Cloud dashboard cutover.** Follow the sequence below.

- [ ] **3.1 Paid credits.** Add an append-only ledger, an auditable quota or reservation, payment event deduplication, and refunds. Test replay, concurrent submissions, failed jobs, and reconciliation in test mode before live billing.
- [ ] **3.2 Expand creator workflows.** Choose the next editor, live clipping, brand, publishing, or team capability based on observed demand. Give each feature its own task, flag if needed, release check, and rollback.
- [ ] **3.3 Grow capacity and integrations.** Load-test approved concurrency in staging and measure the actual bottleneck. Use versioned API contracts for future Flutter, API, and MCP clients. Recheck cost and recovery before widening access.

  - [x] Add and verify a local scenario simulator for arrivals, repeat submissions, worker capacity, retries, and budget. Follow the [capacity verification sequence](CAPACITY.md#verification-sequence) for synthetic service load and capped cloud calibration.

## Pilot delivery plan

The [recorded AI scoring checkpoint](#recorded-ai-scoring-checkpoint) is closed. Recovery maps to 01, Creator Activity to 02 in E, Twitch intake to 03 in B and Live to 04 in C. The [workflow goals](PRD.md#studio-workflows-to-carry-forward) show verified cloud capabilities and the next goal for each area. Track creator outcomes from existing MP4 jobs while the reliability work is underway. Follow the [capacity runbook](CAPACITY.md#verification-sequence) for test environments and billing boundaries.

### A1. Automatic recorded-job recovery

- [x] Trace admission, immediate dispatch, recovery selection and worker claim in `saas/api/jobs.py`, `saas/data/jobs.py`, `saas/data/attempts.py` and `saas/workers/modal_app.py`. Record how queued, cancelled and expired attempts are selected and which locks guard transitions.
- [x] Extend `tests/test_hosted_worker.py` alongside the existing admission checks in `tests/test_hosted_jobs.py`. Use disposable Postgres and a fake dispatcher. Reproduce a committed job whose first dispatch fails and whose next recovery pass dispatches the same attempt. Cover overlapping passes, an expired lease, cancellation, and a delayed worker that starts after a newer claim.
- [x] Implement bounded periodic recovery using the existing recovery entry point. Choose and document cadence, batch size, how an in-flight dispatch avoids duplicate work, and the rollback switch before deploying. Keep database transactions short and keep worker claims and publication idempotent.
- [x] Verify the local recovery pass retries failed dispatch, concurrent passes send once, an expired claim gets a replacement, and publication and the 30-second charge happen once. Verify cancellation and stale claims. Use disposable PostgreSQL 17 and fake storage and rendering.
- [x] Record `job_id`, `attempt_id`, revision and stage for admission, dispatch failure, recovered dispatch, claim and publication. Correlate the recovery fixture’s dispatch timeout, retry, replacement claim and publication. The first failing event is `job.dispatch_failed` with `TimeoutError`. Keep provider credentials, signed URLs and private media out of logs.

#### A1 rollout and rollback

- [x] Apply migration `0016_recorded_dispatch.sql` and grant `UPDATE (dispatch_after)` on `xoclip.job_attempts` to the deployed API and worker database roles. Verified column read and update privileges for both roles.
- [x] Check the live workspace usage limit. Modal showed a provider-set $1 limit and $0.34 used before rollout. The billing CLI reported $0.36 total metered and $0 billed after rollout. The chosen $25 cap is still pending.
- [x] Deploy API/worker revision `f29aa86` with the schedule flag unset. Verify health and the operator queue API contract.
- [x] Run one bounded hosted recovery smoke with a synthetic 13.135-second MP4. Seed one isolated job without its initial dispatch, invoke the deployed recorded recovery function once, and verify one attempt, one published clip, one 14-second usage reservation, and an R2 range response of 206. This exercises the deployed lost-handoff path with a manual trigger. The timed schedule remains unverified.
- [ ] Deploy with `XOCLIP_SCHEDULE_RECORDED_RECOVERY=1` to opt in to a two-minute Modal schedule. Confirm scheduled invocations and correlate one approved recovery smoke. A failed submission first becomes due two minutes after reservation. A confirmed but still-unclaimed submission becomes due after 30 minutes. Manual `dispatch_pending` also handles remakes.
- [ ] To stop scheduled recovery, redeploy with the flag unset. Existing jobs and playback remain available. Retain the additive migration during rollback. Check the backlog and any acknowledged or leased attempts before manual intervention.

#### Stop generation in the dashboard

- [x] Add the stop control to the active hosted project, preserve the current panel and route, and send the existing authenticated FastAPI cancellation request through the same-origin proxy.
- [x] Verify desktop and mobile confirmation, dismissal without a request, immediate queued cancellation, running stop and persistence across refresh. The hosted suites passed 22 checks. All four stop fixtures passed again on 8769, and the proxy returned 401 for anonymous cancellation and 403 for off-origin writes.
- [ ] Verify a signed-in stop on a real hosted job when the pilot budget allows it. Correlate job and attempt logs and verify the submitted source reservation is unchanged.

### A2. Minimum operator view

- [x] Extend the existing operator-only API in `saas/api/ops.py` and its data queries in `saas/data/ops.py`. Return queued and running counts, oldest queue age in seconds, and a bounded recent failure list with job and attempt IDs, last stage and safe failure category when known. Use elapsed seconds since submission and the latest ten failures submitted in the previous 24 hours. An empty queue has no oldest age. Preserve the existing admission control and job lookup.
- [x] Render the summary inside the existing Next.js operator view in `saas/web/features/staging/hosted-ops.tsx`. Add loading, empty and read-failure states. Route the endpoint through the preview proxy where required. Keep one frontend on 8769.
- [x] Verify an operator can find a stalled job and open attempt history. Verify anonymous and regular invited accounts cannot read operational data, and pause still blocks only new admissions. Run API checks and the desktop and mobile cases in `saas/web/e2e/hosted-ops.spec.ts`.

- [x] Deploy the operator view and API route. Verified deployed HTML, OpenAPI, anonymous HTTP 401 and both Playwright Ops fixtures on 8769. The preview container needed a restart to see the static export mount.
- [x] Verify the signed-in operator can refresh and inspect a real job on 8769. The live queue showed zero waiting/running jobs, and lookup returned the completed historical job and its worker attempt.

### A3. Capacity and budget release gate

Use this section for render service time, worker sizing and cost. Follow [R3](#r3-measure-dashboard-capacity-separately-from-video-processing) for the interactive workload and backlog isolation checks.

- [x] Run synthetic admission and polling with disposable Postgres and no cloud worker. See the [baseline](CAPACITY.md#baseline-on-disposable-postgresql-17). Test a large queued backlog and vary arrival rate independently. Check replay, repeat submissions, connection pressure, p95 API latency, and oldest queued age. Record workload, results and errors in the progress log.
- [ ] Before live calibration, verify the workspace usage and spend limits and agree a batch ceiling. Confirm the operator can stop new admissions. Use the existing pilot worker cap for the first short representative runs.
- [ ] Measure admission to claim, claim to publication, time to playable clip, failure and retry count, and billable usage. Feed measured duration and cost into the local simulator. Propose a queue-wait target and worker cap within the verified budget. A higher cap requires observed demand and a reviewed measurement record.

### B. Recorded pilot and links

- [ ] Run consenting creator sessions on the existing MP4 path. Record which clips creators keep, which moments they say were missed, time to playback, repeat usage, and cost per usable export. Use the [recorded pilot runbook](RECORDED-PILOT.md#weekly-measurement).
- [x] Implement and fixture-test [Twitch VOD preview](RECORDED-PILOT.md#first-hosted-recorded-link-slice) in the shared composer. Verify provider identity, creator linkage and metadata errors.
- [x] Apply migration 0017 and configure the Twitch server credentials. Direct metadata and signed-in channel linkage were verified.
- [x] Add `GET /v1/workspaces/{workspace_id}/creators/{creator_id}/twitch-vods` and the matching Creator Clips picker. Verify authorization, linked broadcaster scoping, opaque cursor handling, provider failures and preview without clip admission. See the [recorded pilot checks](RECORDED-PILOT.md#first-hosted-recorded-link-slice).
- [ ] Deploy the picker API and Next.js export together and verify the signed-in flow on 8769. If browsing fails, check the picker request first. A 409 means the creator needs a linked channel. A 503 indicates the Twitch provider or its configuration could not serve the page.
- [x] Use the existing source card layout for pasted Twitch VOD links and recordings selected in the picker. Verify automatic paste lookup, immediate picker selection, shared thumbnail, title, channel and duration, and clearing an in-flight lookup in desktop and mobile fixtures. The API resolves Twitch thumbnail templates to 320×180 and omits unavailable thumbnails. Preserve metadata-only preview and the existing file upload path.
- [x] Review the pasted-link preview on 8769 with the deployed API and a linked creator. The owner confirmed the supplied archive preview. Its thumbnail returned HTTP 200 directly from Twitch.
- [ ] Verify signed-in picker pagination, shared-card parity and no job or usage reservation for picker interactions.
- [x] Add start and end times to the Twitch source card and check them against freshly fetched Twitch duration and remaining account allowance. Test integer seconds, ordered bounds, exact recording end, and a range over quota. A preview check reads usage without creating a reservation. Revalidate at admission when implementing clipping.
- [ ] Follow [03a–03c](ROADMAP.md#03--twitch-recording-to-playable-clips). First verify that a signed-out visitor can paste and check a public Twitch range on Home while Helix is unavailable. Use the existing page and composer. Keep Twitch media URLs server-side.
- [ ] Implement bounded Home guest admission, isolated browser job access and replay-safe usage alongside existing signed-in workspace admission. Verify range, source rights and reachability where applicable, actual duration, R2 delivery, progress and playback. Compare the selected six-second range with its seven-second rounded media duration and prove reservation happens once.
- [ ] Reuse intake in Creator Clips and verify the single-channel rule and workspace isolation. Verify missing media, mismatched channels, exhausted quotas and disabled guest admission before dispatch. Run one budgeted recording on 8769 and log the attempt and milestone timings.

#### B1. AI selection and usage parity

- [x] Reuse Studio's recorded selector and provider environment configuration in the hosted worker. Route successful calls to per-attempt events with token counts instead of the Studio usage database. Verify model-selected scores, loudness fallback, and unchanged Studio accounting with fixtures.
- [x] Add hosted status and connection testing in the existing AI Settings screen. Use operator-protected `GET /v1/ops/recorded-ai` and `POST /v1/ops/recorded-ai/test`. The diagnostic function uses the same server-side secret binding as the recorded worker. Verify configured, unconfigured, success and failure states with backend and desktop/mobile fixtures. Browser fixtures abort every Studio request.
- [x] Deploy the diagnostic API and recorded worker as `xoclip-cloud-api` v13 from `f90ec0f` and serve the matching export on 8769. Verify both UI pages, the published API routes, anonymous denial and off-origin POST denial. The deployed diagnostic returned an unconfigured status without calling a provider.
- [ ] Verify signed-in status and test behavior on 8769 and confirm a regular account receives 403. Recheck the later NVIDIA discovery, save and latency releases against the signed-in role matrix before changing them.
- [x] Configure the server-side Modal secret `xoclip-worker-ai` for NVIDIA NIM and deploy the recorded worker with `XOCLIP_ENABLE_RECORDED_AI=1`. Modal v16 passed the deployed connection test for `nvidia/nemotron-3.5-super-vl-120b-a12b` and the recorded worker safely skipped a missing attempt. Redeploy with the flag unset to remove the binding. Keep provider credentials out of the web build.
- [ ] Connect the existing AI Settings controls to the hosted contract. Preserve provider and model selection, discovery, save and connection testing. The hosted screen must read and test the configuration the recorded worker actually uses. Verify operator authorization and keep provider keys out of browser responses and logs.
  - [ ] Apply the [dashboard component goals](PRD.md#dashboard-component-and-design-goals) to the existing AI form. Reuse the shared button and use shared shadcn/ui primitives for fields, feedback and loading states wherever they cover the interaction. Use Lucide and display clear text for connection outcomes.
  - [ ] Review desktop and mobile on 8769. Verify keyboard use and loading, unconfigured, testing, success and failure states. With 8768 stopped, verify that each supported action works and the screen makes zero Studio requests. Remove its Studio calls and any proxy entries with no remaining callers.
- [x] Run one short, budgeted cloud MP4 through Studio's shared selector. Correlated the v24 selection calls and delivery by job and attempt, and verified the configured Bolt model, score, reason, and rank. [Hosted evidence](PROGRESS.md#recorded-scoring-verification)
- [ ] Persist AI usage for hosted processing and show it on the existing dashboard. Capture model, purpose, input/output token counts when reported, and selection method for the job. Display AI tokens separately from processing minutes. Verify workspace isolation and stable totals after retries. Verify the same behavior on an authorized Twitch VOD once link intake is available.

##### Recorded AI scoring checkpoint

- [x] Close the recorded scoring milestone with the owner’s acceptance on 2026-12-04. The real upload, selection diagnostics, creator-choice tracking, and caption fix are documented in the [scoring plan](AI-VIRALITY-SCORING.md). The hosted remake remains an unchecked follow-up. Resume the recorded recovery rollout.

##### Switching AI providers and models

- [x] Add an on-demand model catalog and search to hosted AI Settings for the provisioned connection. Reuse Studio’s model listing through operator-only `GET /v1/ops/recorded-ai/models`. Verify authorization, failure and empty results, selected-model stability and zero Studio calls using fixtures.
- [x] Release model discovery on 8769 and verify the configured NVIDIA catalog. Modal v17 returned 31 model IDs and the active configuration read back unchanged. The live preview passed both browser fixture checks.
- [ ] Review NVIDIA model discovery on 8769 with a signed-in operator before adding candidate testing and saving.
- [ ] Reuse Studio’s provider adapters and model discovery behind the operator-only API. List provisioned connections and offer a searchable catalog and exact model ID entry. Resolve credentials and endpoints server-side from the provisioned connection. Configure the next provider only when needed.
- [x] Add an operator-only candidate test for models offered by the configured connection. Use a short synthetic transcript and Studio’s structured clip-selection schema. Fixtures verify a usable result, unknown models, invalid responses, provider quota errors and an unchanged active model.
- [x] Deploy the candidate test as Modal v18 and serve the matching export on 8769. The configured NVIDIA model returned a sample clip from 0 to 26 seconds with a score of 88 out of 100. Read-back confirmed the default stayed the same. Both browser fixture checks passed on 8769.
- [ ] Review the signed-in candidate test on 8769 before adding saving.
- [x] Add **Save as default** for a passed model on the current configured connection. Store the operator’s successful test and activation in Postgres. Require a test from the same operator within 15 minutes. Pin the saved model at recorded job admission and preserve it on retries. Verify expired, wrong-operator and replayed tests, unchanged older jobs, and a new job receiving the new selection.
- [x] Map model-test provider errors to actionable messages for denied access, billing, rate limits, timeouts, unsupported requests and invalid clip responses. Keep upstream response details out of the API.
- [x] Measure and show model test response time using the same sample transcript. Time the provider call with a monotonic clock and return milliseconds. Exclude catalog lookup and Modal startup. Keep each model’s latest passing time visible in the open catalog and show elapsed time for inference timeouts. Verify both units and model comparison with desktop and mobile fixtures.
- [x] Release model-test timings as Modal v20 with the matching 8769 export. The live NVIDIA sample timed out after 12,014 ms, confirming the deployed timeout measurement. Both preview fixtures passed and confirmed display of successful timings.
- [x] Apply migration `0018_recorded_ai_defaults.sql` to the pilot, verify restricted runtime grants, and deploy API and worker v19 with the matching dashboard on 8769. The save endpoint returned 401 unsigned and 403 off-origin. Both preview browser fixtures passed. The deployed worker rejected an unknown model through the live catalog and safely skipped a missing job.
- [x] Verify signed-in saving on 8769. The owner saved `nvidia/nemotron-3.5-bolt-e4b`, and the active Supabase record confirmed the change.
- [x] Run a short MP4 with the operator-selected model. The same v24 attempt verified pinned NVIDIA Bolt in the worker, score 85, and the saved AI reason. [Hosted evidence](PROGRESS.md#recorded-scoring-verification)
- [ ] Extend the saved model selection to multiple provisioned providers. Pin the provider connection alongside the model and expose previous selections for rollback. Rollback changes the default for new jobs.
- [ ] Verify on disposable PostgreSQL and fixture providers that an operator can switch from NVIDIA to a second provider without redeploying, one already-queued job keeps its selection, and a new job uses the saved default. Verify a failed or unauthorized switch changes nothing. After the fixture passes, review on 8769 before testing a second real provider.

### C. Hosted Live

- [ ] Define a persisted session, ownership, allowance reservation and deadline in the PRD before enabling capture. Verify 600-second accounting across simultaneous starts, reconnects and worker restarts with simulated input first.
- [ ] Connect one provider to the existing Live tab. Verify start, reconnect after a refresh, manual clips, stop and automatic deadline enforcement. Keep live capacity and usage visible in ops.
- [ ] Add automatic clip selection once session lifecycle, manual clips and quota verification pass. Review with the owner before expanding to more platforms.

### D. Account lifecycle and expansion

- [ ] Complete verified email, recovery and account lifecycle checks before expanding invites. Follow the cutover checklist for selective Studio import and retirement.
- [ ] Port the existing landing page’s content and layout into the same Next.js app for public launch. Apply the updated XOclip style and verify mobile navigation, the sign-in entry and the return to onboarding.
- [ ] Draft pricing from measured costs. Test the append-only credit ledger, payment replay, refunds and reconciliation before enabling paid purchases.
- [ ] Use cohort evidence to order brand kits, asset libraries, teams and advanced editing. Use the same versioned API contracts for future mobile, public REST and MCP. Review and verify each workflow as a separate release.

### E. Operator, analytics and publishing parity

- [ ] Extend the existing operator view from queue and attempt lookup to account creation, job and clip activity, email delivery status when mail is enabled, and aggregate usage. Verify regular accounts cannot read operator data and drill-down uses safe job or attempt identifiers.
- [ ] Connect the existing Creator Activity feed and analytics surfaces to hosted job, clip and publish records. Add session events as Live is connected. Verify date ranges and workspace totals with a fixture containing successful, failed and cancelled jobs. Once publishing is available, check that unavailable provider metrics and measured zeros render distinctly.
- [ ] Connect the existing Connected Apps and clip Post controls to one hosted provider. Verify connect and disconnect, post status, safe retry without duplicate publishing, and persistence after refresh. Use the existing [posting endpoint backlog](#batch-2-and-batch-3-fastapi-contract) and verify with an authorized account before adding scheduling and additional providers.

#### Creator Activity from recorded jobs

- [x] Trace the Creator Activity panel. The existing `CreatorActivity` renders newest-first timestamped messages and an empty state. `local-creator-workspace.tsx` shows a placeholder in hosted mode. Studio reads a bounded `log.jsonl` tail through `studio/creators.py`. Preserve the layout, timestamps and empty state. Keep stack traces, provider errors, filesystem paths and raw logs in Ops.
- [x] Add offline fixtures with two creators, workspace isolation, a retry, equal submission times, cancellation, a zero-clip result and a deleted project. The hosted jobs test runs with CI grants on disposable PostgreSQL 17.
- [x] Reuse the membership-checked jobs route and its existing proxy entry. Add `attempt_count` to recent jobs and reuse their creator filter, current status, published clip count and cursor. The tab renders the submitted time and one row per job. Browser fixtures checked paging, retry after a failed request, deduplication, navigation and refresh with Studio requests blocked.
- [ ] Validate an invited sign-in on 8769 after deploying a compatible API and dashboard build. Use existing data to check active state refresh, empty and populated creator tabs, project navigation and cross-account isolation. No new render is required. Review this slice before starting Twitch VOD.

## Responsiveness Milestone 2

- [x] **Bootstrap API.** Extend the hosted identity and jobs integration tests. Add a private, read-only `GET /v1/me/bootstrap` in `saas/api/bootstrap.py`, mount it in `saas/api/app.py` and allowlist it in the loopback proxy. Return the personal workspace, one bounded jobs page with its cursor, current page favourites and optional authorized project detail. Use existing job and workspace queries and signing. For first use return an explicit provisioning state and keep the existing idempotent POST contract.
- [x] **Shared client cache.** Add a pinned React Query dependency and a browser-only client scoped to the signed-in account above the shell. Migrate the hosted bootstrap, list paging, details, usage and marks hooks in `saas/web/features/staging/`. Pass abort signals, reuse cached rows and prevent previous-account data from carrying across sign-out. Seed bootstrap detail and keep legacy transport working against an older API during the rollout.
- [x] **Client navigation.** Use Next.js Link and router navigation from Home, the sidebar and hosted result links. Preserve OAuth callback navigation, browser Back and Forward, and direct `/videos/?job=…` links. Keep existing mutation and undo behavior.
- [x] **Verification.** Run backend contract and regression checks. Build the production static export and run desktop and phone browser fixtures, including an explicit request-count test. Verify one bootstrap, zero repeated workspace POSTs or initial jobs reads within the cache freshness window, no document reload and account isolation. Compare gzip-compressed route payloads against a matching build with a 20 KiB increase budget. Keep the current dashboard export and existing backend endpoints until the additive release is verified.

- [x] **Bootstrap database round-trips.** Read the personal dashboard and optional selected project from one authorized PostgreSQL statement. Verify the one-statement regression, response compatibility and warm EU measurements.
- [ ] **Default rollout.** Complete [candidate verification and default promotion](#responsiveness-rollout-and-traffic-capacity) for the matched release.

## Responsiveness Milestone 3

- [x] **Optimistic hosted Favourites.** Use the account/workspace mutation cache for pending heart state. Keep the card and dialog responsive through a held request. Order writes that return full library snapshots and verify failed-write rollback and route reuse.
- [x] **Undo Delete across routes.** Keep the hosted timer and hidden items above route screens, scoped to the signed-in account. Verify Undo, timeout and request failure after changing routes. Reconcile job and library caches in the same order as other library writes.
- [x] **Clip previews.** Include five-minute preview links in authorized job detail, reuse a valid preview at player open, and prefetch detail on hover or focus. Verify private media, expiry, rejected-link fallback and legacy API compatibility.
- [ ] **Rollout.** Verify Favourites, Undo Delete and preview playback through the [matched release rollout](#responsiveness-rollout-and-traffic-capacity).

## Responsiveness Milestone 4 — Dark Espresso Studio

- [x] **Visual system.** Add scoped espresso, burnt umber and warm text tokens in `saas/web/app/globals.css`. Use borders, typography and existing controls for hierarchy. Verify focus, contrast and mobile overflow across the three hosted surfaces.
- [x] **Home composer.** Update `features/home/local-home.tsx` and `features/projects/local-library.tsx`. Group upload, attached media, recipe pills, creator, options and Make clips in one form. Recipes apply supported clip duration ranges to the current batch. Verify manual options, upload retry and creator defaults through the existing submission path.
- [x] **All Videos.** Update `features/projects/local-videos.tsx` and reuse `features/library/card-actions.tsx`. Give the media, title and real job state priority. Keep Grid/List, filters, favourites, collections and Undo accessible on desktop and phone.
- [x] **Clip Inspector.** Update `features/projects/project-detail.tsx` and `recorded-transcript.tsx`. Build a clip navigator, playback pane and details inspector. Stack these at narrow widths. Show the real score and available AI reasoning. Load transcript only when requested and preserve signed playback, focus return and edit/remake actions.
- [x] **Release candidate.** Run the hosted static build, request-count, upload, marks, Undo, playback and editor tests. Capture desktop and phone screenshots. Compare initial compressed JavaScript against the existing hosted build and record results before rollout.

## Roadmap 03a — public Twitch recording on Home

Implementation recorded 2026-12-05. Built and verified against a live public recording; **the deployed EU API does not yet
serve the new route**, so the box stays unchecked.

### What was built

| Piece | File | Purpose |
| --- | --- | --- |
| Public metadata reader | `saas/api/public_vod.py` | Queries Twitch's public GraphQL endpoint with the public web client id. No session, no app credentials, no Helix. |
| Anonymous route | `saas/api/public_sources.py` | `POST /v1/public/twitch-vod`, the first session-free route in this API. Token-bucket limited to 12 lookups a minute per address. |
| Signed-out Home surface | `saas/web/features/projects/home-vod-preview.tsx` | Paste, card, range, clearing, and an MP4 fallback when a recording is unavailable. |
| Composer wiring | `saas/web/features/staging/hosted-dashboard.tsx` | `scope === "home"` and no session now renders the lookup instead of returning null. Other scopes still return null. |
| Proxy allowlist | `deploy/nginx-local-creator.conf` | Added `v1/(public/twitch-vod)` to the forwarded group. |

### Checks run

- [x] **Public metadata with no credentials.** `POST https://gql.twitch.tv/gql` returned id, title, `lengthSeconds`,
      `broadcastType`, owner and `previewThumbnailURL` for a real recording, with no Twitch credentials in the environment.
      Sample: id `2947296751`, "GTAVI Countdown", **4,255 s**, owner `twitch`, thumbnail `320x180` → **200 `image/jpeg`**.
- [x] **Unavailable recording is a normal answer.** An unknown id returns `{"video": null}` from Twitch, which the route
      maps to **404** with a message offering the MP4 fallback. A private and a nonexistent recording are deliberately
      indistinguishable.
- [x] **Malformed input rejected before any network call.** `https://example.com/video` → **422**; a bare non-numeric id →
      **422**.
- [x] **Rate limit bounds one address without affecting others.** 12 allowed, 13th and 16th refused, a different address
      unaffected, and the bucket refilled after 60 s.
- [x] **Card renders real data signed out.** With all auth state cleared, Home showed the composer, and a live recording
      produced a card reading `GTAVI Countdown`, `@twitch`, `1:10:55`, a real thumbnail, and a range of `00:00`–`20:00`.
- [x] **Failure and clearing paths.** Unavailable → alert with MP4 fallback; non-Twitch link → validation message;
      removing the recording → card gone.
- [x] **Typecheck and build.** `npm run typecheck` clean; `npm run build` produced the static export; container restarted.
- [ ] **Through the deployed API.** `POST /v1/public/twitch-vod` on 8769 currently returns **404** because the EU Modal app
      predates this route. It must be deployed before the flow works end to end in a browser without a route stub. The
      route itself was verified serving a live recording when run locally.
- [ ] **Signed-out browser run against the deployed route.** Blocked on the deploy above.
- [ ] **Mobile check.** Desktop only so far.

### Note on the origin guard

A `curl` POST to the route without an `Origin` header returns **403**, while the browser gets **404**. The 403 is the
existing cross-origin write guard doing its job, not a fault in the new route: the browser sends a same-origin `Origin`
and passes. Recorded because a future reader hitting it with `curl` would otherwise read the 403 as a broken endpoint.

## Responsiveness rollout and traffic capacity

Finish the default 8769 pilot rollout before widening traffic. Use the existing Next.js static export, FastAPI service, Supabase database, and separate recorded worker pool. Size the API for request rate and the workers for clip submissions and render duration. Reuse [the staging runbook](HOSTED-STAGING.md#eu-api-canary), [the capacity harness](CAPACITY.md#local-api-and-database-load-check) and existing test suites.

Check a subtask when its expected result is observed and linked in [Progress](PROGRESS.md#up-next). Record the date, revision, environment, account role, command or browser flow, sample size, timings and reviewer outcome. Use separate boxes for any fix, its review, and its live verification. Keep blocked checks open with the reason and the next action. Review changes and resolve findings before promotion. Capture only sanitized route templates, status codes, durations and synthetic job identifiers.

### R1. Verify the matched EU candidate with a regular creator

- [x] Verify EU ingress and container placement, cached ES256 validation, pool reuse under concurrency, and commit before worker dispatch. The earlier smoke submitted a synthetic MP4 directly to EU and played the published clip through 8769. [Milestone 1 checks](PROGRESS.md#eu-canary-checklist-rerun) and [hosted dispatch evidence](PROGRESS.md#eu-rollout-verification).
- [x] Verify the bootstrap and browser interaction changes in the static release candidate. Keep the existing account isolation, first-use provisioning, navigation, mutation failure, Undo Delete and expired-preview tests. The EU canary also measured warm bootstrap below 300 ms p95 on the quota-exempt account and played an R2 preview with zero extra links requests. [Browser evidence](PROGRESS.md#responsiveness-milestone-3) and [EU measurements](PROGRESS.md#eu-bootstrap-round-trip-reduction).
- [x] **R1a. Record the active pair and baseline.** Run `git status --short --branch` and `git rev-parse --short HEAD`. Identify the serving export/build from the HTML and mounted files. Use `docker exec xoclip-creator-local nginx -T` to verify the API map and bootstrap allowlist. Check `modal function info xoclip-cloud-api-eu/api` for revision metadata where available, region and scaling settings. Compare ordinary 8769 and EU canary bootstrap from the same authorized browser, recording the status and request sequence. Preserve the current default until R2.
- [x] **R1b. Re-run the production-export fixtures.** From `saas/web` run `npm run typecheck`, `npm run build -- --webpack`, then `XOCLIP_WEB_TEST_EXPORT=1 npm run test:e2e -- hosted-bootstrap.spec.ts hosted-home.spec.ts cloud-library.spec.ts local-delete-undo.spec.ts`. Run from a reviewed candidate revision without unrelated local edits. Both desktop and mobile must pass. If a fix is needed, reproduce it in the existing relevant suite, run the focused regression, and review the diff before re-testing on the candidate.
- [x] **R1c. Measure a regular invited account on the live candidate.** Use an existing clip-ready video. Verify the session is non-operator and quota applies. Use the EU opt-in on reads through 8769 and a candidate same-origin environment pointed at EU for writes, following the [staging runbook](HOSTED-STAGING.md#eu-api-canary). The read-only canary header leaves mutations on the default upstream. Record the actual target for each path. Run Home hard refresh, Home → All Videos → Home within the freshness window, direct project refresh, Favourites, cross-route Undo Delete, and player open. Use owned synthetic items for changes and restore any test favourites. Use the existing held-response fixtures to prove optimistic feedback and failed-write rollback.
- [x] **R1d. Check timings and request counts.** Capture at least 20 warm samples per interactive route tested, with cold/idle and post-deploy first requests reported separately. Use browser Resource Timing for TTFB and response completion and `Server-Timing` for auth, pool, SQL and signing. Measure navigation from click to usable cards or inspector, and player open to visible inspector and first decoded frame separately. Pass at under 200 ms p75 for warm transitions and under 300 ms p95 for warm interactive API responses on the sampled path. An established account gets one bootstrap on a hard refresh, zero workspace provisioning POSTs, and zero duplicate initial jobs reads on warm navigation. Sidebar clicks keep the document. Direct project refresh returns selected detail in bootstrap. A valid preview opens with zero separate `/links` calls. Record actual percentiles and failures before marking the task.

### R2. Promote the matched release on port 8769

- [x] **R2a. Verify warm-service headroom.** Record the current Modal metered usage limit, spend limit, remaining trial credits and expiry, expected warm API cost, and worker headroom. Keep the reported $30 trial allowance and the dashboard's actual enforced limits as separate entries. For a bounded test, record the test ceiling and warm window. Confirm ongoing headroom before making a warm floor persistent.
- [x] **R2b. Review the release and rollback.** Review both read and write routing in `deploy/nginx-local-creator.conf`, the matched export, provenance, same-origin and OAuth settings, and the previous upstream/export restore steps. Keep the existing worker deployment and additive API contract. Record the reviewed revisions and restore commands, and resolve review findings.
- [x] **R2c. Promote and verify the default.** Validate nginx with `docker exec xoclip-creator-local nginx -t` before reload. Repeat R1 through ordinary 8769 traffic without header injection. Confirm the new default serves bootstrap for the regular creator, anonymous private reads return 401, and off-origin writes return 403. Under the agreed live test ceiling, submit one short synthetic MP4 through normal 8769. Correlate admission, worker claim and publication. Verify queued → running → done, one usage reservation and playback of the published clip.
- [x] **R2d. Verify recovery from a bad rollout.** Rehearse restoring the previous proxy target and export on the candidate environment. Keep a known-good export copy with `npm run export:snapshot` and roll back proxy and export together — see [Rolling back the dashboard export](HOSTED-STAGING.md#rolling-back-the-dashboard-export). Verify saved projects still open and keep jobs, database records and media in place. If default promotion fails its checks or introduces an auth or write regression, restore the reviewed pair, record the failed check and reopen its task. Leave the rollback origin available after a successful promotion.

### R2e. What this branch has that the deployment does not

Nothing in the G0/G1 work is live. The running app is a fixtures export against an API that predates G0.1. The
release below is ordered so a failure at any step leaves the previous state working.

- [ ] **Migrations first, and only these.** `0021_twitch_source`, `0022_clip_dimensions`, `0023_job_stage_times`,
  `0024_upload_abandoned_status`, `0025_acquired_source_no_multipart`. All five are additive except `0024` and
  `0025`, which **widen** existing constraints (`upload_sessions_status_check` gains `expired`;
  `multipart_id`/`size_bytes` relax for `twitch_vod`). Widening a `CHECK` is safe against code that does not use
  the new values; narrowing it would not be. Apply in numeric order and verify with
  `select pg_get_constraintdef(oid) from pg_constraint where conname like 'upload_sessions%';`
- [ ] **Worker, then API.** `modal deploy -m saas.workers.modal_app` registers `acquire_source` before either API
  can dispatch to it — deploying the API first would make `acquire_dispatch` raise `Function.from_name` at
  request time. Then `modal deploy saas/workers/modal_api.py` and `modal_api_eu.py`.
- [ ] **Verify the API now reports a build.** `curl -sI <api>/v1/me/profile | grep -i x-xoclip-build` must return
  the revision, not `unknown`. This is the check A2 could not pass before deployment.
- [ ] **Web export, stamped.** `XOCLIP_REVISION=$(git rev-parse --short HEAD) npm run export` — the variable must
  be set **during** the build; exporting it afterwards silently produces `data-build="unknown"`, which happened
  once in this session.
- [ ] **Re-run the G0 gate signed in.** With `XOCLIP_BASELINE_SESSION` set,
  `node saas/web/scripts/route-baseline.mjs --profile … --out docs/baselines/route-baseline.json`. The four
  skipped routes (settings-profile, project-direct, creator-tabs, touch) must stop being skipped, and
  `build.agree` must become `true` rather than `null`.
- [ ] **Rollback.** Restore the previous export with `npm run export:snapshot` and redeploy the prior Modal
  revisions. The migrations are additive, so rollback does not require reverting them — leave them in place.

Estimated cost of the whole release plus one gate run: **about $0.25** against the measured $28.69 headroom.

### R3. Measure dashboard capacity separately from video processing

- [x] **R3a. Define the staging workload in requests per second.** Defined in
  [Dashboard workload in requests per second](CAPACITY.md#dashboard-workload-in-requests-per-second-r3a), with every
  figure tagged measured or assumed. Measured from the R4a baseline: Home 6 API calls, All Videos 7, direct project 2,
  Creators 2, Usage 1, Settings 1. Against an assumed navigation mix (A1) that is a mean of **4.90 calls per navigation
  with prefetch on and 2.95 with it off** — speculative prefetch raises requested work by **66%**, which is what R3d-1
  exists to test.

  Polling is gated on a queued or running job (`hosted-library.ts:103`, `:204`), so a signed-in tab with nothing
  processing issues **zero** poll requests. That single fact changes the answer by up to 2.5× and was the main thing
  worth writing down. Three scenarios at one click per 30 s: **S1** 100 sessions/1% processing = **17.1 req/s**,
  **S2** 1,000/5% = **200.0 req/s**, **S3** 1,000/25% = **346.7 req/s**. At 1,000 sessions the total ranges
  **170.7–346.7 req/s** on that share alone, and polling overtakes navigation at about **22% of sessions processing**.

  **Rung for R3d-1:** 100 sessions offering **~26 req/s** (16.3 navigation, 7.3 polling at the 10% mid case, ~2
  startup), sustained at least 3 minutes after warm-up, repeated three times at the same rate — prefetch on, off and
  capped. Then 50% and 100% of S2 before anything near S3. Assumptions A1–A3 are labelled so R3b tests the model rather
  than inheriting it.

- [ ] **R3b. Two bottleneck claims withdrawn; 50 req/s is a completed smoke, and the latency gate stays open.**
  Kept open deliberately. The measurement work is recorded, but neither the passing profile nor the bottleneck is
  established, and both earlier claims were wrong. Detail in [CAPACITY](CAPACITY.md#correction-the-three-path-comparison-never-took-three-paths-2026-12-05).

  **What was wrong.** I first claimed the nginx proxy was the bottleneck, then Modal's concurrency cap. Both rest on a
  three-path comparison that **never took three paths**: all three artifacts record `base http://127.0.0.1:8769`,
  `XOCLIP_LOAD_URL` was never read by the generator, and the "direct" arm was impossible because the generator uses
  `node:http`, which rejects `https:` targets. Three runs of the same proxy produced near-identical numbers, and I read
  that as evidence twice.

  **What is verified.** `max_containers=2` × `max_inputs=4` = **8 concurrent request slots** is a read fact from the live
  deployment. 75 req/s overloaded the tested setup. Which limit binds is **not** established: 8 ÷ 0.112 is an estimate
  from a median `api` phase and completions collected through the drain, not a Little's Law result.

  **What the 50 req/s run actually shows.** 77 successful writes and zero response errors, so completions were not lost
  and writes were not duplicated — but **wall p95 3,887 ms** and a **28 s drain**. The PRD target is 300 ms **end to
  end**, so the 147–150 ms `api` phase does not close it. 50 req/s is a **completed smoke, not a passing profile**.

  **What survives:** browser warm navigation during load was **p75 47 ms** (p95 83, 10 transitions, 0 failures) — a
  genuinely good result, and a different measurement from the API latency gate.

  **Decision:** stop capacity experiments here. Current EU capacity and nginx settings are sufficient for a pilot, and an
  exact saturation number is not needed to ship the VOD path. If real demand later warrants it, change **one** Modal limit
  and check whether sustained throughput moves without worsening pool waits — one variable, and verify the target each
  run actually reached before comparing anything.

  **Generator fixed:** `BASE` now reads `--url`, then `XOCLIP_LOAD_URL`, then the default, and refuses an `https:` target
  with a reason instead of a stack trace. A run must never be labelled with a path it did not take.
- [ ] **R3c. Backlog behaviour proven on a fresh environment; the dashboard half is blocked on R3b.**
  Ran the documented procedure end to end on 2026-12-05: disposable PostgreSQL 17, all 20 migrations, the restricted
  `xoclip_api_test` role with the CI grants, a **freshly recreated database per run** (the harness refuses a populated
  one), and `psycopg 3.3.9` from a throwaway dependency directory.

  | Backlog | Concurrency | Admission p95 | Admissions/s | Status p95 | Peak conns | Recovery | Unexpected statuses |
  | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | 0 | 10 | **155.1 ms** | 80.1 | 71.0 ms | 10 | 25.2 ms | 0 |
  | 10,000 | 10 | **167.1 ms** | 75.5 | 74.7 ms | 10 | 33.0 ms | 0 |
  | 10,000 | 20 | **314.5 ms** | 78.8 | 145.5 ms | 20 | 26.3 ms | 0 |

  **A 10,000-job backlog costs about 12 ms of admission p95** at concurrency 10. Doubling concurrency roughly doubles
  admission and status latency while throughput barely moves, so the limit is in the caller rather than the queue.

  **Replay integrity confirmed directly in the database, not just from harness output.** After the large run:
  **10,200 jobs, 10,201 attempts, 10,200 distinct idempotency keys** — every key mapped to exactly one job, so the 20
  replays created no duplicates. The one job with two attempts is the deliberate lease-expiry replacement
  (`failed` → `running`), which is the recovery path under test, not a duplicate reservation.

  **Still open, and why the box is unchecked:** the task also requires *"browsing and saves keep their R3b budgets"* with
  real browser traffic alongside the synthetic load. R3b is open, so no budgets exist. That half is blocked on R3b, and
  the load generator now has the mixed traffic to serve it.

  **Environment note for the next run:** `python3 -m venv` fails here (`No module named ensurepip`), so dependencies were
  installed with `pip install --target /tmp/xoclip-deps` and used via `PYTHONPATH`.
- [ ] **R3d. Fix only the first measured limit, then rerun the identical profile.** If excess requests dominate, inspect `saas/web/features/staging/hosted-library.ts` and the existing query hooks for polling or redundant reads. If API queueing dominates, review the container and input limits in `saas/workers/modal_api_eu.py` against pool size and the observed database connection budget before changing them. If only clip queue age rises, use `scripts/simulate_recorded_capacity.py` with measured durations and cost to review the recorded worker cap separately. For any change, record the failing target, reproduce it with the existing harness or a focused regression, review the smallest fix, and attach before/after results. Leave capacity beyond the tested profile unverified.

- [ ] **R3d-1. Run the capacity gate three times: prefetch on, off and capped.** Run with
  `scripts/load-generator.mjs` at a **fixed 26 req/s** for 120 s after a 20 s warm-up, authenticated, against the live
  EU default. Achieved 25.7–26.2 req/s in every run with a **0.0000 error rate**, so neither the generator nor the
  upstream was the limit.

  | Profile | calls/nav | wall p50 | wall p95 | `db_pool` p95 | `db_pool` max | `api` p95 |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: |
  | prefetch off | 2.95 | 173 ms | **262 ms** | 41 ms | 82 ms | 113 ms |
  | proposed one | 3.60 | 183 ms | 288 ms | 50 ms | 85 ms | 125 ms |
  | prefetch on (shipped) | 4.90 | 188 ms | **290 ms** | 52 ms | 88 ms | 131 ms |

  **The trade runs opposite to click latency.** At a fixed request budget, calls per navigation decides how many
  navigations the service can carry: **8.81/s with prefetch off, 7.22/s with one, 5.31/s with the shipped three.**
  Speculative prefetch costs **40% of unaffected capacity** and about 28 ms of p95 to buy the 287 ms → 11 ms first
  click. At pilot scale that is a good trade; at S2 scale it is a capacity decision, not a free optimisation.

  **Decision: keep the shipped three-project policy for the pilot, and revisit before wider traffic.** "Proposed one"
  is not implemented in the code and must not be described as current behaviour; it exists so the 82%-of-capacity
  alternative is measured rather than guessed. Choosing it is a product change, not a tuning tweak.

  **Corrected measurements.** An earlier version of this run reported p95 357 ms and a `db_pool` max of 315 ms. Those
  figures were not usable: the generator included warm-up in its results, snapshotted before in-flight requests drained,
  mixed failed responses into the success percentiles, expected every speculative read whether or not ids were supplied,
  and modelled the browser's three sequential warm-ups as three concurrent ones. All five are fixed; the capacity ratios
  survived the correction but the latency figures moved by roughly 20%.

  **Scope, stated plainly: this is an HTTP smoke result, not the capacity gate.** The run used GET templates under one
  token and one workspace. It generates no signed-in session starts, no Favourite writes, no active-job polling and no
  render backlog, and it measures a single account's read path rather than a mixed workload. The table above therefore
  bounds the read path only. R3d-1 stays open for the full mixed workload with synthetic identities, controlled writes,
  concurrent polling and a few instrumented browsers measuring real clicks under load — browser responsiveness under
  server load does not require 100 Chromium instances on one machine, which is what the first pass wrongly assumed.

### Follow-ups outside the rollout checklist

[FOLLOW-UPS.md](FOLLOW-UPS.md) holds findings that surfaced while measuring and are not rollout tasks: the `auth_http`
cost on Usage and Ops, the missing index for the general job list, a redundant and misnamed index, nine never-scanned
indexes, two live journeys with no direct evidence, the prefetch hit rate, and the multi-region change `max_fails=0`
will need. Read it before deciding a measurement is done.

### Route baseline

`saas/web/scripts/route-baseline.mjs`, run as `npm run baseline:routes`, writes
[route-baseline.json](baselines/route-baseline.json). It is the comparison point for later rollout numbers, so a
performance claim cites an artifact instead of numbers retyped from a session.

```
cd saas/web
XOCLIP_BASELINE_SESSION="$(cat /path/to/session.json)" npm run baseline:routes
```

The session goes in the environment, never on the command line and never into Git. The dashboard keeps its Supabase
session in `sessionStorage`, which a persistent Chromium profile does not carry, so a signed-in run seeds it through an
init script. The harness redacts email addresses from captured page text before writing.

It records, per route: time to the reusable shell, whether a loading state appeared, every `/v1` request with its
`Server-Timing` phases, and whether the document was replaced. Client-side loops cover Home → video → Home and the
Creator tab cycle, which is the evidence R4b and R4c are judged on. A route it cannot reach is written as `skipped`
with a reason rather than dropped.

### R4. Keep Home, project clips and Creator tabs usable during navigation

Run R4a against the default and candidate before calling R2 complete. Fix reproduced client issues independently of the routing change, then run R4e against the matched release. **R4 covers browser behaviour; [R5](#r5-remove-the-transport-and-render-overhead-behind-every-request) covers the transport and rendering cost underneath it.** Neither reaches the R4e targets alone: R4 removes reloads and uncached fetches, R5 removes the per-request connection setup, the blocking config round-trip and the empty-shell waterfall. The earlier warm Home ↔ All Videos measurement covers one path; the new acceptance cases cover repeated Home, project detail, and Creator Clips, Setup and Activity.

**Known behavior.** The 8769 default still maps to the older API. On a bootstrap 404, `saas/web/features/staging/hosted-library.ts` waits for the personal-workspace POST before the legacy reads. Creator tab links in `saas/web/features/creators/local-creator-workspace.tsx` use plain anchors and navigate the entire document. This drops the account-scoped React Query cache and repeats session startup, then Creator loading can wait for both workspace and creator list. Setup uses the loaded creator record. Hosted Clips and Activity use the same creator-filtered jobs route. Home and All Videos already use Next Link and offer completed-project pointer/focus prefetch. A click without a cache hit can still wait for project detail before showing clip cards. Time project metadata and first clip cards separately from preview signing and the first decoded frame.

**Patterns to adopt.** [Next.js](https://nextjs.org/docs/app/guides/prefetching) prefetches navigation assets. [TanStack Query](https://tanstack.com/query/latest/docs/framework/react/guides/prefetching) warms the corresponding data cache. [Figma](https://www.figma.com/blog/speeding-up-file-load-times-one-page-at-a-time/) loads the current content first and selectively warms likely destinations. [Linear](https://linear.app/now/rebuilding-delta-sync-read-path) uses a local database with background sync for instant navigation. Use OpusClip as the experience benchmark. Its [public materials](https://www.opus.pro/team-workspace) describe projects and workspaces, and its private loading architecture is unverified. For XOclip, keep the static export and existing in-memory query cache. Revisit durable metadata or a sync service only after measuring the remaining hard-revisit gap. Keep private responses out of shared caches and signed media grants out of durable browser storage.

- [x] **R4a. Capture the route baseline.** Captured with `saas/web/scripts/route-baseline.mjs`
  ([artifact](baselines/route-baseline.json)), signed in as the invited account, on the production export at 8769 with
  the EU upstream default. Hard loads: Home cold and repeat, All Videos, Creators, Usage, Settings profile, Ops
  admission, and a direct completed project. Client-side loops: Home → video → Home (three times) and the Creator tab
  cycle Clips → Setup → Activity → Clips (twice), plus a 390×844 touch pass without hover. Nothing was skipped.

  Shell times were 19–54 ms and every route reached real content. Both loops showed **zero document reloads** across
  6 and 12 visits, with content in 21–39 ms and 2–19 ms, which is the R4b and R4c result recorded as an artifact rather
  than a transcript. Touch tap to clips was **25–34 ms** across runs. Warm Home bootstrap repeated at 162 ms against
  278 ms cold, confirming the cold/warm split R5b showed.

  The capture also exposes `auth_http` as a first-class cost: Usage and Ops took **174 ms and 149 ms** in that phase
  each time, while ordinary reads spent 1 ms in JWT and about 20 ms in SQL. That is the operator/eligibility check, and
  it means those two routes pay a Supabase round-trip that the rest do not. Recorded as a lead for R5d, not a change.

  Empty-account first-run behaviour is **not** covered here: this profile has data. Recorded as open with that reason
  rather than claimed. A separate run with an isolated fixture is the next step if first-run matters.

- [x] **R4b. Preserve the shell and Creator cache.** Replace the Creator tab anchors with Next Link in `saas/web/features/creators/local-creator-workspace.tsx` and the hosted project links in the Activity rows in `saas/web/features/creators/local-creator-setup.tsx`. Keep `id` and `tab` URLs, Back/Forward, keyboard navigation and direct refresh. Render Setup from the existing authorized creator query. Reuse the creator-scoped first-page jobs query from `saas/web/features/staging/hosted-library.ts` across Clips and Activity. Keep scope by account, workspace and creator, and keep known rows during revalidation. Extend the existing hosted browser fixtures to assert zero document reloads, zero repeated config/bootstrap/creator-list reads on a fresh-cache tab switch and zero duplicate creator-scoped jobs requests between Clips and Activity. Preserve empty, failed, and access-denied states.
- [x] **R4c. Put project data ahead of the click where it pays off.** In `saas/web/features/staging/hosted-library.ts`, reuse the exact same detail query key and options for prefetch and rendering. Keep Next Link and the existing pointer/focus affordances in Home and All Videos. Use the authorized list row to render the known project header immediately and hold space for the clip cards. Reuse cached details on return and revalidate behind visible content. If fast-click or touch still misses the targets, test one bounded likely-destination prefetch after the Home cards appear, only if the request-count and load tests show headroom. Keep transcripts, rendering options and video bytes on demand. Check `project-detail.tsx` for the recorded duplicate links calls and coalesce the fallback only if reproduced. With a valid inline preview, pass with zero link reads. An expired or rejected preview starts at most one fallback read for the selected clip per open, with explicit retry on failure. Verify Back/Forward, account switching and an interrupted request.
- [x] **R4c-1. Clear a rejected attachment from the Home composer draft.** Found during R2c. After the composer rejects an attachment ("Upload an MP4 with audio and a readable video length at the declared size." or "That upload expired or was rejected."), the failed item stays in the draft and is resubmitted unless the page is reloaded. During the R2c run this silently resubmitted a dead upload on every retry and cost several attempts before it was noticed. On a rejection or expiry, drop the attachment in `saas/web/features/projects/local-library.tsx` (or wherever the draft is held) and surface the error without a stale item. Verify with a held or rejected upload: retry must send the file once and must not resend a rejected item, and a genuine network retry must still work. Keep the existing retry affordance.
- [x] **R4c-2. Give speculative prefetch a budget and measure what it costs.** R4c added idle prefetch of up to three
  project details, which improved a hover-free click from **287 ms to 11–13 ms**, but raised requested work per page
  from **3 → 6 API calls on Home** and **4 → 7 on All Videos**. Those extra requests overlap, so `3 × 180 ms` is
  cumulative request time, not 540 ms added to page load — that distinction was mis-stated in the first write-up.
  Bound the speculation: allow **one speculative detail request in flight**, not three at once; skip prefetch when
  `navigator.connection.saveData` is true; and keep prefetch **enabled** for touch, since hover and focus never fire
  there and touch is the case the change was introduced for. Then measure on desktop and touch: click-to-clips p75,
  requests per session, how many prefetched details are actually opened, and whether a prefetched request ever delays
  a foreground one. Pass condition: first-click latency stays near the current 11–13 ms, capped requests per page,
  and a stated waste rate for prefetches nobody opens. Do not apply a blanket mobile rule without a touch measurement.

- [x] **R4e-1. Two `creator-preview` cases failed only under the preview server, and the cause was a response header.**
  Investigated and fixed 2026-12-05. **The original description of this task was wrong**, so it is corrected rather than
  worked around.

  I had recorded this as a Studio spec expecting `/projects/` data the static export does not carry. None of that was
  true: `/projects/` **is** in the export, the sample media **is** in the export, and **6 of 8 cases already passed**.
  Adding an export guard would have skipped working tests and hidden a real difference.

  **The failure:** `clip selection controls the playable preview and download` expected the download to be named
  `xoclip-the-mistake-i-kept-making.mp4` and received `xoclip-demo-bounce.mp4`.

  **The cause was the preview server, not the application.** `npm run preview` used `serve`, which sends
  `Content-Disposition: inline; filename="<basename>"`. That header **overrides** an anchor's `download` attribute, so
  the saved filename followed the URL rather than the intended name. nginx on 8769 sends no such header, which is why
  the same suite passed there.

  **Fixed** by replacing `serve` with `scripts/preview-server.mjs`, a small static server that matches nginx: no
  `Content-Disposition`, `trailingSlash` directory routing, real content types, and range requests so video seeking
  behaves the same. `npm run preview` now uses it. Result: **creator-preview 8/8**, up from 6/8.

  **That exposed a genuine layout bug, now fixed too.** With the download cases passing, the empty-account case failed
  on a horizontal-overflow assertion: `documentElement.scrollWidth` was **394px against a 390px viewport**. Measured
  directly, the overflow came from the topbar's "Upload video" action at `right: 394` while the topbar itself ended at
  390 — the label kept its full width and the action could not shrink, so the row ran 4px past the edge. Fixed by letting
  the label truncate (`min-width: 0` plus ellipsis) and holding the action's intrinsic width (`.topbar > a { flex: 0 0
  auto; }`). Re-measured: **390 / 390** at the empty state and after a file is selected.

  **Suite:** `creator-preview` + `hosted-bootstrap` + `hosted-held-responses` → **18/18 passed**.

  **General point worth keeping.** A harness that disagrees with production about response headers produces failures
  that point at the wrong thing. This is the third time in this project a product "regression" turned out to be a harness
  difference — and here the harness was right to complain, because it surfaced a real 4px layout bug underneath.

- [ ] **R4d. Make first use and long-absence returns predictable.** Keep the composer, navigation and new-account controls usable while auth and the first bounded snapshot resolve. Use an authoritative empty state after the response. Existing accounts must issue zero provisioning writes. A new account without a workspace may call the existing idempotent POST once and then retry bootstrap. Confirm with a fresh-account fixture and a genuinely empty authenticated session when available. Run another test with a fresh document and restored auth to model a return after days. Measure session/config, bootstrap and first dashboard content separately. If session/config or the provisioning flow still dominates on the matched release, fix that measured dependency before broadening the bootstrap response.
- [ ] **R4e. Review and verify under navigation and load.** Partly done: the fixture harness is fixed, held-response
  regressions exist for the three changed paths, and the hosted suite passes desktop and mobile. The 100-session rung
  and the p75 targets are **not** verified and stay open.

  **Fixture harness fixed, which unblocked repeatable verification.** The two build modes were previously distinguished
  only by whether the caller happened to source `.env.local` first, so 30 hosted cases failed against a production
  export with "element not found" and read as product regressions twice. `npm run build` now builds production with the
  Supabase values inlined, and `npm run build:fixtures` builds without them so the suites can answer `/staging/config`.
  Verified both ways: the production bundle contains the project URL and the fixtures bundle does not, and the fixtures
  build passes 30/30. `npm run test:e2e:hosted` carries the flags, so the mode no longer depends on a caller's memory.

  **Held-response regressions added** in `e2e/hosted-held-responses.spec.ts`: a held bootstrap, a held library read and
  a held project detail. Each holds one response, asserts the previously usable content stays visible and the document
  is not replaced, then releases it and asserts the fresh data arrives. Verified to actually fail: asserting the
  content disappears while held produced 2 failures, so the suite is a regression test rather than decoration.
  Desktop and mobile both pass 6/6.

  **Full hosted suite:** 48 passed, 2 failed, 246 skipped. Both failures are `creator-preview.spec.ts`, a Studio preview
  case that expects `/projects/` data the static export does not carry, and it was confirmed to fail identically on the
  committed state before this work. Recorded as a pre-existing harness gap with its own task rather than counted as a
  regression: it has no export guard, so it should not run in the exported-build mode.

  **Still open, and the reason this box stays unchecked:** the measured p75 target of under 200 ms to real content on a
  warm same-account transition across the full route matrix, and the 100-active-session rung with a realistic action
  mix and concurrent polling. Both belong with R3a and R3d-1, which define the workload first.

### R5. Remove the transport and render overhead behind every request

R4 removes the *client* causes: hard reloads, missing prefetch, uncached detail. This section records the layer
underneath it, measured on 2026-12-05, because R4 alone cannot reach the target while each request costs more to
transport than to answer.

**Measured, with phases corrected.** `curl`'s timing columns are **cumulative**, so the earlier table overstated the
TLS phase by reporting `time_appconnect`. The real TLS handshake is `time_appconnect - time_connect`. These readings
measure the path to Modal ingress from this workstation, not the browser's behaviour:

| Target | DNS | TCP | TLS (`appconnect − connect`) | TTFB |
| --- | ---: | ---: | ---: | ---: |
| EU canary, `eu-west` | 0.004 s | 0.054 s | **0.057 s** | 0.191 s |
| US default, `us-east` | 0.003 s | 0.121 s | **0.131 s** | 0.418–0.659 s |

One `EXPLAIN (ANALYZE, BUFFERS)` of the workspace jobs list returned **0.126 ms** on a 32-row table with 7 shared
buffers. That proves one query was cheap on this dataset; it does **not** establish API-to-database latency, which
R5d measures properly.

Reusing one connection across five sequential requests dropped each repeat from 0.329 s to **0.085 s** in a direct
`curl` test. That is a potential gain on the probe path only. It does **not** prove the live dashboard opens one TLS
connection per API call, because the browser already uses a single origin and nginx already has upstream keepalive
configured in `deploy/nginx-local-creator.conf`. R5b measures the real behaviour instead of assuming it.

**Two avoidable dependencies.** `browserAuthConfig` in `saas/web/features/staging/browser-auth-config.ts` already
returns inlined values when `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are set. The serving
export contains the **variable names, not the values**, so every first load pays a blocking round-trip for
configuration that could be baked in at build time. Separately, `output: "export"` ships an empty shell, so private
account data cannot arrive with the first byte and every fresh document begins with a client-side request. Subsequent
navigation can still be served from cache — the measured 76 ms repeat project open shows that.

**Benchmark note.** Treat OpusClip as the experience benchmark only. Its private architecture is unverified, so these
notes do **not** attribute its speed to server-rendered data. The published references cited in R4 (Next.js
prefetching, TanStack prefetching, Figma, Linear) describe patterns we can adopt; they are not evidence about
OpusClip.

- [x] **R5a. Inline the browser auth configuration at build time.** Build the export with
  `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` populated, so `browserAuthConfig` returns
  without a request. Acceptance is behavioural: a cache-busted clean load of 8769 shows **zero `/staging/config`
  requests** in the trace and a **successful sign-in**. Whether the variable name survives somewhere in generated
  JavaScript is secondary, since the fallback branch may legitimately remain in the bundle. Keep the endpoint for
  deployments that cannot inline it, and keep using the publishable key only — never the service key.
- [x] **R5b. Measure whether the proxy actually reuses its upstream connection.** The browser already talks to a
  single origin and `deploy/nginx-local-creator.conf` already configures upstream `keepalive`, so "serve the dashboard
  and API from the same origin" is **not** an outstanding change. Measure what the live path actually does before
  changing anything: instrument nginx to count upstream connections and confirms reuse under sequential and concurrent
  dashboard requests, and read the browser trace to see how many connections the page really opens per API call. The
  direct `curl` reuse test shows a gain exists on the probe path; it does not prove the dashboard pays it. Measure
  **Modal cold starts separately from connection setup** so the two are not conflated. Then parallelise any read the
  client still chains needlessly, which is a real finding independent of keepalive. Keep the EU upstream warm
  (`XOCLIP_EU_API_MIN_CONTAINERS=1`, **$8.71 per 30 days**, 29% of the $30 allowance) so a cold container stops
  presenting as random slowness. Pass condition: upstream connections reused across a page's requests, with cold
  starts and connection setup reported as separate numbers.
  **Superseded by R5b-1:** the 0/12 reuse result was taken in the cold window right after a container restart.
  Warm traffic reuses normally (18/20, 42/60) and worker count, not pool size, is the variable.
- [ ] **R5b-1. Blocked on a deployment constraint: `worker_processes` is not in this repository.**
  The measurement is complete and the answer is clear, but the setting **cannot be changed from tracked files**, so this
  task cannot be actioned yet. Recorded as blocked rather than closed.

  **The measurements stand.** Warm sequential reuse (48 requests each): workers=4 **38/48**, workers=6 **36/48**,
  workers=12 **30/48**. Warm mean TTFB over 25 requests: 12 workers **169 ms**, 4 workers **122 ms**, 2 workers
  **119 ms**, 1 worker 124 ms. For 40 requests at 20 parallel: 12 workers **815 ms**, 2 workers **551 ms**.
  `keepalive 4` against `keepalive 32` changed nothing (42/60 both). Two workers was best on both axes.

  **The blocker.** The container is `nginx:alpine` with exactly two mounts:

  ```
  deploy/nginx-local-creator.conf  ->  /etc/nginx/conf.d/default.conf
  saas/web/out                     ->  /usr/share/nginx/html
  ```

  `worker_processes auto` lives in the **image's** `/etc/nginx/nginx.conf`, which nothing in this repository controls. It
  is a **main-context** directive and cannot be overridden from `conf.d/`; a snippet that sets it there is rejected.
  Changing the worker count needs a custom image, a replacement `nginx.conf` mount, or a start flag — each a deployment
  change with its own rollback story, and none within scope of a tuning task.

  **Not applied by hand.** Editing the running container would not survive a restart and would not be reproducible from
  the repository, which is the class of drift this project has already been bitten by twice.

  **Decision for when it is unblocked:** target **2 workers**, best on both warm TTFB (119 ms against 169 ms) and burst
  behaviour (551 ms against 815 ms). Confirm failover and CPU headroom first — two processes must absorb a worker
  restart — and re-measure with the same warm sequential protocol, since these numbers come from loopback synthetic load
  rather than a representative arrival mix.

  **Next concrete action:** choose the delivery mechanism (custom image, mounted `nginx.conf`, or start flag), apply
  `worker_processes 2` through it, re-run the protocol, and record the tradeoff.

- [x] **R5c. Decision: keep the static export. Server rendering is not indicated.**
  Measured 2026-12-05 against the production export on 8769, signed in, EU default. The task set its own condition — if
  the R4e targets pass, record the decision to keep the export — so the decision follows the evidence rather than taste.

  | PRD target | Measured | Result |
  | --- | ---: | --- |
  | Warm transition **p75 under 200 ms** | **50 ms** (p95 60, max 115) | **pass** |
  | Warm interactive API **p95 under 300 ms** | **263 ms** wall (62 ms server phase) | **pass** |

  24 warm same-account transitions across Videos → Favourites → Collections, with **zero failures and zero document
  reloads**. The API figure separates transport from compute: 263 ms wall against 62 ms of `Server-Timing api`, so the
  handler is ~24% of the observed time and **transport remains the dominant term** — which is exactly what R5b-1 and the
  deferred connection-reuse work address, and precisely what server rendering would *not* fix.

  **Why the export stays.** The case for server rendering is first-byte private data, and that remains a real limitation:
  a fresh document cannot carry account data. But every measured navigation after the first is served from cache in
  50 ms, so the limitation applies to the first load only, and the first load is dominated by transport rather than by
  rendering architecture. Moving to server rendering would add a Node runtime and a second deploy target to improve the
  smaller part of a problem whose larger part is already identified and cheaper to fix.

  Revisit only if a future measurement puts warm transitions near the 200 ms target, or if first-load experience for
  new visitors becomes a product priority in its own right.

- [x] **R5d. Verify API-to-database latency.** Verified 2026-12-05 against the live EU default. Supabase project
  region is **`eu-west-1`** and the EU API is pinned `region="eu-west-1"` (`modal_api_eu.py:21`), so compute and database
  are co-located. Pooler is **port 6543 = transaction mode**.

  Warm SQL and checkout, from the committed baseline (26 samples) and re-measured under load:

  | Condition | `db_pool` p50 | `db_pool` p95 | `db_pool` max | `sql` p50 | `sql` p95 |
  | --- | ---: | ---: | ---: | ---: | ---: |
  | idle, baseline | 0 ms | 0 ms | 0 ms | 35 ms | — |
  | 40 req/s, 64 in flight | 0 ms | **38 ms** | 78 ms | 21 ms | 41 ms |
  | 60 req/s, 96 in flight | — | **52 ms** | 125 ms | — | 41 ms |
  | 80 req/s, 96 in flight | — | **52 ms** | 149 ms | — | 42 ms |

  Every run completed with a **0.0000 error rate**, and 80 req/s was the ceiling tested, not a limit found. `sql` p95
  stays flat at 41–42 ms while `db_pool` p95 grows, which is the expected signature of a **2-slot pool per container**
  queueing checkouts rather than the database slowing down.

  **Placement is correct, and moving the database is not indicated.** The 0.126 ms figure this task was written to
  challenge was a single query plan; the path itself is ~20 ms of SQL plus modest checkout queueing at load.

  **`XOCLIP_HOSTED_TRANSACTION_POOLER`.** The repository default is `"0"`, and the deployed value cannot be read from
  here — the connection string lives in a Modal secret. What can be observed: **zero** prepared-statement errors
  (no `DuplicatePreparedStatement`, `prepared statement does not exist`) across roughly 6,000 requests at up to 80 req/s
  against a transaction-mode pooler. If `prepare_threshold` were enabled against port 6543 that class of failure would
  appear, so the deployed path behaves as if it is disabled. Recorded as observed behaviour, not as a read config value.

  **US is not a latency comparison.** The US deployment is 1.7–1.8 s per request, emits no `Server-Timing` at all, and
  returns 404 for bootstrap, so it is running an older build rather than showing a regional penalty. It also has no
  region pin (`modal_api.py:30`) while the database is in `eu-west-1`. Kept as a cold manual fallback per the owner's
  decision; see the rollback note in [HOSTED-STAGING](HOSTED-STAGING.md).

- [ ] **R5e. Re-measure and record the before and after.** Label every figure with the run it came from, since the
  baselines differ in date and conditions: R1a cold Home last byte about 8,110 ms, `/staging/config` 3,449 ms,
  bootstrap 404 in 635 ms, and the separate R5a clean load at 5,933 ms. Compare **the same account and the same
  action** on the default and the candidate. Report four numbers separately rather than as a sum: time to cards or
  controls, API response time, request duration, and first decoded frame. Do not total the API durations — some start
  independently (usage) and some gate others (workspace POST before jobs), so a sum describes neither path. Note where
  each figure came from: browser Resource Timing for the page, `Server-Timing` phases for the API, and `curl` only for
  the transport probe, with cumulative columns converted to phases (`TLS = appconnect − connect`). State clearly
  which improvements came from R4 (client behaviour) and which from R5 (transport and rendering), so a later reader
  can tell them apart.

### After the responsiveness pilot rollout

- [ ] **Finish verification on existing pilot workflows.** Use existing records for [Creator Activity](#creator-activity-from-recorded-jobs) and a second workspace for isolation. Review [Profile and Processing Usage](#phases-2-and-3--learn-then-expand) with the signed-in owner. Reconcile [AI Settings](#b1-ai-selection-and-usage-parity) against shipped NVIDIA discovery, candidate testing and saved-default evidence. Keep any unverified role, workflow or second-provider check open in its owning section.
- [ ] **Resume the next product slice after the pilot checks.** Follow [03a–03c](ROADMAP.md#03--twitch-recording-to-playable-clips) and [recorded pilot and links](#b-recorded-pilot-and-links). Reuse the shipped preview and selected-range worker preparation. Start by connecting one public Twitch VOD and range from the existing Home composer to the existing admission and job flow. Verify playable output, one reservation on replay and accurate charged duration before expanding guest and Creator Clips paths.

## DG6 + DG7 verification · 2026-12-13

Run in the `clip/saas-foundation` worktree. Commands, results and the environment, so the next agent can reproduce rather
than trust.

**DG6.1 — editor layout.** `saas/web/e2e/editor-layout.spec.ts`, 4 tests, both sizes:

```
XOCLIP_TEST_CLOUD_LIBRARY=1 XOCLIP_TEST_HOSTED_HOME=1 \
  XOCLIP_WEB_TEST_URL=http://127.0.0.1:3101 npx playwright test editor-layout --project=desktop --workers=1
  4 passed
```

| | 1280x900 | 1024x768 |
|---|---|---|
| stage width, before | 314 | 268 |
| stage width, after | **344** | **294** |
| overflow / panels / rail / timeline / actions | all pass | all pass |

The picture is sized by `height: 68vh` x `aspect-ratio: 9/16`; its width FOLLOWS. The panel was never the constraint — 626px
of stage column was available at 1024 while 268 was used. Also fixed: the editor and the clip dialog were both
`dialog[open]` (two modals, two focus traps).

**DG6.2 — timings.** `node saas/web/scripts/editor-timing.mjs --url http://127.0.0.1:8769 --runs 5`, build `6f7ca53`:

```
534 requests, 0 failed
click-to-project       n=5  p50= 75  p75= 76  p95= 96     target <200 warm   MET
click-to-first-frame   n=5  p50=715  p75=755  p95=786     target <800 cold   MET (by 45 ms)
edit-to-visible-frame  n=5  p50=213  p75=225  p95=229
seek-to-frame          n=5  p50= 53  p75= 58  p95= 68
export-acceptance      n=5  p50=733  p75=740  p95=837
render                 n=5  p50=2733 p75=2737 p95=2754
download               n=5  p50=753  p75=809  p95=832
```

**DG7.1 — live pipeline.** `XOCLIP_LIVE=1 XOCLIP_BASELINE_SESSION=... XOCLIP_WEB_TEST_URL=http://127.0.0.1:8769 \
npx playwright test pipeline-regression --project=desktop --workers=1`. All stages pass; 0 console errors, 0 failed requests:

```
authenticated, file staged, upload 201, parts sent, finalized,
job 202, clip ready, quick edit, full editor, save 201,
survived reload, export 202, render done, download 206 (ftyp), plays
```

It found a production bug: every upload failed at `finalize` with
`psycopg.errors.InsufficientPrivilege: permission denied for table upload_sessions`, because the API role had SELECT and
INSERT and never UPDATE. Fixed by `saas/data/migrations/0044_upload_sessions_update_grant.sql`. The unit tests could not
have seen it: they build the schema as the OWNER and the local run uses SQLite, which has no table grants.

**DG7.1 upload note (10 December) — retired.** Reproduced with a file of exactly 51,828,336 bytes: four parts at 16 MB, all
200, finalize 200, one job, done with 2 clips. No failure, so nothing was left to capture.

**DG7.2 — ranking and feedback, measured against the live database.**

```
prompt version   events  artifacts  unscored
recorded-v4         366         50         0
recorded-v3          28          5         0
(null = fallback)    35         35        18   "Picked by loudness because the AI was unavailable"

outcome kind      rows
opened             230
impression         150
exported            43
download_requested   6
published            0   <- declared, never recorded

transcripts: 54 rows, 50 with words (92.6%), all 50 with a coverage window.
             the 4 without words are 2-byte failed attempts, not coverage gaps.
```

Three findings, left open on purpose:

- `published` is in `OUTCOME_KINDS` and `EVALUATED_KINDS` but nothing inserts it. Needs a publishing action to attach to.
- `score_version` has a column, a computing function with no callers, and no place in the INSERT. 429/429 NULL.
- `scored_at` is 0/90 — **not** a code gap. `selection_prompt` is set on 55 rows and they are assigned in the same
  statement, so the running code is not this code: `xoclip-recorded-worker` was deployed 2026-12-07 00:16, the line dates
  from 2026-12-11 22:52. The fix is `modal deploy`, not a patch, and that is an owner release decision.

**Not verified, and recorded as such:** part-level upload resume (no part ever failed); partial output and retention (read
from code, not exercised); keyboard navigation through the editor after the dialog change.

**Fixture/production discipline.** Running `npm run build:fixtures` leaves the fixture bundle in `saas/web/out` while nginx
serves it. Rebuild production (`npm run build`) and `docker restart xoclip-creator-local` afterwards — the restart is
required, the rebuild alone leaves 8769 at 403.

## Cloud dashboard cutover

Use the [route and control audit](CLOUD-FRONTEND-AUDIT.md) as the current inventory. Port 8769 serves the dashboard and proxies its relative cloud requests to the API-only Modal deployment. Deploy the same frontend to the brand domain when it is ready, with that domain’s Supabase return URL and R2 upload origin. Build and verify cloud behavior without any request to Studio.

- [x] Deploy FastAPI and both workers to `xoclip-cloud-api` without dashboard assets. Start and reload the 8769 nginx preview against the new upstream, run the hosted Python and 8769 browser suites, and confirm the API serves no dashboard routes. Verified private R2 media and both worker claims with the scoped cloud roles.
- [x] Confirm no jobs or remakes were active, stop the old dashboard deployment, and repeat the local route and auth probes. Old Home returned HTTP 404. Home, Videos, Usage, Google callback and Ops on 8769 returned HTTP 200. Protected calls still returned HTTP 401 without a session.
- [x] Inventory all 15 App Router routes and compare Studio and hosted requests, including direct links and browser-only controls. [Audit](CLOUD-FRONTEND-AUDIT.md)
- [x] Connect the 8769 dashboard shell and All Videos to the shared Supabase Google session and hosted FastAPI. Reuse the current Grid/List and Clip Dialog. Test callback exchange, reload, sign-out, an empty account, an account with clips, playback, download and cross-account denial with browser fixtures. Verify membership checks with the hosted API and isolated PostgreSQL tests.
- [x] Use the 8769 dashboard shell for the cloud-connected screens on the hosted export. Verify the sidebar, mobile drawer, Settings entry and Google return path. Both exports passed the same 20 Chromium fixture cases covering Home, the Google return, upload resume, Usage and the saved library.
- [x] Verify the live shell after the Modal v16 rollout. Home, All Videos, Profile, Usage and the Google return route serve the shared shell at both origins. The profile API returned 401 without a session on both origins.
- [ ] Complete a real Google sign-in on 8769 with the invited pilot account. Open a saved hosted video, play and download a clip, and use the second invited account to confirm it cannot see the first account's job. The live redirect reached Google account selection. Account selection and private media checks require an invited Google session.
- [x] Save Quick Edit layout to the revisioned clip document. Type checking and 44 project test files passed. The served build on port 8769 passed browser fixture checks for preview, Edit view, reload, competing tabs and idempotent retry, with no Quick Edit render request. See [DG1.2 layout](research/DEBUG-GOALS.md#dg12--make-apply-work).
- [ ] Confirm DG1.2 layout on an authenticated clip on port 8769. The available browser opened signed out. Wait for owner confirmation before moving to trim and captions.
- [ ] Add verified email sign-in and recovery. Verify callbacks, expired sessions, sign-out, pilot invites, and two-account isolation.
- [ ] Cut Home, All Videos, Profile, Usage and the Clip Dialog over to their hosted reads and writes. The hosted MP4-to-clip path is already verified. Fill the missing library actions, editing and usage capabilities from the audit. Verify the cloud-connected screens make no requests to Studio.
- [ ] Add workspace-scoped hosted creator storage, channels, settings and activity. Connect the existing creator picker, Clips and Setup controls. Verify saved fields round-trip and foreign workspaces cannot read or edit them.
- [ ] Connect the existing recorded link composer to supported hosted sources. Verify authorization, duration accounting, idempotency and job results before enabling each platform.
- [ ] Connect Live to hosted sessions and the worker-enforced 600-second daily allowance. Verify monitoring, reconnects, start, stop, manual clips and automatic rules before enabling them.
- [ ] Connect Settings, posting, notifications and operator tools. Replace device-specific settings with their supported cloud equivalents and review any change in behavior with the owner.
- [ ] Build the one-time snapshot import. Provide a dry-run command with an explicit source snapshot, destination workspace and manifest. Require an explicit apply option before cloud writes. Import selected creators, settings, test videos and available clips through authorized cloud paths. Verify repeated imports, conflict reports, workspace isolation, counts and playback. Retain the source backup.
- [ ] Remove the mode flags, Studio proxy and legacy links after replacements pass. Test Google and email accounts, upload, replay, clip actions, creator settings and monitoring on desktop and phone with port 8768 stopped in a controlled check. Keep rollback on a known-good cloud release. Retire the Studio service after owner approval and verified import.

### Hosted Creators rollout

- [x] Trace the existing screens. The creator provider lists and creates through Studio `/api/creators`. Setup saves and deletes through the per-creator Studio route. Live and avatar reads also depend on Studio. Use the existing Next.js picker, workspace tabs and Setup screen.
- [x] **Profiles and recorded defaults.** Add a workspace-owned creator table in the next migration. Add bearer-authenticated FastAPI list, create, read and patch endpoints under `/v1/workspaces/{workspace_id}/creators`. Validate names and recorded clip options, preserve omitted fields on updates, and keep defaults explicit. Allow members to read and restrict writes to workspace owners. Verify multiple creators with the same display name, round-trips, invalid inputs, and foreign workspace denial on disposable PostgreSQL.
- [x] Apply migration 0014 to the pilot database. Confirm the API can read, insert and edit name/defaults and that direct authenticated reads and changes to workspace ownership are denied.
- [x] **Creator navigation and Setup.** Connected `/creators/` to the authorized workspace, with create and recorded defaults in the existing form. Desktop and mobile Chromium verified save and reload without Studio requests. All 24 hosted browser fixtures passed. Deployed on 8769 and verified page 200, anonymous API 401 and off-origin PATCH 403.
- [ ] Verify a signed-in pilot profile on 8769. Channels, Live, posting and facecam fields await their hosted contracts.
- [x] **Recorded job attribution.** Added migration 0015 with a workspace-bound creator reference and an effective-options snapshot. The existing composer submits `creator_id` and recorded `options` to `POST /v1/workspaces/{workspace_id}/jobs`. Creator Clips reads `GET /v1/workspaces/{workspace_id}/jobs?creator_id=…` and opens the existing project screen. All Videos retains unassigned jobs. Creator Clips requests ten projects per page.
  - [x] Run the hosted integration suite on disposable PostgreSQL 17. Re-run `tests/test_hosted_artifacts.py` against a fresh database and confirm that the worker receives the saved style and the per-job clip count, and the creator filter returns the matching job.
  - [x] Build the shared Next.js export and run the hosted Home and cloud library Playwright suites. All 18 desktop and mobile cases passed, including choosing a creator, changing the requested clip count, recovering an interrupted upload and opening the project from Creator Clips.
  - [x] Apply migration 0015 and verify the new columns and grants. Roll out Modal API and worker at `ca2ed63`, confirm the creator query in OpenAPI and health, then install the shared export on 8769. The creator job route returned 401 without auth.
  - [ ] Submit an MP4 with an invited account and verify allowance tracking and unassigned uploads.
- [x] **Creator Clips layout.** Use the existing Next.js composer, Grid/List, filters, sorting and project cards with the hosted creator job feed. Lock the composer to the current creator. Submit through the existing R2 upload and FastAPI admission flow and use the same project detail and clip dialog as All Videos. Append older results through the creator-scoped cursor. Filters and sorting apply to loaded results.
  - [x] Run the Creator Clips desktop and mobile fixtures against the deployed 8769 export. Both passed, including visibility of Upload video and the mocked upload and project flow.
  - [x] The owner confirmed Creator Clips uploads worked on 8769 for both an invited test account and the admin account.
  - [ ] Correlate a completed Creator Clips upload with a Modal attempt, confirm the same project in both views, and verify playback/download and usage on that upload.
- [ ] **Channels and imports.** Verify supported platform identities and channel ownership, then connect recorded source preview and import one platform at a time. Test usage accounting and replay before enabling each platform. Start with the [recorded-link slice](RECORDED-PILOT.md#first-hosted-recorded-link-slice). Keep Live on its separate worker and allowance checklist.

### Library loading and editor design

Use the existing design on 8769 as the baseline. Keep the left sidebar, Grid/List preference, video cards, vertical clip cards, clip dialog and current control positions. New states should fit inside those surfaces. At narrow widths, keep the clip preview and playback controls above the editor fields. Preserve keyboard focus when a background refresh or remake replaces data.

| Surface or state | Proposed behavior |
|---|---|
| All Videos, first visit or refresh | Render the sidebar, page heading and filters immediately. During session restoration and the first list request, show accessible placeholders with the same card dimensions as the saved layout. Show titles and status as soon as the first page arrives. Fill covers independently and lazy-load below the fold. |
| Saved list refresh | Keep already authorized, loaded cards visible during background refresh. Use a small status message for a slow or failed refresh and an inline retry. Show “No videos yet” only after the API confirms an empty result. If the session is missing, show the existing Google sign-in. Clear cached private data when the session or workspace changes. |
| Video with generated clips | Render the project heading and clip card placeholders immediately when opening a project or refreshing its link. Return source metadata and the first clip cards in one authorized response. Keep playback and download links on demand. |
| Favourites and Collections | Keep tab and card layouts. Reuse summaries already loaded for the current workspace and fetch missing summaries in a bounded request. Show partial results and retry individual failures. Keep saved items outside the current page addressable by ID. |
| Clip editor and usage | Keep the preview playing during metadata loads and remakes. Show timing/layout/captions as render-affecting controls, and keep post text and library actions in their existing areas. Once the quota rule is approved, show the estimated render charge and remaining balance beside Save and re-make. Keep plain text status for queued, processing, ready and failed states. |
| Sano | Use the mascot only as an optional companion to actual generation or remake status after the artwork is approved. Use a still pose for reduced motion. Ordinary library loads use card placeholders. |

#### Request sequence and acceptance checks

- [x] Trace today's refresh path through the app and measure a read-only 8769 sample. Three `curl` samples took about 1 ms for Videos HTML. The first public auth-config GET took 4.65 s, then two requests took 0.54 and 0.66 s. Three anonymous profile probes took 0.55–0.64 s and returned 401. These are endpoint observations. Signed-in first-card and first-clip timings remain unmeasured.
- [x] Record a warm signed-in baseline on 8769 before the navigation fix. Three browser refreshes showed the first video title in 2.02–2.30 s and its cover by 2.12–2.44 s. Opening a project from the list took 1.56 s to the first clip title. Three project refreshes showed the first clip title in 2.08–2.24 s and its cover by 2.19–2.35 s. The first decoded preview frame was observed in 1.43–2.18 s across three clip opens. These observations include browser automation overhead. The earlier 900 ms fixture provides a simulated slow response sample.
- [ ] Measure a controlled signed-in first request after API idle and a throttled live browser run. Use only durations, statuses and route templates in the timing log.
- [x] Inline the public Supabase URL and publishable key in the 8769 export. The session and Ops use the shared loader and fall back to `/staging/config` on builds without both values. The configured browser starts the Google authorization flow with the exact loopback callback and zero config fetches. Browser fixtures checked callback exchange, sign-out and cross-account behavior.
- [x] In `hosted-library.ts`, expose the authorized workspace as soon as personal workspace lookup completes. A direct project link loads the selected project's details and clips without requesting recent videos or processing usage. Desktop and mobile refresh tests keep the recent response blocked and confirm it is never requested during the project view.
- [x] Add an authenticated project-detail response in `saas/api/jobs.py`. `GET /v1/workspaces/{workspace_id}/jobs/{job_id}/detail` returns the authorized job and clip card metadata together for a finished job. Pending or stopped jobs return their current status and an empty clip list. The response is private and uses `no-store`. Keep the separate card refresh after a remake and request a clip’s playback and download links on demand.
- [x] Add placeholders using the existing grid and list card sizes in `local-videos.tsx` and `project-detail.tsx`. With the detail response held, desktop and mobile 8769 Chromium fixtures showed the clip placeholders. Across a direct open and one hard refresh they observed two detail reads total, zero separate summary and clip-list reads, zero recent-library reads, and zero playback link reads before a clip was opened. The hosted suites also covered pending jobs, workspace denial, paging, remake refresh, playback and download.
- [x] Keep Back to All Videos inside the current dashboard document. When the library was already loaded, this preserves its workspace-scoped cards. A direct project link still loads the library after returning. The regression test compares the browser navigation time origin and exercises browser history. The signed-in return sample took 2.91 s before the change and 0.19–0.21 s over three returns after the rebuild.
- [ ] Dedupe same-workspace reads across navigation, revalidate in the background, and keep private responses out of shared caches. Use an account/workspace-scoped in-memory cache first. Consider persistence across hard reload only if the measured path still needs it. Never reuse expired signed media links. Ensure sign-out or access denial clears visible private data.
- [ ] In `hosted-marks.ts`, reuse existing results and replace per-job lookups for saved items with a paginated, workspace-scoped summary read if the baseline shows it is needed. Defer marks, usage and editor options when they are outside the current screen's critical path.
- [ ] Verify desktop and phone with a populated account, empty account, sign-out or switch, slow network, expired links, failed request and retry. Confirm a direct project refresh makes no recent-list request before the first clip cards, and no MP4 starts fetching before playback is requested. Compare signed-in timings against the baseline. Initial goals are a warm first video title within 2 seconds and first clip title within 2 seconds of opening an existing project. Treat these as review targets and report cold-start samples separately.

### Home and All Videos parity repair

- [x] Trace the six owner screenshots against the migrated Next.js routes. On the combined build, Home chooses the Studio composer first. Its unassigned submission opens the bare Videos URL. Videos chooses the hosted adapter first and reads a different job store. The cloud upload box is a fresh composer.
- [x] Trace the cloud upload error through the preview access log. Upload creation returned 201. Two first-part signing requests returned 200 without a subsequent finalize request. An earlier signing request returned 502. The next operation after successful signing is a browser PUT directly to private R2.
- [x] Add the numeric loopback origin to the private bucket's PUT rule and verify in Chromium. A real signed part returned 200 and R2 listed 4,194,304 bytes. The isolated test upload was aborted after verification. An older preview 502 logged an unreachable upstream during signing, before R2 transfer.
- [ ] Verify finalize, admission and a finished clip in one uninterrupted run through the live pilot account on 8769. The browser regression below uses fixture API responses.
- [x] Connect the shared Home composer to the hosted library on 8769. Desktop and mobile Chromium verified that a failed part retries the same upload, finalizes once, admits once, opens the returned job, and restores it after reload. The selected job opens above the library without the second upload form.
- [ ] Review presentation parity with the owner, including the Home activity panels and creator navigation. Hosted Home currently displays recent workspace jobs.
- [ ] Map every creator and Options field to a persisted workspace setting or job input and verify the worker actually uses the submitted values. Verify recorded links and creator attribution. Compare against the migrated composer and the reference HTML.
- [ ] Supply source thumbnails, duration, clip counts, scores and clip media to the existing cards and project results. Wire Favourites, Collections, selection, editing and posting to authorized operations. Verify the buttons, icons, layouts and persistence against the screenshot references before owner review.

### Published clip metadata and project view

- [x] Batch 1 stores the rendered MP4 and JPEG under the same attempt prefix. The worker commits their metadata with the completed attempt. Migration 0008 adds nullable fields for pre-existing rows. FastAPI checks workspace membership before signing JPEG or MP4 access. Only the object key is durable. Signed links expire after 300 seconds.
- [x] Both job stores render the project summary, clip cards and clip dialog from the shared React project view. Check the real score and cover, copy the complete post, download directly from the card, open the editor and inspect the pending actions. Test a retry, old-format clip and foreign workspace as well.
- [x] Prepare the hosted export from commit `6f1bd12` with only the hosted pilot flag enabled. The production build and TypeScript check passed. Run `e2e/hosted-home.spec.ts` and `e2e/cloud-library.spec.ts` against the isolated export with both hosted test switches enabled. All 16 desktop/mobile fixture cases passed. Live preflight through the staging API database role found 18 existing artifacts, the eight original columns and zero active jobs. Recheck the queue and schema after migration-owner authorization.
- [x] Apply 0008, deploy the matching API, worker and HTTPS export and run a synthetic generation. Verified private assets and stored fields on 8769 and HTTPS with replayed API responses. See the [dated rollout evidence](PROGRESS.md#cloud-cutover-verification). Rollback uses the prior application revision with the additive schema retained.
- [x] Restore covers for the 18 published clips from before 0008. Match each MP4 to its completed job and attempt, confirm the stored ETag and size, and take a frame at the smaller of 1.2 seconds and half the clip duration. Verify each private JPEG in R2 before setting the missing `thumbnail_key` on the matching artifact. The final Supabase check found 19 covers across 19 published clips in 10 jobs.
- [x] Verify private media for job `043b2493-bde7-4c9e-8802-240cd4498640`, attempt `3f0a2aba-c2c9-4278-aa51-b7aede5836b1`. Its signed R2 response returned the expected JPEG content type and byte markers. The MP4 returned HTTP 206 with inline and attachment dispositions. On 8769, the library returned HTTP 200 and the clips route rejected an anonymous request with HTTP 401. The desktop and mobile cloud-library fixtures passed.
- [x] Owner confirmed the restored covers are visible on 8769.
- [ ] Open job `043b2493-bde7-4c9e-8802-240cd4498640` from All Videos with an invited Google session on 8769. Confirm the cover, playback, download and available copy text in the shared project and clip views.
- [ ] Verify a new clip in a personal Google session and confirm a model-selected run with generated description and tags.

#### Batch 2 and Batch 3 FastAPI contract

All paths below start with `/v1/workspaces/{workspace_id}`. Read the user from the verified bearer token and scope every referenced job, clip, collection, account and creator to that workspace.

- [x] Implement the first four library routes below in FastAPI and migration 0009. Library writes return the current personal library. Use a UUID for `job` items and `<job UUID>.<clip ID>` for `clip` items. Verify idempotent item writes, foreign media rejection, isolation between two members of one workspace, and preservation of media on collection deletion.
- [x] Apply migration 0009 in staging Supabase. Confirm the API role has collection and item grants, the worker cannot add items, and the direct authenticated role cannot read items.
- [x] Connect the existing library tabs, project cards and clip dialog. On the combined 8769 build, verify Grid/List, saved videos outside the recent page, creation from the clip dialog, rename, reopen, remove, delete, and fixture account isolation.
- [x] Deploy the matching API and hosted-only export. Modal staging v15 serves the Videos page and assets with HTTP 200. Anonymous library reads and writes return 401 through HTTPS and 8769. The 8769 proxy returns 403 to a write from a foreign origin. During the rolling update the first new-route probe returned 404. The next probe passed after routing switched to the new release.
- [ ] Review Favourites and Collections with an invited Google session on 8769 before starting Remake. Save a video, create a collection from the clip dialog, reload and reopen the saved clip. Confirm a second account sees its own library.

| Batch | Method and path | UI behavior |
|---|---|---|
| 2 | GET /library | Return favourites, collections and saved project/clip references. |
| 2 | PUT, DELETE /favourites/{kind}/{item_id} | Save or remove a favourite. Clip references must include their job ID. |
| 2 | POST /collections · PATCH, DELETE /collections/{collection_id} | Create, rename or delete a collection. |
| 2 | PUT, DELETE /collections/{collection_id}/items/{kind}/{item_id} | Add or remove a job or a job-qualified clip reference. |
| 2 | GET /clip-options | Return supported styles, layouts, timing and facecam settings. |
| 2 | POST /jobs/{job_id}/clips/{clip_id}/remakes | Validate timing, text, captions and layout. Reserve a revision using an idempotency key and enqueue rendering. |
| 2 | GET /jobs/{job_id}/clips/{clip_id}/remakes/{remake_id} | Poll revision status. Keep the prior playable revision until replacement MP4 and cover are both committed. |
| 3 | GET /social-accounts · DELETE /social-accounts/{account_id} | List connected posting destinations or disconnect one. |
| 3 | POST /social-accounts/{provider}/connect · GET /social-accounts/{provider}/callback | Start OAuth and bind the provider callback to the initiating user and workspace with verified state. |
| 3 | POST, GET /jobs/{job_id}/clips/{clip_id}/posts | Post now or enqueue per selected account with an idempotency key. Read delivery status and errors per destination. |
| 3 | GET /posts · PATCH, DELETE /posts/{post_id} | View the queue, reschedule or cancel pending delivery. |
| 3 | GET, POST /creators · GET, PATCH, DELETE /creators/{creator_id} | Populate the picker and maintain creator-specific channels and defaults. |
| 3 | POST /sources/links/preview · POST /sources/links | Validate a supported recorded link, preview it and import a durable source. Enforce duration and workspace limits. |
| 3 | POST /jobs (extend existing route) | Admit an upload or imported source with optional creator ID and validated per-job options. Persist effective options for the worker. |

#### Hosted recorded transcripts

- [x] Persist word-level source timestamps from the completed worker attempt, with a private R2 object and a scoped Supabase reference. Verify a completed zero-clip job can read its transcript, a second workspace cannot, and a deleted project or a job without a saved transcript returns 404.
- [x] Verify desktop and phone can open the transcript on demand and seek the source from a timestamp even when the project has zero clips.
- [x] Apply migration `0020_recorded_transcripts.sql` and verify the split read and write policies. Release Modal v23 and the matching 8769 dashboard. The transcript route returned 401 without a session both directly and through 8769. Preserve the additive migration during rollback.
- [x] Verify one signed-in hosted job publishes its transcript and that the video seeks using the private source URL. The v24 job saved 122 words and a transcript cue moved the source preview to 13.78 seconds. [Hosted evidence](PROGRESS.md#recorded-transcript-verification)
- [ ] Verify that a signed-in user from another workspace receives 404 for the same hosted transcript. Use the v24 smoke job without submitting more media. Workspace isolation passed in the disposable Postgres suite.

#### Recorded clip trim and remake

- [x] Validate an edit at centisecond precision using the existing editor limits of 3–180 seconds, 60 hook characters, 100 title characters and 2,000 description characters. Recheck the end against the measured original source duration. Render from the original MP4 into private scratch space with the shared Studio renderer. `python tests/test_hosted_remake.py` rendered five- and three-second outputs with FFmpeg, verified the JPEG cover and timing with fixture speech recognition, and confirmed the input bytes were preserved.
- [x] Add migration 0010 and the workspace-scoped remake create/status API. Verify normalized idempotent retries, conflicting edits, one active revision per clip, the daily limit with `Retry-After`, workspace isolation and unchanged original clip links while a remake is queued. A queued remake counts toward the shared active-job limit.
- [x] Apply migration 0010 in hosted staging. Verify API insertion, worker lease and publish grants, and denial of direct authenticated reads.
- [x] Connect renderer execution to a renewable lease and the recovery dispatcher. Stage the original source by its saved R2 key, ETag and size. Upload the replacement video and cover to revision-specific keys and switch the clip record in one transaction. A simulated cover failure kept the old video and cover visible. A new successful request published the pair with the original clip ID.
- [x] Connect the existing clip editor and its status feedback on 8769. Chromium fixture tests passed extension, pending playback, resume after reload and switching to the published video. Existing copy, download and collection checks passed.
- [x] Verify a real replacement on Modal v17 with a synthetic account. Job `e4aff15a-4643-4b8e-b601-dce05fcaa8f5`, attempt `b6d9b8d4-d801-46bd-96fa-55596981772c`, remake `fd3d4ffa-8ae5-4425-94c2-1060d6427a8e` extended the end from 15.36 to 16.00 seconds. The R2 preview returned 206, the JPEG returned 200 and the MP4 download matched the recorded size of 4,765,873 bytes. The old signed preview also returned 206.
- [x] Rerun the remake regression against an isolated production export on desktop and mobile. Both cloud-library Chromium cases passed. The fixture changed the end from 5 to 7 seconds, kept the original preview URL while pending, resumed after reload, and switched to the replacement with the updated end timestamp. The Docker renderer test passed extension, trim, timed captions, JPEG output and original source preservation. On 8769, anonymous requests for clip links and remake status returned 401.
- [x] Verify a live remake submitted by the owner from the signed-in 8769 dashboard. On 2026-12-02, job `9a0ac023-6c27-4452-9b48-1135b7e22bc3`, attempt `ad6256e3-a938-4ae9-9afb-ea0dc3aef158`, clip `clip05`, remake `c87ab585-c6c2-443a-a126-555377fd45d1` returned HTTP 202. Modal logged admission, dispatch, claim, source staging and completion with `status=done`. It took 25 seconds from admission to completion and 20 seconds from worker claim to completion, using log timestamps rounded to seconds. The browser polled status and refreshed clip metadata and media links after completion with HTTP 200.
- [x] Record the owner’s confirmation that the replacement works in the signed-in 8769 dashboard.
- [x] Verify a completed download of that replacement. The API issued the signed link and the owner confirmed the replacement MP4 downloaded successfully on 8769.
- [x] Reserve whole seconds for accepted remakes in the existing account allowance. Use `ceil(end − start)` for the replacement range. Store one reservation per remake in a table independent of media records. Keep accepted reservations through failure and worker retry. Earlier remakes stay uncharged.
- [x] Verify shared source and remake usage, replay, rejection, account isolation, UTC rollover and the admin exemption on disposable PostgreSQL.
- [x] Show the estimated charge and available time beside the existing Save and re-make button. Verify the estimate follows timing edits and refreshes the balance after admission.
- [x] Apply migration 0011 in the pilot Supabase project before deploying backend code. Grant SELECT and INSERT on `xoclip.remake_usage` to `xoclip_stage_api`. Verified that the worker and direct authenticated role cannot read it, the API role cannot update it, and there are no historical reservations.
- [x] Deploy Modal API v3 tagged `remake-allowance` and rebuild 8769. The health check passed, the Videos and Usage pages returned 200, and anonymous processing-usage requests through both origins returned 401. On disposable PostgreSQL, 36 hosted checks passed and a rolled-back deletion probe preserved the reservation. Both Next.js builds and all 24 desktop and mobile fixtures passed.
- [x] The owner confirmed on regular invited accounts that an accepted remake deducts the estimated time once. The hosted regression separately verifies replay and cross-workspace accounting.

For rollback, retain migration 0011 and its reservations. Pause new admissions before restoring an earlier API if the rollback must preserve allowance enforcement. The earlier API cannot read or reserve remake seconds.

#### Delete a hosted video

- [x] Apply migration 0013 and scope UPDATE on job `deleted_at` to the hosted API role. Verify the owner can repeat deletion, foreign accounts cannot delete, old project and clip reads return 404, and usage remains intact. Disposable PostgreSQL hosted suite passed 38 checks.
- [x] Verify desktop and phone can undo before the DELETE request and see the project stay deleted after reload when the toast expires.
- [x] The owner confirmed Delete video works on 8769 with a regular invited account. Private source and clip objects remain in R2. Existing signed links can work until expiry. Rollback must retain the visibility filter for deleted projects.

#### Delete an individual hosted clip

- [x] Apply migration 0012 and scope UPDATE on `deleted_at` to the hosted API role. Only a workspace owner can delete a clip. Serialize deletion with remake admission and saved clip writes. Keep usage and the source.
- [x] Verify on disposable PostgreSQL that repeat deletion is safe, a foreign workspace cannot delete a clip, existing saved references are removed, and the deleted clip cannot receive new media links. Another clip and usage stay available.
- [x] Verify on desktop and phone that Undo restores the card before any DELETE request and letting the eight-second toast expire saves the deletion across reload.
- [x] The owner confirmed that All Videos loads and Delete clip and Undo work in the signed-in 8769 dashboard. The delete preserves private R2 objects. Already issued links can work until their five-minute expiry. R2 purge, whole-video delete and bulk delete need separate verification.

Keep migration 0012 and deploy a version that filters `deleted_at` on rollback. Earlier versions can expose deleted clips.

#### Save post text without rendering

- [x] Add a workspace-authorized clip details PATCH. Limit it to title and description, reject edits while a remake is active, and check that media and usage are preserved.
- [x] Add Save details beside the existing post fields. Verify the new text updates the card and survives reload while leaving the preview source intact.
- [x] Apply the hosted grant `GRANT UPDATE (title, description) ON xoclip.clip_artifacts TO xoclip_stage_api`. Verified the runtime API can update both columns and cannot change the media key. The direct authenticated role cannot update the title.
- [x] Deploy Modal API v5 tagged `clip-details` and rebuild 8769. The old API container returned 404 during the rolling rollout and was drained gracefully. After the proxy reloaded, the Videos page returned 200, an unauthenticated same-origin PATCH returned 401, and an off-origin PATCH returned 403. All 36 hosted checks and 24 desktop and mobile fixtures passed.
- [x] The owner confirmed Save details works on 8769 with a regular invited account.

#### Remake gateway and storage retry

The 2026-12-02 incident affected job `9a0ac023-6c27-4452-9b48-1135b7e22bc3`, attempt `ad6256e3-a938-4ae9-9afb-ea0dc3aef158`. The 7-second trim of `clip02` published as remake `5a0ce8d7-db12-402e-b75b-8efd89889968`. At 18:57 CET nginx logged unreachable upstream hosts for remake status, editor options and media links. The follow-up POST timed out. Modal had no matching admission and Supabase showed no new remake or reservation. A separate `clip01` remake, `13371fbc-a7a6-4316-92ba-d1ef10f01d22`, was accepted and reserved 20 seconds, then failed on an R2 upload timeout. The last published clip stayed available.

- [x] Reproduce the gateway failure in the browser fixture by making editor options return 502 and the first remake POST return 504 after simulated admission. Use one retry with the same request body and idempotency key.
- [x] Reproduce a lost R2 response for the MP4 and JPEG and retry each with the same object key under the current lease. Publish only after both succeed. A permanent cover failure still preserves the published clip.
- [x] Verify that the same clip can be remade again after the gateway recovers. Before the worker retry rollout finished, remakes `21768b37-b1a0-440c-ac8c-844f6a484ea0` and `1d5561a4-58c8-4f01-abda-644afb7aa91a` both reached `done` with exactly one 10-second reservation per remake. Modal logged claim, source staging and publication for the latter.
- [x] Deploy Modal API and workers v4 tagged `remake-retry` and rebuild 8769. The health endpoint and Videos page returned 200, and the protected remake endpoint returned 401 without a session. All 36 hosted checks and 24 desktop and mobile fixtures passed.
- [ ] Observe a live gateway or object-upload retry after rollout. The regression fixtures forced both failure modes and verified recovery.

### 8769 Google and All Videos preview

The 8769 preview enables both temporary build switches. The hosted switch selects shared auth, Home, All Videos, Profile and Usage. The Studio switch keeps the remaining routes available during migration. The existing `/staging/` callback returns to the dashboard. Supabase allows the exact `http://127.0.0.1:8769/staging/` URL alongside the HTTPS callback. Open the numeric loopback URL so the origin matches.

```bash
NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS=1 NEXT_PUBLIC_XOCLIP_HOSTED_PILOT=1 npm --prefix saas/web run build
docker exec xoclip-creator-local nginx -t
docker restart xoclip-creator-local
XOCLIP_WEB_TEST_URL=http://127.0.0.1:8769 XOCLIP_TEST_CLOUD_LIBRARY=1 \
  npm --prefix saas/web run test:e2e -- e2e/cloud-library.spec.ts
```

The loopback nginx route forwards only the required cloud API paths to the HTTPS pilot. A healthy `GET /staging/config` returns 200. An unsigned request to a protected `/v1/` route returns 401. If All Videos displays the pilot invite error, compare the email beneath the heading with the invited account before investigating stored jobs. For an account with clips, requests proceed through personal workspace lookup, jobs, clip metadata, then signed links. Inspect the first failing status and record the affected job ID. Leave session tokens, callback codes and signed links out of logs. Roll back the 8769 UI by rebuilding with only the Studio switch and restarting the preview container.

## Logging and debugging runbook

### Local Next.js results backed by the running app

Use these commands for the existing Studio testbed only when extracting migration data or reproducing legacy behavior. For cloud issues, start at the hosted health endpoint and the job trace below.

```bash
docker ps --format '{{.Names}} {{.Image}} {{.Status}} {{.Ports}}'
docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' xoclip-saas-foundation-preview
docker inspect --format '{{.Config.Image}} {{index .Config.Labels "io.xoclip.preview.source-digest"}} {{.State.Health.Status}}' xoclip-saas-foundation-preview
git rev-parse --short HEAD
curl -fsS --max-time 5 http://127.0.0.1:8768/healthz
docker logs --since 15m --tail 150 xoclip-saas-foundation-preview
```

A direct `/healthz` response proves the listening app responded. Compare the image revision with Git before assuming a preview shows a new change. For a build from local changes, check the image tag and source digest against the [deployment log](PROGRESS.md#preview-deployment) as well. The [Dockerfile](../Dockerfile) defaults to a health probe on port 8765. The host-network preview uses a probe that reads `XOCLIP_PORT`, currently 8768.

For a failed local job, start with the stage and error on the dashboard. Use the job ID to locate its record under the data directory. With the Docker data mount, both account and creator job records can be found under `/data/users`.

```bash
job_id='replace-with-the-job-id'
docker exec xoclip-saas-foundation-preview find /data/users -type f -path "*/$job_id/job.json" -print
```

Open the matching `job.json` locally and inspect `status`, `stage`, `progress`, `done_blocks`, and clip states. If present, `error.log` beside it contains the exception recorded by [jobs.py](../studio/jobs.py). `words.json` holds private transcript data. The `clips/` directory holds outputs and per-clip metadata. Share a redacted excerpt plus the job ID, stage, revision, and timestamp.

If a change needs a reproduction, use a small authorized sample in a separate data directory. Run the test runner before and after modifying `studio/`. The suite uses a temporary data directory and defaults to port 8799. For a manually started throwaway server, first check that the chosen port is free.

```bash
xoclip_scratch=$(mktemp -d)
XOCLIP_DATA="$xoclip_scratch" DATABASE_URL= XOCLIP_ACCOUNTS=0 \
  XOCLIP_HOST=127.0.0.1 XOCLIP_PORT=8766 XOCLIP_PUBLIC_URL=http://127.0.0.1:8766 \
  XOCLIP_AI_KEY= XOCLIP_AI_KEY_FILE= XOCLIP_ASR_URL= XOCLIP_UPDATE_CHECK=0 \
  python -m studio.server
```

### Trace a failed job to its stage

| Symptom | First evidence | Check next |
|---|---|---|
| App unavailable | Health response, port, image revision, and startup logs | Bind address, port conflicts, database setup, missing dependencies |
| Upload failed | Browser result and upload session state | Limits, expiry, finalized object metadata, and owner |
| Job stuck queued | Admission time, job stage, and worker availability | Queue age, dispatch, available slots, active lease, and retries |
| Missing words or wrong captions | Transcript stage and source settings | Speech model, audio stream, cached versus fresh words, caption flag, and placement |
| Duplicate or missed clip | Candidate times and scores | Snapped boundaries, overlap rule, source offset, and fallback selection |
| Clip failed to play or download | Clip status, job and attempt ID, artifact metadata | FFmpeg failure, file existence, container format, signed link and access scope |
| Cost or latency rises | Recent job timings and usage by stage | Source mix, cold starts, model traffic, retries, R2 operations, and concurrency |

First reproduce the symptom and record the expected result. Isolate the first failed stage, change one variable at a time, and add a regression check once the cause is known. Verify the original reproduction and adjacent paths before expanding scope.

### Add hosted observability as part of the pilot

FastAPI and Modal emit JSON events correlated by `job_id` and `attempt_id`. Set `XOCLIP_REVISION` in the API environment and when building the Modal app to attach the deployed revision. Find the first missing event in the sequence below, then check the corresponding database row and provider operation.

```json
{"event":"job.failed","job_id":"job_example","attempt_id":"attempt_example","component":"worker","revision":"example-sha","stage":"delivery","elapsed_ms":1430,"error_code":"StorageUnavailable"}
```

1. `job.admitted` confirms admission committed. `job.dispatched` confirms the dispatcher submitted the attempt. `job.dispatch_failed` leaves the attempt queued.
2. `job.claimed`, `source.staging`, `source.staged`, and `job.stage` track preparation and rendering. `job.failed` identifies the stage and a safe error category.
3. `delivery.started`, `delivery.retry`, and `clip.stored` describe R2 writes. `delivery.published` confirms the database transaction committed. `clip.links_issued` confirms the API authorized a link request.

Use Modal logs for worker execution and add Sentry to the API and worker for grouped exceptions once those components ship. Link errors to the job and revision. Keep raw transcripts, media URLs, OAuth tokens, API keys, and unredacted stderr out of routine logs. Add log retention and sampling before widening the pilot, with enough detail to diagnose job failures.

Track queue wait, time from acceptance to first playable clip, failure and retry rate, and cost per successful job. Label each by environment and input size or duration bracket when possible. Confirm that a known synthetic failure appears in logs and in the admin view. Add thresholds after measuring a baseline. Until then, flag a stuck queue, repeated failures, or an approaching budget limit for inspection.

## 2026-12-10 clip playback and editor captions

- [x] Open a clip from its thumbnail while the playback link is delayed. The thumbnail stays visible during the wait and the rendered clip plays once its link arrives. Applying a layout switches to the editable preview.
- [x] In the full editor, seek to a caption and then to a moment before speech. The scaled canvas clears the old caption pixels.
- [x] Both checks passed in desktop and mobile Chromium using synthetic job `layout-job` and the local sample MP4. From `saas/web`, run `env XOCLIP_WEB_TEST_URL=http://127.0.0.1:3101 XOCLIP_TEST_CLOUD_LIBRARY=1 npx playwright test e2e/quick-layout.spec.ts --reporter=line` against the local dev server with `NEXT_PUBLIC_XOCLIP_HOSTED_PILOT=1`.
- [x] `npm run typecheck` passed. `rg --files -g '*.test.mjs' -0 | xargs -0 node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test --test-reporter=spec` passed all 50 test files.
- [ ] Recheck with a hosted clip after deployment. The local fixture simulates the playback link and media responses.

## Release and agent handoff

For each change, record the exact verification command and its result. For a deployed change, also record the environment, image or commit, migrations run, health and smoke results, and rollback revision. Roll back by redeploying a known-good compatible revision. Use the job-admission pause for a serious hosted failure while preserving job and artifact state for diagnosis.

Keep handoffs short enough to paste into another tool. Put durable facts in [PROGRESS.md](PROGRESS.md) and keep temporary notes in the handoff. Save credentials in their proper service or credential store.

```text
Branch and commit:
Working tree and other active edits:
Current phase and task:
Files changed:
Verification command and result:
Preview or staging revision and job ID, if applicable:
Open issue or dependency:
Next concrete action:
Read: AGENTS.md, docs/PRD.md, docs/PROGRESS.md, docs/EXECUTION.md
```
