# XOclip Studio architecture and implementation plan

**Date** 2026-12-06 · **Status** Proposal for step-by-step execution

> For implementing agents, use the repository's execution and review workflow. Implement one independently verifiable slice at a time. Check off work after its required tests and evidence are recorded.

**Goal.** Give creators the workflow breadth benchmarked in OpusClip, using XOclip's own interface: import, find and rank clips, edit in real time, apply a brand, export, publish, and measure results. Keep Twitch VOD and Live as first-class XOclip workflows.

**Architecture.** Retain Next.js, TanStack Query, FastAPI, Supabase Auth and PostgreSQL, Modal workers, and private Cloudflare R2. Separate browser preview, saved edit state, and final render. Protect interactive API capacity from media workloads, and scale from measured latency, queue age, and cost.

**Specification and tracking.** The [signed-in audit](OPUSCLIP_SYSTEM_AUDIT.md) in the research working tree is the benchmark baseline. Public references below are available separately. The [PRD](../PRD.md) owns product decisions, [ROADMAP](../ROADMAP.md) owns release order, [EXECUTION](../EXECUTION.md) tracks work and acceptance checks, and [PROGRESS](../PROGRESS.md) records completed evidence. Link these task IDs into the existing records as each package starts.

## 1. What we can learn from OpusClip

