# XOclip Studio architecture and implementation plan

**Revised** 2026-12-06 · **Status** Architecture proposal and implementation backlog

> For implementing agents, start with the first eligible subtask, reconcile it with the current working tree, and execute it through the repository's [delivery workflow](../ROADMAP.md). Write the failing acceptance case first, make a compatible change, verify the built application, record evidence, and submit one independently reviewable slice. All checkboxes below start open.

**Goal.** Deliver the creator capabilities documented in the OpusClip audits, from importing a recording to finding clips, editing in-browser, exporting, publishing and measuring results. Build an original XOclip interface and retain Twitch VOD and Live as first-class workflows.

**Architecture.** Move XOclip toward a static studio, a small authenticated API, independent ingest/analysis and render lanes, and direct object delivery. Make the edit document the source of truth for both browser preview and final export. Adopt the competitor's observable capabilities and useful architectural patterns where they improve XOclip.

**Tech stack.** Next.js static export, React and TanStack Query, the existing XOclip styles and components, FastAPI/Pydantic, Supabase Auth and PostgreSQL, Modal, Cloudflare R2, FFmpeg and browser media APIs. Evaluate WebCodecs and an isolated compositor after proving the editor contract. Keep these provider choices until an XOclip benchmark justifies replacing a specific component.

**Sources.** [Original signed-in benchmark](OPUSCLIP_SYSTEM_AUDIT.md), [DSH system teardown](OPUSCLIP_SYSTEM_AUDIT_DSH.md), [deep architecture trace](OPUSCLIP_DEEP_ARCHITECTURE.md), [stack fingerprint](OPUSCLIP_TECH_STACK.md), and [REA evaluation](REA_EVALUATION.md). [PRD](../PRD.md) owns approved product requirements, [ROADMAP](../ROADMAP.md) owns release order, [EXECUTION](../EXECUTION.md) tracks acceptance and handoffs, [CAPACITY](../CAPACITY.md) owns load evidence, and [PROGRESS](../PROGRESS.md) records decisions. Link these goal IDs into the existing records as work starts.

## 1. Evidence reconciliation

The research contains several different captures, bundles and accounts. Use wire observations for the interaction they actually measured, shipped code for feature or dependency fingerprints, and public documentation for published contracts. Estimates and inferred internals remain design inputs. Repeated claims in reports from the same capture count as one observation.

