# XOclip product requirements and technical design

XOclip helps creators turn long videos and live streams into captioned short clips. The pilot starts with Google sign-in and adds verified email during the cloud cutover. An invited creator should be able to sign in, upload a video they can use, see meaningful job progress, and download a playable clip. Start with one end-to-end workflow and measure clip quality, time to first playable clip, and cost per usable export.

## Product goals

- **Make the first useful clip easy to reach.** A creator can upload a recording or paste a supported link, confirm the source in the familiar preview card, and open playable clips with captions, scores and selection reasons. Show when the engine used loudness fallback.
- **Keep the creator workflow in one place.** Preserve creator profiles, saved defaults, Activity, editing, downloads, favourites and collections. Bring Live recording and social publishing into the existing Creator Live, Connected Apps and Post controls. Feed creator analytics from hosted activity and provider-reported engagement.
- **Make production support practical.** Give operators a view of accounts, job attempts, failures, usage and email delivery as those records become available. Verify admission, retries and recovery under a bounded pilot budget before expanding capacity. Treat 10,000 users as a planning scenario and measure concurrent jobs, queue delay and cost separately.
- **Build on verified usage.** Bring the XOclip landing page and onboarding into the same Next.js app for the public launch. Add paid credits after measuring cost per useful export. Keep the same versioned API available for future mobile, public REST and MCP workflows.

## Dashboard component and design goals

The existing XOclip dashboard is the interaction baseline. Keep its navigation, automatic source preview, Grid/List views, clip cards and clip dialog actions. The updated visual style uses an espresso sidebar, warm paper background, white content surfaces, orange accents and Geist typography. Give the thumbnails visual priority on results screens. Use Next.js and TypeScript for the app, Tailwind and XOclip tokens for styling, and shadcn/ui primitives for shared controls such as fields, selects, dialogs, tooltips, toasts and loading states. Reuse an existing shared component when one already covers the control. Keep new shared primitives in `saas/web/components/ui/` so fixes carry across screens.

Use Lucide for icons. Reserve motion for meaningful feedback such as a successful connection test or saving a favourite. Prefer simple transitions and consider an animated Lucide component when it provides a clear benefit. Respect reduced-motion preferences and communicate results through visible text and accessible status messages.

Review each slice on desktop and mobile on port 8769 using the existing workflow as the reference. Verify keyboard interaction, loading, empty, success and error states where applicable. A supported workflow reaches parity when its controls complete the hosted action with Studio stopped and no requests to Studio.

## Repository boundaries

| Component | Location | Responsibility |
|---|---|---|
| Shared Python engine | `studio/` | Transcription, selection, framing, rendering, and the current local application entry point. Extract responsibilities within this package as their boundaries become clear. |
| Retiring testbed | `web/`, Studio server | Historical behavior reference and one-time data source. |
| Hosted API | `saas/api/` | FastAPI entry point, identity, workspace access, and future upload sessions, job status, and credit admission. |
| Hosted data | `saas/data/` | PostgreSQL migrations and workspace storage. |
| Hosted workers | `saas/workers/` | Modal entry points that claim jobs, call the engine, report progress, and publish finished clips. |
| Shared hosted rules | `saas/` when implemented | Hosted data model and business rules for jobs, entitlements, and billing. |
| Web dashboard | `saas/web/` | The single Next.js, TypeScript, Tailwind and shadcn/ui application for creators and operators. The existing dashboard on port 8769 is the implementation and design baseline for hosted connections. Port 8769 previews this same cloud application locally. All product screens belong here. |
| Verification and delivery | `tests/`, `.github/workflows/`, `deploy/` | Tests, CI and deployment configuration. |

Keep the dependency direction from hosted Python services to the shared engine. Clients depend on typed API contracts. Put provider integration at the boundary that uses it. Review moves separately from behavior changes so regressions are easy to attribute and undo.

See the [creator dashboard plan](CREATOR-DASHBOARD.md) for the Phase 1.3a screen flow, competitor research, proposed API changes, and acceptance checks. The [creator workspace migration](CREATOR-WORKSPACE-MIGRATION.md) covers the local creator picker, workspace tabs, saved settings and live controls.

