# XOclip product and technical plan

XOclip should help creators turn a long video or live stream into short clips they would actually post. Start by measuring which moments the clipping engine finds, how much editing they need, how long they take, and what they cost. Use those results to decide what to improve before opening the hosted service to more people.

Start with solo creators and streamers. Keep the local, open-source edition usable while building a hosted edition with accounts, a free allowance, paid credits, and eventually teams. Test the full workflow locally first and then with a small group online.

## Where XOclip stands today

| Area | What exists in this checkout | What the hosted product needs |
|---|---|---|
| Accounts | Optional email and Google sign-in, password and account flows, and an admin dashboard | First-run walkthrough, editable profile, personal workspaces, team invitations and roles, and billing |
| Recorded clipping | Upload and link ingestion, word timestamps, staged AI selection, loudness fallback, render settings, and clip rerendering | Measured quality through four-hour inputs, full-source coverage, manual clip creation, and restart-safe processing on separate machines |
| Live clipping | Creator monitoring, rolling buffer, manual clip-last, transcript and audio triggers, Twitch chat signals, and delayed review | Range selection, stronger unattended recovery, more automatic controls, and separate live capacity |
| Output and editing | Vertical exports at 360p, 480p, 720p, and 1080p, caption styles, blur, crop, smart framing, and gameplay layouts | Editable timeline, brand recipes, more aspect ratios, plain fit, and true multi-speaker framing |
| Creators and publishing | Creator profiles and live status, clip collections, connected social accounts, and a posting queue | Browse creator history, filter and clip from it, calendar and goals, and platform analytics |
| Infrastructure | FastAPI, SQLAlchemy with SQLite or PostgreSQL, local files and in-process queues, optional remote speech recognition, temporary R2 staging for publishing, and local traces | Durable task claims and progress, shared media storage, credit accounting, and independent worker scaling |

The current gameplay split places the facecam and gameplay in separate panels. Multi-speaker split needs speaker detection, tracking, and new layouts. The existing AI usage screen reports provider calls and tokens. A credit ledger will track what the creator was quoted, debited, or refunded. [Recorded selection](../studio/selection/recorded.py) · [Live sessions](../studio/live/session.py) · [Renderer](../studio/render.py) · [Posting](../studio/posting.py) · [Database](../studio/db.py)

## Competitor benchmarks

