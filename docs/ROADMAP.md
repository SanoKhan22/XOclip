# XOclip delivery checklist

Updated 2026-12-04 · Integration branch `clip/saas-foundation` · Start at **01**.

**Goal** — A creator signs in, chooses a recording or live channel, gets useful editable clips, publishes them and sees the results. An operator can explain each job, charge and failure. The same workspace and media follow the creator across clients.

## How to use this file

This file owns **order and release checkpoints**. The [PRD](PRD.md) owns requirements, [Execution](EXECUTION.md) owns detailed checks and debugging, and [Progress](PROGRESS.md#up-next) owns the current handoff and evidence. The letters A–E in Execution group related checks. Follow the numbers here across those groups.

1. Start with the earliest open checkpoint. Record its ID, owner, starting revision and next check in Progress. Read the linked runbook and inspect current code before implementing. Old unchecked boxes can describe work that shipped later. Reconcile evidence instead of rebuilding it.
2. Finish one workflow at a time. Trace the existing component, every button, keyboard action, setting, loading state and destination against the [frontend audit](CLOUD-FRONTEND-AUDIT.md), [gap review](FRONTEND-BACKEND-GAP.md) and Studio reference. Map each to its hosted request, permission, stored result and worker effect. Add missing acceptance cases to Execution before coding.
3. Write a failing example first. Prefer fixtures, fake providers and disposable PostgreSQL. Add the smallest compatible migration, API and worker change, then connect the existing screen. Remove that workflow’s Studio calls and temporary disabling once it works. Keep unrelated controls intact. Never create a second dashboard or depend on 8768.
4. Check a task only after its stated result is observed. Attach evidence in Progress. Keep the release box open until every required child passes, the relevant Execution checks agree and the owner reviews the slice. Commit verified changes with scope, reasoning, tests, calculations and outstanding checks. Pause for owner review between slices.
5. If blocked, leave the box open. Record why, what unblocks it and the exact return ID. Continue independent offline work only. A budget block on 01 permits 02 fixtures and implementation, never a silent production rollout.
6. For a new idea or defect, record the interrupted ID and next action. Assess creator impact, old data, API compatibility, cost and rollback. Update the PRD if behavior changes, insert a stable sub-ID such as 03a here, add checks to Execution and date the decision in Progress. Verify the change, then resume the interrupted ID. Explicitly record any replaced or deferred scope. Never mark skipped work passed.

### Evidence to copy into Progress

    Date / roadmap ID / status (active, blocked, ready for review, verified)
    Branch and revision / environment / account role / fixture or approved job and attempt IDs
    Check or command / expected result / observed result / sanitized log reference
    Usage before and after / time and cost with units / measured or estimated
    Rollback result / remaining risk / owner review / next ID and first action

### Checks that apply to every release

- Keep one Next.js, TypeScript, Tailwind, shadcn/ui and Lucide dashboard on [8769](http://127.0.0.1:8769/). Follow [design goals](PRD.md#dashboard-component-and-design-goals). Compare desktop and phone, keyboard, focus, reduced motion, empty, populated, waiting, retry and expired-session states. Capture sanitized before and after evidence. No placeholder success, fake metrics or extra upload page.
- Use relative requests to FastAPI. Verify Supabase identity, workspace membership and role server-side. Test allowed access and a second unrelated workspace. Keep private R2 keys in storage records, issue temporary URLs on demand and clear account-specific browser state on sign-out. Never log tokens, signed links or transcript contents.
- Keep shared selection and rendering in Studio. Hosted state belongs in Postgres. Test concurrent requests, retries, cancellation and stale workers where applicable. Trace request, job, attempt, stage, elapsed time and outcome. Roll back by stopping new work for the affected feature, retaining compatible data and verifying existing playback.
- Run focused tests first. For shared engine edits run `python tests/run.py` before and after. Use [Execution](EXECUTION.md) for hosted fixtures and DB setup. From `saas/web` run `npm run typecheck`, `npm run build` and relevant `npm run test:e2e` cases. Check changed links and `git diff --check`. Distinguish simulated checks, hosted API checks and signed-in browser results.
- Follow [Capacity](CAPACITY.md) before scheduled or paid work. Verify actual workspace spend and enforced limit, remaining credits, other apps and an approved test ceiling. The intended $25 monthly ceiling is not proof of enforcement. Stop on unknown spend, unexpected retries or a breached ceiling. Never use real media for routine UI regression.

## Starting evidence

Historical evidence only. Recheck affected behavior on changes. See [Progress](PROGRESS.md) for environments and exceptions.

- [x] Google sign-in, hosted MP4 processing, creator upload, library playback and downloads have pilot evidence. The owner confirmed creator uploads on both account types.
- [x] Operator queue and attempt lookup, disposable database recovery checks and a manually triggered hosted recovery passed. Recurring execution remains open.
- [x] Owner accepted [recorded scoring](AI-VIRALITY-SCORING.md) on December 4. The animal example was a 129-second MP4, 303 timestamped words and three published clips. It did not verify Twitch intake. Preserve the caption fix and existing model test, latency and saved selection work.

## Pilot delivery

### 01 — Recorded recovery and budget

- [x] Inspect [A1](EXECUTION.md#a1-rollout-and-rollback) and [A3](EXECUTION.md#a3-capacity-and-budget-release-gate). Reproduce lost dispatch, simultaneous recovery, late claim and cancellation using hosted jobs and worker tests. Confirm one publish and one reservation.
- [ ] Verify admission pause and spend controls. With an approved ceiling, enable the two-minute schedule via `XOCLIP_SCHEDULE_RECORDED_RECOVERY=1`. Observe scheduled invocations and one controlled eligible job. Distinguish the polling interval from the 30-minute unclaimed timeout.
- [ ] Verify signed-in Stop, no late publication and the documented quota outcome. Rehearse disabling the schedule, check existing playback and record the final flag state. Never infer periodic execution from a manual call.
- [ ] **Release 01** — Record job and attempt timelines, actual spend, rollback and owner decision on recurring operation.

### 02 — Creator Activity from existing recordings

- [x] Trace `local-creator-workspace.tsx` and `CreatorActivity` in `local-creator-setup.tsx` against `studio/creators.py` and `studio/jobs.py`. List what the creator needs to see and exclude operator diagnostics.
- [x] Reuse the paginated `GET /v1/workspaces/{workspace_id}/jobs?creator_id=…` response. Expose a count of saved attempts on each job. Verify workspace access, equal-time cursor order and deleted-project filtering on disposable PostgreSQL.
- [x] Connect Activity rows, the loaded-row count and project navigation to the scoped job feed. Check empty, failed, cancelled, zero-clip and clip-ready results with browser fixtures. Keep one row per job with its submission timestamp and current status. Queue and processing labels use existing polling. Historical state transitions, Live and publishing events require their own persisted data and checks.
- [ ] **Release 02** — Use existing records with two creators and another workspace. Verify ordering across equal timestamps, pagination, refresh, empty results, deleted links and no duplicates or cross-account rows. No new render required.

### 03 — Twitch recording to playable clips

- [x] Connect pasted and picked recordings to the shared source card in fixture builds. Use a debounced metadata lookup for a pasted URL, reuse metadata for picked recordings, and discard obsolete requests when the link changes. Test the cover, title, channel, duration and clearing on desktop and mobile.
- [ ] Verify deployed linked-channel browsing, paging and stale responses in `twitch-channel.tsx`, `twitch-vod-preview.tsx` and `saas/api/twitch.py`. Pasting or selecting the same VOD must populate the same automatic thumbnail, title, channel and duration card in `local-library.tsx`. Clearing it cancels obsolete lookups. Preview consumes no processing time.
- [ ] **03a — Paste a public Twitch VOD on Home.** Built and verified against a live recording; awaiting deploy of the new public route (see [Execution](EXECUTION.md#roadmap-03a--public-twitch-recording-on-home)). Add a link beside MP4 upload in the existing composer. Let signed-out visitors paste a public VOD, see available metadata and choose a source range. Reuse Studio’s public media helpers with a canonical Twitch VOD ID. Verify the flow with Helix unavailable and no Twitch app credentials. Use the same source card when metadata is available and explain expired, restricted or unavailable media with an MP4 fallback.
- [ ] **03b — Make clips from Home.** Let visitors submit from Home without signing in to Twitch or XOclip. Give signed-out jobs a private browser session with bounded guest usage, one in-flight job per guest and a shared guest admission cap. Keep signed-in jobs in the existing workspace. Test replay, browser isolation, refresh, admission pause and visible allowance before enabling guest jobs. Validate verified duration and bounds, stage the range privately in R2 and reuse the existing processing pipeline. Test the six-second estimate versus seven-second rounded MP4 boundary.
- [ ] **03c — Apply channel matching in Creator Clips and verify on 8769.** Reuse Home intake from the existing Creator Clips screen. Require an XOclip workspace session and match the VOD to that creator’s single linked channel before admission. Keep Helix for optional discovery and browsing. Verify Home accepts accessible public recordings independently of creator linkage, and that Creator Clips rejects a different channel. Run one bounded recording through queue, scoring, captions, Activity, playback, download and remake. YouTube and Kick follow in checkpoint 11.
- [x] Add selected-range preparation to the hosted Twitch CPU helper. Compare its requested range, transfer and frame alignment against Studio on the same local HLS fixture. Verify validation happens before fetch and failures clean partial output.
- [x] Verify a bounded section against Twitch media. Compare Studio and the production CPU helper in the local worker image using the same public VOD and range. Verify a decoded reference frame, bytes, output duration and elapsed time. The 1h45m seek passed. Cloud worker latency and production ingress remain open.
- [ ] Benchmark `saas/workers/twitch_source.py` against `studio/media.py` with fixtures. Compare full input versus audio-first selection and targeted ranges. Measure transferred bytes separately from output bytes, shallow and deep seeks, audio coverage, timestamp drift and scratch cleanup. Choose the simpler proven path and retain enough source for remakes.
- [ ] **Release 03** — After offline checks, run one approved recording from 8769. Verify one reservation under retry, Activity, saved transcript, real scores or fallback, playback, download and remake. Compare time and cost with MP4. Exercise missing media and over-quota cases without dispatch.

### 04 — Hosted Live in the existing creator tab

- [ ] Specify session states, transition owner, reconnect grace, deadline and accounting in the PRD. Map `local-creator-live.tsx`, `live-stream.ts`, `studio/live.py` and `studio/brain.py` to hosted start, status, manual clip and stop operations. Begin with one linked Twitch channel and reuse Studio’s public stream capture path without broadcaster OAuth. Use the XOclip session and hosted allowance to control capture. Verify offline or restricted stream behavior.
- [ ] Persist workspace, creator, source, lease, reservation, heartbeat, deadline, stop reason and final usage. Enforce the separate 600-second daily account allowance across tabs and workspaces. Test simultaneous starts, midnight, offline streams, stale workers and repeated stop with a fake clock.
- [ ] Restore player, monitoring, elapsed and remaining time, manual capture, refresh and reconnection. Enforce stop on the worker even with the browser closed. Publish clips and session events to the same library and Activity.
- [ ] Verify manual capture and cleanup before enabling automatic judging. Replay chat reactions, silence and overlapping moments offline. Deduplicate clips after reconnect and show selection reasons.
- [ ] **Release 04** — Record manual and automatic checks separately, including deadline shutdown, no orphan compute, one usage settlement and owner review before expanding providers.

### 05 — AI Settings, usage and quality follow-ups

- [ ] Reconcile [B1](EXECUTION.md#b1-ai-selection-and-usage-parity) with deployed NVIDIA checks before editing. Trace `local-ai-settings.tsx`, `saas/data/recorded_ai.py`, `ai_probe.py`, `studio/ai.py` and `studio/usage.py`. Verify operator discovery, test latency, timeout, save and ordinary-user denial.
- [ ] Test a second provisioned connection with fake providers first. Save only a tested provider and model, pin them at admission and support rollback. Queued work keeps its old choice. Verify unsupported models cannot replace the active choice.
- [ ] Show provider, model, purpose, fallback reason, latency and reported input/output tokens per attempt. Separate missing counts from zero and tokens from processing seconds. Reconcile retries against worker events and operator totals.
- [ ] Replay the caption timestamp regression and topic boundary examples in the scoring plan. Check a signed-in remake when budget permits. Compare rank shown, score reason and deduplicated download requests before changing thresholds. Keep automatic topic repair experimental.
- [ ] **Release 05** — Prove saved settings affect the next job, a timeout is explained, and usage matches the same attempt. Retain accepted scoring unless evidence warrants a separately reviewed change.

### 06 — Pilot outcomes and capacity decision

- [ ] Use existing consenting pilot accounts first. Before widening invitations enforce 09. Record sample size, source length, time to first playable clip, kept clips, misses, repeat use and zero-result causes. Separate download requests from confirmed exports.
- [ ] Simulate repeat submissions, 200 arrivals per hour and a 10,000-user scenario offline. State active fraction, job duration, concurrency and retry assumptions. Measure queue age, wait percentiles, DB pressure and failures. Do not equate registered users with simultaneous jobs.
- [ ] Calibrate A3 inside an approved ceiling. Separate CPU, GPU, AI, database and storage costs. Divide attributable spend by usable exports for the same cohort and window. Report unavailable if none. Compare estimates and measurements.
- [ ] **Release 06** — Record safe admission and concurrency settings, pause conditions and evidence for continuing or reducing pilot scope. No public speed guarantees from simulation.

## Creator completeness and cloud cutover

### 07 — Home, library, settings and editing

- [ ] Complete [cutover checks](EXECUTION.md#cloud-dashboard-cutover) for Home, Setup, All Videos, Profile, Usage and Settings. Trace every option through saved defaults and per-job overrides to actual output. Verify interrupted upload recovery, single submission, progress and retry.
- [ ] Measure cold and warm library loads on slow networks. Test scoped pagination, background refresh, deduplication, expiring links and account switching. Preserve grid/list, thumbnails, scores, reasons, filters, sort, selection and the full project dialog.
- [ ] Verify quick download, copy title plus description and hashtags, save without rendering, favourites, collections, bulk actions, delete, Undo, reference cleanup and eventual R2 expiry. Test a partial bulk failure and retry.
- [ ] Reopen trim, extend, layout, facecam placement, caption style, big text and repeat remakes. Check source bounds and the existing rounded replacement-duration rule once per accepted remake against the 1,200-second daily recorded allowance.
- [ ] Verify another workspace gets 404 for a private transcript. Add timestamped corrections, versioned remake inputs and SRT/VTT export. Test seeking, unchanged original text, concurrent edits and caption alignment after trimming.
- [ ] **Release 07** — Review each screen against the old controls and current React design. Record any intentionally retired device-only setting and its hosted equivalent. Recheck phone and desktop with both roles.

### 08 — Operator console and service health

- [ ] Extend `saas/api/ops.py` and existing Ops using `studio/admin.py` as reference. Add account creation, per-account usage, clip generation, job failures, queue age, model errors, email delivery and deletion status as records become available.
- [ ] Add time filters, graphs and drill-down by request, job and attempt. Link release version and sanitized error logs. Limit operator actions by role and audit changes. Test regular account denial and missing telemetry.
- [ ] **Release 08** — Reconcile a daily sample against database records. Document daily queue, spend and failure checks and weekly cohort, retention and incident review. Rehearse admission pause, alert delivery and recovery.

### 09 — Identity, privacy and one-time import

- [ ] Add verified email and recovery alongside Google in the same shell. Test invitations, callbacks, expired sessions, sign-out, workspace roles and account switching. Wire notification preferences and delivery history with duplicate suppression.
- [ ] Define retention, export and account deletion across memberships, transcripts, media, caches, provider grants and pending work. Test interrupted cleanup and preserve other owners’ data. Run a disposable backup restore.
- [ ] Dry-run an explicit Studio snapshot into one authorized workspace. Map selected creators, safe settings and media IDs. Exclude credentials. Verify counts, checksums, playback, rerun deduplication and rollback of only imported records. Preserve the source.
- [ ] **Release 09** — Verify lifecycle before expanding invitations. After all remaining Studio dependencies are replaced in 10–11, perform final retirement in 12. Never delete local data by implication.

### 10 — Social accounts, Post and analytics

- [ ] Choose one provider based on pilot demand and approved publishing access. Trace `local-connected-apps.tsx`, `local-clip-controls.tsx` and `studio/posting.py`. Bind connect, refresh, revoke and disconnect to workspace-owned accounts.
- [ ] Persist destination, clip revision, post text, schedule, timezone and idempotency key. Connect Post, queue, cancel and retry. Reconcile uncertain provider responses before resending. Show pending, published, failed and revoked states in Activity.
- [ ] Populate Home and creator analytics from internal events. Separately label provider views, engagement, retrieval time and missing data. Test delayed metrics and duplicate callbacks. Extend Ops and deletion checks for social data.
- [ ] **Release 10** — Verify one consented test post or approved provider sandbox, no duplicate after retry, correct destination and disconnect. Record environment and repeat per provider before advertising support.

### 11 — YouTube, Kick and remaining creator workflows

- [ ] Inventory remaining Studio calls and feature flags per screen. Resolve creator editing, channel ownership, defaults, recording history, alerts and provider-specific gaps. Reuse 03 and 04 contracts separately for YouTube and Kick.
- [ ] Verify each provider’s permitted metadata, recorded import and live capabilities independently. Test unavailable media, limits, cancellation, retry and playback. Document unavailable capabilities and owner-approved alternatives.
- [ ] **Release 11** — Update both audits with evidence per action. An inactive button or metadata preview never proves clipping or publishing.

### 12 — Single dashboard cutover

- [ ] Confirm import and owner approval. Remove remaining Studio proxy paths, mode flags and legacy links. Trace browser requests through all screens with Studio stopped. Preserve shared engine imports and the read-only historical reference.
- [ ] **Release 12** — Verify both sign-in methods, all supported workflows, isolation, playback and rollback on 8769 without 8768. Record zero runtime Studio dependencies in the dashboard and obtain owner sign-off.

## Launch and expansion

### 13 — Brand, onboarding and launch site

- [ ] Port landing content to the same Next.js app. Connect calls to action, sign-in, first creator, first upload and return visits. Implement [Sano](SANO-MASCOT.md) with programmable expressions, shape changes, static fallback and reduced motion.
- [ ] Configure the chosen domain, TLS, relative API proxy, Supabase callbacks, provider redirects and R2 origins. Verify mobile navigation, accessibility, privacy and support links, email delivery, login, upload and playback on the deployed build.
- [ ] **Release 13** — Rehearse rollback to the last working build. Confirm no dependence on a separate staging UI. Keep public admission limited until capacity and support checks pass.

### 14 — Credits and paid plans

- [ ] Use 06 measurements to propose prices and limits. Define recorded, live, remake, expiry and refund rules with examples. Preserve pilot entitlements during migration. Display estimated and settled cost before and after processing.
- [ ] Implement an append-only Postgres ledger with reservations, settlement, release and compensating entries. Verify concurrent submissions, duplicate and out-of-order payment events, cancellation, disputes, refunds and reconciliation in test mode.
- [ ] **Release 14** — Reconcile provider totals and account balances, verify receipts and support lookup, and obtain owner approval before live charges. Test disabling purchases without losing balances.

### 15 — Creator expansion

- [ ] Reprioritize using cohort evidence. Deliver brand kits and private assets with versioned defaults, preview and render parity. Then evaluate teams, invitations, role changes, advanced timeline editing and additional publishing providers individually.
- [ ] **Release 15** — Give each selected workflow its own sub-ID and owner review. Prove revoked access, stable old projects, storage accounting and correct exports. Record explicit decisions on deferred features.

### 16 — Mobile, public REST and MCP

- [ ] Version the shared FastAPI OpenAPI contract. Generate typed clients and check compatibility in CI. Test bearer sign-in, refresh, resumable direct R2 uploads, job status, cancellation, quotas and notification opt-in from a Flutter Android pilot.
- [ ] Add scoped, revocable developer access, rate limits, request IDs, idempotency and usage history. Verify key rotation, workspace boundaries and duplicate submissions. Publish examples using disposable fixtures.
- [ ] Expose selected operations through MCP using the same authorization, admission and billing services. Require explicit confirmation for publishing or deletion. Test read-only access and revoked credentials.
- [ ] **Release 16** — Compare the same project, status and usage across web, mobile, REST and MCP. Confirm one backend and no duplicate charges.

### 17 — Release review and ongoing operation

- [ ] Run the supported workflow matrix on a fresh account and an existing workspace. Reconcile outstanding Execution checks, audits, migrations, CI, backups, monitoring, cost alerts, retention and support ownership. Record unsupported items openly.
- [ ] **Release 17** — Publish the supported feature list and measured limits after owner review. Archive superseded instructions, retain evidence and open the next iteration from observed incidents and creator outcomes.