Use the owner-supplied XO-face artwork as the source for the XOclip logo and Sano, a programmable 2.5D liquid mascot. The logo has a fixed pose. Sano uses deliberate reactions in onboarding and project states, with a still alternative. See the [Sano logo and mascot plan](SANO-MASCOT.md) for approved scope and review gates.

## Hosted pilot

XOclip is one cloud SaaS. `saas/web/` uses Supabase Auth for Google sign-in and sends the access token to `saas/api/`. Verified email sign-in and recovery are planned. FastAPI owns workspace authorization and durable state in Supabase Postgres. It dispatches processing to Modal and authorizes direct transfers to private Cloudflare R2. Workers reuse the Python clipping engine and publish results to R2.

Use port 8769 as the sole dashboard origin during development and pilot review. The loopback proxy forwards relative cloud requests to the API-only Modal deployment. The existing Google callback returns to 8769. Supabase Auth and R2 authorize the dashboard callback and upload origin respectively. Remove the Studio proxy and frontend mode switches as their cloud replacements pass verification. Home, All Videos, Creators, Setup, Live, Settings, Profile, Usage and the Clip Dialog remain in the single dashboard.

When `xoclip.com` is ready, deploy the same Next.js app behind that domain and route its API requests to FastAPI. Add the exact branded Google return URL to Supabase and the branded upload origin to R2 at that cutover. Reuse the current workspace and private media when deploying against the existing database and bucket.