| Evidence | What it establishes | What XOclip should adapt |
| --- | --- | --- |
| Browser audit and public dashboard assets | Next.js and TanStack Query assets, a separate JSON API, browser-to-GCS resumable upload, asynchronous project creation, HTTP progress polling, signed MP4 byte-range previews, distinct editor and project routes | Cached route transitions, direct media transfer, durable jobs, distinct first-frame and export timings |
| Browser response shapes | Project, clip, `screenplay`, `renderPref`, ranked outputs, credit reads, and some workspace bootstrap data. Two projects changed the displayed balance from 90 to 86. | Explicit workspace read models, versioned edit and render contracts, and a transactionally reconciled ledger |
| Public editor and MCP descriptions | Word timing, editing scripts, captions, reframing, export, collections, and scheduling are supported surfaces. | Define an edit document, map time explicitly, and share the same actions across UI, API, and later MCP. [OpusClip MCP](https://www.opus.pro/mcp) |
| Public company disclosures | Google Cloud, MongoDB and Redis are company-level evidence. A company posting for Agent Opus names GKE, Temporal and PostgreSQL. The original clipper's table layout, database access patterns and routing remain private. | Keep PostgreSQL as XOclip's operational and transactional store. Choose indexes and read models from our queries and tests. [Trust Center](https://trust.opus.pro/?format=html) · [Engineering stack](https://jobs.ashbyhq.com/opusclip/02c5fdd5-5818-4a7f-999c-6071ddbe00fe) · [Agent Opus infrastructure posting](https://startup.jobs/founding-devops-engineer-infrastructure-reliability-opusclip-7832841) |
| Additional findings supplied in the brief | C++/WASM, WebCodecs and ONNX matting, diff chains, dual timebases, delete flags, 47 packs and 46 presets, six scores, analysis cache and `mud`/`gold` names. The research file in the accessible worktrees does not independently verify those precise implementation claims or quantities. | Treat these as design leads. Measure the effect we want and implement the smallest equivalent capability. |
| Company and model claims | OpusClip's terms identify Opusclip Inc. and its published announcement names SoftBank Vision Fund 2 as an investor. Anthropic ownership and OpusClip's current production ASR model remain unverified. Qwen3-ASR is a public Alibaba Cloud project. | Keep the current ASR as a baseline and compare candidates on timestamps, quality, latency and cost. [Terms](https://www.opus.pro/terms-of-service) · [Funding announcement](https://www.opus.pro/blog/opusclip-raises-a-new-round-of-funding-from-softbank-and-launches-opussearch) · [Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR) |

**Capacity evidence.** The competitor audit has two ingestion examples and five dashboard-route observations. The upload response took about 6.3 s and the YouTube metadata response about 4.6 s. Competitor operating cost, throughput and user concurrency are unknown. In our own [capacity record](../CAPACITY.md) and [R3 review](../EXECUTION.md#r3-measure-dashboard-capacity-separately-from-video-processing), the new keepalive setting is a useful candidate. The historical proxy comparison was invalid, the recent runs used different offered rates, and the reported 845 ms p95 after tuning misses the 300 ms target. Treat 300 req/s as an offered-load observation until authenticated comparable runs pass the latency gate.

## 2. Target architecture and trade-offs

```mermaid
flowchart LR
  UI["Next.js studio and browser preview"] -->|JSON, bearer session| API["Same-origin FastAPI"]
  UI -->|Scoped upload and range playback| R2["Private R2 media"]
  API -->|Membership, reads, revisions, reservations| DB["Supabase PostgreSQL"]
  API -->|After commit| D["Bounded dispatch"]
  D --> I["Acquire and analyze"]
  D --> E["Render and export"]
  D --> P["Live capture or publishing"]
  I --> R2
  E --> R2
  P --> R2
  I --> DB
  E --> DB
  P --> DB
```

| Decision | Start here | Revisit when evidence warrants it |
| --- | --- | --- |
| Hosting and gateway | Keep the existing edge/proxy and FastAPI as the single application API boundary. Propagate a bounded trace ID through proxy, API, job and attempt logs. | Add a dedicated gateway for a requirement such as independently managed partner quotas or regional routing that the existing boundary cannot meet. |
| Identity and tenants | Supabase issues the JWT. Keep local ES256/JWKS verification where configured and fresh checks where the current policy requires them. Use workspace-in-path plus membership and permissions on every resource operation. | Consider enterprise SSO as an account feature with the same tenancy model. |
| Persistence | Relational workspace ownership, ledger, jobs, revisions and outbox in PostgreSQL. Use bounded JSONB for versioned edit snapshots and render specs, and R2 for large binary or transcript artifacts. | Add a cache, replica, workflow service or search index after measuring a bottleneck or a product capability that needs it. |
| Preview | Reuse the browser's video decoder via `HTMLVideoElement`, an uncaptioned source proxy, and HTML or Canvas overlays driven by the edit document. | Evaluate WebCodecs with demuxing, a worker and a browser fallback if measured seeks or multi-track decoding miss budget. Evaluate ONNX/WebGPU or WASM independently for background removal or compositor bottlenecks. [WebCodecs and demuxing](https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API) · [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html) |
| Worker isolation | Separate admission and budgets for acquisition/ASR, export and Live. Reuse existing job, lease and recovery code before creating more deployed functions. | Split worker concurrency, CPU/GPU resource classes and regions when queue contention, locality and per-minute cost justify it. [Modal input concurrency](https://modal.com/docs/guide/concurrent-inputs) |
| Refresh | Keep pooled HTTP polling of active work, coalesced by account and job, until a measured profile justifies a different transport. | Consider one multiplexed workspace stream or dedicated realtime delivery. Gate on heartbeat, timeout, auth expiry, reconnect, fallback and load tests. |

### How the UI should react to the API

| User action | UI response | Network and database behavior |
| --- | --- | --- |
| Open Home or switch tabs | Show the shell immediately, cached data on return, and loading only in the first-time content region. | One private `GET /v1/me/bootstrap` for the shell and bounded first page. Cache by identity and workspace, fetch route-specific data on demand. A fresh account provisions its workspace once. |
| Open project or play | Open inspector immediately with cached metadata or a skeleton in the inspector. Measure first video frame separately. | Reuse `GET .../jobs/{job_id}/detail`, prefetch once on intent, refresh a signed URL only when it needs replacement, then stream bytes from R2. |
| Favourite, undo-delete, collection change | Update local state immediately where reversible. Keep pending state and roll back on failure. | Apply a narrow, idempotent write where supported. Reconcile only the affected queries. Preserve serial intent when the user clicks twice. |
| Paste link or choose a range | Show the source card and progress locally. Show the explanation when eligibility is denied. | Cache public metadata separately from account entitlement. Server remains authoritative at admission. A preview never reserves credits or acquires the full video. |
| Submit job | Show accepted or queued after the API acknowledges it. Keep the rest of the studio usable. | Atomically create the job and attempt with idempotency and allowance checks. Dispatch after commit. Poll active statuses only. |
| Edit captions, crop, trim or choose a brand | Repaint the current preview immediately. Autosave a compact edit revision in the background. | Draft writes keep media untouched. Export is a separate, explicit operation that pins a saved revision and enqueues one render. |

### PostgreSQL model and query policy

**Reuse now.** `workspaces` and `workspace_members` define access. `upload_sessions` references the source. `jobs` and `job_attempts` hold run and retry state. `clip_artifacts` and `recorded_transcripts` reference outputs. `clip_remakes` and `remake_usage` provide an existing render and quota path. `library_items` and `library_collections` represent saved views. `clip_choice_events` are outcome telemetry.

**Add at the owning phase.** Store edit heads and immutable revisions keyed by workspace and stable clip identity. Extend the existing render/remake model with a revision reference and a deduplication key. Add brand template heads/versions, media derivations, a credit ledger and balance projection, social delivery records, and developer access records as those workflows ship. Keep member/role, status, timestamps, revision pointer and credit-unit fields relational. Store bounded track and render configuration as validated JSONB. Keep large files, waveforms and full transcripts in private R2 with metadata in PostgreSQL.

**Follow the query.** Bootstrap already uses one SQL statement for a consistent snapshot. Add fields needed immediately, starting with role and allowance hints, while tracing SQL, connection checkout, signing and body size separately. Keep detailed analytics, provider health, brand assets and template catalogs out of the default response. For recent jobs, measure `(workspace_id, created_at DESC, id DESC)` against existing indexes and a keyset page under history and backlog. For an editor save, verify membership and compare the head before inserting an immutable revision and updating the head atomically. For export, verify revision ownership and write the job and reservation before notifying the worker. Use two-account isolation tests for reads, writes, signed links and deletes. [Bootstrap handler](../../saas/api/bootstrap.py#L33) · [Bootstrap SQL](../../saas/data/dashboard.py#L7) · [Hosted job admission](../../saas/api/jobs.py#L168)

**Sensitive fields.** Persist resource IDs instead of signed URLs in edit or brand documents. Return short-lived links only after permission checks. Keep internal IP/geo, third-party account tokens, billing email and session contents out of unrelated API payloads and logs. Developer API keys are shown once and stored as verifiers. Keep pagination semantics and error envelopes consistent.

### Database request budgets

These are proposed budgets for the fast path. Count database statements and external requests separately in a traced staging run. This table describes XOclip's target data flow.

| Path | Target database path | What stays outside the database transaction |
| --- | --- | --- |
| Warm sidebar click | Zero statements when the scoped cache is fresh | Optional detail prefetch with its own budget |
| Cold account bootstrap | One pooled checkout and one SQL snapshot for authorized first-page records and entitlement hints | URL signing and optional panels, measured separately |
| Open an uncached project | One checkout with an authorized project/clip read; measure the current membership and artifact reads before combining | CDN media transfer and any deferred transcript |
| Edit-to-preview | Zero SQL and zero API requests on the paint path | Debounced autosave after the preview is updated |
| Draft save | One short transaction with an atomic head comparison and revision insert | No media operations or dispatch |
| Export | One short transaction to validate revision, deduplicate and reserve work; final artifact publish uses its own worker transaction | Dispatch, source fetch, FFmpeg and output upload |
| Job progress | One bounded indexed status read per active refresh, pooled and deduplicated across mounted routes | Media I/O; no inactive polling |

## 3. Execution packages

All boxes are proposed work. Each package lists its deliverable, offline tests and one bounded staging or live check on XOclip. Use synthetic or account-owned fixtures. Record build/commit, API version, fixture profile, request counts, p50/p95, outcome and cost where applicable. Keep app review on port 8769 and verify the actual export bundle and proxy configuration before a live test. The pilot budget and current provider cap are distinct. Verify both before billable runs. [Business cost](../BUSINESS-COST.md)

### G0. Establish a trustworthy performance baseline

**Outcome.** An authenticated regular account can open Home, Videos and Clip Inspector with known request counts. The acceptance gate distinguishes caching, API service time and queue wait. **Analogy.** A compact dashboard read model is the equivalent of OpusClip's observed workspace bootstrap.

- [ ] Verify the actual Next.js build and proxy route for bootstrap and detail. Record localhost and deployed asset/release identity, authentication state and route fallback counts.
- [ ] Reuse `GET /v1/me/bootstrap` and the account-scoped shared query cache. Add only entitlement hints proven necessary at first render. Ensure Home, Videos and Creator route transitions reuse cached rows and links. Move expensive signing or optional data off the default path where the trace shows a need.
- [ ] Propagate a request ID and existing `Server-Timing` metrics. Validate the length and characters of client correlation IDs. Log path templates, status and IDs appropriate for operational traces. Sample detailed telemetry and keep it off the response path.
- [ ] Repeat identical authenticated prefetch-on/off and keepalive comparisons with the same build, offered rate, client zone and fixture. Retain sanitized outputs and exact commands, including completion and drain counts.
- [ ] **Offline gate.** Run hosted identity/performance tests with disposable PostgreSQL and fixture Playwright. Check account switch and logout eviction, no duplicate personal-workspace POST, no internal document reload, and a bounded first page on an empty and populated account.
- [ ] **Live gate.** Repeat small warm and cold runs through 8769 with a regular invited account. Pilot targets are warm click-to-useful p95 under 200 ms and warm API p95 at or below 300 ms in a defined reference geography. Collect enough samples per route to support percentiles. Record first useful content and first decoded frame separately.

[Hosted library](../../saas/web/features/staging/hosted-library.ts) · [API timings](../../saas/api/timing.py) · [Proxy](../../deploy/nginx-local-creator.conf) · [Load generator](../../scripts/load-generator.mjs)

### G1. Ship recorded ingestion, eligibility, and honest progress

**Outcome.** MP4 or an accessible, authorized Twitch VOD reaches a playable clip through one job contract. **Analogy.** Source resolution and resumable transfer lead to a separate durable project submission.

- [ ] Keep direct R2 multipart upload. Restore sent-part state when the creator can reselect the same file safely, cap parallel parts and retries, renew expired part URLs, and clean abandoned uploads. Preserve earlier upload sessions.
- [ ] Implement recorded-link acquisition through the existing Twitch VOD plan. Reuse metadata and range selection. Keep the Home guest rules and Creator channel-scoping rules from the PRD. Enforce eligibility server-side and pass bounded references to the worker. Add YouTube, Drive, Zoom, Vimeo and other sources one provider at a time through documented, authorized intake.
- [ ] Reuse a single admission and retry identity for the same accepted input. Dispatch after commit. Show queued/running/terminal status and distinguish wait, acquisition, analysis and export. Treat queue rank as approximate until it reflects deferred attempts and immediate dispatch, and keep global counts off batch library reads by default.
- [ ] Keep active-only polling and put compact status into the shared job cache. Hold current SSE until EOF/reconnect, pooled reads, proxy routing and measured dashboard capacity are addressed together.
- [ ] **Offline gate.** Run hosted upload, job, worker and queue tests against disposable PostgreSQL and fake storage. Exercise expired URLs, duplicate submit, missing or inaccessible sources, guest limit, creator mismatch, upload resume, lost dispatch and terminal retry.
- [ ] **Live gate.** In an approved pilot workspace, submit one small MP4 and one authorized Twitch VOD range. Reload during processing and play one resulting clip from each. Record handshake/metadata, queued time, stage times, upload/download bytes, spend and duplicate job/usage count. Target zero duplicates.

[Roadmap 03](../ROADMAP.md#03--twitch-recording-to-playable-clips) · [Twitch VOD plan](../TWITCH-VOD-PLAN.md) · [Uploads API](../../saas/api/uploads.py) · [Dispatch](../../saas/workers/dispatch.py) · [R2 multipart guidance](https://developers.cloudflare.com/r2/objects/upload-objects/)

### G2. Separate the editing document from the rendered clip

**Outcome.** A creator saves a caption edit, reloads and sees that word in the draft with zero render calls. G3 attaches that same edit to video playback. **Analogy.** An editing decision list stores instructions. Rendering turns a chosen set of instructions into a file.

- [ ] Reuse `GET .../jobs/{job_id}/transcript` and its attempt-linked metadata. Expose bounded edit-window words with stable IDs and an explicit coverage/status indicator. Preserve source word timing and language. Open old clips even when their transcript or clean source proxy is unavailable.
- [ ] Define EDL v1. Use integer microseconds for interchange and presentation timestamps for frame comparisons. Every video segment maps half-open source intervals to half-open timeline intervals. The first release is ordered, non-overlapping and 1× speed. Keep caption correction and caption hiding keyed by word ID, separate from a timeline cut that removes audio and video. Resolve trims into timeline positions from the same mapping in preview and export.
- [ ] Store a bounded immutable snapshot per saved revision, plus an edit head for the clip. Scope both to workspace and stable clip identity. Carry media revision, transcript revision, `schema_version`, pinned brand version and validated layout, caption and segment settings. Use optimistic concurrency and idempotent autosaves. A stale base returns a conflict with the current head. Preserve the local draft and give the creator a way to resolve it. Add checkpoint or delta compaction only if revision storage becomes measurable.
- [ ] Proposed interfaces under the existing clip path are `GET .../edit` and `PUT .../edit` with expected head revision and an idempotency key. A successful PUT returns the new revision. Both use the existing membership checks. Retain existing metadata PATCH for title and description, and maintain the legacy editor for clips that need it during rollout.
- [ ] **Offline gate.** Add edit contract tests for half-open boundaries, zero time, invalid ranges, source bounds, old clips, hidden word vs. cut, Unicode caption text, concurrent tabs and cross-workspace denial. Test repeated edits and stale writes against actual PostgreSQL.
- [ ] **Live gate.** On one authorized clip in staging, make ten caption edits, reload, open a second tab and trigger a stale-save conflict. Confirm the final draft, zero renders before export, unchanged source media and zero duplicate revisions from retries.

[Project detail](../../saas/web/features/projects/project-detail.tsx) · [Transcript UI](../../saas/web/features/projects/recorded-transcript.tsx) · [Transcript backend](../../saas/data/transcripts.py) · [Existing edit/remake contract](../../saas/api/remakes.py)

#### Proposed edit contract for G2 and G3

| Field | Rule |
| --- | --- |
| `schema_version`, `revision_id`, `base_revision_id` | Server assigns the revision. A replay of the same scoped mutation key and payload returns the same saved revision. |
| `source_revision`, `transcript_revision` | Immutable references verified against the clip and its workspace. Media links are fetched separately and can expire without invalidating the edit. |
| `segments[]` | Each segment carries `source_start_us`, `source_end_us` and `timeline_start_us`. Define timeline duration as source duration in v1. Validation rejects overlaps, out-of-bounds intervals and unsupported speed. |
| `word_edits` | Stable word ID to `{text?, hidden?}`. Store source words once. Hiding a caption preserves the original audio and original text for undo. |
| `layout`, `caption_style`, `brand_version_id` | Validated XOclip-owned render preferences applied deterministically in preview and export. Templates resolve to a pinned version. |
| `export_profile` | A separate request binds the saved edit to a codec, canvas size, frame or timestamp policy and renderer version. The worker does not read the mutable draft head for an export already admitted. |

### G3. Build instant preview and deterministic export

**Outcome.** Caption, layout and trim changes preview locally. Exporting a saved revision creates a playable file through the existing queue. **Analogy.** The browser plays a clean proxy plus overlay tracks. FFmpeg renders the final selected revision.

- [ ] Reuse the three-pane XOclip inspector and load the editor code only on entry. Use a clean, low-resolution preview with browser-compatible video and audio as the clock. G3 owns the first clean proxy for the selected edit window, using the existing worker and R2. G5 generalizes derivative deduplication and adds waveforms. Drive an HTML or Canvas overlay from the EDL and the displayed frame timestamp. Define font availability, aspect ratio and crop snapping once in the render contract. Scrubbing may seek media. Caption text/style edits produce no new media fetch and no FFmpeg job.
- [ ] Start with contiguous single-source playback, caption text/style/hide, simple crop/framing and trim. Add multi-segment cuts and gap handling using the same clock mapping. Add waveform display after the cached derivation in G5.
- [ ] Extend the existing remake endpoint and worker to accept an immutable EDL revision and export options. Pin source, transcript, brand assets, fonts, renderer version and output profile. Deduplicate equivalent export inputs within a workspace. Render to a new R2 object key and publish only when the correct attempt succeeds. Preserve the last successful output if the next export fails.
- [ ] Render from the saved words and style, bypassing re-transcription when coverage is sufficient. Keep legacy source extraction for old jobs during migration. A burned-caption export still renders video. Treat remux-only paths and partial composition as separately measured optimizations.
- [ ] **Offline gate.** Use Playwright desktop and mobile fixtures for edit-to-preview, keyboard controls, playback, seek, signed-link refresh and media fallback. Run real FFmpeg golden fixtures for frame/time alignment, caption lines, trim boundaries, 90° orientation, variable frame rate, aspect ratios and font fallback. Compare semantic outputs and timestamps with frame-based tolerances defined per fixture.
- [ ] **Live gate.** On one short clip, record first frame and caption edit-to-paint, confirm zero renders for ten edits, then export once and verify one render job and one existing remake-usage reservation. G6 introduces the paid ledger. Proposed pilot edit-to-paint target is p95 at or below 100 ms on a named reference device. Record the preview/export discrepancy and final export time separately.

[Clip controls](../../saas/web/features/projects/local-clip-controls.tsx) · [Hosted remake client](../../saas/web/features/staging/hosted-remake.ts) · [Renderer](../../saas/workers/remake.py) · [Remake worker](../../saas/workers/remake_runner.py) · [Observed MP4 preview](OPUSCLIP_SYSTEM_AUDIT.md#generated-local-project-clip-media-and-editor)

### G4. Make scoring and transcription useful inside the editor

**Outcome.** A creator sees why a clip was recommended and can trust word-level caption alignment. **Analogy.** The score is a rubric with explanations, while editable timing is a stable transcript input.

- [ ] Finish the in-flight four-dimension implementation before expanding it. Apply migration 0021 in clean and upgrade CI paths. Preserve dimensions through worker delivery and API response. Include rubric version, intended range and provenance. Support old total-only records and explicit missing dimension states.
- [ ] Evaluate six XOclip dimensions on labelled pilot fixtures. Start with hook, coherence, audience connection, and relevance. Add payoff and standalone context if reviewer agreement and usefulness improve. Keep the numbers versioned, show each critique and compare revisions using a stable known rubric. Require a complete rubric for new aggregate comparisons, or label partial scores. Describe relevance with observable evidence and label trend as unknown when no trend signal exists.
- [ ] Benchmark existing ASR against faster-whisper and, optionally, Qwen3-ASR plus its aligner. Normalize timestamps and language into one internal contract. Evaluate word error rate, timestamp error, speaker overlap, long and noisy VOD, throughput, and cost per source minute. Use the existing ASR as fallback. Keep model version pinned per job and avoid silently reprocessing existing media.
- [ ] Add prompt-to-clip, reprompting and timeframe selection, genre recipes, filler and silence removal, active speaker/reframe and multimodal clip search incrementally. Reuse cached transcript and run optional visual/audio analysis when it has a measured quality benefit.
- [ ] **Offline gate.** Run the scoring suite and an artifact round-trip through PostgreSQL. Include malformed dimensions, zero score, partial scores, old clips, Unicode critique, retry idempotency, transcript offset and silent footage. Review a small blinded fixture set with expected moments.
- [ ] **Live gate.** Process a consented, held-out long or noisy recording through the current candidate and one challenger within the run budget. Record quality plus cost and show at least one clip with its real persisted critique in the inspector. Set the acceptance thresholds before the comparison.

[Scoring prompt](../../studio/brain.py) · [Worker metadata delivery](../../saas/workers/delivery.py) · [Dimensions migration](../../saas/data/migrations/0021_clip_dimensions.sql) · [Current ASR](../../studio/transcribe.py) · [faster-whisper](https://github.com/SYSTRAN/faster-whisper) · [Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR)

### G5. Reuse media derivatives and support portable Brand Kits

**Outcome.** One reusable proxy and waveform serve repeat edits, and a versioned template produces consistent results across projects. **Analogy.** A mezzanine is an editing copy. A brand template is a versioned recipe resolved by both preview and export.

- [ ] Extend the first clean proxy from G3 into a reusable derivative pipeline and add waveform peaks and thumbnails for an authorized source or edit window. Benchmark 720p against smaller proxies for first frame, seek response, bytes and cost. Generate them lazily for older projects.
- [ ] Key derivatives by workspace, immutable source fingerprint, range, parameters and producer version. Ensure concurrent requests share a build. Track `pending/ready/failed`, expiry and deletion ownership. Store bytes in R2; store references and status in PostgreSQL. Separate ASR, analysis and render cache keys so a caption edit cannot invalidate the analysis.
- [ ] Add Brand Kit heads and immutable versions. Define allowed fonts, colors, caption style, layout and optional logo first. Start with a small original preset catalog and add media assets, custom fonts, vocabulary, intro/outro and music through private object references and explicit permissions. Resolve a template ID plus version to a validated render spec and pin it in the EDL. Add adaptive reframe, stock/AI B-roll, motion graphics, voiceover, dubbing, enhancement and background removal as separate capabilities with preset, license and resource limits.
- [ ] **Offline gate.** Test cache hits, key invalidation, object cleanup, repeated requests and cross-tenant access. Add screenshot and rendered-frame fixtures for pinned old template, missing font or logo, asset expiry and fallback.
- [ ] **Live gate.** Edit the same clip twice with a saved template and export two revisions. Observe derivative reuse, object bytes and timings. Update the brand template and confirm the earlier revision still produces the original branded result.

[Brand and assets audit](OPUSCLIP_SYSTEM_AUDIT.md#projects-brand-kit-asset-library-calendar-and-analytics) · [R2 storage tree](../../saas/storage/) · [Transcript metadata pattern](../../saas/data/transcripts.py) · [Competitor capability catalog](https://www.opus.pro/pricing)

### G6. Protect capacity, accounting, and Live before widening access

**Outcome.** Dashboard requests stay responsive under authenticated mixed traffic and one workload cannot monopolize processing. **Analogy.** Separate checkout counters and kitchens. People can browse and reserve work while processing is at its limit.

- [ ] Write reserve, settle, release and compensating ledger entries with a scoped uniqueness constraint on the logical operation and phase. Atomically enforce allowance and create the job or render in the same transaction. Use integer units. Run a shadow ledger alongside current usage before enabling paid balances. An identical retry returns the prior outcome. Reusing the key with a different payload yields a conflict.
- [ ] Set bounded concurrency, queue-age targets and per-workspace fairness separately for acquisition/ASR, export and Live. Keep commit-before-dispatch and lease recovery. Put backpressure on submissions and preserve available library actions. Define the steady state and failure budget before changing container limits.
- [ ] Complete Twitch manual Live via the existing Creator tab with persistent sessions, owner controls, reconnect, deadline, and a separate allowance. Feed generated clips into the normal library. Add automatic clipping after manual sessions survive interruption.
- [ ] Define 100, 1,000 and 10,000 session profiles with separate rates for sign-in, browsing, playback, uploads, polling, writes, export and Live. At one navigation per 30 s, 10,000 sessions imply about 333 navigations/s and about 980 API requests/s at the historical 2.95 calls/navigation before other traffic. Model peak upload/render arrivals, bytes/s and mean service time independently. These numbers represent a sizing scenario.
- [ ] **Offline gate.** Use disposable PostgreSQL and authenticated synthetic users. Run fixed arrival rates with warm-up and a complete drain. Exercise duplicate submit, stale lease, dispatcher loss, quota exhaustion, delayed retry, failed export and Live capacity exhaustion. Require zero duplicate settlement and zero cross-workspace results.
- [ ] **Live gate.** Start with a budgeted pilot canary and controlled staging traffic. Record p95 UI and API, connection checkout, 5xx/429, queue age, time to first clip, utilization and cost per usable clip. Set the approved error/queue targets from the fixture service profile before scale-up. Expand only when the prior rung holds under sustained mixed traffic and upon recovery. Treat the 10,000-session claim as open until a matching profile passes.

[Capacity runbook](../CAPACITY.md) · [Business cost](../BUSINESS-COST.md) · [Live execution](../EXECUTION.md#c-hosted-live) · [Attempt leases](../../saas/data/attempts.py) · [Fixed arrival rate tests](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/)

### G7. Finish the creator library, distribution and SaaS surfaces

**Outcome.** A creator can turn a clip into a shareable or scheduled post, and operators can support and account for that delivery. **Analogy.** Publishing is an auditable delivery job that references a fixed export.

- [ ] Finish project search, filters, favourites, collections, bulk actions, sharing and privacy/expiry controls through the existing library APIs. Add HD downloads, SRT and one editable interchange format. Use a common EDL export contract for additional resolutions, bulk bundles and Premiere/DaVinci interchange.
- [ ] Launch one social provider with OAuth, encrypted tokens, scopes, account limits and disconnect/revoke. Persist timezone-aware scheduled intent and delivery state. Add a delivery idempotency key and reconciliation for ambiguous provider responses. Grow supported providers as their test-account publishing and quotas are verified. Add caption/hashtag suggestions, approval controls and batch scheduling after single-post delivery works.
- [ ] Show calendar state and provider-reported analytics separately from XOclip activity. Unknown provider metrics remain unknown. Add team roles/invites, onboarding, recovery, account deletion, subscription checkout and usage history after the admission and ledger gates. Scope exports, delivery and billing actions by role.
- [ ] **Offline gate.** Test provider callbacks, expired tokens, DST schedule boundaries, repeated webhook events, duplicate publish attempts, cancellation races, ledger replay, and account deletion across objects and scheduled jobs. Review original desktop/mobile views and keyboard flows.
- [ ] **Live gate.** Schedule one approved private or sandbox post to a test account, reschedule it, observe exactly one actual delivery and show its status or metrics. Run sandbox checkout and an idempotent webhook replay before paid billing is enabled.

[Existing library API](../../saas/api/library.py) · [Roadmap](../ROADMAP.md) · [Calendar and analytics audit](OPUSCLIP_SYSTEM_AUDIT.md#projects-brand-kit-asset-library-calendar-and-analytics) · [Public feature catalog](https://www.opus.pro/pricing)

### G8. Add external automation and advanced capabilities on stable contracts

**Outcome.** Customers can submit, edit, export and publish through scoped integrations while the studio stays stable. **Analogy.** The public API and MCP are alternative clients of the same workspace operations.

- [ ] Add scoped, revocable API keys shown once and stored as verifiers. Publish versioned, paginated project, clip, transcript, edit, export, collection and posting operations. Apply per-key quotas and the same workspace, admission and ledger rules as the UI.
- [ ] Emit signed webhook events from a durable outbox. Define event ID, workspace, type, resource reference and timestamp. Use bounded retries, delivery audit, replay protection, and controlled outbound destinations. Add MCP as an adapter using the same APIs and scopes.
- [ ] Evaluate natural-language search over existing indexed transcripts before adding embeddings or a new store. Add higher-cost multimodal search, an editing agent and enterprise queue or storage isolation as individually priced capabilities. Verify export and publishing behavior independently of agent output.
- [ ] **Offline gate.** Test scoped access, key rotation/revocation, leakage prevention, rate limiting, cursor consistency, retries, webhook signatures and tenant isolation with synthetic workspaces.
- [ ] **Live gate.** With a short-lived staging key, submit an authorized fixture through the API, read its transcript, save an edit, export and receive one verified webhook. Revoke the key and verify the same requests no longer succeed. Record quota and cost reconciliation.

[OpusClip public API](https://www.opus.pro/api) · [MCP tool reference](https://www.opus.pro/mcp) · [XOclip hosted API conventions](../PRD.md)

## 4. Release order and review focus

1. **Start G0 and G1.** Keep recorded pilot and Twitch VOD moving. Fix the regression risks from the current scoring change before a combined deployment.
2. **Build the G2/G3 vertical slice as the first editor release.** One real clip, a caption edit, immediate preview, saved revision surviving reload, and one explicit FFmpeg export.
3. **Complete G4/G5 around that editor contract.** Score explanations, higher-quality models, more edit tools, cached media and branding can ship independently after the core contract works.
4. **Use G6 as the access expansion gate.** Pilot Live can proceed as a bounded feature under the current roadmap. Broader access and paid capacity follow measured admissions, cost and recovery.
5. **Add G7 then G8.** Each new feature reuses the established contracts. Every added route or optional read has measured impact on request count and latency.

| Review failure to reproduce | Owning package |
| --- | --- |
| Account changes while a previous draft save or fetch is still returning | G0, G2 |
| Provider or R2 responds after the browser gives up, then the creator retries | G1, G3, G6, G7 |
| A caption is hidden or corrected where a source cut crosses its timestamp | G2, G3 |
| The source, transcript, font, or template has been purged or replaced | G2, G3, G5 |
| A crowded queue and stale worker lease occur during ordinary navigation | G1, G6 |
| A legacy project is opened after an additive database deploy or UI rollback | G2, G4, G5 |

A release is ready when its automated checks pass, the built application passes the named staging journey, the rollout can fall back to the existing path, and the evidence is recorded. Reuse [repository verification guidance](../../AGENTS.md). Typical checks start with `python3 tests/test_hosted_performance.py`, the affected hosted tests with a **disposable** database, and `npm run build:fixtures` followed by the affected Playwright tests from `saas/web`. Check the current CI fixture environment before running.