| Area | Strongest evidence | Architecture implication |
| --- | --- | --- |
| Frontend | Next.js Pages Router static export markers, Turbopack chunks, React, TanStack Query, Jotai and Zod fingerprints. A lightweight HTML body still needed substantial JS and data hydration. | Retain XOclip's App Router static export. Defer editor code, avoid global mount fan-out and separate persistent server cache from ephemeral timeline state. A Pages Router or Jotai migration has no demonstrated latency benefit. [Stack §§2.1–2.5](OPUSCLIP_TECH_STACK.md#2-frontend-in-depth) |
| Requests | Deep audit saw 58 API calls in one authenticated boot window, 48 inside 500 ms. A broader capture saw 123 OPTIONS out of 249 requests. These are different capture windows and the counts cannot be added. Bootstrap included 47 feature packs in roughly 7.8 KB of observed payload, while credits and other services issued separate requests. | Adopt a compact capability snapshot and reuse same-origin calls. Measure which requests gate first content. Refrain from duplicating legacy envelopes, duplicated bootstrap work or third-party startup beacons. [Deep §§2.3–2.7](OPUSCLIP_DEEP_ARCHITECTURE.md#phase-2--api-gateway-auth--network-contract-mapping) · [Deep §3.5](OPUSCLIP_DEEP_ARCHITECTURE.md#35-polling-reality--measured-not-assumed) |
| Identity and edge | WorkOS-issued RS256 bearer token seen in one capture. Cloudflare response headers, Google proxy headers, Express fingerprint and version/trace headers were observed. CDN responses advertise Google Edge Cache. Internal service boundaries, exact load balancer and deployment platform are partly inferred. | Keep Supabase-issued tokens and existing local ES256/JWKS support. Keep the same-origin edge and workspace-in-path. Expose trace/version evidence and establish compatible staged rollouts. |
| Database and cost | MongoDB and Redis are named subprocessors. The product exposes embedded documents and separate projections. Physical collections, SQL usage in the original clipper, queue broker, cloud spend and 10,000-user capacity remain unknown. Agent Opus infrastructure evidence concerns a different product. | Use PostgreSQL for authority and JSONB for bounded versioned documents. Model read views from product behavior. Adopt no datastore based only on response shape or vendor names. [Trust Center](https://trust.opus.pro/?format=html) · [DSH §4](OPUSCLIP_SYSTEM_AUDIT_DSH.md#4-inferred-database-schema--entity-relationships) · [Stack §4.2](OPUSCLIP_TECH_STACK.md#42-datastores--now-partly-confirmed) |
| Ingest | Original benchmark submitted two jobs and separately measured local body upload response and YouTube metadata at about 6.3 s and 4.6 s. DSH and deep traces describe older completed records and use different timestamps for clip output versus project update. | Use browser-to-storage resumability, fast acknowledgement and durable phase timings. Time metadata, transfer, first playable artifact and project completion separately. Do not infer throughput or time saved from the two projects. [Original ingestion](OPUSCLIP_SYSTEM_AUDIT.md#home-and-local-ingestion) · [DSH §3.2.8](OPUSCLIP_SYSTEM_AUDIT_DSH.md#328-live-pipeline-trace-both-ingestion-paths-phase-by-phase) |
| Scheduling and media | Ingest and render have different job identifiers and cluster labels. Active progress uses polls. A render sample took about 39 s for a 26 s clip. A media group exposed a 720p preview proxy, separate audio and binary peaks. | Give each lane a resource budget and run progress reads only for active work. Provide precomputed assets for a responsive editor and preserve actual export queue status. The labels leave worker placement and broker unknown. [Deep §§3.4–3.7](OPUSCLIP_DEEP_ARCHITECTURE.md#34-job-state-machine) |
| Editor | C++/Emscripten WASM engine and ONNX matting fingerprints, worker/media primitives, edit scripts, source/output timing, and render/history requests. Deep runtime did not have cross-origin isolation or SharedArrayBuffer. Its GPU probe was launched with GPU disabled. DSH observed Save trigger preview and final MP4 generation. | Adopt clean media plus local composition, immutable revisions and explicit background export. Preserve the actual runtime limitation on claims about rendering technology. Shared WASM memory, GPU acceleration and a browser-only export path are separate hypotheses. [Deep §1.4](OPUSCLIP_DEEP_ARCHITECTURE.md#14-client-side-media--editor-engine-confirmed) · [DSH §3.4](OPUSCLIP_SYSTEM_AUDIT_DSH.md#34-clip-editor--export) |
| Scoring and ASR | Imported data exposes several judge output fields, with clear prose comments for hook, coherence, connection and trend. Score, curved score and sponsorship fields have different semantics. A captured configuration names Modal and a Qwen-derived ASR label. No model weights, training recipe, exact score formula or global routing proved. | Keep field provenance. Validate a six-dimension rubric with human-labelled clips before changing ranking, and benchmark public ASR engines. |
| Accounting | Workspace balances, consumption and per-project limits appear separately. Submit-time balance changes were observed. Freeze, settle, refunds and internal rounding rules were not fully exercised. | Model separate plans, period allowances, per-job estimates, reservations and settled ledger entries with replay safety. |
| Scope | DSH spans routes, API families, real read responses, bundle-only templates, a fresh render and XML export. Scheduler writes, billing changes and refunds were not exercised in that pass. Trial analytics load failures are not proof of product-wide state. | Treat secondary modules as capability targets. Require an actual XOclip end-to-end output for each feature represented in the UI. [DSH §§0, 3.6–3.8](OPUSCLIP_SYSTEM_AUDIT_DSH.md#0-method-coverage-and-honest-limitations) |
| Research tool | REA's reported isolated run parsed two cached chunks, produced partial evidence, and left route coverage unresolved. The raw evidence bundle is absent from this checkout. | Keep REA out of product dependencies and CI. A future pinned offline evaluation on approved fixtures must beat a plain scan in verified findings and reviewer time before adoption. [REA §§3–5](REA_EVALUATION.md#3-live-capability-test-real-evidence-not-vendor-claims) |

Opusclip Inc. is the named provider in OpusClip's terms. Its published funding announcement names SoftBank Vision Fund 2. The research does not establish Anthropic ownership. Choose vendors based on the requirements below and current XOclip evidence. [Terms](https://www.opus.pro/terms-of-service) · [Funding announcement](https://www.opus.pro/blog/opusclip-raises-a-new-round-of-funding-from-softbank-and-launches-opussearch)

## 2. Target design and engineering constraints

```mermaid
flowchart LR
  Browser["Static XOclip studio"] -->|same-origin JSON| API["FastAPI and pooled auth-aware data access"]
  Browser -->|multipart upload and Range GET| Storage["Private R2 media"]
  Browser --> Local["Local preview from edit revision and source proxy"]
  API --> DB["Supabase PostgreSQL"]
  API -->|commit then dispatch| Q["Durable jobs, attempts and reservations"]
  Q --> A["Acquire, transcribe and curate"]
  Q --> R["Export and optional generation"]
  Q --> L["Live capture"]
  Q --> P["Publish and reconcile"]
  A --> Storage
  R --> Storage
  L --> Storage
  P --> DB
  A --> DB
  R --> DB
  Local --> Storage
```

| Decision | Implement by default | Change when |
| --- | --- | --- |
| Frontend | Keep current Next static routes and shared TanStack provider. Use local reducer and selectors for editor controls. Fetch only the content needed by the route and load large editor modules on entry. | Adopt additional client state library when an isolated editor benchmark shows a concrete state update or maintainability problem. |
| API boundary | One same-origin public edge and one typed FastAPI boundary. Add API and build version, server request ID and optional validated correlation ID. Reuse typed successes and stable error codes. Extend API contracts additively. | Split ingress when short authenticated requests cannot meet their budget independently or a partner contract requires isolated ingress. |
| Authority | Workspace membership, allowance, roles, share scope and capability decisions live in PostgreSQL/FastAPI. Client flags are display hints. Use bounded connection pools and short transactions. | Change stores after capturing representative query plans, pool pressure and cost under load. A measured retrieval workload may justify a separate index before a primary datastore migration. [PostgreSQL multicolumn indexes](https://www.postgresql.org/docs/17/indexes-multicolumn.html) |
| Media | R2 stays private and holds raw, proxy, analysis and export bytes. Absolute provider URLs are ephemeral transport. Relational rows retain IDs, provenance, sizes, digests and lifecycle state. Use immutable keys and byte-range playback. | Evaluate distinct delivery edge or proxy format after measuring headroom, first frame, egress, regional latency and range/cache behavior. [R2 signed URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) |
| Compute | Modal functions with explicit per-lane resource and concurrency settings. PostgreSQL arbitration and leases provide durability. Keep a last-good output until a new artifact publishes atomically. | Split ASR or rendering into additional resource classes after profiling actual stage wait, compute time, and source-minute/export cost. Benchmark another provider on the same fixtures before moving. [Modal input concurrency](https://modal.com/docs/guide/concurrent-inputs) |
| Editor | Browser video clock, HTML/Canvas overlay, local edit operations, immutable server revisions, explicit FFmpeg render. Independent modules consume a shared visual and timing contract. | Add worker/offscreen composition, WebCodecs plus demuxing, or a compiled engine in that order as measured feature and performance gaps require. Avoid cross-origin isolation requirements until browser, login and private-media compatibility are proven. [WebCodecs and demuxing](https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API) |
| Progress and telemetry | One short active-job polling owner per scoped query. Stop at terminal and slow or suspend when hidden. Collect sampled timings for the useful user events. Load consented optional telemetry and support after first useful content. | Reconsider multiplexed push only after a sustained mixed-load comparison. Add analytics warehouse, secondary logger or feature-flag vendor when SQL retention, query cost or product needs warrant them. |

### Canonical data, query and consistency contracts

Existing identifiers remain valid. Proposed table and field names below describe ownership and uniqueness. Use existing data helpers or extend a table when it already owns the same lifecycle. Introduce a new table only for independent identity, retention or transition rules.

| Domain | Source of truth and identifiers | Critical query, write rule, or projection |
| --- | --- | --- |
| Workspace and identity | Existing workspaces and memberships plus role, invitations and plan grants in later phases | Authorize on workspace plus user. Cache shell queries by identity, workspace and permission scope. A switch cancels and clears previous scoped requests, optimistic work and signed-link state. |
| Source and import | Existing upload session, proposed private immutable source revision and provider reference | Unique acquisition operation in workspace for normalized source, version and selected range. A renewed upload URL retains upload identity. Provider metadata cache never grants access or settles usage. |
| Job and attempt | Existing jobs, leases, attempts and dispatch reservation | Persist eligible state before dispatch. Include workload, structured stage, attempt counters and stage timestamps. Claim by eligibility and intended lane, with an atomic lease. Terminal publication requires the current lease. |
| Candidates and clips | Candidate curation revision, stable clip identity, last playable artifact and linked score/transcript refs | Keep curation, edit, and export separate as logical records. Project and clip cards are derived projections. Use one bounded listing query with stable cursor ties. Avoid new projection tables until the traced aggregate warrants one. |
| Transcript and analysis | Existing attempt-linked transcript, immutable source/analysis revision, word IDs and timing | Publish version, coverage and identities. Query bounded editor windows and store large payloads in R2. Derive search records from authorized committed revisions and remove them when access is revoked. |
| Edit head and history | Immutable editor revisions keyed by workspace and stable clip, plus conditional head update | Check expected base, validate named operations or snapshot, write revision, update head atomically. Reject conflicting payload for a replay key. Auditing and restoring history creates a new revision. |
| Render and media | Extend clip remakes or its replacement in the same migration. Export job pins edit, media, template and renderer revisions. | Idempotent render identity includes workspace, revision, target/profile and render dependencies. Multiple formats are derived outputs. A stale completion cannot replace a newer visible pointer. |
| Entitlement and accounting | Plan/version, capability snapshot, quota window, immutable meter ledger and balance projection | Unique scoped operation phase. Reserve atomically with admitted work, settle actual units once or release. Read the cached display balance separately from the lock used by money-sensitive writes. |
| Brand, team and distribution | Template versions, private assets, membership and invites, social connections, scheduled delivery and outcomes | Pin template/asset revisions and final export on publish. Separate submission work and provider delivery attempts. Keep credentials outside ordinary resource responses. |
| Developer and events | Key verifier metadata, scoped grants, outbox event and delivery record | Stable event ID and separate attempt ID. Deduplicate business events and allow delivery retries. Consumers use the same domain services and authorization as the studio. |

Measure the existing PostgreSQL query and realistic data first. Candidate indexes are recent workspace jobs by time and ID, workspace/creator creation order, due attempts by state and next eligible time, active revision and export identity, and due publishing jobs. Inspect EXPLAIN with representative cardinality and concurrency before building. A large queue rank scan does not belong in every bootstrap. Observe statements, rows and plans, connection wait, transaction time, serialization, payload bytes and signing separately.

### End-to-end request budgets

| Action | First visible response | Required network and persistence work |
| --- | --- | --- |
| Cold studio entry | Shell, account readiness and first useful Home state | Existing GET /v1/me/bootstrap with one read transaction for a bounded snapshot. Provision the personal workspace once if absent. Defer catalog, analytics, support and provider health. |
| Warm sidebar click | Cached page in the existing shell | Zero immediate requests for fresh account-scoped data. Only explicit invalidation, stale revalidation or a deep route requests data. |
| List and card actions | Loaded rows stay visible. Favourite, collection and Undo Delete respond immediately when reversible. | Cursor pages and narrow writes. Keep optimistic state scoped to account and resource, merge the returned patch, and undo when the API rejects the write. |
| Open clip | Inspector appears before signed-link/media load. | Consolidated existing detail endpoint, bounded link issuance and direct Range requests. Cold first frame is measured separately. No audio download or heavy editor download for grid thumbnails. |
| Type a caption, drag a crop, scrub | Local update follows browser clock. | Zero requests to paint a text or crop change. Scrubbing can request a byte range. Autosave writes just the revision, after the visible update. |
| Save, export, publish | Saved state shows the revision. Render and publish present their own pending or queued state. | Save is one short transaction. Export validates pinned input and schedules one render. Publishing references an already committed export and persists distinct delivery attempts. |

### Review focus and release gates

- Every mutation has double-click, timeout-after-commit, retry, stale worker, account-switch and unauthorized fixtures where applicable. Clear client credentials and private media state on sign-out. Use existing auth origin checks and never log private source text, headers or signed tokens.
- Every release tests one fresh account, one populated account, another tenant and an old artifact. One additive database migration must support the current release and the rollback release. Test a clean install and a pre-change upgrade with disposable PostgreSQL. Pin live canaries to a specific build and backend version.
- Proposed warm budgets are p95 below 200 ms click-to-useful, at or below 300 ms authenticated API round-trip within the measured pilot geography, and at or below 100 ms edit-to-paint for caption/style changes on a named reference device. No blocking server round trip for optimistic feedback. Define cold page, first decoded frame, new job first clip and export timing separately. Collect request and frame distributions, sample sizes and failures. For a sustained capacity claim, capture at least 100 successful observations per named fast path and report failures and timeouts beside latency. Keep single-shot smoke times labelled as samples.
- Use fixture Playwright, targeted Python checks, disposable PostgreSQL and golden media first. Run authorized small live canaries on XOclip using disposable media and synthetic or consenting accounts. Use the same-origin route on 8769 and verify deployed build, trace and pool settings. Mark failed or blocked tests open and record how to repeat them. [Repo guidance](../../AGENTS.md) · [Cost runbook](../BUSINESS-COST.md)
- Keep current provider trial credits, metered cost, enforced cap, real billing and operating spend separate. A broad load test runs against isolated staging under an agreed cost ceiling. Publish measured costs as compute, storage, delivery and provider totals per source minute, export and usable clip.

## 3. Core studio goals

### G0. Establish the serving and measurement baseline

**Outcome.** An authenticated regular account can open Home, Videos and Clip Inspector under a known build, with request counts and independently attributable timings. The baseline catches old exports, wrong upstreams, anonymous results and dropped load iterations.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G0.1 Release identity | Expose a deployed build/version marker and sanitized request ID through the existing API/proxy path. Verify browser asset build, API upstream, route allowlist and fallback. Keep fixture and live bundles distinguishable. Use existing rollout gates for a small cohort and explicit rollback. | A mismatched export/API is visible in the report. Cover a missing bootstrap and show that the named backend actually handled the route. |
| G0.2 Trace spans | Expand existing Server-Timing for auth, DB checkout, named query, media signing and serialization. Join job/attempt events through server-generated IDs. Log only normalized route and error family. Cap optional external telemetry and lazy-load support/feedback. | Unit-check visit and job correlation, masking, bounded cardinality, and a valid response when telemetry fails. |
| G0.3 Bootstrap projection | Extend the existing typed snapshot with only the first-page fields that gate useful shell rendering. Put capability/version hints there, and keep team lists, provider status, full library and preset catalogs independently cached. Keep workspace provisioning once-per-account. | Blank and populated accounts return correctly bounded pages. Navigate cold/warm, switch accounts and sign out mid-fetch. Capture request counts and no document navigation on internal links. |
| G0.4 Put transport claims on firm evidence | Keep existing regional warm/pool/JWKS setup and the preview keepalive change under review. Compare fixed authenticated scenarios changing one setting per run. Record completion, lag, drain, TCP/TLS evidence and success timings. Treat the earlier 300 req/s offered and 845 ms p95 as observations. | The generator identifies target, profile, auth mode, offered rate, completions, errors and incomplete run. Preflight and 401 samples cannot silently enter the authenticated passing profile. |

- [x] G0.1 Release identity — `saas/api/build.py`, identity headers in `RequestTiming`, revision wired into both API deploys, proxy forwarding, `NEXT_PUBLIC_XOCLIP_BUILD` stamp. 11/11 in `tests/test_build_identity.py`. See the 2026-12-06 G0.1 entry in [PROGRESS](../PROGRESS.md#decision-log).
- [x] G0.2 Trace spans — `saas/api/trace.py`: labelled `sql:<verb>:<table>`, `serialize` phase, bounded `error_family()`, `route()` templating, request-id correlation into `events.emit`. 19/19 in `tests/test_trace_spans.py`. See the 2026-12-06 G0.2 entry in [PROGRESS](../PROGRESS.md#decision-log).
- [x] G0.3 Bootstrap projection — `BootstrapLimits` served from live settings with exemptions resolved server-side; dashboard consumes them over its local presets. 7/7 in `tests/test_bootstrap_limits.py`. See the 2026-12-06 G0.3 entry in [PROGRESS](../PROGRESS.md#decision-log). Cached secondary reads remain open: bootstrap is already one statement.
- [x] G0.4 Transport evidence — `scripts/load-verdict.mjs` + `load-generator.mjs` emit a pass/fail verdict and exit code; measured concurrency as the limiter at fixed 300 offered; authenticated profile still unmeasured (no token). See the 2026-12-06 G0.4 entry in [PROGRESS](../PROGRESS.md#decision-log).
- [x] G0 live gate — closed 2026-12-07. The **authenticated profile is now measurable and measured locally** through `scripts/serve_authenticated.py` with a real ES256 token: 100 req/s PASS with 0 failures, 200 passing twice, 300 a genuine shortfall. The gate itself stays open because that run used a locally served API, not the Modal deployment; it still needs a regular invited account through 8769. See the 2026-12-06 entry in [PROGRESS](../PROGRESS.md#decision-log). The harness is ready — `scripts/route-baseline.mjs` now records build identity and compares it with the API, validated end to end with `XOCLIP_REVISION=test1234`. Blocked on a signed-in session and `XOCLIP_LOAD_TOKEN`, neither of which exists in this worktree. Reuse fixture tests for bootstrap, held responses and hosted performance, and keep a sanitized case showing a fresh browser load.
- [x] **G0 live gate — CLOSED 2026-12-07.** Signed-in run over 8769 against the deployed Modal API: `build.agree: true` (frontend and API both `79812ff`), **8 routes, 0 skipped**, 27 authenticated API calls, p95 728 ms, home cold first paint 36 ms, 2 client-navigation loops, touch tap-to-clips 26 ms. The gate earned its keep on its first real run: it returned `agree: false` (export `98cdb37` vs API `70d5b76`) and the export was rebuilt and the API redeployed before it passed. See the 2026-12-07 entry in [PROGRESS](../PROGRESS.md#decision-log).
  The harness itself was repaired across three rounds and now measures a **signed-in** run through the unmodified nginx config: 8 routes, 22 authenticated API calls, `p95 112 ms`, first paint `112 ms`, and the client-navigation loop passing all six steps at 23–43 ms with no document reload. Two routes remain skipped (`creator-tabs`, `touch`) — an account with a single creator and a phone viewport.
  **Original note, kept for history:** attempted twice; half closed, half blocked on the owner. The first attempt recorded "no session" as the blocker. That was incomplete: the dashboard was serving a **403 with an empty document root**, because `xoclip-creator-local`'s bind mount pointed at the inode of a replaced export (host `11831436` against container `11831437`). A `docker restart` re-resolved it and `/` returned 200. The export was then rebuilt with `XOCLIP_REVISION=81e5411` and the served page reports `data-build="81e5411"`.
  - **Measured, not asserted:** `{"frontend": "81e5411", "api": "unknown", "agree": null}` with the note *"the API reported no build; it cannot be compared with the export"*. The API half is `unknown` **because the deployed Modal API predates G0.1**, so there is nothing to compare and the run says so instead of passing.
  - **Still open:** `XOCLIP_BASELINE_SESSION` is unset, so seven routes measured and **nine were skipped** — settings-profile, project-direct, creator-tabs and touch among them. Their timings are absent, not estimated. Closing the gate needs a real Supabase session token, a redeployed API, and a production web export.
  - Three defects in `route-baseline.mjs` were fixed in the same pass: `browserType.launch` rejected `--user-data-dir` so **every profiled run failed before the browser opened**; the frontend build was read from the operator's environment instead of the served page; and that read ran after navigation had moved on, returning `unknown`.
- [ ] **Deliverable.** A repeatable baseline and account-scoped bootstrap with a documented request graph. Preserve the existing backend fallback during compatible rollout.

[DSH boot sequence](OPUSCLIP_SYSTEM_AUDIT_DSH.md#311-boot-sequence-cold-load-of-httpsclipopusprodashboard-observed) · [Deep gateway](OPUSCLIP_DEEP_ARCHITECTURE.md#23-gateway-contract) · [Bootstrap API](../../saas/api/bootstrap.py) · [Queries](../../saas/data/dashboard.py) · [Frontend cache](../../saas/web/features/staging/hosted-library.ts) · [Proxy](../../deploy/nginx-local-creator.conf) · [Load harness](../../scripts/load-generator.mjs)

### G1. Deliver source intake and a durable recorded pipeline

**Outcome.** MP4 and an eligible Twitch VOD follow a single project lifecycle. Saved recipes, preview and quotes are separate from admission. The UI can describe progress, partial results and recovery without inventing phase estimates.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G1.1 Preflight composer | Reuse existing upload/URL/picker controls and the source card. Return stable source reference, duration, language when known, poster, optional eligible ranges and a typed reason code. Keep short metadata requests cancellable and deduplicate rapid paste. Attach original MP4 or approved provider reference, optional SRT and recipe version. Use cached public metadata separately from account allowance. | Swap a slow source for a new one and verify stale data cannot replace the new card. Preview consumes no job, credit or acquisition. Cover private, expired, malformed, too long, and mismatched creator source. |
| G1.2 Resumable transfer | Keep current R2 multipart API and part numbers. Persist upload ID plus verified part progress, renew scoped part URLs, use bounded exponential backoff and jitter, and stage expiration cleanup. Re-open only a safely reselected matching file. Verify owner, supported media, actual bytes/type and ordered part receipts at finalize. | Interrupt after a part, resume without retransmitting confirmed bytes, retry an expired URL, reject a mismatched file and finalize twice. Abort and TTL remove temporary objects. |
| G1.3 Authorized sources and recipes | First finish the existing [Twitch VOD plan](../TWITCH-VOD-PLAN.md). Keep Home guest intake and Creator channel rules. Add provider adapters in batches for approved direct URLs, YouTube, Drive, Zoom, Vimeo and supported sources. Version recipe values for mode, time range, clip duration range, caption language, aspect, genre and requested moments. Offer basic, visual/multimodal, and edit-only paths as explicit settings. | Fixture for each provider proves failure code, cancel and retry, deduplication, and that recipe changes result in the correct submitted options. File and URL converge on one job contract. |
| G1.4 Admission and phases | Use existing POST jobs and Idempotency-Key. Persist queued state, attempt, source and quote/allowance references once, then dispatch after commit. Add stage timestamps for acquisition, proxy/ASR, curation, first output and completion. Projects support partial success when at least one clip is playable. Queue rank is an estimate based on actual eligibility/lane, available from compact active status. Expose ETA only after calibration by input class. | Simulate lost dispatch, delayed retry, stale worker, lost response, partial output, cancellation during a later stage, and terminal replay. Another workspace cannot read or advance a job. |
| G1.5 Progress and automated imports | Reuse one active-only polling owner keyed by workspace and job. Coalesce subscribers between library and detail, back off for hidden/retry states, and stop on terminal or unmount. If channel and playlist auto-import are added, persist cursor/source IDs and enforce one logical import and quota per new recording. | Instrument timers and requests for visible, hidden, complete, lost-response and account-switch cases. Auto-import replays pages without duplicates. Verify existing SSE remains gated until route, EOF, heartbeat, timeout, pooled reads and capacity tests pass together. |

- [x] G1.1 typed refusals and cost — `SourceReason` closed enum + `SourceError`, envelope `{detail, reason}`; preview proven not to consume a job, credit or attempt (5/5 in `tests/test_preview_cost.py`); stale-source ordering pinned. See the two 2026-12-06 G1.1 entries in [PROGRESS](../PROGRESS.md#decision-log).
- [x] G1.2 one retry policy — `upload-retry.mjs` shared by both clients: exponential with jitter, cap, abort-aware, 4xx not retried. 12/12 in `features/projects/upload-retry.test.mjs`; local-upload linear delay replaced and the hosted client gained retry it never had. See the 2026-12-06 G1.2 entry in [PROGRESS](../PROGRESS.md#decision-log). Resume against real R2 **now proven 2026-12-07** against the live bucket: a 3-part upload (5 MB + 5 MB + 1,234 B) uploaded part 1, then listed parts, resumed without retransmitting part 1, completed, and the stored object was byte-identical (10,486,994 B, sha256 match). Cleaned up afterwards.
- [x] G1.4 stage timestamps and partial success — `stages.py` closed vocabulary, migration 0023 `jobs.stage_times`, `Job.stage_times`/`stage_spans`/`outcome`; `complete`/`empty`/`partial`/`failed`/`cancelled`. 11/11 and 13/13. See the two 2026-12-06 G1.4 entries in [PROGRESS](../PROGRESS.md#decision-log). **Corrected 2026-12-07:** the vocabulary did not match the sentences the worker actually sends. A live job (`73c4b4f5`) classified *Getting the audio*, *Writing the transcript* and *Finishing the clips* as `unknown`, so `stage_spans` reported only curation and done — acquisition, transcription and first output were silently absent, which is the one thing this slice exists to show. Fixed in `saas/data/stages.py`; `tests/test_stage_classification.py` 3/3 pins the five real sentences and keeps `unknown` as the honest fallback for a new one.
- [x] G1.4 acceptance now fully covered — isolation, replay, stale worker, lost dispatch, mid-stage cancellation, terminal replay and **partial output** (which was broken: clips rendered before a failure were discarded). See the 2026-12-06 G1.4 entries in [PROGRESS](../PROGRESS.md#decision-log).
- [x] G1.3 Twitch VOD — pricing gate answered from the [R2 pricing page](../TWITCH-VOD-PLAN.md#answered-2026-12-06) (egress free, $0.015/GB-month); migration 0021/0025, `acquire.py`, `POST /twitch-vod/jobs`, `GET /twitch-vod/status`, the preview card, the four scenarios and the recipe contract. 6+8+7+6+13 tests. See the 2026-12-06 G1.3 entries in [PROGRESS](../PROGRESS.md#decision-log). The browser card is covered by `saas/web/e2e/twitch-acquisition.spec.ts` (8/8, desktop and mobile, mutation-checked). **YouTube download — closed as a known limitation, 2026-12-07.** Seven probe runs, recorded in [YOUTUBE-EGRESS-FINDINGS](../../YOUTUBE-EGRESS-FINDINGS.md). The same video downloaded cleanly four times (`4,222,507` B each) and was refused on every later attempt: `0/5` sequential attempts inside one container, `0/6` fresh container spawns, `2/4` across four fresh containers earlier the same hour. So it is **not a permanent block**, **not recoverable by retry**, and it **degrades with use**. No proxy and no cookies were bought or made, so whether either would work is **unproven** — it was deliberately not tested. Decision: keep the metadata preview, do not offer the download, and point the creator at an MP4, a Twitch recording or a Drive link. Revisit only with controlled egress and a measured success rate.
- [x] G1.5 one polling rule — `poll-policy.mjs` shared by the library and detail pollers; hidden tabs back off 4× instead of polling all night, failures back off, 60 s cap, stops when nothing is active. 9/9 in `features/staging/poll-policy.test.mjs`. See the 2026-12-06 G1.5 entry in [PROGRESS](../PROGRESS.md#decision-log). **Corrected 2026-12-07: the hidden-tab rule had never run.** `poll-policy.mjs` returned 10,000 ms for a hidden tab and its 9 tests passed, but TanStack Query only fires `refetchInterval` while the window is focused unless `refetchIntervalInBackground` is set, and it was set on neither poller — so `visible: false` was never reached and a background tab stopped updating entirely. Measured live against a running job: **0 polls in 22 s while hidden** before the fix, **3 polls at 10.2 s gaps** after (2.5 s × 4, as specified). `features/staging/poll-background.test.mjs` now asserts one `refetchIntervalInBackground` per `refetchInterval`, which is the check the isolated policy tests could not make.
- [ ] Auto-import remains a **separable follow-up, deferred by the owner on 2026-12-07**. Owner's words: *"we can skip this now but it is important feature."* Wanted later, not dropped.
  - **The earlier recorded reason was wrong and is corrected here.** It said the Twitch path was "blocked on R2 pricing"; that question was answered on 2026-12-06 (standard storage $0.015/GB-month, egress free, `AbortMultipartUpload` free — [plan](../TWITCH-VOD-PLAN.md#answered-2026-12-06)), and Twitch import has run end to end since. The gate this note pointed at has been open for a day; nobody re-read it. Verify a stated blocker against the repo before repeating it.
  - **What it is, precisely, so it is not confused with browsing.** Creator browse (`GET /twitch-vods`, `twitch-vod-preview.tsx`) is a manual, stateless picker: it lists the newest ten on click and a person chooses. Auto-import is the same fetch with the machine pressing the button, which needs state browse does not have — a remembered high-water mark per channel ("have I already imported 2951235053?"), a paging cursor, and one-import/one-charge de-duplication. The fetching machinery is identical; what is missing is remembering what has been seen.
  - **Why deferring is the right call while the trial credit lasts.** A linked channel could queue multi-hour VODs unattended and spend the $30 trial credit with nobody asking. Browse keeps a human decision in front of every spend. Revisit once a real billing model, a per-channel cap and a quiet-hours policy exist.
  - Request reduction is unmeasured (it needed the G0 gate, which closed 2026-12-07).
- [x] **Live gate — passed 2026-12-07.** Job `ce7895d4` through the deployed stack with a custom recipe (`mode: basic`, `recipe_version: 2`, `min_len: 10`, `max_len: 30`, range `0–120`): **5 clips**, every one 9.6–12.1 s, inside the requested bounds — so the recipe reached the worker and was honoured, which is the part a stored row does not prove. Top clip scored 92. Playback: `readyState 4`, 1080×1920, no media error. `stage_times` on that job carried **all five** stages (acquisition, transcription, curation, first_output, done), which is the G1.4 vocabulary fix observed on a real job rather than in a unit test. Twitch (`73c4b4f5`, score 80) and Google Drive (`375c6441`, ready, 33,223,736 bytes) also ran end to end. **Upload interruption — passed 2026-12-07.** A real 16,781,312-byte MP4 was interrupted after part 1 through the live API: `GET /uploads/{id}` then reported `uploaded_parts: [1]`, the resume sent only part 2 (4,096 B), finalize returned `status: ready`, `source_seconds: 129`, and the object stored in R2 was **byte-identical** to the file sent (sha256 match). **Reload during processing — passed 2026-12-07.** Job `7f5bb72f` was reloaded from the browser while it was at "Finding the best moments"; the page came back on the same job, continued to poll, and finished with **3 clips**, the first playing at `readyState 4`, 17.3 s, 1080×1920 and no media error. **G1 exit gates re-run 2026-12-07 after the Options-window fix, all confirmed in the browser:** (a) local MP4 `35afd940` — 3 clips, 18.2 s, `readyState 4`, 1080×1920; (b) unregistered Twitch VOD `e669f393` — the 337-minute recording defaulted Options to `0–20` minutes and the job stored `range_start: 0, range_end: 1200`, 1 clip at 36.4 s, `readyState 4`; (c) public Google Drive `cd8bb5a4` — 1 clip, 7.9 s, `readyState 4`. Console errors: **0**. `build.agree` reports **true** at revision `a5518c0`. Two defects were found by running these rather than reading them: `start()` forwarded the window to the import but admitted the job with `{source_id}` alone, so every Options value was decorative; and the reuse lookup plus its unique index matched on reference without the window, so a second range for the same recording either reused the wrong source silently or raised a 500. Still unproven: YouTube **download** through the live worker (see G1.3). **Drive through the bar (G1.6):** pasting the Drive link on Home resolved a card (*Google Drive · 00:56*) and pressing **Clip** created job `b96276f2`, which ran the full pipeline (acquisition → transcription → curation → done in 33 s). It returned **0 clips**. Observed: the model answered with an empty list (`windows_succeeded: 1`, `windows_empty: 1`, `ai_proposed: 0`, `tokens_out: 6`) over `word_count: 95` on a 56 s clip. Because the model *answered*, `used_model` is true and the loudness fallback is not taken — that branch is keyed on the model being unavailable, not on it returning nothing. So an empty model list yields an empty job, which is the documented zero-clip outcome and not a failure of the Drive path. Not verified: whether a more lenient `min_len` would have made the model propose something, since the model is non-deterministic and a local reproduction without a configured model takes the loudness branch instead and proves nothing about this case. **YouTube splits into two behaviours, measured separately.** *Resolution* (metadata) is intermittent: it succeeded through the deployed API more than once and was refused at least twice, minutes apart from the same worker. *Download* has been refused **every** attempt — job `42fe0d7a` was rejected with "YouTube asked this server to confirm it is not a bot", and the creator-facing sentence says exactly that. So the bar can show a card and then fail at import, which is the worst of the two states, and it is why the sentence has to be truthful rather than a generic "could not be read". Not yet fixed: cookies from a signed-in account, or an upload path.
- [ ] **Deliverable.** An inviter-ready recorded workflow, an auditable state model, working resume and replay, and a provider adapter checklist. Guest processing needs a separate pilot admission test and budget.

[DSH source controls and contracts](OPUSCLIP_SYSTEM_AUDIT_DSH.md#32-home--ingestion-pipeline) · [Deep upload](OPUSCLIP_DEEP_ARCHITECTURE.md#32-local-upload--the-resumable-gcs-handshake) · [XOclip uploads](../../saas/api/uploads.py) · [Jobs](../../saas/api/jobs.py) · [R2 multipart](https://developers.cloudflare.com/r2/objects/upload-objects/)

### G2. Define project review, the edit document and history

**Outcome.** Creators can open a ready project, select a ranked clip, edit a transcript or trim, save, reload, and resume the exact revision with no export job. Reuse the current native route and inspector.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G2.1 Project and clip projections | Reuse list, detail and saved library API. Add cursor-filtered project cards, clear ready/partial/failed, clipping model/recipe, safe retention hints, and clip-card duration, playback, score and edit status. Preserve search/filter/selection across deep links. Scope bulk select, duplicate, delete, share and favourite to exact IDs and authorized actions. | Cursor ties never duplicate rows. Return from inspector to the same selection and scroll state. Optimistic changes survive route transitions or roll back. Test multi-select and protected/deleted resources. |
| G2.2 Transcript substrate | Reuse the hosted transcript endpoint and attempt reference. Return editor-window words with stable IDs, source timestamps, speaker/chapter metadata when available and coverage. Keep the immutable source transcript. Store text replacements and hidden flags in the EDL. Hide-word means caption omitted, while cut-word/range is a timeline operation that changes audio and image. | Use absent transcript, empty section, partial coverage, multi-speaker Unicode, corrected spelling, hide/unhide, and a spoken word spanning a trim. Verify the time map and visible text. |
| G2.3 EDL and save | Add one typed clip edit API under the current workspace/job/clip namespace. GET loads head. PUT includes expected base revision and mutation ID and returns new revision. Store a validated immutable full snapshot first, with optional operation summary and named checkpoint. Restore creates a new revision. Reuse the existing details PATCH for title and description. | Replaying a timed-out save returns the same revision. A different body with the same mutation ID is rejected. Two tabs with the same base yield one save and one 409 with current head. Drafts remain available for explicit reconciliation. |
| G2.4 Editing interactions | Apply trim, short transcript correction, hide words, simple crop and caption settings through local history, undo/redo and autosave. Show dirty/saving/saved/conflict distinctly. Keep uncommitted drafts scoped to account and clip. Dispose on switch; handle tab close and retry without rendering. | Tests cover keyboard shortcuts, focus, rapid edits, failed autosave, reload, revision restore and another tenant's revision. Assert zero render requests until an explicit export. |
| G2.5 History scaling | Collect document sizes, save frequency and time-to-load. Add named searchable checkpoints first. Introduce periodic snapshots plus validated operation chains only if observed storage or save latency justifies it. Migrate snapshots without dropping old history or changing exported output. | Reconstruct the same normalized snapshot and hash at every checkpoint, reject a missing/corrupt operation, and verify export after rollback to an older checkpoint. |

- [x] **Deliverable.** Stable project/clip identity plus a versioned EDL, undo and conflict handling. **G2.3, G2.4 and G2.5 are complete and verified live 2026-12-08** — see the G2.3 note and G2-PLAN.md. **G2.3 is done and verified live 2026-12-08** — see the note under the table. G3 connects it to media timing, preview, and export.
- [x] **Live gate — passed 2026-12-08, with one caveat.** With an existing authorized clip, save and reload ten caption changes; forced a stale save and retried one acknowledged mutation. Verified the last accepted snapshot, revision count and zero render jobs. **Caveat: the two-tab case was exercised through the API and a simulated 409, not with two real signed-in browser sessions** — sessionStorage is per tab, so a second tab has no session. The reconciliation UI was driven by returning a real 409 shape. Force one stale save and retry one acknowledged mutation. Verify the last accepted snapshot, undo semantics, revision count and zero render jobs.

[DSH projects and ranking](OPUSCLIP_SYSTEM_AUDIT_DSH.md#33-my-projects--project-detail-clip-list) · [DSH edit persistence](OPUSCLIP_SYSTEM_AUDIT_DSH.md#343-mutation-model-how-edits-are-persisted-observed) · [Current inspector](../../saas/web/features/projects/project-detail.tsx) · [Library API](../../saas/api/library.py) · [Transcript data](../../saas/data/transcripts.py)

#### Editing decision list v1

| Field | XOclip contract |
| --- | --- |
| Identity | Server-owned workspace and clip reference, schema version, revision and parent. Reference immutable source media, transcript and template revisions. Tenant scope and ACL are verified on the server. |
| Time | Store integer microseconds. Source is the raw media presentation timeline. Output is the concatenated edited timeline. Segments carry source start/end and output start. Half-open intervals avoid duplicate boundary frames. Reject negative, zero-length and unsupported overlapping intervals in v1. Normalize source start offset and timebase at probe time. |
| Caption and anchors | Reference stable source word IDs. Words carry start/end and optional speaker. A hidden word leaves the audio intact. Word-anchored overlays resolve through the same map. If an anchor was cut, omit it or require explicit re-anchoring. |
| Geometry and tracks | Normalize crop coordinates relative to oriented source, pin output canvas/aspect, allow explicit track order, clip relative offsets, gains and validated defaults. V1 supports a video segment list, captions and one overlay. Subsequent tasks add audio and other layers. |
| Replay | Pin font files, template and render version. Compare normalized snapshot content for export identity. Keep user-owned media scope by reference; transient URLs and expiring grants never enter stored snapshots. |

Fixture: source intervals [2 s, 5 s) and [8 s, 10 s) produce a 5 s output. Source 8.5 s maps to output 3.5 s and source 6 s is cut. Caption and audio export use the same mapping. Include rotated and variable-frame-rate equivalents in G3.

### G3. Build local compositor, preview derivatives and revision-pinned export

**Outcome.** Caption, layout and trim edits preview locally. A validated export request creates one output for a saved revision. A creator can leave the editor while export runs.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G3.1 Clean proxy and media grants | Generate a clean, browser-compatible source proxy on demand for the edit window on the existing worker. Bound resolution/bitrate and probe actual source presentation time. R2 owns bytes. Authorize the clip before issuing a short-lived URL for the precise derivative. Use byte ranges and preserve a usable poster and retry on expiry. | Verify 206/416, CORS on allowed origin, URL expiry/refresh, denied issuance to another tenant, and quiet fallback when a proxy is missing or still being built. Check unsupported browsers and source rotation. |
| G3.2 Local compositor v1 | Use browser video time/frame callbacks with HTML/Canvas overlay and the G2 edit map. Apply caption changes, clean trim, crop and ratio immediately. Load fonts and graphics lazily. Move composition off-thread or adopt WebCodecs only after comparing seek/drag latency, dropped frames, device memory and support. Keep the fallback path. | With a real fixture media file, show exact trimmed range, mapped caption visibility, clean geometry and no render or new media fetch on a caption-style change. Check mobile Safari and Chromium; add explicit capability fallback assertions. |
| G3.3 Export path | Extend the existing remake job to accept pinned EDL revision plus a target/profile. Explicitly save before export. Deduplicate by workspace/revision/target/dependency digest. Render saved words, layout and fonts via the common server renderer. Use an attempt-scoped immutable R2 key and commit the winner, keep last good output if attempt fails, and make older exports available by revision. | Use golden FFmpeg fixtures for ratio, rotation, VFR, subtitle bounds, trim/crop/audio parity, retry and stale worker overlap. Repeated export of same input returns the same job or artifact. |
| G3.4 Downloads and interchange | Ship MP4 and SRT first, then tested FCP7 XML/interchange package with relative references. Add captions-only download, alternative ratios, resolution profiles, bulk bundles and optional upscale as separate targets. Use normal scoped delivery for large exports. | ffprobe confirms output dimensions, duration and audio. SRT timings are monotonic within output bounds. XML parses and all relative assets resolve. Validate an actual Premiere/Resolve import when available before claiming that integration. |
| G3.5 Editor parity expansion | Add waveform/chapters, transcript search, timeline snap/split/merge, speaker layouts, background fit/fill, custom reframing, audio fades/music, transitions, text/graphics and word-anchored layers in small releases. Apply one pinned feature at a time to both preview and export. | Each feature adds an edit fixture, one expected frame or audio check on both surfaces, undo/redo and fallback on device capability. Frame and caption errors are tracked separately. |

- [ ] **Live gate.** In an approved staging account, enter a short clip and log first frame. Make ten local changes, save and reload, then export once. Verify edit-to-paint target, no intermediate render jobs, one persistently identified export, one corresponding usage result and playable output. Keep the legacy remake path behind the compatibility gate until parity passes.
- [ ] **Deliverable.** One end-to-end creator editor path, an audited preview/export contract, and an export regression fixture set. G5 generalizes derivative reuse.

[DSH editor and XML](OPUSCLIP_SYSTEM_AUDIT_DSH.md#34-clip-editor--export) · [Deep mezzanine](OPUSCLIP_DEEP_ARCHITECTURE.md#37-mezzanine--media-delivery) · [Stack media engine](OPUSCLIP_TECH_STACK.md#3-the-editor--media-engine--the-most-distinctive-part) · [Remake API](../../saas/api/remakes.py) · [Renderer](../../saas/workers/remake.py) · [Worker](../../saas/workers/remake_runner.py)

### G4. Improve transcription, curation, ranking and explanations

**Outcome.** Ranked clips have reproducible source timing and understandable rationale. Creators can ask for moments, filter suggestions, and compare candidates without rerunning the whole job.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G4.1 Persist existing breakdown | Finish the in-flight four-dimension work before changing the model. Include migration 0022 in clean and upgrade CI. Preserve dimensions through worker delivery and detail schema. Bump rubric/prompt version and store source model and timestamp. Render sparse breakdowns and legacy scores intentionally. | A fixture flows through selection, worker delivery, artifact publication, detail API and inspector. Missing and zero have different states. A schema through 0020 has an explicit supported deploy order. |
| G4.2 Versioned rubric | Use a human-reviewed candidate rubric with hook, coherence, audience value, relevance, payoff and amount of independent context. Keep overall/curved scores, sponsorship and rank distinct. Persist criterion score, short rationale and evidentiary span when available. Rate clips under a frozen rubric and label outputs that lack complete scores or current trend evidence. | Validate ranges, relevance claims, no fabricated source text, score/completeness/sort behavior, rounding and legacy reads. Compare reviewer agreement and preferred clip rate on a holdout before promotion. |
| G4.3 Transcript engine bake-off | Keep current Sherpa/ASR path for compatibility, benchmark faster-whisper and optionally Qwen3-ASR plus a suitable aligner using timestamp contract v1. Normalize Unicode, timestamps, language and coverage. Pin provider/model/version and source fingerprint. Use current ASR as fallback. Historical provider identifiers are evidence of an interface, not an available model. | Compare word error, timestamp error, dropout, peak memory, runtime and cost per source minute on multilingual, noisy, multi-speaker, silent and long VOD clips. Place model assets behind version and checksum. |
| G4.4 Curation and search | Use transcript-first clip discovery with a bounded window, named recipe, result count and explicit special instructions. Cache the reusable transcript and optional scene/shot/speaker features by source revision. Add prompt curation, reranking and recut funded as separate operations. Start source/clip search with scoped PostgreSQL text search. Evaluate embeddings, visual search and OpusSearch-like retrieval against known relevant clips. | Labelled speech and low-dialogue fixtures verify useful boundaries, ranking, no duplicate spans, partial fallback, private text isolation and whether search finds the known clip. A failed rerank preserves old recommendations. |
| G4.5 Content and score feedback | Implement clip impression/open/export/publish outcome events with rubric/model metadata and privacy controls. Use sampled aggregate feedback, human edits and review for evaluation. Keep scoring explanations outside billing/eligibility logic. | Deduplicate replayed events, enforce tenant and consent, verify source time and score version on each export outcome, and reconcile rough counts to actual actions. |

- [ ] **Deliverable.** Persisted explainable rankings, editable source-aligned transcript, repeatable quality evaluation, and a cost/quality scorecard for model selection.
- [ ] **Live gate.** In an approved cohort, run one held-out speech-heavy and one visually driven or noisy recording through the current candidate and one challenger. Capture timestamp accuracy, first clip time, cost and blinded preference. Verify the persisted rationale in the inspector and compare results to the nominated budget.

[DSH ranking](OPUSCLIP_SYSTEM_AUDIT_DSH.md#333-how-ranking-and-virality-actually-work-observed) · [Stack compute](OPUSCLIP_TECH_STACK.md#44-compute-pipeline--vendors) · [Scoring engine](../../studio/brain.py) · [ASR](../../studio/transcribe.py) · [Worker metadata](../../saas/workers/delivery.py) · [CI migrations](../../.github/workflows/ci.yml) · [faster-whisper](https://github.com/SYSTRAN/faster-whisper) · [Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR)

### G5. Reuse derivatives and ship portable branding

**Outcome.** Preview assets and analysis are generated once per equivalent input. A creator can save a brand and apply it to new or existing clips, while older exports stay reproducible.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G5.1 Media group | Generalize G3's proxy into scoped video, audio-only, wave peaks and poster derivatives. Store a manifest with media, codec, duration, coverage, dimensions, timebase and producer version. Benchmark smaller proxies against 720p. Start with one format and avoid decoding full source audio just for waveform. | Two simultaneous requests share one build. Signed expiry never regenerates media. Old, missing and corrupt derivatives have appropriate fallbacks. |
| G5.2 Analysis cache and retention | Key by workspace, source content/version fingerprint, range, parameters, artifact type and producer version. Keep analysis, proxy and render dependencies separate. Store asset refs with hashes. Use lifecycle sweeps for abandoned objects and expired projects, and respect pinned exports, shares and saved projects. | Test keep-versus-expire races, stale publish, delete with active worker, digest mismatch, re-derive and private sharing expiration. Track that a caption edit cannot invalidate cached ASR or scene analysis. |
| G5.3 Brand Kit and portable catalog | Separate template identity from immutable versions. Provide a small original preset catalog and a JSON render preference schema across supported ratio, background, layout, caption animation, fonts, colors, highlights, emoji, logo and intro/outro. Applying a sample version writes the pinned reference and resolved defaults into subsequent saves. | Fork an original preset, publish two revisions, apply one to a project and selected clips, and confirm old artifacts still reproduce after update or removal. Test missing fonts and allowed overrides. |
| G5.4 Asset library and motion packs | Handle team-owned image, video, audio, alpha media and font assets through scoped storage receipts. Add vocabulary and censor/proper-noun lists as separately versioned text assets. Load version/hash-addressed public motion packs only on active editor use. Verify model and pack checksums where content is loaded from object storage. | Invalid media, unowned assets, excessive quota, failed finalize, revoked member, retention, unsupported asset/font and version mismatch all have test cases. Public assets retain licence and revision metadata. |

- [ ] **Deliverable.** A reusable media manifest and private asset library, original presets and pinned templates, with traceable cache hits and storage lifecycle.
- [ ] **Live gate.** Open the same source twice and verify no duplicate proxy, peaks or analysis build. Export two revisions with a custom template. Publish a new template version, open a historic edit and verify its original appearance. Count bytes and compare first frame, source transfer and export time.

[DSH brand and assets](OPUSCLIP_SYSTEM_AUDIT_DSH.md#35-brand-kit--asset-library) · [Deep media groups](OPUSCLIP_DEEP_ARCHITECTURE.md#37-mezzanine--media-delivery) · [Stack asset packaging](OPUSCLIP_TECH_STACK.md#34-asset-packaging--motion-packages) · [Hosted storage](../../saas/storage/) · [Transcript artifact precedent](../../saas/data/transcripts.py)

### G6. Isolate processing and prove capacity, accounting and Live

**Outcome.** Interactive work stays responsive during acquisition, exports and live recording. Usage explains each admitted operation, and sustained capacity is recorded before widening access.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G6.1 Entitlements | Implement typed capability, enum restrictions, count quota and metered allowance consistent with the bootstrap read. Define effective time, plan version and source of truth. Include upload size, allowed providers/ratios, concurrent jobs, storage, brand seats and publishing where relevant. Check policy in API and again for operations that start later. | Fixture for over-quota, downgrade, plan rollover and an old client. UI and API return equivalent decisions. A cached capability cannot authorize a conflicting write. |
| G6.2 Ledger and billing terms | Define integer units and quote version, expiration and planned versus actual quantity. Model reserve, settle, release, adjustments and optional expiring grants. Atomically lock allowance and create job plus reservation. Enforce scoped uniqueness by operation and phase. Replay identical input, reject changed input. Run in shadow alongside current usage before monetizing. | Concurrent requests against the last available amount, cancellation vs. settlement, same operation retried across API/worker, negative invariant checks, rollover timezone and ledger replay all reconcile exactly. |
| G6.3 Workload isolation | Reserve explicit short request, acquire/ASR, export, Live and background delivery budgets with per-workspace fairness and bounded queues. Reuse leases, reservation, commit-before-spawn and recovery. Keep ingest and render independently throttleable, and classify overdue jobs by stage. Route a new pool via a feature cohort and measure before raising container floors or caps. | Saturate one lane while another can admit, complete and browse. Kill worker leases, replay pending dispatch, check late result and maximum retries. Confirm no duplicate publication or spend. |
| G6.4 Hosted Live | Use the existing Creator tab and timeline. Start, reconnect, segment, choose manual range, clip and stop through durable sessions and separate daily limit. A lease and deadline bound media acquisition even with browser closed. Delay/re-align audio timestamps and test discontinuities. Add auto clips after recovery and fairness are proven. | Use synthetic authorized HLS fixtures for discontinuity, stall, repeated Stop, lease loss, reconnect and exact time mapping. A live clip appears in the normal library without changing VOD admission behavior. |
| G6.5 Authenticated scale test | Model 100, 1,000 and 10,000 sessions separately from jobs. At one navigation per 30 s, 10,000 active sessions yield 333 navigations/s, or roughly 980 API requests/s at historical 2.95 requests/navigation before auth, writes and status. Measure prefetch and active polling independently. Worker planning uses accepted jobs/min × mean work duration in minutes, then applies measured headroom and queue SLO. | Fixed arrival rates, named traffic mix, warm-up, achieved load, dropped iterations, complete drain, per-path latency and service pressure. Run the same setup with prefetch profiles, queue backlog and shared service saturation. |
| G6.6 Capacity release | Target warm API p95 at or below 300 ms and warm UI p95 below 200 ms on the published profile. Set maximum queue age, first-clip budget, 5xx budget and cost envelope per rung before running it. Stop on breached ceiling or rising undrained backlog. Scale the measured constraint. Keep dynamic pricing, broker adoption, multi-region compute and replicas as separate measured decisions. | Stage tests demonstrate pause, backpressure, fallback and backwards-compatible rollback. A slow or rejected request has an actionable API code. Reports explicitly count 429, 5xx, retries and abandoned work. |

- [ ] **Deliverable.** An attributable ledger, independent pace for interactive and media work, tested Live recovery, and a release scorecard per supported traffic profile.
- [ ] **Live gate.** First test one small account and task mix on staging. Confirm real budget and run controlled rungs with distinct identities and at most the accepted spend. Record phase, cost, p95/p99, DB checkout, container occupancy, queue age and recovery. A 10,000-session claim is open until the matching profile drains and meets the reported budgets.

[DSH credits and packs](OPUSCLIP_SYSTEM_AUDIT_DSH.md#314-feature-packs-the-planentitlement-model-observed) · [Deep job clusters](OPUSCLIP_DEEP_ARCHITECTURE.md#34-job-state-machine) · [Capacity](../CAPACITY.md) · [Attempt leases](../../saas/data/attempts.py) · [Live execution](../EXECUTION.md#c-hosted-live) · [Fixed arrival rate tests](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/)

### G7. Complete the creator library, distribution and commerce

**Outcome.** Teams find finished media, review it, publish it reliably, and see attributable status, usage and outcomes.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G7.1 Project library and sharing | Finish saved/temporary/expired states, search and filters, sorting, folders and collections, starred views, retention policy, bulk export and capability checks. Model anonymous share grants as deliberate expiring references with scope and revocation. Keep title/template changes versioned where they affect exports. | Page correctly across equal timestamps, deleted/expired IDs and account switch. Verify share creation, revoke/expire, link to correct immutable media, and bulk selection. |
| G7.2 Connections and destination health | Separate ingestion grants from social OAuth. Start one platform using current connected-app UI. Keep provider token and refresh encrypted or in managed secrets. Store workspace and provider-account mapping, scope/status/expiry and safe reauthorization. | Test permission denial, CSRF/state binding, expired/revoked access, a wrong workspace, duplicate or concurrent connects, callback replay and secret redaction. |
| G7.3 Scheduler and post delivery | Use one publish contract for now and scheduled. Pin a published export revision. Store provider destination, approved copy, local display time and canonical UTC instant. Persist durable work/outbox and separate provider delivery attempt. Reconcile ambiguous provider acknowledgements before retrying. Add reschedule, cancellation, posts by campaign, multi-destination and calendar queue views in order. | Test DST gaps/folds, reschedule concurrent with claim, repeated provider callback, provider rate limit, partial success across destinations and timed-out success. Exactly one delivered post per intended attempt, where provider supports that guarantee. |
| G7.4 Social copy and outcomes | Generate optional platform-specific copy from authorized fields and display edit/approval state. Keep operational delivery status distinct from provider metrics. Track provider collection time, unknown and stale data, and a small set of explicit metric meanings. Add campaign and account/date filters. | Empty, zero, pending, expired and unsupported metrics render distinguishably. Backfill, DST boundaries, late data and entitlement downgrade maintain correct totals. |
| G7.5 Team workflows and account lifecycle | Keep the personal workspace and add invitations, roles, entitlement seats, roles for sharing/export/publishing/billing, review and approval, localizable account UI and notifications. Implement deletion, recovery and privacy lifecycle over content, posting and object grants. | Test single-use invitations, last owner, concurrent seat claims, expired invite, revoked member with pending operation, delivery after approval changes, account deletion and recovery with sessions. |
| G7.6 Commerce | Integrate a hosted checkout provider such as Stripe after G6. Use verified callbacks, reconciliation and immutable ledger credits. Add subscription, checkout/upgrade, consumption history, permitted credit adjustments and operator audit. Keep payment data outside XOclip. | Exercise repeated/out-of-order callbacks, payment failure, renewal, cancellation, stale quotes, refund policy and reconciliation with no duplicated grant. |
| G7.7 Customer and mobile surfaces | Finish onboarding, language resources, responsive controls, notification preferences, status/degraded state and support surfaces. Defer optional support SDK and marketing analytics until useful content and consent. Use a simple status/feedback path until measured demand justifies providers. | Visual and accessible journeys on phone/desktop for cold/empty/failed/over-quota, reduced motion, keyboard navigation and requested deletion. Track request budget and consent events. |

- [ ] **Deliverable.** A complete one-provider publish journey, attribution for export and delivery, and commercial/team paths behind verified entitlements. Add each subsequent social adapter as its own release.
- [ ] **Live gate.** Use a controlled test account to connect, schedule, reschedule and verify one approved private/sandbox post. Record provider status and polling/callback behavior. Run sandbox checkout and callback replay. Review a second workspace and a read-only member.

[DSH library](OPUSCLIP_SYSTEM_AUDIT_DSH.md#33-my-projects--project-detail-clip-list) · [DSH post and analytics](OPUSCLIP_SYSTEM_AUDIT_DSH.md#36-post-section-calendar-analytics--social-media-integrations) · [Existing library and collection API](../../saas/api/library.py) · [Connected apps](../../saas/web/features/settings/local-connected-apps.tsx) · [Queue shell](../../saas/web/features/queue/post-queue.tsx) · [Roadmap](../ROADMAP.md)

### G8. Add external automation on the same core services

**Outcome.** Developers submit, read, edit, export and publish with scoped automation. The browser and public API share the same admission, ACL, revisions and ledger.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G8.1 Versioned developer API | Publish documented resource, job, transcript, export and collection contracts. Reuse the same domain layer. Use opaque cursor page order, a stable error format, operation IDs, Retry-After for retryable overload, and separate monthly, rate and concurrency limits. Gate on conformance tests and version compatibility. | Test browser/API policy parity, inclusion of pagination ties, correct 429 vs. contract refusal, expiry and changed payload using the same idempotency key. |
| G8.2 Developer credentials | Use workspace-scoped least-privilege keys with identifiable prefix, one-time secret display, stored verifier, expiration, rotate/revoke and metadata listing. Keep API keys separate from webhook secrets. Audit key use without retaining the key. | Use allowed, insufficient, expired, revoked and rotated keys. Metadata reads and logs contain no secret. A key for a deleted workspace cannot retrieve former artifacts. |
| G8.3 Webhooks and connectors | Write stable lifecycle events into an outbox in the same commit as the transition. Deliver signed timestamps and event IDs with bounded retry/backoff, attempts and manual replay. Constrain callback destinations to approved network targets. Add public status polling too. Use the same contracts for optional no-code integrations and MCP. | Fail, retry and recover delivery. Verify signer rotation, rejection of tampered payload/replay, destination validation, delivery fan-out, and stable event ID across attempts. |
| G8.4 Agent interface | Map browse, transcript, edit patch, clips, export and schedule to a thin MCP adapter. Ask the user to confirm billable generation or publication where required. Return operation IDs and audit intent, permission and provider outcome. | Test tool scope, accidental replay after timeout, confirmation and refusal, partial delivery, rate-limit behavior, and no new admin capability. |

- [ ] **Deliverable.** Public endpoints, a self-service key lifecycle, delivery logs and a scoped agent integration.
- [ ] **Live gate.** With a short-lived staging key, submit one authorized fixture, read transcript, edit, export and receive a verified webhook exactly once logically. Verify attempted replay, revocation and ledger. Add provider integration tests before exposing scheduling tools.

[DSH developer surface](OPUSCLIP_SYSTEM_AUDIT_DSH.md#37-api-access--developer-surface) · [DSH API inventory](OPUSCLIP_SYSTEM_AUDIT_DSH.md#61-full-api-endpoint-inventory-httpsapiopusproapi) · [OpusClip API](https://www.opus.pro/api) · [OpusClip MCP](https://www.opus.pro/mcp)

### G9. Expand advanced creation tools without destabilizing the core

**Outcome.** The high-cost and specialized competitor capabilities have explicit XOclip release slices. Each tool returns an editable result with visible eligibility, cost and fallback.

| Slice | Implementation contract | Offline acceptance |
| --- | --- | --- |
| G9.1 Editing assistants | Add optional filler and silence removal, bad-take suggestions, automatic clipping, visual hooks, on-demand caption regeneration and speaker reframing. A suggested edit becomes a previewable G2 operation or set of operations. Apply keeps the creator's current revision intact in history. | Golden take and silence fixtures verify that an accepted suggestion maps to the intended words and frames, can be undone and does not change unrelated tracks. |
| G9.2 Generative assets | Add stock and licensed B-roll first, then image or video generation, motion graphics, automatic music/SFX, text animations and selected thumbnail generation. Route each through scoped request, quote, approved provider and content provenance. Cache compatible outputs and pin the selected asset in the EDL. | Mock provider success, rejection, malformed/oversize output, cancel after reserve and fallback. Each output is private and is added only to the intended revision. |
| G9.3 Speech and presentation tools | Add enhancement, translation/caption tracks, dubbing, voiceover and optional eye-contact/matting/avatar effects as gated tools. Use opted-in, authorized voices and assets. Feature-detect on-device inference, measure fallbacks and keep audio sync. | Compare timing and quality on two languages and overlapping speech. Test allowed and revoked voice/asset grants, unsupported hardware, and a reversible edit with no collateral track changes. |
| G9.4 Focused routes and assisted creation | Add smaller entry flows for clipping, captions, reframe, transcript, thumbnails and batch imports using the same jobs and editor. Build an assistant workspace on G8 only when it can reliably reuse that core. Place higher-cost enterprise policies, dedicated storage/queue, SSO and data retention here. | From each entry point verify actual output, account quota, equivalent status and reuse of the same workspace and library. Validate downgrade and rollback with existing assets. |

- [ ] **Deliverable.** A modular tool catalog with the same edit, accounting and media primitives. Track individual tools and releases independently.
- [ ] **Live gate.** Pick one feature at a time. In an approved test workspace compare quality, processing time and cost against the existing workflow on fixed owned fixtures. Verify the edited result through preview and export, then limit rollout to the tested capability/plan/device set.

[DSH editor tools](OPUSCLIP_SYSTEM_AUDIT_DSH.md#345b-ai-tool-endpoints-callable-from-the-editor-templated-bundle) · [DSH secondary surfaces](OPUSCLIP_SYSTEM_AUDIT_DSH.md#38-sub-tools--secondary-surfaces-for-completeness) · [OpusClip capability catalog](https://www.opus.pro/pricing)

## 4. Implementation boundaries and release order

### Route and contract ownership

Use W below for /v1/workspaces/{workspace_id} and C for W/jobs/{job_id}/clips/{clip_id}. Paths marked proposed describe interface intent. When starting a task, check the exact existing route and response types against OpenAPI and reuse an existing route with equivalent semantics. Keep legacy UI/domain adapters within their existing surface during the transition.

| Surface | Retain now | Extend or add by goal | Suggested ownership |
| --- | --- | --- | --- |
| Shell, access and profile | GET /v1/me/bootstrap, existing profile, usage and auth paths | G0 adds typed bootstrap hints and measurements, G6 owns effective capabilities, G7 owns account/role/commerce | [Existing bootstrap](../../saas/api/bootstrap.py) · [Data snapshot](../../saas/data/dashboard.py) · [Query provider](../../saas/web/features/staging/hosted-query.tsx) · [Auth](../../saas/api/auth.py) |
| Intake and review | W/uploads, W/jobs, job detail, transcript, links and workspace library | G1 adds normalized source/recipe contract while preserving Twitch preview, G2 adds filtered projection, G5 adds an authorized media manifest | [Uploads](../../saas/api/uploads.py) · [Public VOD](../../saas/api/public_vod.py) · [Jobs](../../saas/api/jobs.py) · [Hosted transfer](../../saas/web/features/staging/staging-client.ts) |
| Editing and rendering | Existing clip details PATCH and C/remakes | G2 introduces GET/PUT C/edit as draft/revision boundary. G3 extends C/remakes with edit revision and output target, preserving old input during rollout. | Add a focused edit data/API module when implementing. Reuse [remake admission](../../saas/api/remakes.py), [remake store](../../saas/data/remakes.py), and the [remake worker](../../saas/workers/remake_runner.py). |
| Branding | Existing clip options and presets | G5 adds versioned workspace Brand Kit and asset contracts, and attaches pinned revisions to clip edits. | Keep catalog fetch out of shell. Begin with [clip options](../../saas/api/remakes.py) and [existing controls](../../saas/web/features/projects/local-clip-options.tsx). |
| Publishing | Existing Connected Apps and queue UI concepts | G7 defines workspace connection, delivery list and publish/schedule actions. G8 wraps the same services. | Reuse [connected-app UI](../../saas/web/features/settings/local-connected-apps.tsx) and [queue UI](../../saas/web/features/queue/post-queue.tsx). Keep OAuth and provider adapters in backend feature modules. |
| Ops | Existing attempt, queue and model/operator APIs | G0 adds trace/version, G4 adds quality/score provenance, G6 adds ledger checks, per-lane capacity, queue age and admission controls | [Ops](../../saas/api/ops.py) · [Attempt data](../../saas/data/attempts.py) · [Hosted ops UI](../../saas/web/features/staging/hosted-ops.tsx) |

### Dependency order

| Release | Required slices | Checkpoint outcome |
| --- | --- | --- |
| R1. Trusted baseline and recorded pilot | G0, G1.1–G1.4. Repair the scoring migration and delivery regression from G4.1 before combining releases. | Known deployed version and a real MP4/Twitch playback with reliable progress, replay and bounded spend. Start with the existing [recorded pilot](../ROADMAP.md#pilot-delivery). |
| R2. First editor | G2.1–G2.4, G3.1–G3.3; shape test fixtures before changing persistence. | One authorized real clip supports live caption preview, saves without rendering and exports one pinned revision. Actual preview/export parity is visible. |
| R3. Editing depth and reuse | G3.4–G3.5, G4.2–G4.5, G5.1–G5.4. G2.5 optimization follows measured history size. | Reliable interchange, explainable scores, original brand options, sustained derivative reuse and optional advanced editing one track at a time. |
| R4. Growth and Live | G6.1–G6.6. A restricted Live pilot can progress alongside R2 with independent allowances and worker limits. | Capacity report plus ordered release at each acceptable rung, accounting reconciliation and deploy/rollback proved. |
| R5. Distribution and commerce | G7.1–G7.7. Social delivery needs G3 export; billing needs G6.2. | One verified social adapter and one verified checkout/reconciliation journey before widening. |
| R6. Developer and advanced features | G8, G9 and the remaining G1 source adapters/auto-import. | Developer and agent workflows reuse established contracts. Introduce expensive models, effects and enterprise features individually. |

**Infrastructure promotion criteria.** Evaluate alternative stacks with the same versioned load script, dataset, first-frame fixture, age of queue and expected request mix. Hold provider changes until the proposed split shows an actual gain against the current baseline. Typical reasons to revisit are interactive capacity missing its p95 with CPU/connection evidence, lane starvation, repeated transfer costs that footprint optimizations cannot resolve, or a new compliance region. A comparison reports wall-clock times, success/error mix, total service cost, deployment effort, rollback and old data compatibility. Test a read-only shadow snapshot before switching writers or replacing a datastore. Keep one authority for authorization and money throughout.

### Execution checklist by slice

The descriptions and per-goal gates above are the acceptance contract. Mark a slice complete when its relevant offline tests pass and its specific live journey is recorded. Keep a slice open when its live proof is queued, blocked by the budget or missing. Move each started step into Execution with an owner and exact reproduction commands.

**Reading the two lists.** The `[x]` records earlier in this file mark *offline work finished and evidenced* — each names its tests and its PROGRESS entry. The checklist below marks *the live journey recorded*, and every box there stays open because **nothing in this branch is deployed**: the running API predates G0.1, so no slice has a live proof. The two are not in conflict; they answer different questions.

#### G0 slices

- [x] **G0.1** Release identity
- [x] **G0.2** Trace spans
- [x] **G0.3** Bootstrap projection
- [x] **G0.4** Put transport claims on firm evidence

#### G1 slices

- [x] **G1.1** Preflight composer
- [x] **G1.2** Resumable transfer
- [~] **G1.3** Authorized sources and recipes — **Twitch + Google Drive verified live.** YouTube: **known datacenter-IP limitation, accepted 2026-12-07 — not worked around.** Metadata preview stays; download is not offered and the refusal tells the creator to upload an MP4 or paste a Twitch or Drive link. Zoom/Vimeo not started (not asked for). Recipe version, `mode` (`edit_only` honoured, `visual` accepted-not-implemented) and `caption_language` added 2026-12-07
- [x] **G1.4** Admission and phases
- [~] **G1.5** Progress and automated imports — polling done; auto-import deferred by owner 2026-12-07

#### G2 slices

- [x] **G2.1** Project and clip projections — **every contract item delivered and verified live 2026-12-08.** Cursor page, clip cards, project state, retention honesty, scoped bulk delete/duplicate/favourite, share tokens, hosted multi-select, and section/filter/sort/scroll deep-link preservation. `GET /jobs` answers `{jobs, next_cursor}` and over-fetches by one, because a client inferring the cursor from `len(rows) == pageSize` advertises a page that does not exist. Measured live: 56 rows over 6 pages, **zero duplicates**, terminating on a 6-row page that reports `null`; an unknown cursor returns an empty page, not an error. Clip cards carry server-derived `duration` (clamped at zero), `playback_ready` and `edit_status` (`original` until G2.3 exists). Cards carry `project_state` (`in_progress` / `ready` / `empty` / `partial` / `failed` / `cancelled`), keeping `empty` distinct from `failed` so a creator is not told a job failed when it ran and produced nothing. `retention` is **null on purpose**: no retention sweep exists in this codebase, so a date would be a promise nothing keeps. Bulk delete and favourite take an explicit, bounded list of ids — never a predicate — and refuse an empty list, a duplicate, a bare string and more than 50 ids with a **422**; a mixed batch reports each id separately (`succeeded: 1, failed: 1`) rather than one verdict, and the browser sends exactly the two selected ids. **Protected and deleted resources behave.** Deleting an already-deleted job answered `ok: true` until it was tested against the deployment — the caller could not tell "removed now" from "already gone" — so the rule lives in one `delete_refusal()` shared by the single and bulk paths: `Already deleted.` and `Wait for processing…`, verified live for both, with a nonexistent id answering `Video not found.` **Bulk select had been disabled for every signed-in account** (`selectable={!hosted}`), so the endpoints were unreachable from the product that needed them; the hosted path now hides optimistically and rolls back the ids the server refused. The **inspector round trip** was measured: `?section=favourites` → `?section=favourites&job=…` → back to `?section=favourites` with Favourites still selected, zero console errors. Filters and sort are in the URL too, so a reload or a shared link keeps the view: loading `?sort=old&filters={"clips":"none"}` listed the 4 no-clip videos with `Filter 1` active, and `?filters=notjson` fell back to all 10 rather than blanking the list. Scroll is restored on return from the inspector: captured when the inspector opens and applied when the list returns, measured 519 → 519. **Caveat:** the browser's own history restoration may contribute here too, so this is proven to work rather than proven to be the code's doing alone. **Duplicate** re-runs a project from its own source and recipe under a fresh idempotency key — reusing the original's key would return the original through `by_key` and the duplicate would silently never happen. **It is cost-guarded**, because one press was measured creating **9 jobs at the same second**: the batch is capped at 5 (deliberately below `MAX_BULK`'s 50, since duplicating is far more expensive than favouriting) and any batch needs `confirmed: true`, with the check running *before* anything is created — a batch that fails halfway has already started renders. Verified live: 6 ids → 422 "Duplicate at most 5 videos at once — each one is a full render.", 2 unconfirmed ids → 422 "Confirm that you want to duplicate these videos…", and **zero jobs created** in either case. The UI prompts before the request with "Duplicate 2 videos? Each one starts a full render and uses credits.", and declining keeps the selection. Verified live: `created: [53854a28…]` with `source_id` and `clip_options` identical to the original, and the selection bar reports "Duplicated 1 video". **Share** issues a token whose plaintext is returned once and never stored — only a SHA-256 hash is persisted, so a leaked row is not a working link (migration `0030`). Expiry bounds every link automatically; revocation wins before expiry so it is never advisory. Verified live: issue → **201** with a token, the table holding only a 64-character hash, revoke → **200**, a replay → **404**, and `revoked_at` set. The first live call answered **500** with `InsufficientPrivilege` because a new table inherits none of the schema's grants; the API role now has SELECT/INSERT/UPDATE and deliberately not DELETE, since a share is revoked rather than removed.
- [x] **G2.2** Transcript substrate — **every contract item delivered and verified live 2026-12-08.** Stable ids, editor window, five coverage states, and hide/unhide as a pure projection. Words carry `w<index>` scoped to an attempt, so an edit can name a word after timestamps move; a content hash was rejected because two identical words at the same millisecond collide and the source transcript is immutable. `start`/`end` return only overlapping words, keeping a word that straddles an edge. Coverage is `absent` / `uncovered` / `partial` / `full` / `empty`. **`empty` was added only after calling the deployed endpoint**: a 400–500 s window returned 0 words with coverage `full`, because this transcript has a real 246-second silence from 340.3 s to 586.3 s. Coverage alone cannot tell silence from speech, so the classification takes the word count. Measured live on job `e669f393`: 0–300 s → `uncovered`, 400–500 s → `empty`, 326–400 s → `partial` (15 words), 1190–1300 s → `partial` (21 words). `w`/`s`/`e` are untouched so the transcript panel keeps working. **Open, and correctly so:** speaker metadata is absent because the model returns none — inventing it would be worse than omitting it, and the field is present so it fills in when a model provides it. Hiding and cutting are modelled as two distinct operations in code, but *storing* those flags belongs to the edit document (G2.3), which is out of scope; the vocabulary exists so the EDL can adopt it rather than reinventing it.
- [x] **G2.3** EDL and save — delivered, verified live 2026-12-08
- [x] **G2.4** Editing interactions — delivered, verified in the browser 2026-12-08
- [x] **G2.5** History scaling — measured, diff chains declined on evidence 2026-12-08

#### G3 slices

- [x] **G3.1** Clean proxy and media grants
- [x] **G3.2** Local compositor v1
- [ ] **G3.3** Export path
- [ ] **G3.4** Downloads and interchange
- [ ] **G3.5** Editor parity expansion

#### G4 slices

- [ ] **G4.1** Persist existing breakdown
- [ ] **G4.2** Versioned rubric
- [ ] **G4.3** Transcript engine bake-off
- [ ] **G4.4** Curation and search
- [ ] **G4.5** Content and score feedback

#### G5 slices

- [ ] **G5.1** Media group
- [ ] **G5.2** Analysis cache and retention
- [ ] **G5.3** Brand Kit and portable catalog
- [ ] **G5.4** Asset library and motion packs

#### G6 slices

- [ ] **G6.1** Entitlements
- [ ] **G6.2** Ledger and billing terms
- [ ] **G6.3** Workload isolation
- [ ] **G6.4** Hosted Live
- [ ] **G6.5** Authenticated scale test
- [ ] **G6.6** Capacity release

#### G7 slices

- [ ] **G7.1** Project library and sharing
- [ ] **G7.2** Connections and destination health
- [ ] **G7.3** Scheduler and post delivery
- [ ] **G7.4** Social copy and outcomes
- [ ] **G7.5** Team workflows and account lifecycle
- [ ] **G7.6** Commerce
- [ ] **G7.7** Customer and mobile surfaces

#### G8 slices

- [ ] **G8.1** Versioned developer API
- [ ] **G8.2** Developer credentials
- [ ] **G8.3** Webhooks and connectors
- [ ] **G8.4** Agent interface

#### G9 slices

- [ ] **G9.1** Editing assistants
- [ ] **G9.2** Generative assets
- [ ] **G9.3** Speech and presentation tools
- [ ] **G9.4** Focused routes and assisted creation

### Verification commands and evidence format

For each slice, confirm the matching script's environment in current CI before executing it. Use the existing test directories and fixture identities and keep verification out of the production database.

| Area | Starting verification |
| --- | --- |
| Dashboard and editor | From saas/web, run npm run typecheck and npm run build:fixtures, then the existing hosted fixture Playwright workflow for bootstrap, held responses, cloud library and the relevant project/editor cases. Verify the real production export separately when the live bundle changes. |
| Jobs, pools, tenancy and media | Use the CI migration path for clean and upgrade databases. Run tests/test_hosted_performance.py, test_hosted_identity.py, test_hosted_uploads.py, test_hosted_jobs.py, test_hosted_artifacts.py, test_hosted_worker.py and test_hosted_remake.py as appropriate with disposable PostgreSQL and fake storage. Some standalone tests truncate data. Keep them on fixtures. |
| Shared engine and timing | Run python tests/run.py for Studio changes using the repository's configured fixture environment. Add focused word-timestamp, renderer and ranking fixtures. Use ffprobe or the renderer's existing frame fixtures for artifact checks. |
| Scale and costs | Start with scripts/check_hosted_capacity.py and authenticated scripts/load-generator.mjs against an approved target. Keep the concurrency mix and abort thresholds fixed for any comparison. Read the Business Cost runbook before spending and verify the actual cap. |
| Real-device and failure playback | Use the built preview on desktop and phone with a small consented clip and a non-admin account. Record viewport, browser, network and hardware. Play after a hard refresh, seek, edit, save, reopen and export. Capture measurable outcomes before any broader release. |

Record goal/slice, revision, fixture, environment and identity role, expected result, observed result, request and media timings, sanitized trace location, measured metered cost, rollback and next action. Review data schema, UI action semantics, async failures, version compatibility and cost in the same handoff.

### Research coverage and follow-ups

| Audit area | Covered at | Remaining research or validation |
| --- | --- | --- |
| Every major route and gateway family, auth, entitlements and credit envelopes | G0, G6–G8 | Exact competitor database schema is private. Compare our decision and serving metrics from authenticated traces rather than assuming a Mongo/Redis migration reproduces performance. |
| Upload handshake, recipes, job states, grants, media and streaming | G1, G3, G5, G6 | Connect each new authorized source separately, compare projected and actual source cost, and validate byte-range, proxy expiry and retry on target devices. |
| Clip detail, score, editor, brand, history and export | G2–G5, G9 | Preserve wire/bundle distinction for unexercised tools. Verify Preview/Save/Export independently. Measure XML compatibility in real target applications. |
| Scheduling, analytics, teams, developer access, automation and secondary features | G7–G9 | Some flows were plan-gated or inferred in the audit. Require approved XOclip test credentials and provider sandbox results for actual feature release. |
| Tooling and proof quality | G0 and cross-cutting review | Keep optional static tooling isolated. Compare confirmed findings, count unsupported coverage, and serve no role in the product runtime. |

**First implementation handoff.** Reconcile G0.1 with the running export and API before changing routing. In parallel where owners are available, finish the G1 eligibility path and G4.1 persistence fix without combining deployments. Start G2/G3 with a single clip or fixture carrying the existing transcript. The first editor release must demonstrate a persisted caption edit and a local visual update, with zero intermediate render admissions and one explicit export in the acceptance journey.

#### G2.3 status: delivered and verified live (2026-12-08)

`xoclip.clip_edits` stores one row per immutable revision. The API role holds `SELECT` and `INSERT` and is **denied
`UPDATE` and `DELETE`**, checked with `has_table_privilege` rather than assumed, so append-only is a property of the
database and not a convention in the handler.

Routes, all under the existing namespace:

```
GET    /v1/workspaces/{w}/jobs/{j}/clips/{c}/edit                 head, or revision 0 derived from the clip
PUT    /v1/workspaces/{w}/jobs/{j}/clips/{c}/edit                 append a revision from a stated base
GET    /v1/workspaces/{w}/jobs/{j}/clips/{c}/edit/revisions       history, newest first
POST   /v1/workspaces/{w}/jobs/{j}/clips/{c}/edit/checkpoints     name a revision
POST   /v1/workspaces/{w}/jobs/{j}/clips/{c}/edit/restore         append a copy of an older revision
```

Measured against the deployment:

| Acceptance case | Observed |
| --- | --- |
| `GET` head before anything is saved | `200`, `revision=0`, `synthesised=true`, segment `3.93 s → 19.23 s` derived from the clip |
| Save from base 0 | `201`, `revision=1`, `parent_revision=0` |
| **Replaying a timed-out save** | Same mutation id returned `revision=1` again — no second row |
| Same mutation, different body | `422 "That mutation already saved a different edit."` |
| **Two tabs, same base** | Second save `409` carrying the current head, so the client reconciles without another round trip |
| Checkpoint on revision 1 | Appended `revision=2` with label `before captions` and revision 1's hash |
| Restore revision 1 | Appended `revision=4`, label `restored from 1`, hash equal to revision 1 |
| **Zero renders** | `clip_remakes: 0`, new jobs: `0`, `clip_edits: 4` |

The stored chain is dense and honest:

```
rev 1  parent 0  hash 90bbe8b095aa
rev 2  parent 1  hash 90bbe8b095aa  label "before captions"
rev 3  parent 2  hash 6085e1042300
rev 4  parent 3  hash 90bbe8b095aa  label "restored from 1"
```

Revision 2 proves a checkpoint does not change the document; revision 4 proves a restore is an append rather than a
rewrite. Neither the tail cut nor the source duration is guessed: the time map reports only the ranges it can prove,
and export supplies the rest.

Three defects in the routes were found only by calling the deployment, not by the tests: the path was missing `/jobs`,
the clip lookup used the card projection which omits `attempt_id`, and `get_for_member` returns `start_seconds` where
the card query aliases `start`. Each is now pinned by a structural test so it cannot silently return.
