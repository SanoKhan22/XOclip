# XOclip product and technical plan

XOclip turns long videos and live streams into short, captioned clips creators can post. Continue from the current repository and reuse the Python engine. Launch one small, invite-only web workflow first. A creator signs in with Google, uploads a video they can use, gets a playable captioned clip, and downloads it or tells us what needs fixing.

Use one Next.js application, FastAPI, Supabase Auth and PostgreSQL, private Cloudflare R2, and on-demand Modal CPU workers. Start with a usage allowance and a founder-operated admin console. Let real creator usage inform the next engine improvement, pricing, and where to spend on infrastructure.

## What the market suggests

OpusClip lists a free tier and a $15 monthly Starter plan with 150 credits, editing and a brand kit. ClipMe also offers a free stream allowance and markets during-stream clipping. Eklipse markets live clipping alongside automatic VOD highlights. These are signs that free processing and live clipping already exist in the market. Use the pilot to test whether creators prefer XOclip's selections, need fewer edits, and return with another video. Compare prices per source minute or usable export only after accounting for each product's limits. [OpusClip pricing](https://www.opus.pro/pricing) · [ClipMe pricing](https://clipme.com/pricing) · [Eklipse features](https://eklipse.gg/features/)

Our first audience is creators with their own long-form footage who want captioned vertical clips. Recruit a handful directly and watch where the first export gets stuck. The most valuable early signals are time to first playable clip, how often a creator downloads a clip they would post, and whether that creator submits another source. Capture missed moments and requested edits as feedback. Competitor listings describe features and prices. They do not measure XOclip's opportunity or a competitor's output quality.

## Launch scope and build order

| Step | Ship | Verify |
|---|---|---|
| 1. Hosted workflow | Google sign-in, invite gate, private direct uploads, one recorded job path, status, 720p captioned preview and MP4 download | Use a few permissioned smoke-test files and one real browser. Test duplicate submission, interrupted upload, failed processing, worker restart, and cross-user denial. Verify one playable clip and one quota debit at most after a retry. |
| 2. Private pilot | Invite 5–10 creators. Start with one active job per user, a short source cap such as 15 minutes, a small export cap, and a shared spending limit. Show export expiry and collect concrete feedback. | Observe the first sessions and record job completion, p50/p95 timings with sample size, download rate, edits requested, and repeat submissions. Review costs and failures daily. |
| 3. First paid release | Add top-ups and usage history once creators repeat the workflow and the cost is understood. Prioritize trim and caption fixes that beta users actually request. | Verify checkout and refund handling in test mode, reconcile the ledger, and exercise restore and spending controls. Add recurring plans after demand is clear. |
| 4. Broader product | Add longer sources, true multi-speaker layouts, brand recipes, creator history, live drafts and manual ranges, teams, posting, calendar, and analytics as the pilot identifies priorities. | Test each new workflow at its supported source lengths and concurrency. Verify publishing permissions and approvals per platform. |
| 5. Distribution | Partner REST API and MCP, native mobile, and a manually run creator-campaign pilot. | Validate actual integration demand, app and client behavior, media permissions, and unit costs before broad release. |

Start with an owned recording, a difficult caption sample, and a known failure. Save reproducible regression examples from real creator feedback only with permission. Expand to four-hour coverage, boundary checks, candidate recall and top-pick publishability before claiming quality at those lengths. A formally annotated corpus can follow once several creators show which inputs and missed moments matter. [Selection replay](../studio/selection/replay.py) · [Repository test runner](../tests/run.py)

## Day-one stack

| Layer | Choice |
|---|---|
| Web | One Next.js App Router application in TypeScript with Tailwind and shadcn/ui. Rebuild only the pilot screens and minimum admin view first. Use a supported version at implementation. Export static assets and fetch authenticated data from FastAPI at runtime. Use a static project page with a client-loaded job ID during the pilot. Deploy the build to Cloudflare Workers Static Assets and package the same build with local installs when ready. Plan the legacy HTML handoff after the shared build covers the local workflows people depend on. |
| API | Existing FastAPI and SQLAlchemy Core with typed request/response models, OpenAPI, and Alembic migrations. Run the hosted ASGI API as a small Modal web app separate from the processing function. Keep the existing local API/engine entry point. |
| Identity and data | Supabase Auth for Google sign-in and Supabase PostgreSQL for users, jobs, attempts and quota. Add email sign-in as needed. Map the verified identity subject to an internal workspace member. Keep role checks, writes, and credit logic in FastAPI. Limit connection pooling across serverless instances. Use SQLite/local files for local mode. |
| Media and compute | Private R2 Standard for originals, checkpoints where useful, previews and MP4s. Use one Modal CPU function around Parakeet, selection and FFmpeg initially. Pin the model and FFmpeg versions in the worker image, use bounded scratch space, and deliver the first ranked export as soon as it finishes. Keep the worker portable by passing it a job ID and using standard PostgreSQL and S3-compatible APIs. |
| Operations | Keep the existing stage traces, add Sentry for application exceptions and release tags, and use Modal logs for worker details. Use PostgreSQL-backed job status and narrow admin queries for pilot metrics. Run the existing test suite and hosted integration checks in CI. |

Next.js static export supports client-side fetching. Request-time Next.js server features such as server actions and runtime-only dynamic routes would require a different deployment mode for the same frontend. Cloudflare serves direct static asset requests free. Video upload and playback should use R2 directly. [Next.js static exports](https://nextjs.org/docs/app/guides/static-exports) · [Cloudflare static asset pricing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) · [Modal ASGI hosting](https://modal.com/docs/guide/webhooks)

### A job from upload to playable clip

1. FastAPI creates an upload session after checking workspace membership, limits, and the permitted size. The browser uploads to an assigned private R2 key with short-lived signed URLs. Use multipart uploads for large inputs and abort abandoned sessions.
2. Verify the finalized object and validate media and duration before expensive processing. Use a bounded probe to confirm compatibility. Check quotas server-side and record the project and dispatch request durably before invoking Modal.
3. A dispatcher spawns the worker with the job ID. Retain the Modal call ID for troubleshooting. Reconcile jobs stuck before dispatch or with expired leases so a crash between database commit and spawn is recoverable. Each execution must win an atomic claim before processing. Use bounded retries with an attempt ID, renewable lease and durable status. Add Redis only when measured needs justify it.
4. Stream inputs into bounded scratch storage, record stage progress, and upload completed outputs to attempt-scoped keys. Only the current lease holder can commit the visible result. Retry resumes from verified checkpoints where available. Poll the API for status and issue playback URLs after checking ownership. Confirm that seeking works on supported browsers.
5. Bound processing time, storage, clips per source, and worker concurrency. Expire sources, outputs and failed attempts according to the published retention policy. Track both project deletion and object deletion. Account for a private video's source lifetime when allowing extensions or rerenders.

Direct uploads are the default hosted intake. Keep creator video discovery separate from media acquisition. Enable a YouTube, Twitch, or Kick connector only after validating the permitted media route, required rights, reliability, and cost. YouTube API policies restrict downloading and storing audiovisual content without prior written approval. A residential proxy does not grant that approval. Capture requests for missing link support during the pilot. [R2 direct and multipart uploads](https://developers.cloudflare.com/r2/objects/upload-objects/) · [Modal job invocation](https://modal.com/docs/guide/job-queue) · [YouTube developer policies](https://developers.google.com/youtube/terms/developer-policies)

## Cost and capacity

| Service | Pilot economics as of November 30, 2026 |
|---|---|
| Modal | Starter has a $0 monthly base and $30 per month of included compute. Model APIs are billed separately and other metered services can add charges. Track API, worker, retry and transfer usage. [Modal pricing](https://modal.com/pricing) |
| R2 Standard | Monthly free allowance is 10 GB-month, one million Class A operations, and ten million Class B operations. R2 charges no direct egress fees. Storage and operations above the allowance are billed, and Modal or other services can charge for their own transfer. [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |
| Supabase | Free offers a 500 MB database and pauses projects after one week of inactivity. Pro starts at $25 per month and includes daily backups retained for seven days. Budget for Pro when paying customers rely on the service, and test restoration. [Supabase pricing](https://supabase.com/pricing) |
| Web | Serve the static frontend on Cloudflare without a dedicated web server. Budget separately for any future server-rendered web app, domain, transactional email, model usage and monitoring overages. [Cloudflare static asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) |

The pilot can run without a fixed worker bill and may fit within plan allowances. Set a monthly founder budget, daily app-level intake limits, per-workspace limits, short retention, and a global pause switch. Track actual Modal billed resources, cold starts, failed attempts, provider tokens, storage, and bytes transferred before setting prices. Track net cost per successful job and per downloaded clip. Include retries and support in pricing. The first pilot can use a simple quota. Add a workspace ledger with atomic reservations when selling credits. Use signed Stripe webhooks, deduplicate events and payment IDs, record refunds as new entries, and test out-of-order delivery. [Stripe webhooks](https://docs.stripe.com/webhooks)

At an illustrative 25 vCPU-minutes per 15-minute job, 10 simultaneous jobs need 250 vCPU-minutes of work. Ten thousand simultaneous jobs need 250,000 vCPU-minutes. Draining that latter burst in five minutes would take about 71,429 provisioned vCPUs at an assumed 70% utilization, before transfer overhead and serial stages. These workload estimates use local notes and need hosted measurement. Modal bills CPU in physical core-seconds, so use provider measurements before converting that estimate into dollars. Ten thousand registered users is a different planning case. Measure daily active submitters, jobs per active creator, and arrival rates. Test 5, 10, 50 and 200 simultaneous jobs in steps as demand approaches them. [Local sizing notes](REPO-FORENSICS.md) · [Modal pricing](https://modal.com/pricing)

Keep the API responsive and show truthful waiting and stage progress. Increase worker limits only after checking database connections, Modal and AI quotas, and spending. Measure warm and cold startup. Consider Cloud Run Jobs if the measured price, availability or execution limits warrant it. Give unattended live sessions separately budgeted recorder and render capacity when that phase ships. An active multi-hour recorder consumes resources throughout the session. [Cloud Run pricing](https://cloud.google.com/run/pricing)

## Internal ops console

Extend the existing admin endpoints and move the view into the same Next.js app as the creator dashboard. Keep Sentry and provider log views as drill-downs. Show job, release, stage, attempt and request IDs so an issue can be followed from the UI to the worker. Keep raw transcripts, tokens, signed links and unnecessary personal information out of logs. [Current admin code](../studio/admin.py) · [Stage traces](../studio/trace.py) · [Sentry FastAPI integration](https://docs.sentry.io/platforms/python/integrations/fastapi/)

| Build order | Panels and actions |
|---|---|
| Pilot | Account creation and invite status, jobs by stage, recent failures, clips produced and downloaded, and daily usage against budget. Allow authorized operators to pause admission, inspect redacted errors and retry safely. Log privileged actions. |
| Before paid launch | Email delivery status and provider message ID for sign-in, completion or receipts, account changes, credit reservations, refunds, payments and reconciliation. Add trend charts for success rate, queue age, latency, storage and cost. |
| When live and posting ship | Recorder health, stream gaps and stale sessions, posting failures and reconciliation, and per-provider error and quota trends. |

Every day, check failed or stuck jobs, bounces, signup-to-download completion, and spend. Once a week, review repeat submissions, latency by stage, top failure causes, costs per usable export, and creator feedback. Pick one change and measure it against the prior week. Alert on stuck jobs, global failure spikes or approaching the budget cap. Protect admin access in the API and record the actor and reason for changes.

## Mobile API foundations

| Principle | Decision |
|---|---|
| Bearer auth | Use validated access tokens at the hosted API boundary. Validate signature, expiry, issuer and intended audience, then authorize workspace membership. For mobile, use the system browser and PKCE with a supported redirect flow, and store session credentials in platform-secure storage. Web session handling can differ while sharing identity and authorization. [Supabase JWTs](https://supabase.com/docs/guides/auth/jwts) · [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow) |
| Presigned R2 uploads | Share an upload-session contract across web and mobile. Provide resume and finalize operations. Mobile retry and OS background uploads still need device testing. [R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) |
| Push notifications | Store durable job-completed and job-failed events first. Add FCM/APNs, device registration and token cleanup when building mobile. Use a push as a prompt to fetch authorized job state. [FCM for Flutter](https://firebase.google.com/docs/cloud-messaging/flutter/get-started) |
| Typed clients | Stabilize typed, versioned FastAPI contracts. Generate TypeScript for the web when useful and Dart when mobile starts. Verify generated clients for uploads, errors, retries and pagination. [FastAPI client generation](https://fastapi.tiangolo.com/advanced/generate-clients/) |

Flutter is a good candidate for mobile upload, review and trim if it fits the team's skills. Prototype a real captioned video with a scrubber and timeline on both platforms before committing to a full mobile editor. Flutter's player uses native players. Frame-accurate scrubbing, thumbnail and waveform rendering, background uploads and export behavior still require testing. Sharing a backend reduces rework. Mobile features will still add contracts and capabilities as needed. [Flutter video player](https://pub.dev/packages/video_player) · [Supabase Flutter quickstart](https://supabase.com/docs/guides/getting-started/quickstarts/flutter)

## Public API and MCP

Use three authenticated entry points into the same FastAPI application services. Keep job admission, workspace access, quotas, and credit accounting in those services. Only the backend dispatches Modal jobs. PostgreSQL credits are a planned layer. The repo currently tracks AI usage.

| Entry point | Authentication and first features |
|---|---|
| Web and mobile | User session or validated access token. Create upload sessions, submit and cancel jobs, poll progress, preview and download clips. |
| Public REST API | Versioned OpenAPI with scoped, revocable and hashed workspace API keys. Add unique idempotency keys, quotas, predictable errors, and signed webhooks or polling. Pilot with one real agency or automation integration before opening registration. |
| Remote MCP | Authenticated Streamable HTTP using an authorization setup that satisfies the MCP spec, including resource discovery and audience validation. Begin with list results, check status and preview link tools. Add job creation with an explicit estimate and approval flow because it can spend credits. Verify Claude, ChatGPT, Cursor and OpenCode individually. |

A stable job service makes the wrappers smaller. Public API support still includes credentials, documentation, error and quota behavior, and backwards compatibility. Test automation demand before building native n8n, Make or Zapier connectors. [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

## Product roadmap after the pilot

- Improve recorded coverage and time to first clip using real creator feedback. Treat subscores as ranking explanations, and keep measured publish outcomes distinct.
- Add an undoable timeline for trim, extension, captions, silence and spoken-word removal. Add multi-speaker framing, aspect ratios and quality options by measured demand. Introduce named brand recipes with logos, fonts, audio, captions, intro/outro, and caption dictionaries.
- Expand creator video history with date, duration and size filters where metadata exists. Develop live capture, manual ranges and unattended drafts with an explicit approval or auto-post rule.
- Add team roles, posting calendar and goals, and analytics for confirmed posts and observed metrics where platforms allow them. Verify each connector and publishing scopes. Test campaign demand with a manual program before building automated payouts.
- Keep the existing MIT-licensed engine and self-host path usable. Share one maintained frontend after the transition. Check bundled model and font terms and keep customer media and credentials private. [Repository license](../LICENSE)

## Clipping and editor design notes

The following designs are candidates for after the pilot. Treat timings, thresholds and schemas as experiments. Choose work using creator feedback and measurements from the hosted engine. For each input record download or upload time, analysis time, time to first playable clip and time to complete the batch. The hosted pilot needs upload validation and reliable captioned 720p exports from the current engine. Longer input support and new layouts follow after smoke tests and real usage.

### Transcription

```
audio (16 kHz mono) → VAD → Parakeet int8 (4 threads, 3 copies) → words[{w,s,e}]
                    ↘ if language ∉ {en,es,fr,de,it,pt,hi} → faster-whisper small int8
                    ↘ if an authorized caption track is available and the language matches → reuse it
```

Non-negotiables:
- **Cache by content**: `sha256(source_id + language + model_version)` → transcript. Reuse within a workspace when the underlying source, language and model version match.
- **Block offsets**: 10-minute blocks with correct `shift` arithmetic (the classic 40-minute drift bug).
- **Language check** on borrowed captions (an Arabic auto-translate of an English video is worse than nothing).
- Measure word timing on real footage and test forced alignment if the fallback captions drift.

### Clip count and source coverage

Two different questions, two different answers.

**(a) Capacity estimate** (what the UI shows before the job runs):

```python
clips = clamp(round(duration_seconds / 120), 1, 20)      # 15 min → up to 7–8 candidate slots, subject to quality and plan limits
if user_requested: clips = min(user_requested, 20)
estimated_core_minutes = 3 + 1.3 * clips                 # ASR amortised + render
```

**(b) Proposed coverage checks:**

| Rule | Value | Why |
|---|---|---|
| Window length | 90 s | matches a clip's natural size |
| Window overlap | 25 s | a moment straddling a boundary is not cut in half |
| Window completion | Record candidates, no suitable moment, or a processing gap | Coverage can be inspected and failed windows retried |
| Per-section cap | 3 | stops one long section from monopolising |
| Dedupe ceiling | share ≤ 0.35 | two clips must not repeat the same footage |
| Final diversity | ≥ 2 categories | stops 8 clips of the same anecdote |

Audit trail: `selection.json` stores every window, every answer, every rejection reason, and the funnel counts
(`reviewed`, `kept`, `dropped[weak|length|overlap]`). Inspect the file to see which windows were processed and how candidates were judged.

### The viral score engine (v2, measured + judged)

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

### Layouts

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

### Caption style presets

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

### Brand kit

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

### Assets and the caption dictionary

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

### Timeline editor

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

### Speech cleanup, auto-zoom, and the extras

| Feature | What it actually does | Cost |
|---|---|---|
| **speech cleanup** | `afftdn` (denoise) + `highpass=f=80` + `loudnorm` | +1–2 s per clip |
| **auto-zoom** | keyframed `zoompan` on the tightest moments (energy peaks) | +10 % encode |
| **jump cuts** | remove silences > 0.4 s (concat of kept ranges) | +1 pass or a single filter graph |
| **auto b-roll** | keyword → asset lookup, overlay at a timestamp | +indeterminate; later |
| **filler removal ("um")** | word list matching → cut those spans | needs word-level cuts (see D.10) |

Do speech cleanup and jump cuts inside the same filter graph as the main render — two extra filters, no extra pass.

### Live clipping engine

```
stream (RTMP/HLS) ─▶ recorder worker (one per stream, sticky)
     ├─ ring buffer: last 5 min as .ts segments on local disk
     ├─ rolling ASR: short chunks with word timestamps as they settle
     ├─ rolling LUFS: 3 s window vs 10-min median  → spike ±6 dB
     ├─ chat: messages/30 s vs baseline, distinct authors
     └─ triggers:
          auto    : spike confirmed by 2 signals → reserve window [t-45s, t+15s]
          manual  : hotkey / button "clip the last 60 s"
          timer   : every N minutes, best-scoring window since last clip
     ▼
  clip job → reserved live render capacity → playable draft
```

Details that make it actually work:

- **Session ownership.** A renewable lease lets one worker own a stream. Checkpoint recent R2 segments and the timeline so a replacement can recover. Mark capture gaps.
- **Partial ASR is enough** for the decision; the final transcript is produced for the chosen window only.
- **Manual trim from live**: the UI shows the last 5 minutes as a scrubbable timeline; the user drags in/out; the cut
  uses recent media in the ring buffer. Measure preview latency after the range is captured.
- **Auto-clip while away**: a per-stream setting with a max clips/hour and a "only post after approval" switch.
- **Idempotency**: each live clip has a content hash of (stream, start, end) so a retrigger cannot double-post.

### Creator video history

Proposed routes for creator history and batch clipping:

```
POST /api/v1/creators {url}            → resolve channel, store platform id + avatar
GET  /api/v1/creators/{id}/videos      → list with duration, views, thumbnail, published_at
       filters: duration (min/max), published (range), views (min), keyword
POST /api/v1/creators/{id}/jobs        → bulk: selected video ids + options + brand_id
GET  /api/v1/creators/{id}/jobs        → status per video, per clip
```

Rules:
- **Quota math on the button**: "12 videos selected, about 300 source minutes" before confirming.
- **Per-video cost estimate** from the current price rules and verified duration so nobody is surprised.
- **Idempotent bulk jobs**: reuse the cached transcript when its source and analysis version still match.
- **Rate limits per platform**: channel listing and downloads have different limits; back off per platform.

### Quality gates (automated, before a clip is shown as done)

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