Enable recorded links through the existing composer as each supported source passes cloud validation. The first Twitch slice links a public broadcaster ID from Creator Setup and previews the selected creator’s VOD title and duration. Workspace owners can connect and remove the public channel. Members can preview it. Media import requires a supported acquisition path. Apply the same server-verified duration and admission rules used for uploads. See the [frontend audit](CLOUD-FRONTEND-AUDIT.md) and [cloud cutover checklist](EXECUTION.md#cloud-dashboard-cutover).

Provide a one-time import utility for selected local creators, channels, supported settings, test videos and available clips. Preview the items and destination workspace. Report conflicts, unsupported fields and missing files. Save workspace-owned records in Postgres and keep media private in R2. Preserve creator associations and make retries safe with stable mappings. Exclude credentials, account sessions and automatic recording. Verify counts, playback and ownership, preserve the source backup, then retire port 8768 after approval.

1. Ship a signed-in upload, durable job, playable preview, and download.
2. Verify upload limits, workspace isolation, cancellation, duplicate submission, and recovery after a worker stops mid-job. Use PostgreSQL for durable claims and progress and R2 for shared media.
3. Invite 5–10 creators. Gate access and job admission in the API. Track first-playable time, successful exports, missed moments, repeat uploads, and operating cost. Start the ops view with accounts, jobs, errors, spend, and a pause switch.
4. Add paid credits through an append-only ledger after usage and cost measurements. Expand editing, brand kits, creator history, live clipping, publishing, and teams according to creator demand.

Add separate build and staging checks as each hosted component becomes runnable. Promote verified revisions explicitly and keep a rollback path. Keep feature rollout controlled by API permissions and workspace entitlements. Build versioned OpenAPI contracts and resumable uploads for later Flutter, public REST API, and authenticated MCP clients.

## Private pilot priorities

The first product milestone is reliable recorded clipping for a small invited cohort. A creator can submit an MP4, see whether it is waiting or processing, and open a useful playable clip. The operator can find a stalled job, identify its stage, and confirm whether it recovered.

1. **Recorded reliability and operations.** Make recovery automatic and expose queue age, active jobs and recent failures in the existing operator view. Prove load and recovery locally, then calibrate with a small hosted run inside the verified usage budget. A burst can wait in a durable queue. Size the worker pool against measured arrivals, queue wait and cost.
2. **Creator outcomes and recorded links.** Run the MP4 cohort and measure clip usefulness, misses, repeat use, latency and cost. Add Twitch VOD discovery as its own slice. Connect one recorded-link import once an authorized media acquisition path has been verified.
3. **Hosted Live.** Start with one platform and the existing Creator Live tab. Ship start, stop, reconnect and manual clips under the separate 600-second daily allowance. Add automatic clipping after verifying session recovery and allowance enforcement.
4. **Account lifecycle and expansion.** Finish verified email, recovery, account deletion, and selected Studio import as required for wider rollout and cutover. Add paid credits after measuring cost per usable output. Sequence brand kits and asset libraries, publishing and analytics, team access, mobile, public API and MCP by user demand and the readiness of their backend contracts.

Use the [delivery checklist](ROADMAP.md) for order and find detailed acceptance checks in the [pilot delivery plan](EXECUTION.md#pilot-delivery-plan). The [capacity runbook](CAPACITY.md) separates estimated scenarios from measured cloud performance.

## Studio workflows to carry forward

Studio is the behavior reference. Reuse its shared Python engine and port the remaining workflows through the existing Next.js screens. FastAPI owns access and job admission, Supabase stores durable records, Modal runs processing, and R2 holds private media.

| Area | Reuse from Studio | Verified cloud baseline | Next cloud goal |
|---|---|---|---|
| **AI and usage** | Provider selection, model tests, transcript-based scoring, loudness fallback, and token tracking. | The operator can discover, test, time, and save a NVIDIA model. Hosted MP4 processing pins the model and publishes scores, reasons, ranks, and transcripts. Worker events include token counts. | Persist retry-safe usage by model, purpose and selection method. Show token usage alongside processing minutes as separate metrics. Extend model switching across approved providers. [AI checklist](EXECUTION.md#b1-ai-selection-and-usage-parity) |
| **Twitch VOD** | The automatic source card, media ingestion experiments, and shared clipping engine. | Channel linkage and metadata preview were verified. The picker has fixture coverage. The successful real-video test used an MP4 upload. | Verify the signed-in picker and use the same thumbnail card for pasted and picked recordings. Wire **Make clips** through authorized intake and hosted job admission. Compare transfer bytes, time to playback, and cost for the same VOD. [Recorded links checklist](EXECUTION.md#b-recorded-pilot-and-links) |
| **Creator profiles, Activity and Live** | Channel profiles, saved defaults, player, recording controls, manual clipping, and Activity. | Hosted creator records and creator-specific MP4 uploads work. | Populate Activity from hosted job and clip events. Connect Live to persisted sessions, reconnect and stop, and enforce the separate 600-second daily allowance on the server. [Activity checklist](EXECUTION.md#e-operator-analytics-and-publishing-parity) · [Live checklist](EXECUTION.md#c-hosted-live) |
| **Social accounts and analytics** | Connected Apps, the **Post** dialog, posting queue, and engagement views. | Existing controls provide the UI starting point. The hosted publishing workflow remains open. | Connect one provider and persist post status with safe retry. Combine XOclip activity and provider-reported engagement. Distinguish an unavailable metric from a measured zero. [Publishing checklist](EXECUTION.md#e-operator-analytics-and-publishing-parity) |
| **Admin and landing page** | Studio’s account and activity views, plus landing-page copy and layout. | Hosted Ops shows queue and attempt information and passed signed-in lookup. | Add role-gated account activity, AI and processing usage, job and clip events, and email delivery status when enabled. Bring landing and onboarding into the same Next.js app when the pilot is ready to expand. [Ops checklist](EXECUTION.md#e-operator-analytics-and-publishing-parity) · [Launch checklist](EXECUTION.md#d-account-lifecycle-and-expansion) |

Home supports pasting and processing accessible public Twitch VOD links as a guest or signed-in creator. Guest jobs use a private browser session and bounded guest admission. Signed-in Home jobs use the existing workspace and its allowance. Neither Home path requires Twitch sign-in, a linked creator, or a working Helix connection. Inside Creator Clips, XOclip workspace access is required and the recording must match the creator’s single linked channel. Keep Helix as an optional discovery and preview source. Reuse Studio’s media helpers for public VOD intake and Live capture. Offer MP4 upload for expired or unavailable sources. Apply the same Home and Creator distinction when adding YouTube and Kick later. See [checkpoints 03 and 04](ROADMAP.md#03--twitch-recording-to-playable-clips).

For every slice, reuse the existing dashboard screen and apply the [dashboard component and design goals](#dashboard-component-and-design-goals) on 8769. Keep Sano’s logo and motion work in the [mascot plan](SANO-MASCOT.md). The immediate delivery order is recorded-job recovery, budget checks, Creator Activity, Twitch VOD and manual Live before automatic Live. Broader calibration gates expansion. The recorded AI scoring milestone is closed. Automatic topic repair and the hosted remake check remain follow-ups.

### AI provider and model switching

Start the hosted pilot with NVIDIA NIM. The same operator-only AI Settings screen should support switching to OpenAI, Gemini, Claude, OpenRouter or another configured provider. A provider supplies the API connection and credentials. A model is an entry in that provider’s catalog, so a model family such as Meta Llama can be selected wherever an approved connection offers it.

Keep provider credentials in Modal and store the active provider and model as non-secret configuration in Supabase. Reuse Studio’s native and OpenAI-compatible adapters. Once a connection is provisioned, an operator can discover its models, test a candidate, and save it from the dashboard. Saving changes the default for new jobs without a deployment. Retain the previous default for rollback.

Record which selection configuration a job was admitted with so a change applies only to new jobs. Use that configuration for retries and record which model actually generated candidates, or whether the existing loudness fallback was used. A failed model test leaves the active default in place. A switch between paid providers requires an explicit operator choice. [Provider switching checks](EXECUTION.md#switching-ai-providers-and-models)

### Recorded clip scoring

Studio's shared recorded selector ranks candidate clips with a model score from 0 to 100 and a short reason. The score reflects the model's judgment about the clip. Measure whether creators choose it through pilot impressions and explicit download requests. Compare the rank assigned at publication with the position the creator saw in the existing project view. Protect choice events by workspace and count a repeated download request once per account, media revision and UTC day. Report original recommendations and remakes separately.

Track model and prompt version, candidate counts, rejection reasons, and fallback by job attempt. Recorded AI candidates identify a payoff timestamp and must reach a clean end at or after it within the maximum duration. Apply overlap checks after boundary adjustment. Test changes to clip reasons and transcript cues on comparable sources before promoting them. The [AI virality scoring plan](AI-VIRALITY-SCORING.md) owns implementation order and acceptance checks.

## Engineering sequence

Use `clip/saas-foundation` as the integration branch for this rebuild. Keep the initial release runnable as a reference. Separate code by responsibility in small changes and verify each change on the branch before starting the next one. Use a short-lived branch when a change spans several independent components or needs separate review. Keep the engine MIT-licensed and record the licensing scope of new hosted modules.

| Step | Build | Verify before advancing |
|---|---|---|
| 0.1 Engine entry point | Move "run a recorded video" out of the local scheduler. Pass the job, creator's game when known, progress and checkpoint functions, and clip-ready callback. Keep queueing, local notifications, and publishing callbacks in the local adapter. | The local worker uses the entry point. A caller can run a prepared upload with its own checkpoint callback and receive the finished clip. The existing regression suite stays green. |
| 0.2 Transcript reuse | Cache word timestamps per owner by audio-block hash and recognizer fingerprint. Define the cache's lifetime and eviction path. | Reprocessing the same audio block reuses words, changes to audio or model miss, and an interrupted write can be retried. Verify owner isolation. |
| 0.3 Clip overlap | After snapping recorded timestamps, reject redundant AI and loudness candidates using timestamp intersection divided by the length of the shorter clip. Keep the strongest-ranked new candidate when the ratio exceeds 0.35. Preserve clips already saved in a job checkpoint. | Test equal bounds, nested clips, exactly 0.35, just above it, separate moments, and resuming a job. Verify a recorded upload through the dashboard. |
| 0.4 Source captions | Look for a recurring band of changing, centered, high-contrast subtitles in the lower part of each recorded clip. Map the source band through the output layout and move generated captions only if their default position collides and there is a clear slot. | Verify captioned and clean sources plus gameplay and lower-thirds. Keep the default placement for uncertain detections and respect the caption setting. |
| 1.1 Hosted job contract | Add a FastAPI entry point, Supabase sign-in and workspace checks, private R2 upload sessions, and PostgreSQL job state. Add idempotent submission and server-side quota checks. | Pause for interrupted uploads and resume, reject cross-workspace access, and prove that retrying admission creates one job. |
| 1.2 Worker and delivery | Stage the authorized source into a Modal worker, claim a job with a lease, call the shared engine, and publish playable artifacts and progress. | Kill a worker mid-job. A replacement claims it, stale attempts cannot publish results, and exactly one result is visible to the creator. |
| 1.3 Web and staging | Connect sign-in, upload, job progress, playback and download to the existing Next.js creator screens. Provide operator controls in the admin view. Wire separate CI build checks and one staging smoke test. | A creator can reach one playable clip in a fresh session. An operator can find a failed job and pause admission. Measure first-playable time and compute cost. |
| 2. Private pilot | Invite 5–10 creators with usage limits, expiry, and explicit operator spending controls. | Review successful downloads, repeat submissions, misses, failure rates, and cost by source length. Use feedback to order editor, live, and billing work. |
| 3. Paid and expanded use | Introduce the verified credit ledger and paid plans. Add requested editing, live, publishing, or integration features in separate releases. | Verify payment replay, refunds, restore, and sustained concurrency before increasing capacity or making speed promises. |

Keep Postgres migrations and API compatibility part of each hosted change. Record the checks run and revise the rollout or rollback plan when a change affects data or deployment.

### Approved responsiveness milestones

| Milestone | Approved requirement |
|---|---|
| 1. Regional API | Deploy a warm FastAPI service on Modal with Dublin ingress and EU compute near the `eu-west-1` Supabase database. Add `Server-Timing`, a bounded psycopg pool and local ES256 JWKS verification with PyJWT. Keep the existing worker deployment and an API rollback origin. |
| 2. Shared dashboard state | Add `GET /v1/me/bootstrap` and use TanStack Query above `WorkspaceShell` with an initial compressed JS budget of 20 KiB. Replace native internal links and `location.assign` with Next.js Link and router navigation. |
| 3. Immediate action feedback | Favourites update without waiting for the API, Undo Delete survives SPA navigation, and job detail returns a short-lived preview grant with intent-based prefetch. Track first frame and mutation confirmation separately. |
| 4. Dark Espresso Studio | Keep Tailwind v4 and `app/globals.css`, with no box shadows. Build a unified Home composer, media-first All Videos cards and a responsive three-pane Clip Inspector. Use the existing component stack. |

For the launch region, target under 200 ms p75 for warm transitions and under 300 ms p95 for warm interactive API responses. Verify changes in the static production export with browser, accessibility and visual checks.

### Hosted identity contract

Support Google OAuth with PKCE and verified email sign-in through Supabase Auth. The currently deployed API accepts Google-linked accounts only. Extending sign-in to verified email is part of cutover. FastAPI accepts a Supabase bearer token and verifies ES256 access tokens locally using the configured project's public signing keys. The EU API confirms session eligibility with Supabase Auth on first use and rechecks it within 60 seconds. Operator access and quota exemptions require a live Auth check. PostgreSQL membership remains authoritative. Keep the pilot invite gate and verify account eligibility for either sign-in method. The returned user UUID determines identity, and PostgreSQL membership determines workspace access. Keep the `xoclip` schema private to the server.

| Route | Result |
|---|---|
| `GET /healthz` | Liveness of the API process. |
| `GET /v1/me` | The verified user ID and a list of workspace IDs with that user's roles. |
| `POST /v1/workspaces/personal` | Create or return the caller's personal workspace and owner membership in one transaction. |
| `GET /v1/workspaces/{workspace_id}` | Return the ID and the caller's role. Missing and foreign workspaces both return HTTP 404. |

Migration `0001_identity.sql` defines `xoclip.workspaces` with one personal workspace per user and `xoclip.workspace_members` with one role per workspace and user pair. Use the same membership check when adding the workspace-scoped upload endpoints.

### Hosted upload contract

The pilot accepts MP4 files up to 512 MiB with video and audio streams. It uses 16 MiB multipart chunks, a 24-hour session, and part URLs valid for up to 15 minutes. A short last part is allowed. The same workspace membership rule applies to all routes below.

| Route relative to `/v1/workspaces/{workspace_id}/uploads` | Result |
|---|---|
| `POST /` | Create an upload from `filename` and byte `size`. Return its ID, deadline, and part size. |
| `GET /{upload_id}` | Return status and the part numbers received at the expected size. Use this to resume. |
| `POST /{upload_id}/parts/{number}` | Return a signed PUT URL with the expected byte length and lifetime. Part numbers start at 1. |
| `POST /{upload_id}/finalize` | Verify exact part and object sizes, object ownership, MP4 streams and playable duration. Return the same ready source ID on retry. |

Migration `0002_upload_sessions.sql` stores the R2 key, multipart ID, expected size, deadline, and final ETag in the private `xoclip.upload_sessions` table. The ready upload ID is the source reference for job admission. The API derives storage identifiers and parts from its database and R2, so the client submits bytes and uses XOclip IDs to request changes.

### Hosted job admission contract

The API admits only ready sources in the authenticated workspace. It commits the job and first attempt atomically before notifying a dispatcher. The database enforces the workspace and source relationship. Admission allows three active jobs per workspace by default, configurable via `XOCLIP_HOSTED_MAX_ACTIVE_JOBS`.

| Route | Result |
|---|---|
| `POST /v1/workspaces/{workspace_id}/jobs` | Accept a `source_id` and UUID `Idempotency-Key`. Return HTTP 202 and the job. Reusing the key with the same source returns the existing job and its current status. Reusing it for a different source returns HTTP 409. A new job over the active limit returns HTTP 429. |
| `GET /v1/workspaces/{workspace_id}/jobs` | Return up to 10 jobs, newest first, with source filenames and job status. Pass the last job ID as `before` to get older rows. Require workspace membership and prevent caching. |
| `GET /v1/workspaces/{workspace_id}/jobs/{job_id}` | Return the job ID, source ID, timestamp, status, stage, progress from 0 to 1, and cancellation flag. |
| `POST /v1/workspaces/{workspace_id}/jobs/{job_id}/cancel` | Cancel a queued job and free its active slot. For a running job, record the request and keep it active until the worker stops. |
| `GET /v1/me/processing-usage` | Return processing seconds used and remaining today, the daily limit, and the next reset for the signed-in account. Unlimited accounts receive a null limit and remaining balance. |
| `GET /v1/me/profile` | Return the signed-in account ID and verified email. Use the same invite gate as hosted jobs and prevent caching. |

Give pilot accounts 20 minutes of recorded processing each UTC day, shared across every workspace they use. The balance covers source videos and clip remakes. Measure the stored MP4 on the server, round partial seconds up, and reserve the verified seconds when admitting the job. Show used and remaining time in the upload form. A single video must fit within the account's remaining time. For the pilot, accepted jobs keep their reservation through failure or cancellation. A submission replay or worker recovery reuses the same reservation. Earlier jobs without a recorded duration remain readable. Verify older ready uploads before admitting new quota-limited jobs from them.

Staging also limits each workspace to three new jobs per UTC day and one active job. Count accepted jobs by creation timestamp. A daily allowance rejection returns HTTP 429 with Retry-After. The configured operator with a verified email bypasses the daily job, active job and source time limits. Global pause, upload validation, worker capacity and provider limits still apply. Track provider spend before expanding the pilot.

From an active hosted project, **Stop generation** explains that reserved processing time remains counted and asks for confirmation. A queued job becomes **Cancelled** immediately. A running job shows **Stopping** until its worker acknowledges the request or the expired attempt is closed. Recovery skips cancelled jobs and does not replace a running attempt with a stop request.

Hosted live clipping requires its own allowance of 10 minutes per account per UTC day before it is enabled. Record live usage separately and enforce the deadline from the hosted worker across reconnects and restarts. Apply the same verified operator exemption. The current live recording workflow runs in local Studio.

Queued attempts survive dispatch timeouts. The worker claims an attempt using a 120-second PostgreSQL lease, renewed every 30 seconds. Progress and completion require the current lease token. The dispatcher can replace expired attempts up to three total attempts, or cancel the job if cancellation was requested. The replacement restarts from the verified source. Checkpoint summaries retain stage, progress, and counts without storing transcript text. Charging credits remains a separate billing step.

The worker downloads the stored R2 object using its saved ETag and byte count, then invokes the recorded engine in the workspace's context. It writes finished MP4 clips under `workspaces/{workspace_id}/jobs/{job_id}/attempts/{attempt_id}/clips/`. Repeated delivery verifies the existing bytes by size and SHA-256 metadata. One transaction publishes the metadata and marks the current leased attempt and job complete. A cancelled or expired attempt leaves no visible clips.

| Route below `/v1/workspaces/{workspace_id}/jobs/{job_id}` | Result |
|---|---|
| `GET /clips` | List published clip IDs, titles, file sizes, and start and end times in the source video. |
| `GET /clips/{clip_id}/links` | For a workspace member, return preview and download URLs that expire in five minutes. The preview supports byte ranges and the download returns an attachment. |
| `PATCH /clips/{clip_id}/details` | Save the title and description of a published clip for an authorized workspace member. Reject the save while a remake is queued or running. |

These responses prevent caching. R2 remains private, and FastAPI checks current workspace membership before it signs the links. The API signs direct R2 access so video bytes stay off the API server.

### Hosted saved library

Favourites and collections belong to the signed-in member of a workspace. Both accept a source video or a published clip. A saved clip uses its job ID and clip ID so clips with the same ID in different videos remain distinct. The FastAPI library response uses the existing dashboard keys `j:<job>` and `c:<job>.<clip>`. Saving a reference or deleting a collection keeps the source and rendered clips available.

Collections allow 100 groups per member and 1,000 items per group. Names are trimmed, limited to 60 characters and unique per member and workspace regardless of case. The one-time Studio import must map saved references to the imported hosted IDs.

### Hosted creator profiles

A creator belongs to one workspace. Members can list and read profiles, and workspace owners can create and edit them through `/v1/workspaces/{workspace_id}/creators`. Display names may repeat. The profile stores recorded clip defaults for captions, style, layout, minimum and maximum length, and maximum clip count. A partial update preserves omitted defaults and validates the resulting range. Existing Studio data stays in place until the one-time import. Home and All Videos allow optional creator attribution on MP4 submissions. The Creator Clips composer locks attribution to the current creator and uses the same upload flow. The workspace shares the library cards and offers Grid/List, loaded-project filters and sorting, and older project pages. FastAPI saves the workspace-bound creator and effective recorded options when admitting the job. Per-upload options take precedence over the saved defaults. Later profile edits affect future submissions. The worker renders from the stored options, and Creator Clips opens the existing All Videos project view. Unassigned projects remain available in All Videos.

### Delete a video

Workspace owners can remove a finished or stopped project and its clips with the eight-second Undo toast. The API rejects deletion during generation or an active remake. It removes saved references and stops issuing media links while retaining usage records and private storage objects.

### Delete a clip

A workspace owner can remove one published clip. The editor offers an eight-second Undo toast before sending the deletion. The API removes saved references and stops issuing media links for the clip. Source video, siblings and processing usage remain available. Deletion retains private R2 objects pending a storage cleanup policy.

### Save clip details

Save details updates the published clip title and description in Supabase for zero processing seconds. It keeps the same clip, video, cover, timing and rendered settings. Clip timing, layout, captions and on-video text still use the remake action.

### Hosted recorded transcripts

Save the timestamped words once for each completed recorded job, including jobs with zero clips. Keep the JSON in private R2 and store its verified reference, recognized speech coverage, word count, model, and language when available in Supabase. Timestamps use the source timeline. Publish the reference with the successful attempt under its lease. The existing project view loads the transcript on request through a workspace-scoped FastAPI route and uses a short-lived source-video link for seeking. Deleting a project removes access to its transcript. Older jobs can show an unavailable state.

### Hosted clip remakes

A remake queues a revision of a published clip in the same workspace. The saved clip ID and current media stay available while the remake is queued, runs or fails. The worker must publish the replacement video, cover and metadata together. Edits use original source timestamps and the 3–180-second editor range. Each clip allows one queued or running remake.

Recorded jobs and remakes share the workspace's active-job limit. Remakes have a separate daily count that uses the configured daily job limit and resets at midnight UTC. The verified quota-exempt operator can bypass these workspace limits. The admission pause and one-active-remake-per-clip rule apply to every account. On acceptance, reserve the replacement duration rounded up to a whole second. A 40-second clip trimmed to 30 seconds uses 30 seconds. An extension to 50 seconds uses 50 seconds. Rejected requests use zero. Accepted requests retain their reservation through failure or media deletion, and retries of the same request reuse it. Track processing for the exempt operator with an unlimited balance. The editor displays an estimate and the latest known remaining time.

### Hosted operations

Only a configured operator with a verified Google email can use `/v1/ops`. The staging operator page lives at `/staging/ops/`. It shows job status, the last stage, and worker attempts using a job ID. It omits creator details, filenames, signed media links, and lease tokens. Use the job and attempt IDs to find the corresponding provider logs for a detailed failure category.

The operator-only `GET /v1/ops/queue` reports recorded jobs waiting and running, and the age in whole seconds of the oldest queued job since submission. It shows up to ten currently failed jobs submitted in the previous 24 hours, with their latest attempt ID and a coarse category when the persisted stage identifies one. The operator page loads this summary with a manual refresh and links failures to the existing job lookup.

Recorded attempts keep a dispatch eligibility timestamp. The API and recovery process reserve an eligible attempt for two minutes before submitting it to Modal. A confirmed submission defers redispatch for 30 minutes if the attempt remains queued. Worker claims and publication leases still control who can render and publish. The scheduled recovery pass is enabled explicitly at deploy time, runs every two minutes, and processes up to 20 expired leases and two due recorded dispatches per pass. These are pilot bounds. Queue-age measurements and provider usage determine whether to raise them.

The admission switch is shared across API instances. While paused, new jobs receive HTTP 503. Existing jobs, playback, worker recovery, and idempotent replays remain available. Creators can retry a saved upload when admission resumes.

### Recorded engine contract

`studio.recorded.run()` accepts prepared job state with `dir`, `source`, normalized `options`, `title`, `uploader`, and
`creator`, which can be empty. It uses a writable scratch directory with a `clips/` subdirectory. Resume state and
the existing transcript checkpoint stay in that directory for the local runner. The caller establishes the job
owner's context and supplies state update, checkpoint, log, and clip-ready callbacks. Callbacks can run on engine
threads. The engine writes the transcript and clip artifacts, and the caller decides how to store or deliver them.

The local runner still owns admission, job records, notifications, and posting. The hosted worker will supply
its own checks for a current lease and its own artifact storage before exposing clips. Add the hosted adapter
after the engine regression checks are repeatable.

### Transcript cache acceptance

Start with local speech recognition on uploaded files. Store word timestamps under the owner’s data directory.
Key each block with a hash of that block’s audio and a fingerprint of the recognition model, so a different
video, a trimmed part, or a changed model can never be handed the wrong words. Write complete entries atomically.
On an absent, invalid, or unreadable entry, transcribe the block and continue. Keep the cache disposable with a
bounded size and expiry. Check that dropping cached data preserves saved job transcripts, and that account
deletion clears the account’s cache.

Use the [progress log](PROGRESS.md) to track work and the reasons behind decisions. See the [execution guide](EXECUTION.md)
for task steps and operational checks.