| Reference | What to compare on the same sources |
|---|---|
| **OpusClip** offers scored clips, a brand kit, captioning, pause removal, layout editing, scheduling, and during-stream clipping in beta. Its public Starter plan lists $15 monthly for 150 credits. | Compare publishable clips, edits required, time to first and last usable clips, and effective cost at full and typical allowance use. Verify live access before comparing. [Pricing](https://www.opus.pro/pricing) · [Layout editing](https://help.opus.pro/docs/article/apply-the-layouts) · [Live workflow](https://www.opus.pro/blog/best-workflow-automation-tools-for-streamers-twitch-to-youtube) |
| **quso.ai** offers a virality score and a social workflow. | Compare which top-ranked clips creators would post and whether the score explains the choice. [Virality Score](https://quso.ai/products/virality-score) |
| **Eklipse** documents automatic post-stream processing with game, audio, and chat cues. **ClipMe** advertises unattended clipping during Twitch, Kick, and YouTube streams. | Compare missed moments, false clips per hour, delay from payoff to playable clip, and recovery after a disconnect. [Eklipse workflow](https://eklipse.gg/help/how-does-eklipse-automatically-create-clips/) · [ClipMe](https://clipme.com/) |
| **ClipsAI** documents transcript-based selection and speaker-aware resizing. **SupoClip** is an editor and pipeline reference. | Measure the benefits of diarization and scene-aware framing. Use the local comparisons to choose specific experiments. [ClipsAI](https://github.com/ClipsAI/clipsai/blob/main/README.md) · [SupoClip guide](https://github.com/FujiwaraChoki/supoclip/blob/main/docs/app-guide.md) · [Local comparisons](PIPELINE-COMPARISON.md) |

Measure competitor speed, price, and quality under matched conditions before making public claims. Include source download time and input limits, and compare equivalent clip counts, export quality, and editing effort.

## Recorded clipping engine

1. **Ingest and index.** Probe the source once and normalize the timeline. Start speech recognition as soon as audio is available. Process long inputs in bounded chunks with overlapping context and merge word timestamps onto the source timeline. Checkpoint analyzed intervals and record gaps and low-confidence speech. A retry resumes from completed work.
2. **Find candidates across the source.** Use the existing recorded selector and replay inputs as the baseline. Search overlapping transcript windows and add candidates from audio changes, sparse scene or motion sampling, and game events or chat where available. A quiet explanation can be a strong clip, and a loud intro can be a poor one. Check coverage explicitly so important moments near a chunk boundary or the end of a four-hour video get considered.
3. **Review and rank.** Check the opening, context, payoff, boundaries, and visual or audio evidence. Merge near-duplicates by timestamp overlap and repeated payoff. Let creators choose a duration range, topic or time range, and automatic yield or a clip limit. In automatic mode, show the best distinct moments above a quality threshold and let creators explore more candidates. The current automatic cap is 20. Separate how many good candidates are found from how many exports a job renders.
4. **Render and deliver as clips finish.** Reuse the source, transcript, and tracks across exports. Render the highest-ranked clip first, then finish the batch with explicit FFmpeg thread, memory, and scratch budgets. Manual selection uses the same edit and render path. Show degraded analysis and coverage gaps alongside real progress.

### Virality score

Start with an explainable **0–100 clip score** that helps creators decide what to review. Preserve the current hook, standalone, payoff, and energy scores as a baseline. Test the proposed weights on each format before changing the default.

| Dimension | Proposed points | Evidence |
|---|---:|---|
| Opening hook | 25 | A clear setup, unusual claim, question, or immediate action |
| Standalone clarity | 20 | The viewer can follow the subject and stakes from the clip itself |
| Payoff | 25 | A reveal, answer, reaction, or outcome worth watching for |
| Pacing and cut quality | 15 | Clean boundaries, meaningful progression, and few removable gaps |
| Visual or audio impact | 15 | Relevant action, composition, delivery, reaction, or corroborating stream signal |

Define examples for high and low scores. Store the scorer version and available signals. Show a short reason backed by timestamped evidence and indicate confidence separately. Treat topic relevance as a search and filtering signal. QVHighlights offers a research reference for labeling timestamped relevance and human saliency. [QVHighlights paper](https://arxiv.org/abs/2107.09609) · [OpusClip score description](https://www.opus.pro/blog/video-clipping-techniques)

Validate rankings against human editors first. After release, evaluate consenting creators' outcomes where platform terms permit it. Compare watch time and completion within platform and duration groups, accounting for account reach and distribution. Hold out entire creators and time periods when testing learned weights. Keep observed performance separate from the recommendation presented before publication.

### First engineering milestone

Build a small, versioned benchmark with footage the team has permission to process. Start with 12 sources across 5-minute, 15-minute, hour-long, and four-hour inputs. Include podcasts, gaming, multiple languages, and low-speech footage. Have two reviewers independently mark worthwhile moments, ideal boundaries, and which generated clips they would publish. Reserve a set of sources for comparison.

- Measure recall of high-priority moments across the source, precision in the top five suggestions, boundary error, caption errors, crop failures, and editing effort. Match each prediction to at most one labeled moment using a declared overlap rule.
- Record time to the first playable clip and to batch completion. Break out admission delay, transfer, speech recognition, selection, framing, and render. Record billed compute, provider tokens, peak RAM, scratch usage, storage, and transfer.
- Set initial pilot targets of 80% recall of high-priority moments and 70% of top suggestions judged publishable with light edits. Aim for a first playable clip within 5 minutes at p95 for admitted 15-minute sources at 720p, including ingest, and 95% successful completion for supported jobs. Report by content type and duration. Validate p95 on a larger pilot sample.
- Run the same corpus on current XOclip, competitors where accessible, and each candidate change. Profile first, then prioritize the stage with the highest time or cost per usable clip. Exercise variable frame rate, missing audio, interruption, source expiry, duplicate submissions, and worker restart.

## Live clipping

Track the observed stream clock, captured media time, and transcript progress. Preserve continuity across reconnects and mark gaps. Checkpoint a rolling buffer and its index. Assign one recorder to each session with a renewable lease and pin media needed by pending clips until rendering completes.

- **Manual clipping.** Mark a moment, clip the last N seconds, or drag a range through the recent stream. Set pre-roll and post-roll. Trim or extend the result while the source media is available.
- **Automatic clipping.** Keep running when the dashboard closes. Offer length, sensitivity, frequency, cooldown, keywords or topics, categories, and signal controls. A quick pass surfaces strong moments during the stream. A later pass refines boundaries and looks for moments the quick pass missed.
- **Review and publishing.** Default to drafts. Allow explicit auto-publishing rules with daily caps and a stop switch. Show why a moment was picked, how much time has passed, and whether a gap affected it.
- **Pilot.** Start on one permitted platform flow and then test YouTube, Twitch, and Kick independently. Target p95 of 30 seconds after the selected media is captured for manual previews and 90 seconds after the payoff is captured for fast automatic drafts on healthy sessions. Report source-to-capture lag, misses, false clips per stream hour, reconnect recovery, and cost per recorded hour. Track delayed review separately.

## Editor, brand kits, and creator library

**Editor.** Build an XOclip interface with a clip preview, transcript, timeline, and settings. Save each edit revision as source ranges, caption overrides, and layout choices. Let creators trim and extend boundaries, inspect and remove suggested silences, and cut selected words or sentences. Include preview and undo. Caption spelling changes affect the caption layer. Removing spoken words changes the timeline. Test sync after multiple cuts. Show source retention because it determines when a clip can be extended and exported again.

**Layouts and exports.** Use 720p for initial previews. Prioritize reliable 720p and 1080p exports, common 9:16 and 1:1 ratios, then 16:9 and 4:3. Include fill, plain fit, blurred fit, and gameplay with adjustable facecam. Add manual two-person split first, then active-speaker switching and three- or four-person layouts. Sample selected sections for expensive tracking and offer manual framing when detection confidence is low. Add auto-zoom and optional speech cleanup with preview controls. Keep 480p for smaller exports. Add 4K after measuring source detail, export cost, and destination compatibility. Start with the existing captions and add karaoke, handwriting, popline, punch, 3D, simple, hype, bounce, and clean variants through reusable presets and safe-area checks.

**Brand kits and recipes.** A brand kit holds logos, fonts, colors, and the caption dictionary. A named recipe combines those assets with layout, caption and export settings, music, intro, and outro. Apply it to a project or clip and capture the version used. The asset library accepts workspace-owned image, video, audio, and font uploads with preview, size limits, and permissions. Keep the verbatim transcript and a separate caption layer. Apply explicit word and phrase corrections and optional profanity masks before rendering, with visible matches and per-clip overrides.

**Creators.** Add paginated video history with titles, thumbnails, publish dates, duration, and size when reliably available. Filter by date, duration, video or stream type, and known file size. A Clip action applies the creator's recipe and opens the estimate or starts work if the creator has authorized that preset and budget. Use official metadata APIs where available. Verify the supported media path and platform permissions before exposing hosted link ingestion. YouTube's API policies restrict downloading or modifying audiovisual content. Start the hosted pilot with creator uploads and authorized originals. [YouTube playlist listing](https://developers.google.com/youtube/v3/docs/playlistItems/list) · [YouTube developer policies](https://developers.google.com/youtube/terms/developer-policies) · [Twitch VOD metadata](https://dev.twitch.tv/docs/api/reference/videos)

## Recommended stack

| Layer | Choice |
|---|---|
| Local app | Keep Python, FastAPI, plain HTML/CSS/JS, SQLite, and the existing visual palette. Design onboarding around creating, reviewing, and exporting one clip from a sample or upload. Use a focused design and accessibility review when building onboarding and the editor. |
| Hosted app | Start with the existing Docker app behind Caddy on one Linux EC2 instance and managed PostgreSQL on RDS. Keep SQLAlchemy Core and add Alembic migrations. Use typed request and response schemas for OpenAPI. Move the API to ECS and a load balancer when demand or deployment availability warrants it. |
| Scheduling | Keep the current local queue. Add durable PostgreSQL task claims, leases, heartbeats, and bounded retries for hosted jobs. Start with a separate CPU worker on the pilot host. At higher demand, run warm workers and live recorders on ECS on EC2, and test AWS Batch on EC2 for CPU or GPU bursts. Use Spot for replayable stages that can tolerate interruption. |
| Media storage | Use private Amazon S3 in the worker region for hosted media. Keep local files and the R2 integration available where appropriate. Use signed multipart uploads, scoped object keys, checksum validation, temporary-object lifecycle rules, and block-backed worker scratch space. Measure transfer before mixing providers. |
| Media and AI | Keep FFmpeg, ffprobe, Pillow and ASS captions, sherpa-onnx with Parakeet, and the existing AI provider interface. Start with CPU. Benchmark GPU speech, speaker tracking, and NVENC at equivalent output quality, including caption compositing and transfers. Adopt GPU stages that improve turnaround or cost per usable clip. |
| Progress and caching | Keep the polling contract initially and publish durable progress so any API instance can see it. Cache derived analysis by source and algorithm version within the workspace. Add Redis or Valkey for shared cache or rate limiting when measured load justifies it. |
| Identity and billing | Reuse email and Google sign-in. Add workspace roles, transactional email for sign-in and invitations, and AWS Secrets Manager for hosted secrets. Use Stripe Checkout for top-ups, Billing for subscriptions, and Customer Portal for account billing actions. |
| Operations | Use structured logs, OpenTelemetry traces and metrics, CloudWatch for infrastructure, Sentry for application errors, and GitHub Actions for tests and container builds. Run a staging environment, restore drills, and versioned releases with rollback. |

AWS Batch charges for the resources used by compute jobs and supports scaling within configured EC2 capacity bounds. Cloud Run Jobs is an alternative for bounded tasks if its startup, storage, time limits, quotas, and media transfer costs fit the benchmark. Start hosting in one region. [AWS Batch pricing](https://aws.amazon.com/batch/faqs/) · [EC2 compute environments](https://docs.aws.amazon.com/batch/latest/userguide/create-compute-environment-managed-ec2.html) · [ECS service scaling](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/service-auto-scaling.html) · [Cloud Run Jobs pricing](https://cloud.google.com/run/pricing) · [Cloud Run runtime](https://docs.cloud.google.com/run/docs/container-contract)

```mermaid
flowchart LR
    Creator[Creator dashboard] --> API[FastAPI]
    Creator -->|Signed upload| Media[(Private object storage)]
    API --> DB[(PostgreSQL jobs and credits)]
    DB <-->|Claims and progress| Worker[Recorded and preview workers]
    DB <-->|Session leases| Live[Live recorders]
    Worker <-->|Inputs and exports| Media
    Live -->|Captured segments| Media
    API -->|Signed clip links| Creator
```

Once signed uploads are enabled, the browser sends large files to object storage while the API handles authorization, credit quotes, and status. Verify upload completion before a worker starts processing. [Amazon S3 multipart uploads](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html)

### Persistence and recovery

Give every hosted user a personal workspace from the start. Put workspace IDs on projects, media, clips, recipes, live sessions, posts, and billing records. Authorize membership server-side and keep the session identity as the actor. Add owner, admin, editor, and viewer roles, with explicit billing and publishing permissions. Backfill existing content to personal workspaces with a restartable migration and verified counts.

Use distinct task stages for ingest, analyze, select, render, and publish. Each attempt has an owner, lease deadline, attempt number, stage version, and artifact references. Save outputs under attempt-specific keys and expose them only after the current attempt commits. Reclaim expired leases, resume verified checkpoints, and prevent stale workers from updating results. Make cancellations durable. On ambiguous platform responses, reconcile before attempting another publish.

Cap concurrency per worker using measured RAM, CPU threads, and scratch use. Bound warm model copies, avoid decoding entire long inputs into memory, and clean up temporary files and abandoned uploads. Test workspace boundaries, object access, and account deletion. Propagate each user-visible state change through the sync mechanism.

## Capacity and unit economics

Threads help overlap I/O and control FFmpeg's CPU use. Containers let XOclip add work on more machines and isolate failures. Keep separate capacity for live capture, interactive previews, and bulk recordings. Target short admission delays on all plans and show real progress as soon as work begins. At capacity, offer a cancellable wait or clear retry response before committing credits. In the hosted pilot, target p95 of 30 seconds from acceptance to actual ingest or analysis under the tested load. Measure worker start separately from API acknowledgement and first playable output.

Use **25 vCPU-minutes per 15-minute video** as a provisional sizing assumption from the local notes. Those notes also report one 26-second render taking 18.0 seconds at 720p and 39.4 seconds at 1080p. Repeat both on hosted hardware. Input complexity, bandwidth, provider limits, and worker settings will affect results. [Local sizing and render measurements](REPO-FORENSICS.md)

| Demand | Implication at 25 vCPU-minutes per job |
|---|---|
| 5–10 uploads per day | About 2.1–4.2 vCPU-hours of work each day. Start with one bounded CPU worker and measure bursts, RAM, and scratch separately. |
| 10 arrivals in one minute | 250 vCPU-minutes total. About 72 provisioned vCPUs to drain in five minutes at 70% assumed utilization, before cold starts, serial stages, and transfer. |
| 10,000 accounts with 10% submitting daily | 1,000 jobs per day. If 20% land in one hour, about 120 provisioned vCPUs at 70% utilization for that hour. Simulate tighter bursts separately. |
| 10,000 submissions at once | 250,000 vCPU-minutes. A five-minute drain implies about 71,429 vCPUs at 70% utilization, ahead of transfer and provider limits. At 250 MB per input, that is also about 2.5 TB of inbound media. Capacity and quotas need to be arranged and tested before promising this level. |

Those calculations show aggregate workload. Size warm concurrency separately using the number of worker slots occupied by initial stages and their startup times. Scale based on oldest runnable task age and estimated work by class. Check compute and launch quotas, storage and network bandwidth, database connections, and AI limits. Exercise 5, 10, 50, and 200 simultaneous jobs in stages. Test live capture during recorded bursts and verify recovery and spend limits before increasing admission.

Meter source minutes for ordinary clipping. Quote live capture hours and expensive exports separately. Start the pilot free tier with one 15-minute recorded job per month including editing and export, and a pilot-wide spend cap. Introduce top-ups first, followed by renewable plans and shared team credits. Measure cost per source minute and per publishable clip, including retries, idle capacity, AI, storage, delivery, payment fees, and support. As an illustration, 25 vCPU-minutes at an assumed $0.05 per vCPU-hour is $0.021 in direct CPU cost. Set actual prices after measuring the full cost and checking the margin.

Confirm source duration on the server before charging. Atomically reserve credits with job admission and settle or return them according to the quoted policy. Show reserved, used, returned, and remaining credits. Keep immutable entries for charges, refunds, and disputes. Award paid credits from verified Stripe webhooks, deduplicate delivery and payment operations, and test out-of-order delivery, concurrency, and abandoned checkout in test mode. [Stripe webhooks](https://docs.stripe.com/webhooks) · [Stripe Customer Portal](https://docs.stripe.com/customer-management)

Build a monthly cost sheet with separate lines for the base web host, database and backups, warm worker hours, burst compute, model calls, stored GB-months, and delivered GB. Forecast free and paid usage independently. Recalculate using the deployed region and traffic mix before enabling a paid plan or increasing the free allowance.

## Publishing, calendar, and analytics

Build on the current posting queue. Support one-click publishing to selected connected accounts after preview and authorization. Store the schedule in UTC with the chosen timezone. Keep a separate outcome and remote post ID per destination, explain partial success, and allow authorized editors to reschedule, cancel, or retry. Show drafts, scheduled and published posts, and goals such as three posts this week. Count confirmed posts toward the goal.

Verify the existing YouTube Shorts, Instagram Reels, Facebook Reels, and TikTok flows in hosted staging. Follow each destination's account, consent, media, and review requirements. TikTok documents private viewing for unaudited clients. Provide clip download and metadata export while a connection is awaiting approval. Add LinkedIn and X through the same connector contract after checking permissions, API costs, and demand. [Instagram publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/) · [TikTok Direct Post](https://developers.tiktok.com/docs/en/content-posting-api-get-started) · [YouTube uploads](https://developers.google.com/youtube/data/reference/rest/v3/videos/insert)

Ship project and credit usage history in the hosted pilot. Add clip-to-post status, views, and engagement where scopes and platform terms permit it. Show source, date range, and refresh time, and distinguish unavailable data from zero. Offer trends per creator, platform, and workspace where aggregation is permitted.

## API, MCP, mobile, and open source

- **Public API.** Build a versioned API with scoped workspace credentials, idempotent writes, resumable upload, job and clip status, cancellation, signed results, and signed completion webhooks when needed. Show quotas and credit estimates. Publish an OpenAPI spec and quickstart.
- **MCP server.** Provide a Python adapter to discover projects, quote and start jobs, check status, and return clip links. Use authenticated Streamable HTTP for hosted use and optional stdio for local use. Verify Claude, OpenCode, and ChatGPT client support before advertising compatibility. Enforce workspace access and credit authorization through the same API. Start with the clipping workflow. [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- **Mobile.** Validate responsive uploads, live monitoring, review, and export on the web. Build iOS and Android clients with React Native and Expo after those workflows show demand. Reuse the same API, signed uploads, playback contracts, and server previews. Support browser-based sign-in, upload resume, and completion notifications.
- **Open source.** Keep local clipping, provider adapters, and self-hosting usable under the existing MIT license. The hosted product can earn revenue from managed compute, storage, collaboration, and support. Document each edition and verify dependency and asset redistribution rights before bundling. [Repository license](../LICENSE)
- **Creator campaigns.** Run a manually administered pilot after creators use the core product regularly. Agree on media permissions, clip approval, attribution, budgets, payout eligibility, and disputes. Test the business with a small group before building marketplace onboarding and automated payouts.

## Release order and verification

| Phase | Deliverable | Gate |
|---|---|---|
| 1. Local engine | Benchmark and replay, stage timings, recorded selection improvements, progressive delivery, and manual clipping | Run the repo tests before and after engine changes. Report quality, speed, and cost by duration, through four hours. Verify retries and boundary edits. |
| 2. Private hosted pilot | Personal workspaces, email and Google sign-in, profile and walkthrough, authorized uploads, durable tasks and one worker, free credits, usage and cost monitoring | Test local and accounts modes, multi-user isolation, concurrent submissions, restart, cleanup, backup restore, and the spend limit. |
| 3. Live and creator workflows | Unattended live drafts, manual ranges, creator video history, and independently scalable live and recorded workers | Test real permitted sessions per enabled platform, reconnect timing and alignment, and simultaneous recorded and live workloads. |
| 4. Paid editing and publishing | Top-ups and plans, full editor, brand kits and assets, team roles, calendar, publishing, and early analytics | Reconcile test payments, verify team permissions, compare previews with exports, and finish relevant posting approvals. |
| 5. Distribution and expansion | Public API, MCP, deeper analytics, additional layouts and exports, mobile apps, and a creator campaign pilot | Verify client and platform behavior, cost, demand, and support load for each release. |

For each job, record the request and job IDs, stage and attempt, source type and duration, layout and export size, model version, runtime, resource use, retry reason, and cost. Trace ingest through clip delivery and posting. Monitor queue age, first playable clip, failures by stage, stale live sessions, disk and object growth, unresolved credit reservations, and publishing failures. Keep secrets, raw transcripts, and signed URLs out of routine logs. Give operators runbooks for resuming jobs, reconciling payments and posts, pausing intake, and restoring a backup.

Start the first engineering pass with three changes in order. Pick and label the benchmark sources. Run the existing pipeline and capture timings and selection outcomes using its trace and replay tools. Use the baseline to choose one engine change and rerun the same sources before taking on a second change. [Stage traces](../studio/trace.py) · [Selection replay](../studio/selection/replay.py) · [Repository test runner](../tests/run.py)
---

# B. Architecture

## B.1 The shape (v1, one region)

```
                       ┌──────────────────────────────┐
   browser / mobile ──▶ │  Web app (Next.js)           │  auth UI, dashboard, editor,
                       │  marketing pages, billing    │  calendars, analytics
                       └──────────────┬───────────────┘
                                      │ HTTPS (JWT / session cookie)
                       ┌──────────────▼───────────────┐
                       │  API (FastAPI)               │  jobs, clips, brands, assets,
                       │  + MCP server + public API   │  credits, posts, webhooks
                       └───┬──────────────┬───────────┘
                           │              │
             ┌─────────────▼───┐   ┌──────▼──────────────┐
             │ Postgres        │   │ Redis               │
             │ users, credits, │   │ queues, cache,      │
             │ jobs, clips,    │   │ rate limits, live   │
             │ posts, brands   │   │ progress pub/sub    │
             └─────────────────┘   └──────┬──────────────┘
                                          │
        ┌──────────────┬──────────────┬───┴───────────┬──────────────┐
        ▼              ▼              ▼               ▼              ▼
   ┌─────────┐   ┌──────────┐   ┌──────────┐   ┌──────────┐   ┌──────────┐
   │ download│   │ ASR lane │   │ render   │   │ post     │   │ live     │
   │ lane    │   │ (CPU/GPU)│   │ lane     │   │ lane     │   │ lane     │
   └────┬────┘   └────┬─────┘   └────┬─────┘   └────┬─────┘   └────┬─────┘
        │             │              │              │              │
        └─────────────┴──────┬───────┴──────────────┴──────────────┘
                             ▼
                    ┌────────────────────┐
                    │ Object storage +CDN │  sources (TTL), clips, thumbnails, assets
                    └────────────────────┘
```

## B.2 The five lanes, and why they are separate

| Lane | Does | Scales on | Lives on |
|---|---|---|---|
| **API** | auth, CRUD, enqueue, SSE/WebSocket progress | request rate | small CPU boxes, autoscaled |
| **ASR** | download audio → transcript (+loudness) | model memory + realtime factor | CPU boxes (Parakeet) or GPU |
| **Render** | reframe + captions + encode | cores per clip | high-core CPU boxes, later NVENC |
| **Post** | upload to platforms, token refresh, reconciler | network + rate limits | small box, long-lived |
| **Live** | record stream, rolling ASR, triggers, clip | per-stream CPU + ASR | one worker per stream (sticky) |

Why separate:

- A render backlog must never delay a **post** (users notice a late post immediately) or a **live** clip (minutes
  late = worthless).
- ASR wants memory (480 MB–3 GB per worker); render wants cores. Mixing them wastes both.
- Each lane has a different autoscaling rule (queue depth for render; streams for live; nothing for post).

## B.3 Priority inside a lane (this is the "no queue" answer)

You cannot promise zero waiting at peak; you can promise **bounded, visible, and fair**:

```
queue item = (user_id, job_id, priority, enqueued_at, cost_estimate)
priority   = lane_weight + plan_weight + age_bonus
  lane_weight : live 100 > paid VOD 50 > free VOD 10
  plan_weight : enterprise 30 > pro 20 > free 0
  age_bonus   : +1 per 30 s waiting            (prevents starvation)
pick order  : highest priority first, but at most 2 render slots per user
```

Rules that make it feel instant even when it is queued:

1. **Show position and an ETA** computed from real throughput ("3 jobs ahead, ~2 min").
2. **Start the visible work immediately**: audio + transcript begin even if render slots are full, so progress is
   real, not a fake bar.
3. **First clip first**: render clip 1, publish it, then the rest. A user sees their first clip in ~90 s, not after
   all 8.
4. **Paid preempts free** at slot boundaries (never mid-clip).
5. **Free tier gets spare capacity** plus a hard cap on concurrent free jobs, so free users never throttle paid ones.

Numbers to hold (measured from this repo, 8 vCPU box):

| Plan | p50 first clip | p95 whole job (8 clips) | Max queue wait |
|---|---|---|---|
| Paid | 60–90 s | 4–6 min | 2 min |
| Free | 2–4 min | 10–15 min | 20 min |
| Live (any plan) | 30–60 s from the moment | — | 0 (dedicated lane) |

## B.4 Media flow (what is stored, where, for how long)

```
upload/link → ingest → object storage: sources/<job>/source.mp4     TTL 7 days (paid) / 2 days (free)
                       object storage: sources/<job>/audio.wav      delete after job
transcript  → Postgres: transcripts (gzip jsonb) + object: words.json
loudness    → Postgres: per-second float array (compressed)
clip render → object storage: clips/<clip>/clip.mp4 + cover.jpg + .ass + .json   kept while user wants
post        → platform; keep only the platform id + first frame locally
live        → ring buffer on the live worker's local disk (last 5 min), deleted on rotate
```

The rule: **anything recomputable is not stored long** (audio, thumbnails of sources, raw frames); **anything
expensive is stored** (transcript, loudness, selection, `.ass`).

---

# C. Tech stack, layer by layer

Each row: **choice → why → alternative → what would change my mind.**

## C.1 Frontend (web app)

| | |
|---|---|
| **Choice** | **Next.js 15 (App Router) + TypeScript + Tailwind + shadcn/ui + TanStack Query** |
| Why | server components for the marketing site and dashboard, file upload + streaming progress, one language for web and (later) mobile API clients, huge ecosystem for editors and calendars |
| Alternative | keep the current server-rendered HTML (fastest to ship, worst to grow); SvelteKit (lighter, smaller ecosystem for complex editors) |
| Change my mind | if the team is Python-only, use **HTMX + FastAPI templates** and accept a slower editor experience |

The **editor** is the hardest UI: word timeline, trims, caption preview. Build it as a client component with a
canvas/video element and a `requestAnimationFrame` preview; never re-render the video per keystroke.

## C.2 Auth and accounts

| | |
|---|---|
| **Choice (v1)** | **Better Auth** inside Next.js: Google OAuth + email magic link + passwords optional; JWT forwarded to FastAPI |
| Why | Google login and email login in a day, session management and MFA later without writing crypto, and it is the same stack SupoClip-style apps use |
| Alternative | Supabase Auth / Clerk (fastest, paid per MAU), or Authlib in FastAPI (free, more code) |
| Change my mind | if MAU cost of Clerk < your eng-hours, buy it; if you need full control of sessions (self-hosted product), keep it in FastAPI |

Requirements that are not negotiable: **email verification**, **Google sign-in**, **password reset**, **session
revocation**, **2FA later**, and **API keys** for the MCP/API product.

## C.3 Backend API

| | |
|---|---|
| **Choice** | **FastAPI (existing XOclip engine) + Pydantic v2 + SQLAlchemy 2 (async) + Alembic** |
| Why | the engine is already FastAPI; Pydantic gives schema validation for LLM answers *and* for the public API; Alembic makes schema changes boring |
| Alternative | Litestar (faster, smaller), Django (batteries, heavier) |
| Change my mind | never for the engine; possibly for a second service if a lane needs extreme throughput |

## C.4 Database

| | |
|---|---|
| **Choice** | **Postgres 16** (Neon or Supabase for zero-ops, or Hetzner + Docker for cost) + **pgvector** |
| Why | credits need transactions and a ledger; jobs need indexed queries; pgvector means no separate vector DB for embeddings (speaker clusters, similar clips) |
| Alternative | SQLite for the self-hosted single-user build (keep the existing fallback), MySQL (no), MongoDB (no) |
| Change my mind | at 10k users with heavy analytics, move analytics to ClickHouse/BigQuery and keep Postgres transactional |

Replicas: one primary + one read replica is enough until ~5k active users. Connection pooling via **PgBouncer** when
worker counts grow (each Python process holds connections!).

## C.5 Queue, cache, rate limits

| | |
|---|---|
| **Choice** | **Redis 7 + arq** (Python asyncio) for queues; Redis for cache, quotas, progress pub/sub, live streams |
| Why | one dependency for six jobs; arq is asyncio-native (no Celery prefork semantics), and Redis Streams give the live lane an ordered log for free |
| Alternative | Celery + RabbitMQ (operationally heavier), SQS (AWS lock-in), Temporal (powerful, overkill now) |
| Change my mind | if you need exactly-once, long-running workflows with compensation → Temporal; if you go all-in AWS → SQS + Step Functions |

Queue names: `ingest`, `asr`, `render`, `post`, `live`, `analytics`. One consumer group each, priority via sorted sets
(see B.3).

## C.6 Object storage and CDN

| | |
|---|---|
| **Choice** | **Cloudflare R2** (S3-compatible, no egress fees) + **Cloudflare CDN** in front of clip URLs |
| Why | clips are large and downloaded repeatedly; egress fees are what kills media margins; R2 speaks the S3 API so `boto3` works unchanged |
| Alternative | AWS S3 (best tooling, egress expensive), Backblaze B2 (cheap, slower in some regions), MinIO self-hosted (no egress cost, you own the ops) |
| Change my mind | if you stay under ~500 GB and one region, local disk + Caddy is honestly fine and free |

Layout: `sources/<user>/<job>/…` (TTL), `clips/<user>/<clip>/…` (kept), `assets/<user>/…` (brand kits), `brands/…`.

## C.7 Media engine

| | |
|---|---|
| **Choice** | **ffmpeg 7 (libass, x264, plus NVENC/QSV builds)** in the app container |
| Why | free, deterministic, one process per clip, and every layout/caption trick in this repo is already written against it |
| Alternative | Remotion (React → video: great for designed templates, slow for long video), MoviePy (Python, slow), GStreamer (complex) |
| Change my mind | for *designed* intros/outros and animated brand kits, Remotion is genuinely better — use it only for short generated clips |

Hard requirements: pin the ffmpeg build (fonts + libass + encoders), `-filter_threads` caps (see the measured section),
and `-movflags +faststart`.

## C.8 Speech to text

| | |
|---|---|
| **Choice** | **Parakeet 0.6b int8 via sherpa-onnx on CPU** as default; **faster-whisper** per-language fallback; **Deepgram/AssemblyAI** as overflow |
| Why | measured 10–13× realtime on 4 cores, no GPU, 480 MB — this is why XOclip can be cheaper per video than cloud-ASR competitors |
| Alternative | whisper.cpp (fast CPU, worse word timings), WhisperX on GPU (best timings, needs GPU) |
| Change my mind | if a target market is mostly non-English, add a GPU ASR lane rather than switching the default |

## C.9 LLM for selection and copy

| | |
|---|---|
| **Choice** | one OpenAI-compatible abstraction (already in `studio/ai.py`) with a **provider ladder**: Gemini Flash (cheap, long context) → GPT-4o-mini class → local vLLM for self-host |
| Why | selection is a text task with strict JSON; flash-class models are 10× cheaper than frontier models and good enough with a proper rubric and validation |
| Alternative | a single premium model (better judgement, 5–10× cost), local 8B (free, weaker, needs a GPU box) |
| Change my mind | when measured selection quality (not vibes) shows a premium model wins retention |

Non-negotiables from this repo's bugs: **token budgets per call**, **truncation detection**, **schema + known-id
validation**, **retry-once before blackout**, **cost per job recorded**.

## C.10 Payments and billing

| | |
|---|---|
| **Choice** | **Stripe** (global) + **Razorpay** (India) behind one internal `payments` interface; credits ledger in Postgres |
| Why | credits are the product's currency; a ledger makes refunds, disputes and free tiers auditable; subscriptions are Stripe's job |
| Alternative | Lemon Squeezy / Paddle (merchant of record, handles VAT) — genuinely attractive for a solo founder |
| Change my mind | if you sell to EU B2C, Paddle/Merchant-of-record saves tax work immediately |

## C.11 Email, files, misc

| Need | Choice | Note |
|---|---|---|
| transactional email | **Resend** (or Postmark) | verify domain, SPF/DKIM, bounce handling |
| uploads from mobile/browser | direct-to-R2 presigned PUT, then "complete" call | avoids streaming big files through your API |
| API client generation | `openapi-typescript` from FastAPI's schema | TS types never drift from the API |
| feature flags | DB flags per plan + PostHog flags | kill switches for lanes |
| error tracking | **Sentry** (Python + Next) | release tagging, breadcrumbs |
| metrics/tracing | **OpenTelemetry** → Grafana Cloud (free tier) or Prometheus+Grafana on the box | plus per-job `trace.jsonl` (already exists) |
| logs | structured JSON → Loki or Better Stack | one line per stage, with job id |
| load testing | **k6** scripts hitting the API + a synthetic video | do this before launch, not after |
| CI/CD | GitHub Actions: tests, image build, deploy by tag | deploy = `docker compose pull && up -d` initially |

## C.12 Infrastructure shape (phases)

| Phase | Infra | Monthly cost (approx) |
|---|---|---|
| **Dev/laptop** | Docker Compose: app + Postgres + Redis + Caddy | €0 |
| **First users (≤50/day)** | 1 × Hetzner CCX33 (8 vCPU/32 GB) + R2 + Cloudflare | €55–80 |
| **Growth (≤500/day)** | 1 API box + 2–3 worker boxes + managed Postgres + Redis | €300–600 |
| **Scale (≤5,000/day)** | worker fleet (autoscaled by queue depth) + GPU ASR lane + CDN | €1,500–3,500 |
| **10k users** | multi-box fleet, read replica, NVENC/GPU, queue-backed autoscaling | €4,000–8,000 |

Keep it Docker Compose until a single box cannot hold the queue; Kubernetes is a *cost* until you have 5+ machines.

## C.13 Repository layout (monorepo)

```
xoclip/
  studio/            # the engine (existing Python)
  api/               # FastAPI app: jobs, credits, brands, posts, api keys, mcp
  workers/           # arq workers: ingest, asr, render, post, live
  web/               # Next.js app: marketing, dashboard, editor, calendar
  packages/shared/   # generated TS types from OpenAPI
  deploy/            # compose, Caddy, migrations, backups
  docs/              # this plan + engine notes
```

**What we keep from today's XOclip:** the engine (`studio/`), the fair-queue logic (ported to Redis), `trace.jsonl`,
the caption/reframe code, the selection funnel and its validation. **What we add:** Postgres as source of truth,
Redis queues, object storage, credits, the web app.

---

# D. The clipping engine spec

This is the part that has to be best in class. Everything below is a spec with a number attached, so it can be
tested and later handed to another developer.

## D.1 The nine stages and their SLOs

| # | Stage | Output | Target (15-min source) | Failure mode handled |
|---|---|---|---|---|
| 1 | Probe | duration, size, live?, rotation | < 2 s | unsupported file, no audio |
| 2 | Ingest | source file or audio+video pieces | 20–60 s | bot check, geo block, private video |
| 3 | Transcribe | word list + language | **≤ 120 s** (CPU) / ≤ 30 s (GPU) | silence, music, wrong language |
| 4 | Signals | loudness curve, static map, scene cuts | ≤ 2 s | all-static video |
| 5 | Select | candidates with scores + hooks | **≤ 60 s** | AI down → loudness fallback |
| 6 | Frame analysis | crop plan per clip | ≤ 0.5 s per clip | no face → blur |
| 7 | Captions | `.ass` per clip | ≤ 0.2 s per clip | unmeasurable script |
| 8 | Encode | mp4 + cover | **≤ 30 s per 40 s clip at 720p** | encoder crash → x264 retry |
| 9 | Package | mp4, jpg, ass, json + object URLs | ≤ 1 s | — |

Whole-job SLO: **first clip visible ≤ 90 s, all clips ≤ 6 min** for a 15-minute source on 8 vCPU.

## D.2 Ingest per platform

| Platform | VOD | Live | Implementation notes |
|---|---|---|---|
| **YouTube** | yt-dlp (`bestvideo[height<=720]+bestaudio`, never AV1) | yt-dlp HLS while live | cookies per region; datacenter IPs get bot-checked — plan for **upload-only fallback** and residential egress |
| **Kick** | yt-dlp | HLS (`.m3u8`) | API for channel list + live status; no official download API |
| **Twitch** | yt-dlp VOD | HLS + IRC for chat | VODs expire; chat replay available for VOD (useful signal) |
| **Direct upload** | presigned PUT → R2 → worker | — | biggest files; enforce duration/size before download |
| **Google Drive** | share link → id | — | public-link only; rate limited |
| **Later** | Instagram Reels (own posts), X, LinkedIn | — | OAuth + platform APIs, posting not clipping |

Rules:
- **Audio first** for VOD (8 MB vs 145 MB): transcribe and select before committing to the video download.
- **Duration cap before download** where the platform allows (probe metadata).
- One **ingest attempt table** per source so a retry does not re-download from scratch.

## D.3 Transcription

```
audio (16 kHz mono) → VAD → Parakeet int8 (4 threads, 3 copies) → words[{w,s,e}]
                    ↘ if language ∉ {en,es,fr,de,it,pt,hi} → faster-whisper small int8
                    ↘ if borrowed YouTube captions exist AND language matches → use them (2 s)
```

Non-negotiables:
- **Cache by content**: `sha256(source_id + language + model_version)` → transcript. Same link twice = zero ASR cost.
- **Block offsets**: 10-minute blocks with correct `shift` arithmetic (the classic 40-minute drift bug).
- **Language check** on borrowed captions (an Arabic auto-translate of an English video is worse than nothing).
- **Word timings ≤ ±60 ms** or captions look late; add forced alignment when the fallback engine is used.

## D.4 "How many clips from N minutes" — and never missing the good one

Two different questions, two different answers.

**(a) Capacity estimate** (what the UI shows before the job runs):

```python
clips = clamp(round(duration_seconds / 120), 1, 20)      # 15 min → 7–8 clips
if user_requested: clips = min(user_requested, 20)
estimated_core_minutes = 3 + 1.3 * clips                 # ASR amortised + render
```

**(b) Coverage guarantee** (the thing competitors quietly fail at):

| Rule | Value | Why |
|---|---|---|
| Window length | 90 s | matches a clip's natural size |
| Window overlap | 25 s | a moment straddling a boundary is not cut in half |
| Recall per window | ≥ 1 candidate | "no candidate" must be an explicit answer, and is retried once |
| Per-section cap | 3 | stops one long section from monopolising |
| Dedupe ceiling | share ≤ 0.35 | two clips must not repeat the same footage |
| Final diversity | ≥ 2 categories | stops 8 clips of the same anecdote |

Audit trail: `selection.json` stores every window, every answer, every rejection reason, and the funnel counts
(`reviewed`, `kept`, `dropped[weak|length|overlap]`). **If a user asks "why didn't you catch X?", the answer is in
the file.**

## D.5 The viral score engine (v2, measured + judged)

Our current score is four LLM sub-scores (hook/standalone/payoff/energy, 0–25 each). The next version keeps the LLM
for judgement and adds **computed facts**, because models cannot do arithmetic on timestamps:

```python
# studio/selection/features.py
wpm         = words_in_clip / duration * 60
pause_ratio = gaps_over_0.6s / max(1, len(words) - 1)
lufs_delta  = mean(levels[start:start+3]) - median(levels)        # dB above the video's own normal
cuts        = number of frame-difference cuts in the clip (2 fps sample)
face_ratio  = frames with a detected face / frames sampled
```

Rubric v2 (0–100), weights chosen so no single dimension can pass a bad clip:

| Dimension | Points | Source | Rule |
|---|---|---|---|
| **Hook velocity** | 30 | LLM + ≤5-word rule | first 2 s must contain an interrupt; penalties for intros/recaps |
| **Narrative completeness** | 20 | LLM (standalone + payoff) | setup → tension → payoff without prior context |
| **Acoustic & pacing energy** | 20 | **measured** | WPM 140–175 ideal (penalise <120 and >200), pause ratio < 0.15, LUFS delta +2…+8 dB (weight 0.5 on talking-head content) |
| **Retention / rewatch** | 10 | LLM judgement | does the end call back to the opening, or land a punchline |
| **Visual dynamics** | 10 | **measured** | face present > 60 % of frames, ≥ 1 cut per 15 s |
| Bonus / penalty | ±10 | measured | dead air > 20 % → −10; static clip → reject; duplicate footage → −10 |

Blend: `score = 0.70 * llm_total + 0.30 * measured_total`, with `measured_total` clamped to 100 so it can promote or
demote but never pass an empty clip on its own.

**Calibration plan (the real moat):** store every feature and every clip's outcome (views, watch-through where the
platform gives it). After ~500 clips with real numbers, fit weights by regression. That is how a score stops being
an opinion.

Thresholds: accept ≥ 70, soft tier 55–69 (used only if the user asked for more clips), reject < 55, hard reject on
static/duplicate.

## D.6 Layouts

| Layout | What the viewer sees | Implementation | Extra cost per clip |
|---|---|---|---|
| **fill** (crop) | centre slice fills 9:16 | `crop=w:h:x` | 0 |
| **fit** (blur) | whole frame + blurred bars | split/scale/blur/overlay | +10 % |
| **zoom** | tighter crop | crop + scale | 0 |
| **smart** | crop follows the speaker | Haar at 2 fps + `sendcmd` | +0.4 s analysis |
| **gameplay** | game + webcam inset or split panel | `overlay` / `vstack` | +15 % |
| **split 2** | two speakers stacked | 2 crops + `vstack` | +10 % |
| **split 3 / 4** | grid of 3–4 | 3–4 crops + `xstack` | +20 %, needs multi-face tracking |
| **fit-to-speaker** | blur background + full-height speaker | smart crop + background | +25 % |

Implementation rule: **one ffmpeg pass per clip** for every layout. Multi-pass renderers (see the comparison doc) cost
3–6× the encodes for the same result.

Multi-speaker readiness is a vision problem, not a render problem:

| Layout | Detector | Where the work is |
|---|---|---|
| split 2 | MediaPipe two-face + mouth motion gated by audio | ~1 s per clip |
| split 3–4 | YOLO person/face + tracking | 30–90 s per 15-min video |
| speaker identity | facenet/InsightFace embeddings + KMeans | 2–6 min per video, GPU preferred |

## D.7 Caption styles (the engine, not 40 files)

A "style" is a **theme object**, not code:

```python
STYLE = {
  "font": "Inter Black", "size": 92, "upper": True,
  "base": "FFFFFF", "active": "00E5FF", "outline": 4, "shadow": 0,
  "per": 3,                    # words per group
  "pop": 104,                  # peak scale on the spoken word
  "pos": (0.5, 0.72),          # relative x/y in the safe area
  "box": None,                 # optional background pill
  "anim": "pop",               # pop | slide | handwrite | 3d | punch | none
  "hook": {"font": "Inter Black", "size": 64, "box": True},
}
```

Styles to ship, in order (each is a theme + one animation):

| Style | Animation | ASS implementation |
|---|---|---|
| **bounce** (have) | pop per word | `\t(0,90,\fscx104\fscy104)` on the active word |
| **simple** (have) | none | static colour change, no scale |
| **clean** (have) | fade | `\fad(80,80)` |
| **punch** | heavy scale | `\t(0,60,\fscx115\fscy115)` + longer hold |
| **popline** | line-by-line pop | group-level `\t` on the whole line, not per word |
| **karaoke** | full-line sweep | `\k`/`\kf` karaoke tags (libass supports them) |
| **hype** | colour cycling + shake | `\t` chains + small `\pos` jitter (±3 px) |
| **handwriting** | reveal per glyph | needs per-character timing (split words into chars) |
| **3d** | offset shadow layers | two events: dark copy at +3 px, coloured copy on top |
| **word-by-word box** | pill behind each word | `BorderStyle=3` per-word events |

Cost: **all the same encode time** (libass draws them equally); the work is in the theme math and the safe-area QA.
That is why 40 styles is a content problem, not an engineering problem.

## D.8 Brand kit

A brand kit is a row plus a few assets:

```json
{
  "name": "Acme Daily",
  "logo": {"asset_id": "...", "corner": "top-right", "width_pct": 12, "opacity": 0.9},
  "intro": {"asset_id": "...", "seconds": 1.2},
  "outro": {"asset_id": "...", "seconds": 1.5},
  "fonts": {"caption": "Inter Black", "hook": "Inter Black"},
  "colours": {"base": "FFFFFF", "active": "00E5FF", "hook_box": "FFFFFF"},
  "caption_style": "bounce",
  "layout_default": "smart",
  "safe_area": "reels",
  "hook_position": "top",
  "music": {"asset_id": "...", "gain_db": -22, "duck": true},
  "watermark": {"asset_id": "...", "corner": "bottom-left", "opacity": 0.6},
  "dictionary_id": "...",
  "caption_watermark_text": "@acmedaily"
}
```

Rules: a brand kit is **applied, not baked** — clips store `brand_id` + a snapshot of the theme, so editing a kit does
not silently change old clips, and re-rendering with a new kit is one click.

"Receipt" (the branded end card from your reference image) is an **outro**: a short Remotion-rendered MP4 with the
brand name, handle and a designed layout, generated once per brand and concatenated at render time.

## D.9 Assets and the caption dictionary

| Asset type | Use | Constraints |
|---|---|---|
| logo / watermark | overlay | PNG with alpha, ≤ 1 MB, corner + size |
| intro / outro | bookends | MP4, H.264, same aspect as output, ≤ 3 s |
| music | background, ducked | MP3/AAC, licence recorded per asset |
| SFX | stingers | short, ≤ 2 s |
| fonts | captions/hook | TTF/OTF, must be embedded in the render (copied to `fontsdir`) |
| images | b-roll, end cards | JPG/PNG |
| dictionary | caption fixes | word list with replacements |

**Caption dictionary** (the feature you described, and it is cheap):

```json
{"replace": {"fuck": "fu*k", "asshole": "A**Hole", "damn": "d*mn"},
 "correct_always": {"Javascript": "JavaScript", "Kubernetes": "Kubernetes"},
 "correct_when": [{"hear": "open ai", "write": "OpenAI"}],
 "profanity_mode": "mask"}     // mask | blur | beep | off
```

Applied at caption build time (before ASS), never at transcript time — the transcript is evidence, the dictionary is
presentation. Per-brand and per-user dictionaries, applied in order (user → brand).

## D.10 The editor (the OpusClip-style panel)

What the user can change, and what it costs to re-render:

| Edit | Effect | Re-render | Cost |
|---|---|---|---|
| trim start/end | new span | that clip only | 20–30 s |
| delete a silence | remove a gap | that clip only | 20–30 s |
| delete words/sentences | cut a range | that clip only | 20–30 s |
| change layout | reframe | that clip only | +0.4 s analysis |
| change caption style | theme | that clip only | same encode |
| change hook text | ASS only | that clip only | same encode |
| apply brand kit | overlays/intro/outro | that clip only | +1–2 s |
| fix a caption word | ASS, no re-encode? | **yes** (burned in) | 20–30 s |

Design decisions that make the editor feel instant:

1. **Preview without rendering**: draw the caption layer in the browser over a `<video>` element using the same theme
   tokens; only "Save and re-make" triggers a render.
2. **Timeline of silences and words**: store the word list and the silence ranges in the clip payload; the UI draws
   them; deleting a silence produces a list of kept segments, which the renderer turns into a `concat` filter.
3. **Versions**: every save bumps `clip.version`; the old file stays until the new one succeeds.
4. **"Extend"**: changing start/end beyond the original window must re-fetch words for the extension (transcript is
   cached) and may need a video piece (fetch that range).

## D.11 Speech cleanup, auto-zoom, and the extras

| Feature | What it actually does | Cost |
|---|---|---|
| **speech cleanup** | `afftdn` (denoise) + `highpass=f=80` + `loudnorm` | +1–2 s per clip |
| **auto-zoom** | keyframed `zoompan` on the tightest moments (energy peaks) | +10 % encode |
| **jump cuts** | remove silences > 0.4 s (concat of kept ranges) | +1 pass or a single filter graph |
| **auto b-roll** | keyword → asset lookup, overlay at a timestamp | +indeterminate; later |
| **filler removal ("um")** | word list matching → cut those spans | needs word-level cuts (see D.10) |

Do speech cleanup and jump cuts inside the same filter graph as the main render — two extra filters, no extra pass.

## D.12 Live clipping engine

```
stream (RTMP/HLS) ─▶ recorder worker (one per stream, sticky)
     ├─ ring buffer: last 5 min as .ts segments on local disk
     ├─ rolling ASR: 3 s chunks, partial words, corrected as they settle
     ├─ rolling LUFS: 3 s window vs 10-min median  → spike ±6 dB
     ├─ chat: messages/30 s vs baseline, distinct authors
     └─ triggers:
          auto    : spike confirmed by 2 signals → reserve window [t-45s, t+15s]
          manual  : hotkey / button "clip the last 60 s"
          timer   : every N minutes, best-scoring window since last clip
     ▼
  clip job (priority 100) → render lane → published within 30–60 s
```

Details that make it actually work:

- **Sticky worker**: one process owns a stream so the ring buffer is local and consistent.
- **Partial ASR is enough** for the decision; the final transcript is produced for the chosen window only.
- **Manual trim from live**: the UI shows the last 5 minutes as a scrubbable timeline; the user drags in/out; the cut
  is taken from the ring buffer, so it is instant.
- **Auto-clip while away**: a per-stream setting with a max clips/hour and a "only post after approval" switch.
- **Idempotency**: each live clip has a content hash of (stream, start, end) so a retrigger cannot double-post.

## D.13 Creator section (channels)

What you described, as a feature spec:

```
POST /api/creators {url}            → resolve channel, store platform id + avatar
GET  /api/creators/{id}/videos      → list with duration, views, thumbnail, published_at
       filters: duration (min/max), published (range), views (min), keyword
POST /api/creators/{id}/jobs        → bulk: selected video ids + options + brand_id
GET  /api/creators/{id}/jobs        → status per video, per clip
```

Rules:
- **Quota math on the button**: "12 videos selected ≈ 300 minutes ≈ 36 credits" before confirming.
- **Per-video cost estimate** from duration (D.4 formula) so nobody is surprised.
- **Idempotent bulk jobs**: the same video is not re-transcribed if it was clipped yesterday (transcript cache).
- **Rate limits per platform**: channel listing and downloads have different limits; back off per platform.

## D.14 Quality gates (automated, before a clip is shown as done)

| Check | Fail action |
|---|---|
| clip starts within 0.3 s of a word | nudge start to the word |
| captions all fit the safe area | shrink font for that group |
| no source caption band detected | (until band detection ships) warn in the job note |
| a face is inside the frame area for ≥60 % of the clip | fall back to blur layout |
| loudness within −14 ±2 LUFS | re-normalise |
| duplicate share with an existing clip > 0.35 | drop the lower score |
| clip length in [min_len, max_len] | snap outward to whole words |

Every gate writes a line to `trace.jsonl`. That file is the only reason debugging a bad clip is possible at all.

---

# E. Data model

Postgres, one schema, every table has `created_at`, `updated_at`, and a `deleted_at` where deletion is soft.

## E.1 Core identity and billing

```sql
users(id, email, email_verified, name, avatar_url, locale, timezone,
      plan, trial_ends_at, created_at, deleted_at)

sessions(id, user_id, token_hash, user_agent, ip, expires_at, revoked_at)

api_keys(id, user_id, name, prefix, hash, scopes[], last_used_at, revoked_at)

teams(id, owner_id, name, seats, plan, created_at)
team_members(team_id, user_id, role)          -- owner | admin | editor | viewer

credit_ledger(id, user_id, team_id, delta, kind, ref, balance_after, created_at)
  -- kind: signup_bonus | topup | monthly_grant | spend | refund | adjustment
  -- ref:  job_id | payment_id | null         (append-only; balance is derived but cached)

payments(id, user_id, provider, provider_id, amount, currency, credits, status, raw jsonb)
subscriptions(id, user_id, provider_id, plan, status, period_start, period_end, cancel_at)
```

Rules:
- **The ledger is append-only**; a `balance` column on `users` is a cache updated in the same transaction.
- Every spend references a `job_id`, so "why did my credits drop" has an answer.
- Refunds are new ledger rows, never edits.

## E.2 Jobs and clips

```sql
jobs(id, user_id, team_id, source_json jsonb, options_json jsonb, brand_id,
     status, stage, progress, clips_total, clips_ready,
     source_path, source_sha, duration, width, height, fps, lang,
     transcript_id, selection_id, cost_estimate, credits_charged,
     error, note, trace_path, created_at, started_at, finished_at)

transcripts(id, sha, lang, model, words jsonb, loudness jsonb, statics jsonb, bytes)

selections(id, job_id, plan jsonb, funnel jsonb, tokens, model, calls int)

clips(id, job_id, user_id, index, start, end, layout, style, hook, title, description,
      hashtags[], scores jsonb, features jsonb,           -- measured features (wpm, lufs, cuts, face)
      file_key, cover_key, ass_key, duration, bytes,
      version int, status, error, made_at, deleted_at)

clip_edits(id, clip_id, version, payload jsonb, created_by)  -- trims, removed ranges, text edits
```

`clips.features` is how the viral score gets calibrated later: features in, views out.

## E.3 Brand kits, assets, dictionaries

```sql
brands(id, user_id, team_id, name, config jsonb, created_at)

assets(id, user_id, team_id, kind, name, key, bytes, mime, meta jsonb)
  -- kind: logo | intro | outro | music | sfx | font | image | video | lottie

dictionaries(id, user_id, team_id, name, replace jsonb, correct jsonb, profanity_mode)

brand_assets(brand_id, asset_id, role)        -- logo, intro, music, watermark…
```

## E.4 Posting, calendar, analytics

```sql
social_accounts(id, user_id, provider, external_id, display_name, avatar,
                token_enc, refresh_enc, expires_at, scopes[], status, last_checked_at)

posts(id, user_id, clip_id, calendar_slot, caption, platform, account_id,
      status, platform_post_id, scheduled_for, published_at, error, attempts,
      metrics jsonb, metrics_fetched_at)

post_targets(post_id, account_id, platform, status, platform_post_id)   -- 1 post → N platforms

calendar_slots(id, user_id, weekday, time, platform, enabled)           -- the "posting goals"

clip_metrics(clip_id, platform, views, likes, comments, shares, watch_pct,
             fetched_at)     -- the calibration input
```

## E.5 Live and API

```sql
live_streams(id, user_id, provider, url, status, asr_worker, started_at, stopped_at,
             settings jsonb)      -- auto_clip, max_per_hour, require_approval

live_clips(id, stream_id, clip_id, trigger, score, dedupe_hash, created_at)

ids are uuid/ulid; indexes: jobs(user_id, status), clips(job_id), posts(user_id, scheduled_for),
clip_metrics(clip_id, fetched_at), credit_ledger(user_id, created_at).
```

---

# F. Credits, pricing and unit economics

## F.1 The rule that keeps you solvent

**Charge for the work, not for the feature.** A credit is a unit of compute+cost; every job estimates its cost
before it starts and charges after it finishes.

```
cost_of_job (credits) = ceil( (0.6 + 0.9 × clips) × plan_multiplier )
  clip counts: 8 clips from 15 min → ceil(0.6 + 7.2) = 8 credits
  live clip (30 s, single)      → 1 credit
  re-render of one clip         → 1 credit (never full price)
```

Plan multipliers: free 1.0, pro 1.0, business 0.9, enterprise 0.8 (volume discount as credits, not as hidden limits).

## F.2 What a credit must cover

| Cost line | Per 15-min video | Notes |
|---|---|---|
| CPU (25 core-min at €0.02/core-hour) | €0.008 | the engine is cheap if you cap threads |
| LLM (33k tokens at flash pricing) | €0.02–0.05 | the largest cash cost today |
| Storage + CDN (30 MB clip × 8, 1 month) | €0.005 | R2 makes egress free |
| Payment fees | 2.9 % + fixed | charge in larger blocks (50/200/1000 credits) |
| **Total** | **≈ €0.04–0.08** | |

Sell a 15-minute video at **€0.60–0.80** (8 credits at €0.08–0.10/credit): **~10× gross margin** on compute, before
support and free-tier subsidy. That margin is what funds free trials and the open-source effort.

## F.3 Plans (concrete)

| Plan | Price | Credits/month | Concurrency | Features |
|---|---|---|---|---|
| **Free** | €0 | 3 videos (one-off), 720p, 6 clips | 1 job | watermark off, no live |
| **Starter** | €9/mo | 100 credits | 2 jobs | all layouts, 8 caption styles, brand kit ×1 |
| **Pro** | €29/mo | 400 credits | 4 jobs | live clipping, 3 brand kits, posting, calendar |
| **Business** | €99/mo | 1,600 credits | 8 jobs | teams (5 seats), API, analytics, 10 brand kits |
| **Enterprise** | talk to us | volume | dedicated lane | SLA, SSO, on-prem option |

Top-ups: 100 credits €9, 500 credits €39, 2,000 credits €139 (no expiry).

Free tier guardrails (protect the box, not to be stingy):

| Guard | Value |
|---|---|
| videos | 3 total, one per day |
| max source length | 30 min |
| max clips per video | 6 |
| output | 720p |
| priority lane | free (spare capacity) |
| concurrency | 1 |
| live | none |

## F.4 Free trials that convert without burning cash

1. **3 free videos, no watermark.** Watermarking free output is why people leave; the cost of 3 videos is ~€0.15, the
   cheapest customer acquisition you will ever buy.
2. **First clip is free on any plan**: the "first clip in 90 s" moment is the product demo.
3. **Free users get the same engine**, just fewer clips and lower priority — never a deliberately worse crop.
4. **Credit expiry**: monthly plan credits reset (not roll over); top-up credits never expire (a fairness signal).

## F.5 Refunds and disputes

- Failed job → automatic ledger refund (`kind='refund'`, `ref='job_id'`) within the same transaction as the failure.
- Partial failure (3 of 8 clips) → refund proportional to missing clips.
- Dispute → new ledger row, never an edit; keep the audit trail.

## F.6 The one line to watch every day

```
gross_margin_per_day = credits_sold_value − (LLM spend + CPU amortised + storage) 
```

If LLM spend per job exceeds 25 % of the credits charged, either the prompt got fatter or the model got more
expensive. Both show up in `trace.jsonl` and `selections.tokens` before they show up in the invoice.

---

# G. Scaling: from 5 videos a day to 10,000 users

## G.1 The only equation

```
  videos/hour capacity = (cores × 60) / core-minutes-per-video
  core-minutes-per-video (measured, 720p, 8 clips, CPU ASR) = 25
```

| Load | Videos/day | Peak videos/hour (×3) | Cores needed | Boxes (32-core) | Est. €/month |
|---|---|---|---|---|---|
| Dev / first users | 5–10 | 2 | 1–2 | 0 (laptop) | €0 |
| Early beta | 50 | 10 | 5 | 1 × CCX33 (8 vCPU) | €55 |
| 500 users | 200 | 25 | 11 | 1 × CCX33 + 1 × CCX53 | €170 |
| 2,000 users | 800 | 100 | 42 | 2 × CCX53 + 1 × CCX33 | €350 |
| 5,000 users | 2,000 | 250 | 105 | 4 × CCX53 + NVENC | €700 |
| 10,000 users | 4,000 | 500 | 210 | 7 × CCX53 + GPU ASR + NVENC | €1,200–1,800 |

Add to that: LLM (€0.02–0.05/video), storage (~30 MB/clip), CDN (free on R2), and support. At 10k users, compute is
still the smallest line item — **the LLM bill is the one that scales with usage the same way**, so caching and budgets
matter more than cores.

## G.2 Phase 0 — laptop / single box (now → first 50 users)

```
docker compose up:
  api      (FastAPI, 2 uvicorn workers)
  worker   (arq: ingest, asr, render)          workers=2, render slots=2
  postgres (managed or container)
  redis
  caddy    (TLS, reverse proxy)
```

Config that matters (measured on 8 vCPU):

| Setting | Value | Why |
|---|---|---|
| `RENDER_WORKERS` | 2 | throughput is flat beyond this; latency is not |
| `FFMPEG_THREADS` | cores / 2 = 4 | measured: caps CPU per clip, same wall time |
| `ASR_COPIES` | 2 | each copy is ~600 MB; 2 is enough for a single box |
| `JOB_WORKERS` | 4 | they mostly wait on I/O |
| per-video render window | 2 | fairness (measured 928 s → 72 s wait) |
| `--concurrency` on arq | 1 per CPU-heavy lane | no oversubscription |

Good enough for **~15 videos/hour**, i.e. 50–100 videos/day with burst.

## G.3 Phase 1 — separate the lanes (50 → 500 users)

```
box A (CCX33, 8 vCPU):  api + redis + postgres(managed) + caddy
box B (CCX53, 16 vCPU): asr + ingest workers
box C (CCX53, 16 vCPU): render workers
box D (small):          post worker + scheduler + reconciler
```

- Queues move to Redis (already the same semantics).
- Autoscale render by **queue depth**: `workers = clamp(ceil(depth / 8), 1, max_workers)`; check every 30 s.
- Keep 1 warm renderer always (cold start = container pull + model load).
- Move media to R2; nothing stateful lives on a box except the ring buffer of live workers.

## G.4 Phase 2 — the fleet (500 → 5,000 users)

| Change | Why |
|---|---|
| Autoscaled render fleet behind a queue | the only elastic resource that matters |
| GPU ASR lane (2 × L4 or 1 × A10) | 10× ASR throughput, and forced alignment for non-English |
| NVENC render lane | 4–6× capacity for 10 % quality; A/B before enabling |
| Postgres read replica + PgBouncer | worker connections multiply with the fleet |
| Per-lane dashboards (depth, p95, error rate) | you cannot autoscale what you cannot see |
| Admission control at the API | reject/queue-police before the box dies |
| Retry budget per lane | a poison job must not loop forever |

Concrete autoscaling table:

| Lane | Metric | Scale up when | Scale down when | Min | Max |
|---|---|---|---|---|---|
| render | queue depth | > 4 × workers for 60 s | < 1 × workers for 10 min | 1 | 40 |
| asr | queue depth | > 2 × workers for 60 s | < 0.5 × for 10 min | 1 | 12 |
| ingest | queue depth | > 10 for 30 s | idle 10 min | 1 | 6 |
| live | active streams | new stream | stream ends | 0 | 50 |
| post | due posts | > 20 due | 0 due for 15 min | 1 | 4 |

## G.5 Phase 3 — 10,000 users (the real constraints)

| Constraint | Number at 10k users | Fix |
|---|---|---|
| Peak videos/hour | ~500 | 210 cores, or 60 cores + NVENC |
| Postgres writes (jobs+clips) | ~5k rows/hour | fine on one primary; add replica for reads |
| Redis ops | 10–50k/s | fine; separate cache vs queue instances if noisy |
| Object storage | 20k clips/day × 30 MB ≈ 600 GB/day | lifecycle: delete sources at 7 days, clips at 90 (or on user delete) |
| LLM tokens | 500/h × 33k ≈ 16M tokens/h | caching + flash-class models + per-user budgets |
| Support load | the actual bottleneck | better error messages, self-serve refunds |

At this size the plan is no longer "which box" — it is **which lane is starving**, and the answer comes from the
per-lane p95 dashboards, not from intuition.

## G.6 The "no queue for anyone" promise — what is actually deliverable

| Promise | Deliverable? | What we do instead |
|---|---|---|
| "Your video never waits" | **no** | bounded, visible, fair waiting |
| "First clip in 90 s" | yes | render clip 1 first, publish it, then the rest |
| "Paid never waits behind free" | yes | priority lanes + preemption at slot boundaries |
| "Live clips in under a minute" | yes | dedicated lane, priority 100 |
| "Free users see the same quality" | yes | same engine, fewer clips, lower priority |
| "We never lose a job" | yes | Redis queue + idempotent jobs + resume |

Show the honest number in the UI: *"3 jobs ahead · ~2 min"*, computed from measured throughput per lane. That single
line removes most "why is it slow" tickets.

## G.7 Cost model per video (to keep pricing honest)

| Component | At 720p, 8 clips | Notes |
|---|---|---|
| CPU | €0.008 | 25 core-min at €0.02/core-hour |
| LLM | €0.02–0.05 | flash-class with budgets; cache helps |
| Storage/CDN | €0.005/month | R2; delete sources |
| Egress | €0 | R2 |
| Payment fees | ~€0.03 per €1 | charge in bundles |
| **Total** | **≈ €0.05–0.09** | sell at €0.60–0.80 → **8–12× margin** |

Break-even on infrastructure at ~€80/month fixed → **~500 clips/month** at €0.10 margin each. The free tier (3 videos
per signup ≈ €0.20) is paid for by ~2 paying users per 100 signups.

## G.8 What breaks first (in the order you will hit it)

| # | Break | Symptom | Fix |
|---|---|---|---|
| 1 | One video holds all render slots | others wait 10+ min | per-video window (done) |
| 2 | ffmpeg uses every core per clip | box melts, wall time doubles | `-filter_threads`, encoder threads (done) |
| 3 | Disk fills with sources | jobs fail at render | retention job (do this early) |
| 4 | YouTube bot checks | downloads fail | cookies, residential egress, upload fallback |
| 5 | LLM rate limits | selection falls back | provider ladder + budget per job |
| 6 | Postgres connections | "too many clients" | PgBouncer, fewer workers per box |
| 7 | Token expiry | scheduled posts silently fail | refresh-ahead job |
| 8 | Redis memory | queue disappears | separate cache/queue instances, TTLs |
| 9 | Cold starts on scale-up | first job on a new box is slow | pre-pulled images, keep 1 warm |
| 10 | Support load | founder answers tickets | better errors + self-serve refunds |

---

# H. Security, abuse and compliance

## H.1 The 15 rules (each one has already been a real bug somewhere in this repo set)

1. The user id comes **from the session**, never from the request body.
2. Every read is filtered by owner; files live under `users/<uid>/`.
3. Any server-side fetch rejects private/loopback/link-local ranges **after DNS resolution**, and re-checks each
   redirect hop.
4. Upload size is capped **before** reading (header + streaming counter).
5. Duration is capped before download where the platform allows.
6. User text never reaches an ffmpeg filter string; captions go through a file.
7. Caption text has `{}` and control characters stripped before ASS.
8. Model output is validated (schema + known ids) and never used as a path, URL, SQL or shell argument.
9. OAuth: `state` verified, PKCE where possible, tokens encrypted at rest, refresh ahead of expiry.
10. Per-user quotas: jobs/hour, tokens/day, clips/video, concurrent jobs by plan.
11. Error messages are human sentences without keys, paths or stack traces.
12. Logs never contain tokens or full signed URLs.
13. Signed URLs expire in ≤ 1 hour; public clip pages have unguessable ids.
14. Retention: sources deleted on a schedule; a takedown path exists and is documented.
15. Secrets from env or `*_FILE`; never in git; rotated on compromise.

## H.2 Abuse patterns specific to a clipper

| Abuse | Detection | Mitigation |
|---|---|---|
| Free-tier farming | many signups, same IP/payment | device/IP heuristics, email verification, one trial per card |
| CPU mining via long videos | 4-hour sources on free | duration cap, credits up front for > 30 min |
| Re-uploading others' content at scale | volume + repeat sources | rate limits, takedown workflow, ToS |
| Prompt injection via transcript | weird instructions in text | delimit + sanitise + schema/known-id validation |
| Webhook/URL SSRF | internal IP responses | the DNS/IP rules above |
| Token theft via shared links | links with tokens in query | tokens only in headers/cookies; short-lived links |

## H.3 Compliance basics (enough for launch, not legal advice)

- **Privacy**: say what you store (source video, transcript, clips), for how long, and how to delete. A "delete my
  data" button that actually deletes rows + objects.
- **Copyright**: the user warrants they have rights; provide a takedown email; log the source URL per clip.
- **GDPR-ish**: data export (JSON), deletion, and a processor list (LLM provider, storage, payments).
- **Children**: not targeted; no age gate needed if you do not market to minors.
- **Licences**: never paste AGPL (Postiz/TryPost) or non-commercial (SupoClip) code into the product. MIT
  (OpenShorts, ClipsAI, OpenSource Clipping) is fine with attribution.

---

# I. Observability and debugging

You asked for "debugging logging every step when a video is generating and when the website is operating". This is
that spec.

## I.1 Three levels, three tools

| Level | What | Tool | Retention |
|---|---|---|---|
| **Job trace** | every stage of every job, one JSON line per event | `trace.jsonl` (exists) + `trace` table for search | 30 days (linked from the job page) |
| **Service logs** | request logs, warnings, errors | structured JSON → Loki/Better Stack | 14 days |
| **Product events** | signup, job created, clip published, credit spent | PostHog / own `events` table | forever (aggregates) |

## I.2 The job trace format (keep it exactly like this)

```json
{"t":1795930059.7,"area":"stage","stage":"job start","job":"159d9239d1","kind":"video"}
{"t":1795930061.2,"area":"stage","stage":"audio ready","ms":1500,"bytes":8123456}
{"t":1795930180.0,"area":"asr","ms":118000,"words":3120,"lang":"en","rtf":10.1}
{"t":1795930200.0,"area":"ai","purpose":"reviewing moments","ms":2140,"tokens":1326,"budget":4000}
{"t":1795930270.0,"area":"stage","stage":"selection","ms":69575,"clips":8,"calls":9,"tokens":32623}
{"t":1795930290.0,"area":"queue","lane":"render","waited":72.0}
{"t":1795930320.0,"area":"encode","clip":"clip01","layout":"smart","frame":"720x1280","fps":24,"ms":18400}
{"t":1795930420.0,"area":"stage","stage":"done","took":361,"clips":8}
```

Rules:
- **one line per event**, append-only, never rewritten;
- `area` is a closed vocabulary (`stage`, `asr`, `ai`, `encode`, `queue`, `post`, `fail`);
- every line carries the job id (or clip id) so `grep` is enough;
- the **UI** shows the last 6 lines on the job card, and a "full trace" link.

## I.3 What to alert on

| Alert | Condition | Why it matters |
|---|---|---|
| Job failure rate | > 5 % over 15 min | something broke globally |
| ASR p95 | > 3× baseline | model or CPU problem |
| Render queue depth | > 20 for 10 min | capacity or a stuck lane |
| LLM error rate | > 20 % for 5 min | provider issue → fallback |
| Disk free | < 15 % | jobs will fail at render |
| Post failures | > 3 in a row for one platform | token or platform change |
| Credit spend | > 2× daily average | an abuse or a prompt regression |

Sentry: release tags per deploy, one issue per error signature, and the job id as a tag so an error links to its trace.

## I.4 Debugging a bad clip, in order

```
1. open the job page → the note ("Reviewed 16 moments, kept 6…") tells you which stage disagreed
2. trace.jsonl → which stage took the time, and did the AI actually run (model non-null, tokens > 0)
3. selection.json → the funnel counts and the rejected reasons
4. clip json → features, scores, start/end, style, version
5. download the .ass → does the caption text match what was said?
6. re-render that one clip with `?debug=1` → keep the work dir and the ffmpeg stderr
```

The point of keeping `selection.json` and `.ass` per clip is that steps 3 and 5 are the only ones that need a human.

## I.5 Load testing before launch

```
k6 run loadtest/mixed.js      # 70 % free, 20 % paid, 10 % live trigger
  - 50 virtual users, 30 minutes
  - assert: p95 job accepted < 400 ms, p95 first clip < 120 s, error rate < 1 %
```

Do this on the target infra, not the laptop, and watch for the "queue depth climbs and never falls" signature: that is
the point where you add a worker box, not optimise code.

---

# J. Mobile, MCP and the API product

## J.1 API-first, mobile-friendly from day one

| Decision | Now | Why it matters later |
|---|---|---|
| All features behind the API | **yes** | the mobile app is then a client, not a rewrite |
| Auth for mobile | OAuth + refresh tokens (not cookies) | cookies are awkward in native clients |
| Uploads | presigned PUT to R2 from the client | the phone uploads directly, your API never proxies 2 GB |
| Progress | SSE (`/api/jobs/{id}/events`) + polling fallback | SSE works in RN with a polyfill; polling always works |
| Push | FCM/APNs via a `notifications` table + worker | "your clip is ready" is the killer mobile notification |
| Video playback | HLS variants generated on publish (one extra pass) | mobile bandwidth |

Mobile app later: **React Native (Expo)** reusing the API and the generated TS types. The editor on mobile is a
lighter version: trim, style, post — full editing stays on web.

## J.2 MCP server (the distribution channel)

Expose a small, safe tool set — not 80 tools:

| Tool | Input | Returns |
|---|---|---|
| `clip_video` | url or upload id, options, brand_id | job id |
| `job_status` | job id | stage, progress, clip list with URLs |
| `list_clips` | filters (date, score, brand) | clips with scores + features |
| `edit_clip` | clip id, patch (trim/style/hook) | new version |
| `regenerate_clip` | clip id, natural-language note | new version |
| `schedule_post` | clip id, platforms[], when | post ids |
| `read_analytics` | range | views/likes per clip |
| `account_balance` | — | credits, plan |

Auth: **API keys** (hashed), scopes, per-key rate limits, and the same credit ledger. Never let a tool spend credits
without an explicit confirmation parameter (`confirm: true`) so an agent loop cannot drain a balance.

## J.3 Public API as a product

- OpenAPI schema generated from FastAPI, published at `/docs` and as a TS client.
- Versioned (`/v1`), with a deprecation policy (12 months).
- Webhooks for `job.finished`, `clip.created`, `post.published`, `credits.low` — signed HMAC + retries with backoff.
- Rate limits per key: 60 req/min reads, 10 req/min job creation, plus concurrency from the plan.
- A sandbox plan with 20 credits and no card, for developers.

This turns the engine into infrastructure others can build on — the difference between a tool and a platform.

---

# K. Open source strategy

## K.1 Why open source is a growth engine, not a giveaway

| Mechanism | Effect |
|---|---|
| GitHub stars + "Powered by" | free distribution to exactly your audience |
| Self-hosters become plan users when they need scale/hosting | bottom-up adoption (the Supabase/GitLab play) |
| Community caption styles, layouts, language packs | content you would otherwise pay for |
| Recruiting | public code is the best CV filter |
| Trust | people can read exactly what happens to their video |

## K.2 What is open and what is not

| Component | Licence | Rationale |
|---|---|---|
| **Engine** (`studio/`: ASR, selection, reframe, captions, render) | **MIT** | this is the marketing |
| **Self-hosted single-user app** | MIT | one command, one box, no accounts |
| **SaaS layer** (`api/`, `workers/`, `web/`) | **AGPL-3.0** or proprietary | teams, credits, billing, fleet |
| Models | upstream licences (Parakeet CC-BY-4.0, ffmpeg LGPL/GPL build) | document them |

This is the standard split: the engine is free, the *service* is not. It also means you cannot accidentally paste
someone else's AGPL into your MIT engine (see the licence table in the comparison doc).

## K.3 Launch checklist for the open-source release

- [ ] one-command run (`docker compose up`) on a laptop with no GPU and no keys
- [ ] README with a 60-second demo video and a comparison table (honest, measured numbers)
- [ ] CONTRIBUTING with the two hard rules: no AGPL code, no telemetry
- [ ] `docs/` containing the engine spec (this repo's docs are exactly that)
- [ ] an issue template for "bad clip" with the trace attached
- [ ] a public roadmap, with the SaaS-only parts clearly marked
- [ ] a licence note per bundled model/font

## K.4 What not to open source

- API keys, prompts tuned on customer data, the credit/pricing engine, abuse heuristics, and any customer media.
- Prompts are a judgement call: publishing the *rubric* is good marketing; publishing the *tuned weights* gives away
  the moat. Publish the rubric, keep the weights.

---

# L. Execution: phases, numbers, and what "done" means

## L.1 Phase 0 — make the engine trustworthy (2 weeks)

| Work | Done when |
|---|---|
| retention job (delete sources, keep transcripts) | disk stops growing in a 24-hour test |
| transcript cache by content | the same link twice costs 0 s of ASR |
| overlap ceiling 0.35 + dedupe tests | no two clips share > 35 % of footage in a test set |
| caption band detection | a re-uploaded captioned video has one caption layer |
| per-lane metrics + Sentry | an injected failure shows up on a dashboard |
| k6 load test on a spare box | p95 first clip < 120 s at 10 concurrent jobs |

Exit: **one 15-minute video, 8 clips, < 6 min, zero manual fixes**, measured three times in a row.

## L.2 Phase 1 — SaaS skeleton (4 weeks)

| Week | Deliverable |
|---|---|
| 1 | Postgres schema (E), accounts + Google/email login, credits ledger, plan table |
| 2 | Next.js dashboard: new job, job list, job page with live progress (SSE), clip grid |
| 3 | Credits: Stripe checkout, top-up, ledger UI, usage page; free tier caps |
| 4 | Queue moved to Redis + arq workers; object storage (R2) + CDN; signed URLs |

Exit: **a stranger can sign up with Google, spend 8 free credits on a YouTube link, download 6 clips, and see their
usage** — with no owner intervention.

## L.3 Phase 2 — the editor and the brand kit (4 weeks)

| Week | Deliverable |
|---|---|
| 5 | Editor v1: trim, silence removal, caption text edit, re-render one clip |
| 6 | Brand kit CRUD + apply (logo, fonts, colours, caption style, watermark) |
| 7 | Caption styles 3 → 8 (theme system), safe-area presets |
| 8 | Assets library + caption dictionary (profanity masking), probe tests |

Exit: **a creator edits a clip and applies their brand without asking support**.

## L.4 Phase 3 — distribution (4 weeks)

| Week | Deliverable |
|---|---|
| 9 | OAuth + posting for YouTube, Instagram, Facebook, TikTok; one-click post |
| 10 | Calendar + slots + posting goals; scheduled post worker; failure reconciler |
| 11 | Analytics: credit usage, clip performance, posting calendar heatmap |
| 12 | Token refresh-ahead job, stuck-post recovery, reconnect UX |

Exit: **a user clips, edits, and posts to two platforms from one screen**, and a token expiry does not silently break
their schedule.

## L.5 Phase 4 — live (4–6 weeks, can run in parallel)

| Week | Deliverable |
|---|---|
| 1–2 | Recorder worker + ring buffer + rolling ASR (partial words) |
| 3 | Triggers: manual "clip last 60 s", LUFS + chat spike auto-detect |
| 4 | Live clip pipeline → priority render → draft post with approval |
| 5–6 | Multi-stream (twitch/kick/youtube), auto-clip while away, quotas |

Exit: **a streamer clicks "watch this stream", and a clip is published within 60 s of a highlight** — measured end to
end, on a real stream.

## L.6 Phase 5 — mobile, MCP, teams (month 6+)

MCP server first (a day's work, a new distribution channel), then a React Native shell reading the same API, then team
seats/roles (the schema already supports them).

## L.7 Team shape as you grow

| Stage | Who | Focus |
|---|---|---|
| Solo (now) | you | engine + SaaS skeleton; buy auth/payments/monitoring |
| First hire | full-stack (TS) | web app, editor, posting integrations |
| Second hire | backend/Python | workers, scaling, live |
| Third hire | designer | caption styles, brand kits, marketing site |
| Later | support + content | onboarding, docs, community |

The engine stays yours. That is the part that is hard to hire for and hard to copy.

## L.8 KPIs to watch weekly (not daily)

| KPI | Target by month 3 | Why |
|---|---|---|
| Time to first clip (p50) | < 120 s | the product's first impression |
| Jobs finishing with ≥ 1 clip | > 95 % | engine reliability |
| Clips kept by users (not deleted) | > 70 % | selection quality |
| Free → paid conversion | 3–6 % | the trial is calibrated |
| Credits burned per job | within 10 % of estimate | pricing honesty |
| Support tickets per 100 jobs | < 5 | UX quality |
| p95 queue wait | < 2 min paid | the promise |

## L.9 Risks and the honest answers

| Risk | Likelihood | Mitigation |
|---|---|---|
| YouTube blocks datacenter IPs | **high** | cookies per region, residential egress option, upload-first mode, documented |
| LLM cost eats margin | medium | budgets, flash models, local vLLM option, credits priced with 8× margin |
| Clips feel "AI-made" (bad selection) | medium | measured rubric, feedback from views, human review tier |
| Competitor undercuts price | medium | live clipping + open source + speed, not price |
| A big platform changes its upload API | medium | provider-per-platform abstraction, feature flags per platform |
| Solo founder bandwidth | **high** | phases above; buy instead of build for auth/billing/monitoring |
| Copyright complaints | medium | ToS, takedown workflow, source logging, watermark on free tier (optional) |

## L.10 What to do in the next 14 days (concrete)

1. Retention job + transcript cache (Phase 0 items 1–2). *Small, and they stop two future fires.*
2. Postgres schema for users/credits/jobs/clips (Part E) behind the existing SQLite build.
3. Google login + email magic link on the existing FastAPI app (Better Auth in Next, or Authlib).
4. Credits ledger with a single `spend(job)` function, and the free-tier caps.
5. Move the two queues to Redis + arq, keeping the fairness rules.
6. Job page with SSE progress reading `trace` events (you already emit them).
7. R2 storage for clips + signed URLs, deleting `sources/` after 7 days.
8. One k6 run at 10 concurrent jobs; write the numbers into this document.
9. Publish the engine as MIT with the demo, and put "hosted version" in the README.

That sequence gives you a product a stranger can use in two weeks, and a foundation that will not need rewriting at
1,000 users.

---

# Appendix — decisions at a glance

## A.1 The stack, in one table

| Layer | Decision | Alternative if it fails |
|---|---|---|
| Web app | Next.js 15 + TS + Tailwind + shadcn/ui | HTMX/FastAPI templates |
| Auth | Better Auth (Google + email) | Clerk / Supabase Auth |
| API | FastAPI + Pydantic v2 (existing engine) | Litestar |
| DB | Postgres 16 + pgvector | managed Neon/Supabase |
| Queue | Redis 7 + arq | Celery / SQS |
| Cache | Redis (transcripts, quotas, progress) | disk + DB |
| Storage | Cloudflare R2 + CDN | S3 / MinIO |
| Media | ffmpeg 7 (libass, x264, NVENC/QSV builds) | Remotion for designed cards only |
| ASR | Parakeet 0.6b int8 (CPU) | faster-whisper / cloud ASR |
| LLM | OpenAI-compatible ladder, flash-class default | premium model / local vLLM |
| Payments | Stripe (+ Razorpay) | Paddle (merchant of record) |
| Email | Resend | Postmark |
| Errors | Sentry | — |
| Metrics | OpenTelemetry → Grafana Cloud | Prometheus on-box |
| CI/CD | GitHub Actions → Docker Compose | K8s when > 5 boxes |
| Mobile | React Native (API-first) | PWA |

## A.2 What is measured vs assumed (so future-you knows)

| Claim | Status |
|---|---|
| 720p is 2.2× faster than 1080p | **measured** (39.4 s vs 18.0 s per 26 s clip) |
| One clip ≈ 0.7 core-minutes at 720p | **measured** (77–102 CPU-s per 26 s clip) |
| 15-min video ≈ 25 core-minutes | **measured** (4.5-minute job on 8 vCPU) |
| Four parallel renders ≈ one render's throughput | **measured** (68 s vs 74 s for 4 clips) |
| Per-video window cuts queue waits 10× | **measured** (928 s → 72 s) |
| Parakeet 10–13× realtime on CPU | **measured** (110 s for 20 min) |
| Selection ≈ 33k tokens / 18 min video | **measured** (job trace) |
| LLM cost €0.02–0.05 per video | *assumed* from token counts and flash-class pricing |
| Credit pricing €0.08–0.10 with 8–12× margin | *assumed* — verify against your provider invoices |
| CPU at €0.02/core-hour | *assumed* (Hetzner dedicated, amortised) |
| 10k users need ~210 cores | **derived** from measured core-minutes |

## A.3 The build order, as a dependency graph

```
    retention job ─┐
 transcript cache ─┼─▶ Postgres schema ─▶ auth ─▶ credits ─▶ job page (SSE) ─▶ object storage
                   │                                                              │
                   └─▶ Redis + arq queues ────────────────────────────────────────┘
                                                                                   │
                    editor (trim/silence/text) ◀── brand kit ◀── assets ◀── caption styles
                                                                                   │
                                                          posting + calendar ◀─────┘
                                                                                   │
                                                          analytics ◀──────────────┘
                                                                                   │
                                                          live engine ◀────────────┘
                                                                                   │
                                                          MCP + API ◀──────────────┘
```

Nothing on the right can be built safely before the thing it points to, and every arrow to the right adds a customer-
visible capability.

## A.4 The three sentences to keep in mind

1. **The engine wins on speed and cost**: 720p output, capped ffmpeg threads, one pass per clip, cached transcripts —
   measured, not promised.
2. **The product wins on the first 90 seconds**: signup → first clip → download, with no support.
3. **The moat is the data loop**: measured features in, real views out, weights that improve — which no open-source
   clipper in `Alternatives/` has.

