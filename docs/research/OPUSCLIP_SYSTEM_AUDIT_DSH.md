# OpusClip (`app.opus.pro` → `clip.opus.pro`) — Full System Audit & Product Teardown

> **Audit type:** read-only reverse engineering (network capture + bundle static analysis + authenticated API probing + public developer docs).
> **Auditor session:** logged-in Chromium (Playwright/CDP) on a real OpusClip trial workspace, 2026-12-05 (Europe/Budapest).
> **Deliverable:** source material for `PRD.md` / `plan.md` for XOclip.
> **Status:** Every claim below is tagged:
> `[OBSERVED]` = captured on the wire or in the DOM during this session ·
> `[BUNDLE]` = extracted from the production Next.js JS bundles ·
> `[DOCS]` = from OpusClip's public API reference (help.opus.pro, Mintlify) ·
> `[INFERRED]` = reasoned reconstruction (entity model, indexes) — treat as hypothesis.
>
> **Redaction policy applied throughout:** no `Authorization` header values, JWTs, cookies, `sk-…` API keys, signed-URL signature parameters (`hdnts`, `X-Goog-*`), or email addresses are reproduced. Only hosts, paths, key names, enums, and JSON *shapes* are kept. Where a concrete value matters (e.g. credit amounts, IDs, durations) synthetic-looking but faithful values are shown and the real ones are described in prose when needed.

---

## 0. Method, Coverage and Honest Limitations

### 0.1 What was actually done

| Step | Technique | Notes |
|---|---|---|
| Route discovery | `GET /_next/static/jhrWbbKZ4RgI5VcZ9n-PR/_buildManifest.js` + `_buildManifest` chunk graph | 123 app routes, 1 055 JS chunks (38 MB) downloaded and searched offline |
| Endpoint discovery | Regex extraction of template literals/`fetch(`${prefix}/…`)` calls across all chunks; path/query extraction | ~500 distinct API path templates |
| Network capture | In-page interceptor wrapping `fetch`, `XMLHttpRequest`, `EventSource`, `WebSocket`, dumping a redacted ring buffer (auth material kept only in page memory, never serialized) | Survives reload via `addInitScript`; CSP blocks any loopback exfiltration, so capture is exported via a Blob download |
| Authenticated probing | `window.__auditApi(path, {method, body})` reusing the page's own captured headers to call **read-only** endpoints | Never mutated data |
| Real pipeline evidence | Two projects already in the workspace (one local MP4 upload, one YouTube link) were inspected end-to-end; a render + Adobe-XML export was triggered on a **previously generated** clip | No new credits spent beyond one re-render of an existing clip (no cost) |
| Failure / edge states | 401 (no auth), 403 (`oc41_access_required`), 404, 500, 400 (`Invalid query param`) all captured | See §6.7 |

### 0.2 What was *not* done (and why)

* **No destructive/paid action.** No account disconnects, no project deletion, no credit purchase.
* **Captions/EDL mutation "PATCH" surface does not exist as a per-word patch.** The editor keeps the timeline client-side (WASM engine) and on **Save** posts a compressed diff (`editor-history-records`) plus the whole `editingScript` (`save-and-render`). This is documented below as the real mutation model; there is no debounce-per-word autosave.
* **Scheduler writes not exercised** (would publish to a real channel). Shapes come from the public API reference + bundle.
* **Analytics module** is literally "Coming soon" for this tier (`/analytics`), so only the shell + metric endpoints were observed.
* The two test inputs supplied in the brief were identical (both `/home/sano/.codex/worktrees/xoclip-foundation/XOclip/media/5 Weird, True Animal Facts in 2 Minutes (with sources).mp4`), and the provided "public link" is a YouTube video that was already submitted earlier in the session. **No duplicate jobs were submitted**, because the trial credits (5 400, expiring in 7 days) are non-renewable and both pipelines were already fully represented by existing projects. Pipeline lifecycle evidence therefore comes from those two real projects plus a fresh render job.

### 0.3 Live environment snapshot (for reproducibility)

```
Page:        https://clip.opus.pro/dashboard
Build:       Next.js App Router, Turbopack chunks, buildId jhrWbbKZ4RgI5VcZ9n-PR
Tier:        TRIAL  (planTier TRIAL, org plan FREE, packs=1, expireAt +7d)
Credits:     5 400 granted (TrialTime), 5 160 remaining after 2 projects × 120
Storage:     100 GB quota, 0 used (per-project storage is TEMPORARY, 7-day expiry)
Workspace:   org_<redacted>… (single-seat, isSingle=true), roleIds[0]=<roleId>… (owner)
Browser TZ:  Europe/Budapest, locale en-US, cookie `lang` = en
```

---

## 1. Executive Architecture Map

### 1.1 Domain / host topology

```
                        ┌───────────────────────────────┐
   marketing / SEO ────▶│ www.opus.pro (Webflow)        │
                        └───────────────────────────────┘
                        ┌───────────────────────────────┐
   app (SPA+SSR) ──────▶│ clip.opus.pro  (Next.js 15)   │   ← canonical app host
                        │  • /_next/static/... (immutable)│
                        │  • /locales/{lng}/{ns}.json     │  ← i18next runtime namespaces
                        │  • /auth/*, /dashboard, /clip/* │
                        └──────────────┬────────────────┘
                                       │ JSON over HTTPS
                        ┌──────────────▼────────────────┐
   API gateway ────────▶│ api.opus.pro/api        (prod) │  NestJS-style controllers
                        │ api-gateway.opus.pro/api (solo)│  (config-selectable)
                        │ stg-api.opus.pro/api   (stage) │
                        └──────┬───────────┬────────────┘
                               │           │
              ┌────────────────▼──┐   ┌────▼─────────────────────────┐
   async jobs │ clip engine queue │   │ signed-ext.cdn.opus.pro      │
   (SQS-ish)  │ clusters: mud     │   │ (GCP Edge Cache + hdnts)     │
              │ gold (render/XML) │   ├──────────────────────────────┤
              └───────────────────┘   │ public.cdn.opus.pro (static:  │
                                      │ lottie templates, fonts, wasm)│
                                      └──────────────────────────────┘

  Supporting SaaS observed on the wire:
   WorkOS (auth: api.workos.com + workos-auth.opus.pro) · Stripe (billing + m.stripe.com)
   Statsig (featureassets.org, prodregistryv2.org) · Intercom (support widget)
   Canny (feedback) · Instatus (status page opuspro.instatus.com)
   Mixpanel (mp.opus.pro) · Datadog RUM (_dd_s) · Microsoft Clarity · GA4/Google Ads
   TikTok pixel · Brevo (sib) · Sentry · capig.opus.pro (server-side CAPI relay)
   Cloudflare (WAF/bot mgmt: challenge platform, cf_clearance, __cf_bm)
```

`[OBSERVED]` `[BUNDLE]` — bundle constants:

```js
// chunk 07i8z9zfr_4i-.js
"https://api.opus.pro/api"           // prod
"https://stg-api.opus.pro/api"       // staging
"https://api-gateway.opus.pro/api"   // "solo" gateway
"https://labs.opus.pro/"             // Opus Labs
"https://stg-labs.opus.pro/"
```

A debug panel (chunk `27-wfv-a1jow2.js`) lets staff switch **PROD / STG / LANE** (`x-opus-lane-name`) at runtime — i.e. the frontend API prefix is *not* hard-coded for internal users. That is also how the "Endpoint" pickers in `/clip/[projectId]/debug` work.

### 1.2 Frontend stack

| Concern | Implementation | Evidence |
|---|---|---|
| Framework | **Next.js (App Router) + React 19**, Turbopack runtime (`globalThis.TURBOPACK.push`), SSR shell + client hydration | `[BUNDLE]` chunk format; `__NEXT_DATA__` present but empty (App Router) |
| Styling | Tailwind (utility class literals), Radix UI primitives (`role=dialog`, `role=menuitem`, `role=tablist`), `cmdk` command palette (`⌘K` "Find keywords or moments…") | `[OBSERVED]` DOM |
| State / data | **TanStack Query** (`queryKey`, `refetchInterval`, `invalidateQueries`) + **Jotai**-style atoms (`atom:…` keys in sessionStorage) + React context for auth | `[BUNDLE]` `queryKey:[...]`, `sessionStorage["atom:clip.debug.debugShowImpBanner"]` |
| Feature flags | **Statsig** (`statsig.cached.evaluations.*`, `statsig.stable_id.*` in localStorage) | `[OBSERVED]` storage keys |
| i18n | i18next HTTP backend, namespaces `common, auth, subscription, clip, editor, plansocial`, `?v=<hash>`, cookie `lang`; Spanish route mirror under `/es-es/*` | `[OBSERVED]` network + `[BUNDLE]` `/locales/{{lng}}/{{ns}}.json` |
| Video engine | **WASM AV editor** downloaded in 206 partial chunks: `/clip-web/wasm/AVEditorEngine-20261203-adf5b898.wasm.gz`; gzip font packs (`/clip-web/fonts/all/fonts-gzip/*.tar.gz`); Lottie caption templates (`/clip-web/ae-template/caption_animation/lottie/presets/<preset>/template.json`) | `[OBSERVED]` console + network |
| Realtime | **No SSE / no WebSocket for jobs.** `EventSource` wrapper exists in app code but is used only for a *non-job* streaming helper; project progress is **HTTP polling** (2 s / 3 s / 5 s depending on state) | `[BUNDLE]` `refetchInterval: 5e3`, `!isDone && 2e3`, `!status && 3e3`; `[OBSERVED]` no `text/event-stream` requests in any capture |
| Auth (client) | **WorkOS User Management** (AuthKit-style). PKCE: `code_verifier` in `sessionStorage`, `GET /api/auth/login-urls`, then `/api/auth/login-profiles?type=code`. Access token is an RS256 JWT (`iss=https://api.workos.com`, `kid=opus-2026-11`) kept **in memory**; `refresh_token` is an httpOnly cookie on `.opus.pro` (25 chars, opaque) | `[OBSERVED]` cookies + network `[BUNDLE]` |
| Impersonation | `sessionStorage["impersonationUserId"]` + `startImpersonation` action | `[OBSERVED]` `[BUNDLE]` |

### 1.3 API gateway style

* **NestJS-flavoured REST** under `https://api.opus.pro/api`. Controllers are plural resources and use a **`?q=<namedQuery>`** convention instead of REST sub-resources for lookups:

  ```
  GET  /clip-projects?q=mine&page=0&pageSize=16&sortField=submitTime&sortOrder=desc
  GET  /social-accounts?q=mine
  GET  /transcripts?q=findByProjectId&projectId=…&sourceId=…
  GET  /orgs?q=mine
  GET  /api-keys?q=findByOrgId&orgId=…
  GET  /post-tasks?q=findByPeriodPage&startAt=…&endAt=…&size=1000
  POST /clip-copilot-tasks/?q=findByProjectId&projectId=…         ← POST-as-query (sic)
  GET  /exportable-clips?q=findByProjectId&projectId=…            ← public API form
  ```
* **Envelope inconsistency (real, and a telling sign of organic growth):**

  | Shape | Examples |
  |---|---|
  | `{"data": …}` | `/org-credits`, `/users`, `/orgs`, `/orgs/mine/storage-quota`, `/curated-clips/feedback`, `/api-keys` |
  | bare object | `/clip-projects/:id`, `/brand-kit-definitions`, `/subscriptions` (`{"data":null}`) |
  | bare array | `/transcripts`, `/brand-templates`, `/fancy-template-presets`, `/exportable-clips` |
  | `{list, paging:{pageSize,page,q,hasNext,totalCount}}` | `/clip-projects`, `/org-credit-txns`, `/org-credit-consumption-records` |
  | `{total, saved}` | `POST /clip-projects/count` |
  | `{data, total}` | `/exportable-clips?projectId=…` (web variant) |
  | plain text `Unauthorized` (200/401) | auth failures are `text/plain` 12 bytes, **not** JSON — a client-side footgun |
  | `{message, error, statusCode}` | NestJS 404/500 |
  | `{errorMessage, errorName, errorCode}` | domain errors, e.g. `oc41_access_required` |

* **Correlation & tenancy headers** (all client-supplied; `[OBSERVED]`):

  ```http
  Authorization: Bearer <WorkOS JWT>          # redacted
  x-opus-user-id: user_<redacted>
  x-opus-org-id:  org_<redacted>
  x-opus-did:     <deviceId>                # device id
  x-opus-lang:    en
  x-opus-utm:     {}
  x-opus-env:     {}
  x-opus-crid:    <crid>                       # per-request correlation id
  x-opus-device-platform: web
  intl:           base64({"locale":"en-US","timeZone":"Europe/Budapest"})
  x-opus-clip-project-toggle: clip-api        # dual-run flag for the clip API migration
  ```

* **TTFB / latency observed** (`[OBSERVED]`, Budapest → Cloudflare edge):
  API gateway calls: **489–605 ms** for the bootstrap batch, **~280–300 ms** warm for small reads, **~985 ms** worst (`/users?q=mine`).
  Locales: **19–22 ms**. Signed CDN media: 206 ranges, first byte ~40 ms.

### 1.4 Storage / CDN model

| Bucket/prefix | Content | Access |
|---|---|---|
| `public.cdn.opus.pro/clip-web/**` | JS/WASM, Lottie JSON, fonts, template thumbnails, emoji maps | public, long cache, immutable |
| `signed-ext.cdn.opus.pro/import/{YT_*|UPL_*}/source/video/thumbnail.{webp,jpg}` | source thumbnails | signed (`hdnts=URLPrefix…~Expires…~Signature…`) |
| `signed-ext.cdn.opus.pro/media/{orgId}/{userId}/{projectId}/c.{clipId}/VIDEO_PREVIEW_-{start}-{end}.mp4` | per-clip low-res preview (406×720 in practice) | signed |
| `…/c.{clipId}/VIDEO_FILE_-{start}-{end}.mp4` | per-clip final MP4 (post-edit, animated captions burned in) | signed |
| `…/c.{clipId}/thumbnail.jpg` | clip thumbnail | signed |
| `…/P{projectId}/resize/video.resize.mp4`, `audio.resize.m4a`, `audio.resize.wav`, `audio.peaks.bin` | editor-friendly mezzanine (720p, separate audio, waveform peaks) | signed |
| `…/P{projectId}/transcript.txt`, `transcript.srt` | transcript artifacts | signed |
| `gs://ext.gcs.opus.pro/upload/{org}/{user}/{UPL_*}/video-raw.video` | raw upload target (GCS resumable, `X-Goog-Expires=86400`) | short-lived signed PUT |
| `gs://ext.gcs.opus.pro/data/{org}/{user}/{projectId}/exportable-clips.json` | clip index materialized by the render cluster (`exportableClipsGcsUri` in job progress) | internal |

Signed-URL TTL ≈ **86 400 s (24 h)** for media (`Expires` − now), same for uploads. **No cookies are needed for media** — anyone with the URL has access until expiry, which is why thumbnails/previews leak in share links.

### 1.5 Async job & webhook patterns

Two-level queue model (`[OBSERVED]` job IDs + progress payloads):

```
1) INGEST / CURATION cluster  ("mud")
   jobId = FP.<projectId>:<YYYYMMDDHHmmssSSS>.FP
   GET /api/cluster-jobs/mud:FP.<projectId>:<ts>.FP/progress
   POST /api/cluster-jobs/<jobId>/progress?ms=<n>      (worker heartbeat path)

2) RENDER / EXPORT cluster   ("gold")
   jobId = CR.<projectId>.<clipId>:<ts>.CR              (video)
   GET /api/cluster-jobs/gold:CR.<projectId>.<clipId>:<ts>.CR/progress
   POST /api/engine-clips/<projectId>.<clipId>/render   {target: VIDEO_PREVIEW|VIDEO_FILE|ADOBE_XML}
   POST /api/engine-clips/<projectId>.<clipId>/save-and-render
```

Progress payload (`[OBSERVED]`, verbatim shape):

```jsonc
{
  "data": {
    "status": "QUEUED" | "CONCLUDED" | "RUNNING" | "FAILED",   // project-level uses QUEUED/COMPLETE/FAILED/STALLED
    "posInQueue": 0,
    "progress": 0.18,                       // 0..1 float, NOT percent
    "targetDeliveryAt": "2026-12-05T21:37:27.123Z",
    "_detail": {
      "jobId": "CR.P<projectA>.<clipA>:<ts>.CR",
      "cluster": "gold",
      "jobStatus": "QUEUED",
      "curationId": "<clipA>",
      "initiatedAt": "2026-12-05T21:36:48.138Z",
      "startedAt": "",
      "concludedAt": "2026-12-05T21:37:27.123Z",
      "progress": 1,
      "exportableClipsGcsUri": "gs://…/P<projectA>/exportable-clips.json"
    }
  }
}
```

**Project lifecycle stage enum** (`[OBSERVED]` on `stage`, `[BUNDLE]` for the rest):
`QUEUED → (downloading | transcribing | curating) → (rendering) → COMPLETE`, with terminal/lateral states `FAILED`, `PARTIAL`, `STALLED` (stall detector: `stage==="QUEUED" && now-updatedAt > 30 min`), `PENDING`, `ERROR`.
There is **no numeric ETA field** for curation; the UI synthesizes an ETA from elapsed time and clip count. Render jobs *do* expose `targetDeliveryAt`.

**Webhook (public API only, not used by the web app)** `[DOCS]`:
`conclusionActions: [{type:"WEBHOOK", url, notifyFailure}]` on project creation. Delivery is signed:

```
X-Opus-Signature = HMAC-SHA256(secretKey = sk-…, body + X-Opus-Salt)
X-Opus-Salt      = 8 random bytes hex (per request)
X-Opus-Timestamp = unix seconds (NOT part of the signed input)
```
Body is the project representation (shape = `GET /api/clip-projects/:id`). The web app instead uses `conclusionActions:[{type:"EMAIL", email}]` and in-app polling.

---

## 2. Complete Route & Navigation Inventory

### 2.1 Sidebar / top bar (canonical navigation tree) `[OBSERVED]`

```
TOP BAR
 ├─ 🔔 notifications (badge)
 ├─ credit pill: "<minutes> left"  (e.g. 86)  → click = credit usage
 └─ [Add credits]                → /subscription#credits or top-up modal

LEFT RAIL (collapsible via "Click to expand drawer")
 ├─ [Profile]  → menu (see below)
 ├─ [Invite members]             → POST /org-invitations
 ├─ CREATE
 │   ├─ Home                     → /dashboard
 │   ├─ My projects              → /projects
 │   ├─ Brand template           → /brand-templates   (button, not link)
 │   └─ Asset library            → /brand-kits
 ├─ POST
 │   ├─ Calendar                 → /auto-post/calendar
 │   ├─ Analytics                → /analytics
 │   └─ Social accounts          → modal (no route)
 └─ FOOTER
     ├─ Opus Labs (New)          → labs.opus.pro (new tab)
     ├─ API Access               → modal (no route)
     ├─ Learning center          → external (academy)
     └─ Help center              → external (help.opus.pro)
```

Profile menu `[OBSERVED]` (exact items, in order):

```
Accounts: <display name>  ·  badge "Trial"
──────────────────────────────
Subscription                → /subscription
Credit usage history        → /subscription (usage tab) / ledger drawer
Language  English (US)      → language submenu
──────────────────────────────
OpusClip AI Producer  Beta  → https://producer.opus.pro/?utm_source=opus-clip&utm_medium=oc_sidebar&utm_campaign=oc_quickstart
OpusClip Thumbnail          → https://clip.opus.pro/tools/youtube-thumbnail-maker
Go to Agent Opus            → https://agent.opus.pro/?utm_source=opus-clip&utm_medium=oc_sidebar&utm_campaign=oc_quickstart
Logout                      → /auth/logout → WorkOS session logout
```

> **Naming drift worth noting for XOclip:** the brief's "OpusClip Classic" is *not* a visible menu item. "Classic vs new" is an internal **UI-version flag** (`classic` in config, `/editor` vs `/editor-ux`, `/clip-create` vs `/workflow`). The three product modes exposed in the menu are **AI Producer**, **Thumbnail**, and **Agent Opus** — each a *separate subdomain*, not a route in the app.

### 2.2 All 123 Next.js routes `[BUNDLE]` (from `_buildManifest`)

Legend: **A** = authenticated app surface, **P** = public/marketing inside app, **T** = tool page, **X** = infra/auth.

| Route | Type | Purpose / notes |
|---|---|---|
| `/` | P | landing redirector |
| `/_error` | X | |
| `/activity` | A | org activity feed |
| `/affiliate` | P | affiliate dashboard |
| `/affiliate/[slug]` | P | affiliate landing |
| `/agent-approvals` | A | human-in-the-loop approvals for Agent Opus |
| `/analytics` | A | post analytics ("Coming soon" on trial) |
| `/auth/callback` | X | OAuth/OIDC code exchange (PKCE) |
| `/auth/connect` | X | social account connect return |
| `/auth/logout` | X | |
| `/auth/oauth` | X | generic OAuth start |
| `/auth/oauth/login` | X | **login wall** (`?state={returnTo}`) |
| `/auth/orgs` | X | org switcher after login |
| `/auth/redirect` | X | |
| `/auto-post/calendar` | A | **scheduler calendar** |
| `/brand-kits` | A | **Asset Library** (fonts/media/curse words/brand vocab) |
| `/brand-template` | A | single template editor |
| `/brand-templates` | A | **Brand Template** gallery + editor |
| `/brand-templates-ux` | A | v2 template UX |
| `/brandkit-canary` | A | canary surface for brand-kit rollout |
| `/brands` | A | brand list (B2B) |
| `/campaigns` | A | agency/campaign workspace |
| `/campaigns/[campaignId]` | A | |
| `/captions` | A | caption-only tool |
| `/captions/project/[projectId]` | A | caption editing per project |
| `/checkout` | A | Stripe checkout |
| `/clip-create` | A | legacy create flow |
| `/clip-editor/[curatedClipId]` | A | legacy editor entry |
| `/clip/[projectId]` | A | **project detail (clip list)** |
| `/clip/[projectId]/debug` | X | internal debug (submit snapshot, atoms, endpoint pickers) |
| `/collections` | A | collections |
| `/collections/[id]` | A | |
| `/cookies` | P | |
| `/dashboard/[[...workflowType]]` | A | **home / ingestion** (workflowType = `long-to-shorts`, `editing`, `ai-captions`, …) |
| `/editor-start` | A | |
| `/editor-ux/[fullClipId]` | A | **new editor** (used by default) |
| `/editor/[fullClipId]` | A | **legacy editor** |
| `/email-preferences` | A | |
| `/empty-org` | A | org with no projects |
| `/es-es/**` | P | Spanish mirrors of dashboard/project-submit/login |
| `/join/[invitationCode]` | A | team invite accept |
| `/linkedin-badge`, `/lp-linkedin-badge` | P | growth loops |
| `/live/control-room` | A | live-stream clipping control room |
| `/lp-auto-close`, `/lp-embed`, `/lp-social` | P | landing-page variants for paid traffic |
| `/mini-app/launch` | X | embedded mini-app (LLM connector) |
| `/oauth-google-callback` | X | |
| `/post/blueskyOauthCallback` | X | Bluesky OAuth |
| `/post/plansocial` | X | PlanSocial callback |
| `/project-submit` | A | dedicated submit screen (legacy) |
| `/projects` | A | **My projects** (All / Collections / Projects tabs) |
| `/questions/delete-account` | A | |
| `/r` | P | short redirect |
| `/recipes` | A | recipes index (renders dashboard for this tier) |
| `/recipes/[slug]` | A | recipe detail |
| `/referral`, `/referral/landing` | P | growth |
| `/search`, `/search/indexing`, `/search/onboarding`, `/search/results` | A | **OpusSearch** (semantic clip search) |
| `/submit-video` | A | legacy ingestion |
| `/subscription` | A | **Subscription / Billing / Credit usage** |
| `/subscription/redirect` | X | Stripe return |
| `/third-party/landing/{ecamm,spotlight}` | P | partner landings |
| `/tools/[tool]` | T | tool catalog |
| `/tools/<tool>` + `/tools/<tool>/[jobId]` | T | 22 tools; see §6.8 |
| `/workflow` | A | **configure & submit** a project (post-metadata screen) |
| `/workflow-canary` | A | canary |

Tool slugs (`[BUNDLE]`): `ai-show-note-generator, ai-video-summarizer, avi-to-mp4, mkv-to-mp4, mov-to-mp4, mp4-to-mov, mp4-to-webm, photo-relighting, tiktok-bio-generator, tiktok-caption-generator, tiktok-hashtag-generator, tiktok-username-generator, transcript-maker, video-compressor, video-converter, video-noise-remover, video-script-generator, webm-to-mp4, youtube-description-generator, youtube-hashtag-generator, youtube-name-generator, youtube-thumbnail-maker, youtube-title-generator`.

### 2.3 Route → code-split chunk map (useful for targeted re-audits) `[BUNDLE]`

```
/dashboard/[[...workflowType]]  28pesq9l0kvwq.js
/projects                       22955cc79mas1.js
/clip/[projectId]               0sj3oda5q3znz.js
/editor/[fullClipId]            02zd_-mn047u4.js
/editor-ux/[fullClipId]         3006908k1xl8x.js
/brand-kits                     16f41aiucoy_s.js
/brand-templates                17ulbczrclh8l.js
/auto-post/calendar             33rqog1fvgqlp.js
/analytics                      1--y19j4i2_7c.js
/subscription                   1fi5fwwyy-kv3.js
/submit-video                   2wvg-_54l_jic.js
/project-submit                 15tmg-askq45c.js
/recipes                        1ih_il-zmmivy.js
/search                         0bjxwcv027g3_.js
/collections                    0qebwnq9u14y7.js
/editor-start                   0gkk-lxua1y5t.js
/clip-create                    3cp7wklfwiqd9.js
/captions                       0k0foz5u97q-i.js
/workflow                       13pm2v-sxv9lv.js
/activity                       28-juvc7sl2pe.js
/agent-approvals                1vnf5_35pudsn.js
/campaigns                      37mjrfi7azab2.js
/checkout                       00sf4yow9h5uz.js
```

---

## 3. Module-by-Module Deep Dive

> Conventions: `⟶` = request, `⟵` = response shape (cleaned; ellipses mark omitted fields). All paths are relative to `https://api.opus.pro/api` unless noted. `[OBSERVED]` unless tagged otherwise.

### 3.1 Global Shell, Navigation & Workspace Bootstrap

#### 3.1.1 Boot sequence (cold load of `https://clip.opus.pro/dashboard`) `[OBSERVED]`

Ordered by the capture, with latency:

| # | Request | Status | Key content |
|---|---|---|---|
| 1 | `GET /dashboard` (HTML, 13.3 KB) | 200 | SSR shell, `<title>` + 2 `<title>` tags (duplicate Next + marketing), `og:*`, Google one-tap, Cookiebot, preconnects to `api.opus.pro`, `featureassets.org`, Sentry |
| 2 | `POST /api/auth/session-profile` | **401** | "silent bootstrap" probe before login; 12-byte `text/plain` body `Unauthorized` |
| 3 | `GET /api/auth/login-urls?codeChallenge=…&codeChallengeMethod=S256&provider=GoogleOAuth&redirectUri=https://clip.opus.pro/auth/callback&state={"returnTo":…}` | 200 | returns WorkOS authorize URL (PKCE S256) |
| 4 | (Google OAuth / WorkOS) → `GET /api/auth/login-profiles?code=…&codeVerifier=…&type=code` | 200 | exchanges code → `{accessToken, user, organizations}` |
| 5 | Feature flags: `POST https://featureassets.org/v1/initialize?k=client-…` (Statsig), `POST prodregistryv2.org/v1/rgstr` | 200/202 | flag bootstrap |
| 6 | `POST /api/org-members/prepare-assembled-basic-info?sw=true` | 201 | **the workspace bootstrap** (see 3.1.2) |
| 7 | Parallel: `GET /login-users?q=mine`, `/client-access-control?q=ipRisk`, `/client-access-control?q=project`, `/subscription-plans`, `/subscriptions?q=mine`, `/subscription-coupons?q=findByUtm`, `/org-credits?q=mine`, `/social-accounts?q=mine`, `/social-accounts/health-check?q=mine`, `/orgs/mine/storage-quota`, `/campaigns?q=joined`, `/video-upscaling-tasks?q=listByOrg`, `/user-guide-use-records`, `/login-users/intercom-tokens?platform=web`, `POST /login-users/check-login-identity`, `POST /subscriptions/payment-method-currency-operation` ×3, `POST /clip-projects/count` ×2 | 200/201 | see 3.1.3 |
| 8 | `GET /clip-projects?page=0&pageSize=16&q=mine&sortField=submitTime&sortOrder=desc` | 200 | first page of projects |
| 9 | `GET /auto-import?platform=YOUTUBE&needPopupFlag=0`, `/collections?q=mine`, `/project-playlists`, `/project-channels` | 200 | empty for this org |
| 10 | `POST /org-credits/check-second-trial`, `GET /feedback-popup-quota?surveyTypeList=Global` | 201/200 | growth & NPS gating |
| 11 | `GET /clip-projects/count` (again), `GET https://opuspro.instatus.com/summary.json` | 201/200 | badge + status banner |
| 12 | Third-party: Intercom (`api-iam.intercom.io/messenger/web/{launcher_settings,ping,page_view_events,metrics}`), Canny, Brevo, Mixpanel (`mp.opus.pro/track/`), Clarity (`s.clarity.ms/collect`), GA4 ×2 props (G-MZVMG6M81K, G-43RVYG5QQ5), Google Ads AW-11073620291, Stripe `m.stripe.com/6`, TikTok pixel, `capig.opus.pro/events/<hash>` | mixed | 9 trackers on cold load |

#### 3.1.2 The workspace bootstrap payload (the single most important object)

`⟶ POST /api/org-members/prepare-assembled-basic-info?sw=true` (empty body)
`⟵ 201`:

```jsonc
{
  "data": {
    "userOrgs": [
      {
        "userId": "user_…", "loginId": "user_…", "orgId": "org_…",
        "status": "active",
        "appleAccountToken": "02ce1d74-…",       // opaque, "Sign in with Apple" binding token
        "logo": "", "orgName": "",
        "plan": "TRIAL",                          // org.planTier
        "cycle": "none",
        "expireAt": "2026-12-12T20:53:37.595Z",
        "packs": 1,
        "permissions": [
          "social:connect","project:create","org:delete","role:assign:edit",
          "org:invite:edit","org:member:delete","subscription:edit",
          "credit:transfer:edit","org:edit","enterprise:key:view",
          "enterprise:key:create","clip:delete","brand:template:edit",
          "social:post","clip:export"
        ],
        "roleStrategies": ["org_created"],
        "features": [ /* 47 feature packs — see 3.1.4 */ ],
        "configs": [{ "key": "enableCompetitionWatermark", "value": "false" }],
        "isEnterprise": false,
        "branch": "ProPricingAudit",              // A/B experiment branch
        "hasApiAccess": true
      }
    ]
  }
}
```

Notes:
* **Feature flags are per-org, server-resolved packs**, not a client flag list. `branch` + `configs[]` + Statsig gates coexist (three distinct flag systems — a real source of confusion).
* `permissions[]` is a flat RBAC string list; roles are resolved into strategies (`org_created`) and `roleIds`.
* One call returns *all* orgs the user belongs to (multi-workspace), so the client can switch org without a new bootstrap — switching just rewrites `x-opus-org-id` and invalidates queries.
* `appleAccountToken` is a device-account binding artifact; it should not be exposed to the client (minor posture issue, documented for XOclip's threat model).

#### 3.1.3 Companion bootstrap endpoints

```http
⟶ GET /login-users?q=mine                                    ⟵ 200 {"ftu":false}
⟶ GET /client-access-control?q=ipRisk                        ⟵ 200 {"data":{
      "detail":{"countryCode":"HU","isp":"UPC Hungary","org":"…","as":"AS21334 …",
                "asname":"ASN-2CONNECT-HU","proxy":false,"hosting":false,
                "query":"<client ip>"},
      "shouldBlock":false,"tzClass":"NEU","decisionQuality":"DONT_CARE"}}
⟶ GET /client-access-control?q=project                       ⟵ 200 {"data":{
      "isActiveSubscriber":false,"productTier":"TRIAL"}}
⟶ POST /login-users/check-login-identity  {"loginId":"user_…"} ⟵ 201 <loginUser>
⟶ GET /login-users/intercom-tokens?platform=web               ⟵ 200 {"userJwt":"<redacted>"}
⟶ POST /subscriptions/payment-method-currency-operation       ⟵ 201 {"data":{
      "paymentMethodCurrencyList":[{"platform":"STRIPE","currencyCode":"EUR"}]}}
⟶ GET /orgs/mine/storage-quota                                ⟵ 200 {"data":{
      "orgId":"org_…","useAmount":0,"totalAmount":107374182400,"isOn":true}}
⟶ GET /subscriptions?q=mine                                   ⟵ 200 {"data":null}   // trial w/o subscription
⟶ GET /subscription-coupons?q=findByUtm                       ⟵ 200 {"data":{"coupons":[]}}
⟶ GET /campaigns?q=joined                                     ⟵ 200 {"data":[]}
⟶ POST /clip-projects/count                                   ⟵ 201 {"total":2,"saved":0}
⟶ POST /org-credits/check-second-trial                        ⟵ 201 {"data":{
      "eligible":false,"message":"Not qualify for second trial campaign."}}
⟶ GET /user-guide-use-records                                 ⟵ 200 {"data":[
      {"bizCode":"show_calendar_popup","useTimes":1,…}]}
⟶ GET /feedback-popup-quota?surveyTypeList=Global             ⟵ 200 <quota map>
⟶ GET /auto-import?platform=YOUTUBE&needPopupFlag=0           ⟵ 200 {"data":{
      "autoImportChannelItemList":[],"socialConnectionMapping":[]}}
```

`/client-access-control?q=ipRisk` is a **geo/ASN reputation gate** (proxy/VPN/hosting detection) with a `tzClass` bucket and `decisionQuality` — used for fraud/promo abuse, evaluated *after* login. `/client-access-control?q=project` is the canonical *tier gate* used to hide features (it returns only `productTier` + `isActiveSubscriber`).

#### 3.1.4 Feature packs (the plan/entitlement model) `[OBSERVED]`

Every plan (`FREE`, `TRIAL`, `STARTER`, `PRO`, `MAX`, `ENTERPRISE`, plus retired `ESSENTIAL`) is a list of **47 feature packs** with `{key, type, amount, scaleWithPackCount, capAmount, useAmount, isOn, value[]}`.

Pack **types**: `CONSUMPTION` (metered), `QUOTA` (hard count), `FUNCTION` (boolean capability), `ENUM` (capability + whitelist `value[]`).

Full pack key inventory (grouped):

* **Volume**: `VideoProcessing` (minutes), `ClipsGenerated`, `UploadMedia`, `StorageEditDownload`, `StorageQuota`, `OrgSeat`, `BrandKit`, `BrandTemplate`, `CustomizedFont`, `SocialAccount`, `Avatar`, `VoiceClone`, `PlanSocialMediaPost`, `SocialMediaPost`
* **Pipeline**: `ProcessingQueue` (`FREE|STARTER|PRO|TRIAL|ESSENTIAL`), `ImportSourcesPlatform`, `ImportSourcesLocalVideo`, `ExportRatios`, `ExportToAdobe`, `AiClipping`, `AiAnalyze`, `PredictedVirality`, `CurationLearn`, `TrimOrExtendClip`, `FillerWordSilenceRemoval`, `RenameProjectAndClip`, `BulkDownload`, `DownloadTranscript`
* **Editor/AI**: `CaptionsTemplate`, `SmartReframe`, `DynamicSpeakerAutoReframe`, `ScreenshareAiLayout`, `AiCopilot` (`SELECT_TIME_FRAME|SELECT_CLIP_LENGTH|TOPIC_SEARCH|PROMPT_CURATE|PROMPT_EDIT`), `AiGenerateBroll`, `AiVideoBroll`, `SmartVisualSoundEffect`, `AutoMusic`, `GeneratedIntroTitle`, `EnableEmojiEditor`, `EmojiEditor`, `VideoEffects`, `AiUpscale`, `EyeContact`*, `VoiceEnhancement`, `VideoDubbing`, `ProperNounLib`, `SpeakerColors` (`["11LABS"]`)
* **Brand**: `CentralizedBrandKit`, `BrandKit`, `BrandTemplateFont`, `ToggleWatermark`, `AgentWatermarkFree`
* **Distribution**: `SocialMediaPlatform`, `SocialMediaScheduler`, `SocialMediaPublish`, `BulkScheduler`, `Analytics`, `GrowthCoach`
* **Platform**: `ContentLibrary`, `Integration_Zapier`, `Support` (`DISCORD|INTERCOM|INTERCOM_PRIORITY`), `AutoImport`, `OpenApi`, `Search`, `FavorClipFolder`, `OrgCreate`

Concrete plan deltas observed (`[OBSERVED]` from `/subscription-plans`, `[DOCS]` pricing):

| | FREE | TRIAL (this acct) | STARTER €15/mo | PRO €29/mo (€14.5 annual) | MAX €129/mo | ENTERPRISE |
|---|---|---|---|---|---|---|
| VideoProcessing (min) | 60 | 90 | 150 | 300 | 1500 | 300 |
| ClipsGenerated | 25 | 36 | 40 | 120 | 120 | 120 |
| ProcessingQueue | FREE | TRIAL | STARTER | PRO | PRO | PRO |
| Import sources | `YOUTUBE` | 7 sources | 4 | 7 (+RUMBLE) | 7 | 7 |
| Export ratios | 9:16 | 9:16,1:1,16:9,4:5 | 9:16 | 4 ratios | 4 ratios | 4 ratios |
| Social accounts | 0 (Dailymotion only) | 6 admitted / 1 usable | 6 | 6 (cap 12) | 6 (cap 12) | ∞ |
| BrandKits | 1 | 2 | 1 | 2 (cap 4) | 2 (cap 4) | 2 |
| Watermark toggle | off | on | on | on | on | on |
| `OpenApi` | – | – | – | – | ✅ | ✅ |
| Storage | 0 | 100 GB promo | 0 | 100 GB | 100 GB | 100 GB |

> The **TRIAL** pack is literally the Pro feature set with `VideoProcessing: 90` — hence this account sees Pro-only UI (AI B-roll, 4 ratios, scheduler entry) while the quota forbids actual use.

#### 3.1.5 Credits: the meter and the ledger

`⟶ GET /org-credits?q=mine` `⟵ 200`

```jsonc
{"data":{"credits":[{
  "id":"6b1479d456b6b2bc69fe7a4b",
  "userId":"user_…", "orgId":"org_…",
  "creditId":"<creditId>",       // Ledger-level credit pool id
  "type":"TrialTime",                            // TrialTime | Pack | Topup | Bonus…
  "source":"OpusClipSignup", "sourceId":"signup",
  "target":"ClipEngine", "targetId":null,        // which subsystem consumes it
  "credit":5160, "creditAvailable":5160, "creditFrozen":0,   // ← reserve/deduct split
  "isActive":true, "deactiveReason":null,
  "createdAt":"2026-12-05T20:53:40.797Z",
  "expireAt":"2026-12-12T20:53:40.797Z",
  "originalAmount":5400,
  "metadata":{"signupMarketTier":"T2"}            // market-based trial sizing
}]}}
```

The credit model is **frozen → settled**:
* On submit, the server **freezes** `expectedCredits` (see `POST /clip-projects` with `expectedCredits` injected client-side `[BUNDLE]`), hence `creditFrozen`.
* On completion, `POST /org-credits/consumptions` settles; `POST /org-credits/consumption-settlements` adjusts actual vs expected.
* `useAmount/totalAmount` are mirrored back on **every** `upload-links-v2` response so the header can update without re-fetch.

**Ledger read models** (two of them, different shapes):

```http
⟶ GET /org-credit-txns?q=mine&page=0&pageSize=5
⟵ 200 {"list":[{"projectId":"P…","clipId":null,"videoTitle":"…","creditChange":120,
        "creditChangeType":"minus","useCase":"ClipProject","createdAt":"…",
        "isCanceled":false,"jumpUrl":"https://clip.opus.pro/clip/P…"}],
        "paging":{"pageSize":5,"page":0,"q":"mine","hasNext":false,"totalCount":2}}

⟶ GET /org-credit-consumption-records?q=mine&grouped=true&page=0&pageSize=10
⟵ 200 {"list":[{"title":"…","projectId":"P…","creditChange":120,
        "useCase":"ClipProject","useCaseDisplayName":"ClipProject","status":"SUCCESS",
        "jumpUrl":"…","isAgentOpus":false,"source":"ClipEngine",
        "idempotencyId":"P…"}],"paging":{…}}
```

**Observed pricing**: a 129 s 720p upload and a 125 s 1080p YouTube source each cost **120 credits** (120 credits ≈ 2 min ⇒ **60 credits = 1 processing minute**). The pre-submit screen showed `Credit usage: 2` (i.e. 2 units of 60 credits, rounding up).

**Top-up SKUs** (`[OBSERVED]` `GET /credit-topup-skus?source=dashboard`): 12 packs, **€11.50 / 100 credits** → **€345 / 3 000 credits** (linear €0.115/credit, no volume discount).

**Per-feature allowances** `⟶ GET /credit-allowances?q=mine` `⟵ 200`

```jsonc
{"data":{"allowances":[
  {"useCase":"ai_speech_enhancement","eligible":true,"freeLimit":0,"freeUsed":0,
   "freeRemaining":0,"resetAt":"2026-12-05T23:00:00.000Z","timeZone":"Europe/Budapest",
   "price":{"meter":"seconds","unitSize":30,"creditsPerUnit":3,"freeRunMaxUnits":60,"subsidyBelow":3}},
  {"useCase":"ai_stock_broll","price":{"meter":"seconds","unitSize":60,"creditsPerUnit":1,"freeRunMaxUnits":1}},
  {"useCase":"ai_sfx_auto","price":{"meter":"seconds","unitSize":60,"creditsPerUnit":7,"freeRunMaxUnits":1}},
  {"useCase":"ai_viral_hook","price":{"meter":"items","unitSize":1,"creditsPerUnit":2,"freeRunMaxUnits":1}}],
  "billingArm":"billed"}}
```
Daily reset at local midnight (`resetAt` is the next local midnight in the workspace TZ), `billingArm` = A/B arm for metered vs bundled billing.

#### 3.1.6 Subscription / billing surface (`/subscription`) `[OBSERVED]` `[BUNDLE]`

Routes / calls:

```http
GET  /subscription-plans                       → 5 plans × featurePacks × price[] (Stripe priceIds)
GET  /subscriptions?q=mine                     → {"data":null} for trial
POST /subscriptions/estimate-amount            → proration preview
POST /subscriptions/currency-code-operation    → currency switch
POST /subscriptions/confirm-payment
POST /subscriptions/cancel  |  /withdraw-cancel | /withdraw-change
GET  /subscriptions/{id}/check-next-payment-amount
POST /subscriptions/{id}/get-bill
GET  /offer-coupon-for-subscription-operation
POST /promotions/check-free-upgrade-eligibility
GET  /promotions/{id}/eligibility
POST /dlocal-payments/latest  |  /dlocal-payments/{id}/change-status   (local payment rails)
POST /credit-topups  |  GET /credit-topups/{id}?source=dashboard
GET  /credit-topup-skus?source=dashboard
POST /credit-topups  (Stripe Checkout session under the hood)
```
Plans carry `priceId` per `(currency, term)`; `defaultPricing` marks the displayed price; `pricingVersion`/`percentOff` encode promos (Pro annual = 50 % off). Add-credit is a Stripe Checkout redirect, never an in-place charge.

#### 3.1.7 Support widget, notifications, language

* **Intercom** is the "Questions?" pill (bottom-right) — `POST /login-users/intercom-tokens?platform=web` mints a user JWT for Intercom identity verification. Plan-dependent support channel is encoded in `Support` pack (`DISCORD` for trial, `INTERCOM_PRIORITY` for Pro).
* **Notifications**: bell with unread badge; `POST /notifications/subscribe|unsubscribe` (web-push), plus in-app feed.
* **Language switcher**: profile menu → language submenu; `POST /login-users/update-lang`, plus cookie `lang`; namespaces reloaded from `/locales/<lng>/<ns>.json?v=<buildhash>`.
* **Status banner**: `GET https://opuspro.instatus.com/summary.json` (Instatus status page) — incidents render as a top banner.

---

### 3.2 Home & Ingestion Pipeline

#### 3.2.1 Home screen anatomy `[OBSERVED]`

```
URL input ("Drop a Rumble link" — placeholder rotates per supported platform)
[Get clips in 1 click]   [Upload]   [Google Drive]
Quick-action tiles: Long to shorts · Edit video · AI Captions · AI Producer (Beta) ·
                    AI B-roll · AI Reframe · Auto SFX · Upscale · Voice dubbing ·
                    Enhance speech · Voiceover hook · Script to video (Beta)
Recent projects (16 per page)  |  What's new carousel  |  Master OpusClip carousel
```
Tiles map to `/dashboard/<workflowType>` for clipping and to `editing` workflows for the rest. Tile visibility is driven by feature packs (`AiGenerateBroll`, `AiUpscale`, `VideoDubbing`, `VoiceEnhancement`…), not by hard-coded flags.

#### 3.2.2 Input modes

| Mode | Trigger | Backing calls |
|---|---|---|
| **Paste URL** | fill `Input url`, press continue | `POST /source-videos {videoUrl}` → metadata resolution, then navigate `/workflow` |
| **Local file** | `Upload` → file picker / drag-drop | `POST /upload-links-v2` → GCS resumable PUT → `POST /clip-projects` |
| **Google Drive** | `Google Drive` button | `GET /oauth-connections?q=mine&sourcePlatform=GDRIVE&needAccessToken=true` → Google Picker → `POST /oauth-connections?q=mine&sourcePlatform=GDRIVE&needAccessToken=true` (store file id) |
| **YouTube auto-import** | "Auto-import: Off/On" | `GET /auto-import?platform=YOUTUBE&needPopupFlag=0`, `POST /auto-import`, `/auto-import-collections` |
| **Other sources** | same URL box | platform whitelist from `ImportSourcesPlatform` pack |
| **Open Editor / Auto-edit footage** | tiles `Edit video`, `AI Captions`, `Auto-edit` | `editing` jobType via `/workflow`, or `/editor-start` |

**Pre-submit metadata resolution** `[OBSERVED]` — this happens *before* the user commits:

```http
⟶ POST /source-videos            Content-Type: application/json
   {"videoUrl":"https://youtu.be/<video>"}
⟵ 201 {"data":{
     "resolution":"1920x1080",
     "durationMs":125125,
     "videoLanguage":"en",
     "thumbnailUrl":"https://signed-ext.cdn.opus.pro/import/YT_<videoId>/source/video/thumbnail.webp?v=…&hdnts=…",
     "sourcePlatform":"YOUTUBE",
     "title":"Cool Facts About Alligators and Crocodiles | …",
     "sourceId":"YT_<video>",
     "sourceInfoList":[]}}
```
Also available: `POST /source-videos?videoUrl=<url>` (query variant) and `POST /source-videos/{id}/preview-frames` (`⟵ {"data":{"method":"pending","frames":[]}}` while async frames are generated — used for the thumbnail/first-frame scrubber).

YouTube IDs are normalized: `YT_<videoId>` for the source, `import/YT_<videoId>/…` for artifacts; uploads get `UPL_<10-char-id>` and `import/UPL_<id>/…`.

#### 3.2.3 Configure screen (`/workflow`) — every control and its data key `[OBSERVED]` + `[BUNDLE]`

```
┌ Source card ────────────────────────────────────────────────────────────┐
│ <url> (disabled)  [Remove]        poster 1080p     [Get clips in 1 click]│
│ Speech language: English ▾        Upload .SRT (optional)   Credit usage: 2│
│ ⚠ copyright notice                                                       │
├ AI clipping | Don't clip ────────────────────────────────────────────────┤
│ Clip model  Auto ▾        Genre  Auto ▾        Clip length Auto (0m-3m) ▾│
│ [Auto headline] [Auto zoom] [Auto color correction]                      │
│ Include specific moments: <textbox "Tell us what you would like…">        │
│   placeholder: "Example: find moments when we talked about the playoffs" │
│ Processing timeframe  ▸ (start/end scrubber)                             │
│ Credit saver (on by default for trial)                                   │
├ Captions (quick presets) ────────────────────────────────────────────────┤
│ No caption · Word Cut · Marker Sweep · Negative keywords · Karaoke ·     │
│ Handwritten · Mozi · Simple · Soft Build · Typewriter · Glide · Doodle ·  │
│ Editorial · Soft Cut · Beasty · Think Media · Popline · Deep Diver ·      │
│ Youshaei · Pod P · Punch · Retro 3D · Bouncing dot · Breathe · Crossline ·│
│ Focus · With Backdrop · Elastic · Handheld · Stack Cut · Negative text ·  │
│ Chip background · Glitch Infinite · Highlighter Box · Baby Earthquake ·   │
│ Grow · Seamless Bounce · Soft Landing · Blur Switch · Sticker ·           │
│ Font Shuffle · Decode · Comic · Blur In · Baby Steps · Sunset  (46 presets)│
│ Choose aspect ratio 9:16/1:1/16:9/4:5                                    │
│ [Save settings above as default]                                         │
└──────────────────────────────────────────────────────────────────────────┘
```
Tab "My templates" → user `workflows` (recipes). The **46 caption presets** map 1:1 to the `/fancy-template-presets` catalog (see 3.5.1) and to Lottie templates under `public.cdn.opus.pro/clip-web/ae-template/caption_animation/lottie/presets/<name>/template.json`.

#### 3.2.4 Submit: the project-creation contract

The web app posts to `POST /clip-projects` with header `x-opus-clip-project-toggle: clip-api` (dual-run with the legacy manager). `[BUNDLE]` shows the client merges `atomsConfig` (recipe) + `expectedCredits` (per-useCase price preview) + `analyticsCtx` into the body. The **canonical, documented** body (identical for web and API) is:

```jsonc
POST /clip-projects
{
  "videoUrl": "https://www.youtube.com/watch?v=…",   // OR an uploadId for local uploads
  "uploadedVideoAttr": { "title": "AI Agents: The Future of Work?" },

  "curationPref": {
    "model": "ClipBasic" | "ClipAnything",
    "clipDurations": [[0, 180]],        // [minSec, maxSec] pairs, multi-band allowed
    "genre": "Auto",
    "topicKeywords": ["OpusClip"],
    "customPrompt": "find moments when …",          // ClipAnything only
    "range": { "startSec": 105, "endSec": 300 },     // optional timeframe
    "enableAutoHook": true,                          // "Auto headline"
    "skipCurate": false,                             // true = no clipping
    "skipSlicing": false,                            // legacy alias of skipCurate
    "disableJudgeModel": false,
    "disableSwitchModel": false,
    "countScaler": 1,
    "forceStrategy": "<internal>"                    // advanced, support-gated
  },

  "renderPref": {
    "layoutAspectRatio": "portrait" | "square" | "landscape" | "vertical4x5",
    "enableAutoLayout": false, "enableFillLayout": true, "enableFitLayout": true,
    "enableSplitLayout": true, "enableThreeLayout": true, "enableFourLayout": true,
    "enableScreenLayout": true, "enableGameLayout": null,
    "enableVisualHook": false, "enableCrop": true, "skipReframe": false,
    "enableWatermark": true,
    "enableCaption": true, "enableCaptionAnimation": true,
    "captionStyle": "", "captionPosition": "auto" | "top" | "middle" | "bottom",
    "enableHighlight": false, "enableEmoji": false, "enableUppercase": false,
    "highlightColor": { "primary": "#FB7BFF", "secondary": "#FB7BFF" },
    "font": { "size": "Large", "numericalSize": 63, "color": "#FFFFFF",
              "family": "Inter", "style": ["700"], "type": "System",
              "stroke": {"enabled": false, "color": "#000000", "width": 10},
              "shadow": {"enabled": false, "color": "#000000", "x": 1, "y": 1, "blur": 0} },
    "captionAnimation": {
      "name": "lottie-preset",
      "templateUrl": "https://public.cdn.opus.pro/clip-web/ae-template/caption_animation/lottie/presets/word-cut/template.json",
      "fonts": [{"family":"Inter","name":"Inter-700.ttf","path":"…/fonts/Inter-700.ttf"}]
    },
    "brandTemplateId": "preset-fancy-word-cut",
    "screenOverlays": [], "sceneDetThresh": 3, "reduceFakeFace": true,
    "autoHeadline": {"enabled": true, "promptGenre": "educationalOrInformational"},
    "faceDetectFps": 15, "enableEyeContact": false,
    "enableAutoTransition": null, "selectedTransitions": [],
    "enableVoiceEnhancement": null, "intro": null, "outro": null,
    "quickstartConfig": { "enableRemoveFillerWords": true }
  },

  "importPref": {
    "sourceLang": "auto" | "en" | "de" | …,
    "enableUnifiedGenre": true,
    "detectGenre": "educationalOrInformational",
    "inputGenres": ["general/general"]
  },

  "brandTemplateId": "preset-fancy-Karaoke",       // top-level alias also accepted
  "conclusionActions": [
    {"type": "EMAIL",   "notifyFailure": false, "email": "<redacted>"},
    {"type": "WEBHOOK", "notifyFailure": true,  "url": "https://…"}     // API only
  ]
}
```

`⟵ 201` (project representation — the full object is documented in §4.4; the response is the same shape as `GET /clip-projects/:id`). The client then **navigates to `/clip/<projectId>`** and starts polling.

**Credit reservation**: `expectedCredits` is *previewed* client-side from `credit-allowances`/`subscription-plans`, sent along, and the server freezes that amount atomically with project creation. Errors are structured: `price_changed` (client must re-quote and re-confirm), `insufficient_credits`, `concurrent_limit`, `API_MONTHLY_CAP_REACHED`.

#### 3.2.5 Local upload handshake (the real one) `[OBSERVED]` + `[BUNDLE]` + `[DOCS]`

```http
1) ⟶ POST /upload-links-v2
   {"type":"Upload","usecase":"LocalUpload","supportsMultipart":true,"fileSizeBytes":13064510}
   ⟵ 201 {
       "url":"https://storage.googleapis.com/ext.gcs.opus.pro/upload/<org>/<user>/UPL_<id>/video-raw.video
              ?X-Goog-Algorithm=GOOG4-RSA-SHA256
              &X-Goog-Credential=clip-api%40opuspro.iam.gserviceaccount.com%2F<date>%2Fauto%2Fstorage%2Fgoog4_request
              &X-Goog-Date=…&X-Goog-Expires=86400
              &X-Goog-SignedHeaders=content-type%3Bhost%3Bx-goog-resumable
              &X-Goog-Signature=<REDACTED>",
       "uploadId":"UPL_<10>",
       "cdnUrl":"https://signed-ext.cdn.opus.pro/upload/<org>/<user>/UPL_<id>/video-raw.video?v=…&hdnts=…",
       "useAmount":0, "totalAmount":107374182400,
       "contentType":"application/octet-stream",
       "requiredHeaders":{"x-goog-resumable":"start","Content-Type":"application/octet-stream"}
     }

2) ⟶ POST <url>   headers: requiredHeaders + Content-Length: 0     ⟵ 201
   response header: location: https://storage.googleapis.com/ext.gcs.opus.pro/upload/…/<session-id>
                    x-goog-resumable-upload-id: <id>

3) ⟶ PUT <location>   Content-Type: application/octet-stream, body = file bytes
   (resumable: PUT with Content-Range for chunks; 308 Resume Incomplete between chunks)

4) ⟶ POST /upload-links-v2/<uploadId>/complete-multipart
   {"gcsUploadId":"<gcs session id>","parts":[{"partNumber":1,"etag":"…"},…]}
   (abort path: ⟶ POST /upload-links-v2/<uploadId>/abort-multipart {"gcsUploadId":"…"})

5) ⟶ POST /clip-projects { "videoUrl": "<uploadId>", … }   // uploadId, NOT a URL
```

Multipart (sharded) upload path is chosen above a size threshold; the uploader reports `sharded|multipart_shard|resumable|fallback` metrics (`user.localvideo.upload_duration_ms`, `user.localvideo.upload_mbps`). `useAmount/totalAmount` in the response are *storage* numbers, mirrored into the header pill.

> **Practical note for XOclip:** the file never touches OpusClip's API servers — browser → GCS directly, with a 24 h signed PUT whose `content-type` and `x-goog-resumable` are part of the signature. Cheap, but it means the API trusts the client's declared size/type until step 4 validation.

#### 3.2.6 Job lifecycle: what the UI polls and what it shows `[OBSERVED]`

```
/clip/<projectId>   →  GET /clip-projects/<id>            every 2 000 ms while stage != COMPLETE
                    →  GET /clip-projects/<id>/sources     (clip source tree; 404 if projected through other endpoints)
```

Stage UI strings (i18n keys in `clip` namespace): `fetching_video`, `curation_metho`, `processing_tim`, `curation_metho_1`, plus a synthesized progress line from `(startSec,endSec,clipDurations)`.

Observed end-to-end timings for a **129 s 720p upload** (from `createdAt`→`updatedAt` of the project and clip rows):

| Phase | Elapsed |
|---|---|
| upload (13.1 MB local, browser→GCS) | a few seconds (client-side) |
| project `QUEUED` → `COMPLETE` | **~2 min 35 s** (20:58:01 → 21:00:16 clip rows) |
| curation produced | 5 clips, rewritten at 21:02:34 (`updatedAt` bump = auto-headline pass) |
| storage expiry | `createdAt + 7 d` (trial), documented 30 d default for paid |

For the **125 s YouTube** source: 4 clips, ~2 min 40 s. Both projects cost 120 credits.

#### 3.2.7 Recipes (a.k.a. "Workflows")

`⟶ GET /workflows?q=mine` returns built-ins + user recipes. **Atoms model** (`atomsConfig`), 9 built-ins `[OBSERVED]`:

| workflowId | name | jobType | enabled atoms | output |
|---|---|---|---|---|
| `builtin:gaming-streams` | Clip gaming streams | clipping | captions, autoHeadline | many, top 30, `game`+`fill`, **ClipAnything**, durations `[[0,30],[30,60]]`, 5 narrative keys (`gaming_funny_moment`, `gaming_clutch_moment`, `gaming_emotional_clip`, `gaming_pro_tips_and_strategies`, `gaming_reaction_moment`) |
| `builtin:long-to-shorts` | Clip long video | clipping | captions, autoHeadline | many, top 10, portrait |
| `builtin:auto-edits` | Auto-edit talking videos | editing | captions, autoHeadline, removePauses, removeFillerWords, aiImageBRoll, autoZoom, autoColor, autoSfx, autoTransitions, enhanceAudio, autoMotionGraphics | one, `no_change` |
| `builtin:ai-captions` | Captions | editing | captions | one |
| `builtin:ai-reframe` | Reframe | editing | — | one, portrait |
| `builtin:social-edit` | Social Edit | editing | captions, autoHeadline, autoMotionGraphics | one |
| `builtin:ai-broll` | AI B-roll | editing | aiImageBRoll | one |
| `builtin:auto-cleaning` | Clean up recording | editing | removePauses, removeFillerWords, autoColor, enhanceAudio | one |
| `builtin:translate-dubbing` | Translate & dub | editing | captions, dubbing | one, ClipAnything |

Atom keys: `captions, autoHeadline, removePauses, removeFillerWords, removeBadTakes, aiVideoBRoll, aiImageBRoll, stockVideoBRoll, aiEmoji, autoZoom, dubbing, translation, eyeContact, autoColor, autoSfx, autoTransitions, enhanceAudio, autoMotionGraphics, output{count:"one"|"many", topClipCount, aspectRatio, layouts[], model, clipDurations[][], narrativeKeys[]}`.

`GET /workflows-v2` returns **403 `oc41_access_required`** ("this organization does not have the OC 4.1 pages") — the v2 recipe engine is gated; the legacy `/workflows` is what serves this tier.

### 3.2.8 Live pipeline trace (both ingestion paths, phase-by-phase)

Evidence set: two real projects in this workspace, both **COMPLETE**, plus fresh render/export jobs on the rendered clips.

| t (UTC) | Project A — local MP4 (`UPL_<upload>`, 129 s, 13.1 MB) | Project B — YouTube (`YT_<video>`, 125 s) |
|---|---|---|
| `createdAt` | `…T20:58:01.547Z` | `…T20:58:11.878Z` |
| credit debit | `20:58:01.579Z`, **−120** | `20:58:11.930Z`, **−120** |
| in-flight stage | `QUEUED` → … → `COMPLETE` (no intermediate stages are exposed to the client) | same |
| clip rows written | `20:58:11.885Z` (`storageSize` 32 554 405 → 27 194 445 after cleanup) | `20:58:11.885Z` |
| `COMPLETE` observed | `updatedAt 21:01:41.225Z` (**3 m 40 s** wall clock incl. queue) | `updatedAt 21:02:34.577Z` (**4 m 23 s**) |
| clip count / scores | **5** clips — 88, 84, 78, 71, 69 | **4** clips |
| auto-headline pass | second `updatedAt` bump at `21:02:34` (headline re-render) | same |
| storage expiry | `createdAt + 7 d` → `storageStatus: TEMPORARY` | same |
| transcript artifacts | `transcript.txt`, `transcript.srt` signed URLs issued at completion | same |
| mezzanine | `resize/video.resize.mp4` (1280×720), `resize/audio.resize.m4a`, `.wav`, `audio.peaks.bin` | same |

Per-clip outputs (project A, from `GET /exportable-clips?projectId=`):

```
#1 88  Pistol Shrimp: The Tiny Claw That Stuns Fish      duration 25 900 ms  ranges [[102433,128333]]
#2 84  Why Woodpeckers Don't Get Concussions…            duration 24 669 ms
#3 78  Why Wombat Poop Is Cube-Shaped…                   duration 24 479 ms
#4 71  Octopus Facts: Why Swimming Stops One of Its…     duration 23 185 ms
#5 69  Hippo Sweat Isn't Blood—It's Nature's Sunscreen!  duration 21 333 ms
```
Each has `uriForPreview` / `uriForThumbnail` on the signed CDN, `storageUsed` 2.6–3.2 MB, `judgeResult` with six sub-scores + comments, `hashtags` (10 tags), `description` (2 sentences), `screenplay.chapters[]` with word timings, `archId` `RAW`/`TP`.

**Render/export trace (on clip #1, no credit cost):**

```
21:36:16  gate: POST /check-export-operation            → {permission:true}
21:36:16  POST /clip-export-records/check-first-operation → true
21:36:22  PUT  /clip-export-records {type:"download"}     → export record created
21:36:23  POST /clip-download-records                     → downloadCount 1
21:36:23  browser downloads VIDEO_FILE_-0-25900.mp4       (8.8 MB)
21:36:48  POST /engine-clips/<pid>.<cid>/render {target:"ADOBE_XML"}
          → job CR.<pid>.<cid>:<ts>.CR on cluster "gold"
21:36:48  ... QUEUED (posInQueue -1, progress 0)
21:37:27  CONCLUDED (progress 1, targetDeliveryAt set, exportableClipsGcsUri emitted)
21:37:33  zip downloaded (37 MB: result.xml + 0_0.mp4 + 1_0.m4a + caption assets + srt + PDF)
```
A fresh `save-and-render` (caption preset change) queued at `21:28` produced a new `runId` (`…CR`) and regenerated `VIDEO_PREVIEW` + `VIDEO_FILE` in ~40 s.

**What this means for the lifecycle contract** (write it into the PRD):
1. Only **two externally visible stages** exist today: `QUEUED` and `COMPLETE` (plus `FAILED/STALLED`). The "transcribing / curating / rendering" granularity the brief asks for is **not exposed** by OpusClip; the UI invents a progress feel from elapsed time. XOclip should expose real stage transitions — it is a cheap differentiator.
2. Credits are debited **at submit**, not at completion; a failed project relies on `POST /clip-projects/{id}/refund` + `check-refund-eligibility`.
3. Clip rows appear **before** `COMPLETE` (at ~10 s), so the client *could* stream partial results; OpusClip does not.
4. Transcripts/mezzanines exist at completion and are the substrate for the editor; the preview MP4 is generated per clip in the same "mud" pass.

---

### 3.3 My Projects & Project Detail (Clip List)

#### 3.3.1 Projects list (`/projects`) `[OBSERVED]`

```
Tabs:  All | Collections (n) | Projects (n)
[Upload new video]   ← always present, empty-state CTA
Cards: thumbnail + badge ("New") + "Unsaved / 6 days left to edit" + title + "N clips" + date
       + per-card "Drop down" menu (rename, delete, save, share, open…)
```

Pagination is **offset-based**, with the query-name pattern:

```http
⟶ GET /clip-projects?page=0&pageSize=16&q=mine&sortField=submitTime&sortOrder=desc
⟵ 200 {
  "list": [ <projectLight>, … ],          // 16 per page
  "paging": {"pageSize":16,"page":0,"q":"mine","sortField":"submitTime",
             "sortOrder":"desc","hasNext":false,"totalCount":2}
}
```
Other list queries observed/templated: `q=findByCollectionId&collectionId=favorite` (`pageSize=1`), `q=findByCollectionId&collectionId=<id>`, `q=findByProjectIds`, search via `/searchable-projects?query=…&pageSize=&page=&q=findByProjectTitle`.

Supporting calls:

```http
GET  /clip-projects/count                      → {"total":2,"saved":0}
GET  /collections?q=mine                       → {"data":{"list":[],"total":0,"limit":0}}
GET  /curated-clips/like-clips?q=mine&pageNum=1&pageSize=20     → favorited clips
GET  /project-channels                         → {"data":{"list":[],"total":0}}   (YouTube channels)
GET  /project-playlists                        → {"data":{"list":[],"total":0}}
GET  /orgs/mine/storage-quota                  → 100 GB, used 0
POST /clip-projects/count                      (same as GET count; POST used by widgets)
```

`projectLight` = project minus heavy blobs; **retention is materialized** as `storageStatus: "TEMPORARY"`, `storageExpireAt`, rendered as "N days left to edit". Cards also carry `viewed`, `isPrivate`, `isPurged`, `clipCount`.

Card menu mutations `[BUNDLE]`:

```http
PUT    /clip-projects/<id>                          (rename / pref update)
POST   /clip-projects/<id>/restore                  (undelete)
POST   /clip-projects/<id>/rerun                    {curationPref?, importPref?, …}   (reprocess, refunds/reuses credits)
POST   /clip-projects/<id>/refund                   (refund request)
PUT    /clip-projects/<id>/check-refund-eligibility (eligibility probe, PUT)
POST   /clip-projects/<id>/make-public | /make-private
DELETE /clip-projects/<id>/update-visibility        (sic: DELETE to change visibility)
PUT    /clip-projects/<id>/view                     (mark viewed)
DELETE /clip-projects/<id>                          (soft delete; `isDeleted`)
DELETE /batch-delete                                (bulk; also POST /batch-delete)
```

#### 3.3.2 Project detail (`/clip/<projectId>`) `[OBSERVED]`

Requests fired on load:

```http
GET /clip-projects/<projectId>                                        → full project (see §4.4)
GET /clip-projects/<projectId>/sources                                (404 if not applicable)
GET /source-media-groups?q=findByProjectId&projectId=<id>             → mezzanine media URLs
GET /curated-clips?q=findByProjectIdAndCluster&projectId=<id>&cluster=mud
GET /curated-clips/feedback?q=findByProjectId&projectId=<id>          → {"data":{"list":[],"total":0}}
GET /exportable-clips?projectId=<id>                                  → the 5 rendered clips
GET /engine-clips/<projectId>.<clipId>                                → EDL for the top clip (warm)
GET /post-tasks?projectId=<id>&q=findByProjectId                       → already-scheduled posts
GET /curated-clips/like-clips?q=mine&pageNum=1&pageSize=20
GET /user-guide-use-records                                           → onboarding flags
POST /clip-copilot-tasks/?q=findByProjectId&projectId=<id>            → AI copilot threads
```

UI:

```
[grid|list]  Original clips   [Select] [Filter] [sort ▾] [search 🔍] [more ⋯]
Banner: "Auto headline — added to the first 5 s of your top 10 ranked videos [Disable it]"
Cards (ranked by score desc):
   ┌──────────────┐
   │  preview mp4 │  88  ❤  ⬇  ✎ Edit clip     ← score badge + 3 quick actions
   └──────────────┘
   "Pistol Shrimp: The Tiny Claw That Stuns Fish"
```
Scores observed: **88, 84, 78, 71, 69** for the local-upload project; 4 clips for the YouTube project.

Clicking a card opens a **clip modal** (same route, hash `#<clipId>`):

```
Assign · Favorite it · Dislike        ← feedback (writes curated-clips feedback + like-clips)
88/100  A- Hook · A- Flow · A- Value · A- Trend     ← judge sub-scores rendered as letter grades
LOW-RES PREVIEW  00:00 ─────────────── 00:25        ← <video> 406×720 mp4 from signed CDN
#1  <title>  (inline editable, [regen])            ← regenerate title via cluster job GEN_TITLE
Scene analysis ☐ Transcript only                   ← toggle between AI summary and transcript
<summary paragraph>
[01:42-02:02] <transcript with per-segment timestamps>
[Publish on Social] [Export XML] [Download HD] [Upscale & download]
[Edit clip] [✨ AI tools ▾] [9:16 ▾] [Duplicate]
```

**Clip-level API map**:

```http
GET  /exportable-clips/<projectId>.<clipId>                    → renderPref + screenplay + judgeResult
GET  /exportable-clips/<projectId>.<clipId>?include=editingScript
GET  /exportable-clips/<projectId>.<clipId>/eye-contact/active
POST /exportable-clips/<projectId>.<clipId>/duplicate
PUT  /exportable-clips/<projectId>.<clipId>
POST /exportable-clips/<projectId>.<clipId>/regenerate-captions[?taskId=…]
POST /exportable-clips/<projectId>.<clipId>/regenerate-auto-hook[/<variant>]
POST /exportable-clips/<projectId>.<clipId>/hook-images[/<id>]
POST /exportable-clips/<projectId>.<clipId>/preview-loop
POST /exportable-clips/<projectId>.<clipId>/auto-color[/<variant>]
POST /exportable-clips/<projectId>.<clipId>/auto-zoom[/<variant>]
POST /exportable-clips/<projectId>.<clipId>/eye-contact[/<variant>|/active]
GET  /curated-clips/<projectId>.<clipId>/feedback
POST /curated-clips/like-clips                                  (favorite toggle; body {projectId, clipId, liked})
POST /clip-download-records    {projectId, clipId}              → increments downloadCount
PUT  /clip-export-records      {orgId,userId,idempotentKey,projectId,clipId,type,platform}
POST /clip-export-records/check-first-operation {userId,orgId}  → bool "first ever export"
POST /check-export-operation   {projectClips:[{projectId,clipId}]} → {checkResults:[{permission:true}]}
POST /clip-export-track        {analyticsCtx:{…}}               → 204, analytics only
POST /clip-cleanup-ledger | /clip-cleanup-adoption              → editor "cleanup" attribution
```

`type` enum on export records (observed): `download`, `exportToPr` (Adobe XML). Platform string empty for downloads, otherwise the social platform.

#### 3.3.3 How ranking and virality actually work `[OBSERVED]`

`judgeResult` is the scoring record; the UI shows `curvedScore`:

```jsonc
"score": 88,                       // = round(curvedScore); shown on the card
"judgeResult": {
  "score": 5,                      // raw model score (0-10, integer)
  "curvedScore": 88,               // percentile-ish curve to 0-100 for display
  "hookScore": 8, "hookComment": "The vivid bubble-and-shock-wave premise grabs attention; …",
  "coherenceScore": 8, "coherenceComment": "The sequence clearly explains how the claw creates …",
  "connectionScore": 8, "connectionComment": "The surprising facts make this highly engaging …",
  "trendScore": 7, "trendComment": "… evergreen animal-science clip broad curiosity appeal …",
  "sponsorshipScore": 0
}
```
`rank` (1..N) is assigned server-side by `curvedScore` desc; the UI's `A-/B+` grades are quartiles of each sub-score. Comments are LLM-generated free text (2 sentences, "what works + what to improve") — excellent UX, and trivially copyable for XOclip (per-dimension rationale + one improvement hint).

Also on each clip: `genre` ("Science and technology"), `archId` (`RAW` | `TP` — "TP" = talking-head pipeline variant), `numAiBrollSuggested`, `numAiBrollGenerated`, `eyeContactSummary{has_eye_contact,num_eye_contact_segments,is_talking_head}`, `toolSummary{notApplied:[]}`, `isBonusClip`.

#### 3.3.4 Media playback architecture (important)

**Both.** Pre-rendered MP4s for cards/modal, and a **browser-side WASM compositor over mezzanine media** in the editor.

| Surface | Transport | Container | Notes |
|---|---|---|---|
| Card grid hover | `VIDEO_PREVIEW_-0-25900.mp4` | mp4, 406×720, low-res | preview render, burned-in captions |
| Modal player | same preview mp4 (reused as `<video>`) | mp4 | `LOW-RES PREVIEW` label is literal |
| Editor preview | **WASM AVEditorEngine** + `resize/video.resize.mp4` (1280×720) + `resize/audio.resize.m4a` + `audio.peaks.bin` | progressive mp4 + separate audio + waveform | captions/crops/overlays are **client-side JSON tracks** composited in WASM; frame-accurate seek without re-render |
| Download HD | `VIDEO_FILE_-0-25900.mp4` | mp4 | produced lazily by a `gold` render job on demand |
| Export XML | zip with `result.xml` (xmeml v4), `0_0.mp4`, `1_0.m4a`, `caption/*.webp+gif`, `captions.json`, `caption.srt`, `davinci_caption.srt`, DaVinci tutorial PDF | | FCP7 XML + assets for Premiere/Resolve |

The editor therefore **streams the mezzanine source and overlays a JSON caption/crop model**; only "Download HD" or a social publish forces a server render. That is the single biggest architectural decision to replicate (see §5).

---

### 3.4 Clip Editor & Export

Editor entries:

```
/editor-ux/<projectId>.<clipId>?clipId=<clipId>&clipRank=<n>&editType=normal   ← default
/editor/<projectId>.<clipId>                                                  ← legacy
/clip-editor/<curatedClipId>                                                  ← legacy project-scoped
```

#### 3.4.1 Editor boot calls `[OBSERVED]`

```http
GET /clip-projects/<projectId>
GET /word-libraries?q=mine                         → curse-word + brand-vocab dictionaries
GET /bad-takes/quota                               → {"data":{"freeRemaining":1,"freeLimit":1,"creditEligible":true}}
GET /credit-allowances?q=mine
GET /source-media-groups?q=findByProjectId&projectId=<id>
GET /exportable-clips/<projectId>.<clipId>          → renderPref, screenplay
GET /engine-clips/<projectId>.<clipId>              → full EDL + mediaUriMap
GET /brand-kits?q=mine  /  GET /brand-templates?q=mine
GET /broll-free-quota?lane=editor
GET /auto-sound-effect-tasks?q=recoverable&projectId=<id>&clipId=<id>
GET /fancy-template-presets
GET /exportable-clips/<projectId>.<clipId>/eye-contact/active
POST /client-events                                 (analytics, 202)
```

UI shell:

```
Top bar: [title]  [Undo][Redo]  [Keyboard]  [Save changes (disabled→enabled)]  [Export]  [86]
Canvas:  preview (WASM) + [Background] [ratio ▾] [caption-preset ▾] [Color correction: OFF] [Tracker: OFF]
Transport: [◀ start] [play] [end ▶] [Volume] [Snap Editing] [Merge clips] [Hide timeline]
Transcript pane: [Speech cleanup] [Search in script] [Chapters] [Filter deleted words] [Subtitle export]
Tools rail: AI enhance · Captions · My library · Brand template · B-roll · Hook · Transitions · Text · Graphics · Audio
```

#### 3.4.2 The EDL / timeline JSON (`editingScript`) — full schema `[OBSERVED]`

```jsonc
{
  "tracks": [
    { "id": "track-XXXXXX", "trackType": "KeyFrameTrack",     // video geometry / crops / speaker frames
      "sections": [{
        "id": "section-XXXXXX",
        "sectionDuration": { "sO": 102433, "eO": 128333, "type": "TS" },   // source ms
        "sectionTimeline": { "in": 0, "out": 25900 },                       // timeline ms
        "segments": [{
          "id": "segment-XXXXXX",
          "contentType": "KeyFrameGroup",
          "content": {
            "layoutType": "Fit",                    // Fit | Fill | Split | Three | Four | Screen | Game
            "keyFrameContents": [{
              "id": "keyFrame-XXXXXX",
              "cropAreas": [{"wPct":0.75,"hPct":1,"xPct":0,"yPct":0,"type":"CPct"}],
              "analysisResult": {
                "face": [], "faceV2": [], "peopleV2": [], "fakeFace": [], "fakeFaceCrops": [], "people": [],
                "activeSpeaker": true, "movingSpeaker": "NotDetected",
                "trackingSubjects": {"status":"NotDetected"},
                "docLayoutRegions": [{"pos":{"xPct":-0.065,"yPct":0.009,"wPct":0.935,"hPct":1.009,"type":"CPct"},
                                      "confidence":0.58,"label":"image"}]
              },
              "duration": {"sO":102433,"eO":116099,"type":"TS"},
              "timeline": {"in":0,"out":13666}
            }],
            "duration": {"sO":102433,"eO":116099,"type":"TS"},
            "timeline": {"in":0,"out":13666},
            "id": "content-XXXXXX"
          },
          "duration": {"sO":102433,"eO":116099,"type":"TS"},
          "timeline": {"in":0,"out":13666}
        }],
        "propertiesMap": {
          "segmentBoundaries": [102433, 116099, 128333],
          "shotCuts": { "backend":"TransNetV2","weights":"stock","threshold":0.5,"fps":30,
                        "rangeMs":[102433,128333],
                        "cuts":[{"sourceMs":116099,"frameIdx":3482,"confidence":0.6104}] }
        },
        "sceneId": "S.0"
      }]
    },

    { "id":"track-XXXXXX", "trackType": "CaptionTrack",
      "sections": [{ "segments": [{
        "id":"segment-XXXXXX","contentType":"Caption",
        "content": {
          "textElements": [
            {"id":"text-XXXXXX","text":"This",
             "duration":{"sO":102433,"eO":102650,"type":"TS"},
             "timeline":{"in":0,"out":217},
             "color":2,              // 0 = normal, 1/2 = highlight palette index
             "deleted":false}        // ← word deletion is a flag, not a removal
          ],
          "duration": {"sO":102433,"eO":104090,"type":"TS"},
          "timeline": {"in":0,"out":1657},
          "id":"content-XXXXXX"
        },
        "duration": {...}, "timeline": {...}
      }]}]
    },

    { "trackType":"EmojiTrack", "sections":[{ "segments":[{
        "contentType":"Emoji",
        "content":{"emojiElements":[{
          "id":"emoji-XXXXXX",
          "position":{"type":"CPct","xPct":0,"yPct":-0.7906,"wPct":0.1333,"hPct":0.075},
          "sourceUri":"🦐",                    // emoji char or uploaded image uri
          "followWordId":"text-XXXXXX",        // ← emoji is anchored to a caption word
          "duration":{...},"timeline":{...}}]}}]}] },

    { "trackType":"TextOverlayTrack", "sections":[{ "segments":[{
        "contentType":"TextOverlay",
        "content":{
          "textElements":[{"text":"One ","color":0,"duration":{"type":"TS","sO":0,"eO":5000},
                           "timeline":{"in":0,"out":5000},"id":"text-XXXXXX"}],
          "textOverlayType":"paragraph",
          "textStyle":{"backgroundColor":"#FFFFFF","fontFamily":"Montserrat","fontWeight":"800",
                       "fontColor":"#000000","fontSize":40,"italic":false,"borderRadius":10,
                       "textAlign":"center"},
          "scale":1,"rotation":0,
          "duration":{"sO":0,"eO":5000,"type":"TS"},"timeline":{"in":0,"out":5000}}}]}],
      // section.propertiesMap for the auto-headline overlay:
      // {"isAutoHook":true,"isLottieStyle":true,"isHeadline":true,"headlineWrapPct":…,
      //  "enableUppercase":true,"timelineAnchor":…}
    }],

    { "trackType": "AudioTrack" … },      // present when music/voiceover/SFX added
    { "trackType": "BrollTrack" … },      // present when B-roll added
    { "trackType": "TransitionTrack" … }, // selectedTransitions[]
    { "trackType": "IntroOutroTrack" … }  // intro/outro cards
  ],

  "chapters": [ { "id":"chapter-XXXXXX","title":"Chapter 1",
                  "sections":[ {…mirror of caption sections…} ] } ],
  "captionTrackChapters": {
    "chapters":[{"id":"chapter-XXXXXX","anchor":"text-XXXXXX","order":0,"title":"Chapter 1"}],
    "paragraphs":[{"id":"section-102433-122010","anchor":"text-XXXXXX","order":0}]
  },
  "autoEditResult": { "version":1,
    "tools":{"captions":{"status":"applied"},"autoHeadline":{"status":"applied"}},
    "runId":"<ts>.FP" }
}
```

Key modelling decisions to note:
* **Dual timebase everywhere**: `duration` = source time (`sO`/`eO`, ms), `timeline` = output time (`in`/`out`, ms). Every trim/delete/speed change is a mapping between them.
* **Deletes are flags** (`deleted:true`, `__silence` pseudo-words for silences) — undo is free and non-destructive.
* **Crops are percentages** (`CPct`) in a signed space where `yPct` can be negative.
* **`analysisResult` is embedded per keyframe** (faces, speakers, doc regions, tracking status) — the EDL is self-describing.
* **Chapters are first-class** (caption chapters + timeline chapters) — ready for YouTube chapters/description generation.

#### 3.4.3 Mutation model: how edits are persisted `[OBSERVED]`

There is **no PATCH per caption word and no debounced autosave**. The editor holds the EDL in memory (WASM), marks a dirty flag (`Save changes` becomes enabled), and on **Save** it fires exactly two writes:

```http
1) ⟶ POST /editor-history-records
   {
     "projectId":"P<projectA>",
     "clipId":"<clipA>",
     "contents": {
       "version":"v1.1.0",
       "baseline":"diff-chain",
       "diffs":"<gzip+base64 diff chain>",     // the incremental change
       "props":"<gzip+base64 props>",          // render props snapshot
       "before":"<gzip+base64 full prior EDL>" // full pre-image for undo/restore
     }
   }
   ⟵ 201

2) ⟶ POST /engine-clips/<projectId>.<clipId>/save-and-render
   {
     "targets": ["VIDEO_PREVIEW", "VIDEO_FILE"],
     "via": "<editor surface id>",
     "clipBody": {
       "editingScript": { …full EDL as in 3.4.2… },
       "renderPreferenceOverride": { …full renderPref incl. font, captionAnimation,
          highlightColor, speakersColor, faceDetectFps, emojiStyle, brandTemplateId… },
       "captionLayer": 1
     }
   }
   ⟵ 200 { } → kicks off gold render job(s) for the listed targets
```

Diff chain semantics: `v1.1.0` + `baseline: "diff-chain"` means each history record stores a chain of applied diffs plus a `before` pre-image; `POST /editor-history-records/checkpoints` creates a named checkpoint and `POST /editor-history-records/query-file-names` + `GET /editor-history-records?q=findByName&name=<name>` restore them. This is **CTO-grade undo** (versioned, restorable, cheap) and worth copying.

Related editor endpoints seen/templated:

```http
POST /engine-clips/<projectId>.<clipId>/save-and-render
GET  /engine-clips/<projectId>.<clipId>/refine
PUT  /engine-clips/<projectId>.<clipId>
POST /engine-clips/<projectId>.<clipId>/render      {"target":"VIDEO_PREVIEW"|"VIDEO_FILE"|"ADOBE_XML"}
GET  /engine-clips/<projectId>/render
POST /cluster-jobs                                  {"jobType":"GEN_TITLE","data":{…}}
GET  /cluster-jobs/<jobId>
POST /editor-history-records/checkpoints
POST /analysis/cache?path=<gcs path>                (face/scene analysis memoization)
GET  /analysis/cache?path=<gcs path>
POST /auto-sound-effect-tasks  | GET /auto-sound-effect-tasks/<id>/consume
POST /brolls/generate | /brolls/plan | /brolls/sign-url | GET /brolls/styles
POST /dub-clip-tasks | POST /voice-overs | GET /voice-enhancement
POST /screen-overlay-assets | POST /motion-template-offers/…
POST /clip-copilot-tasks                             (AI Producer-style chat edits)
```

#### 3.4.4 Export paths `[OBSERVED]`

| Export | Flow |
|---|---|
| **Download HD** | trial watermark gate → `POST /check-export-operation` → `POST /clip-export-records/check-first-operation` → `PUT /clip-export-records {type:"download"}` → `POST /clip-export-track` (204) → `POST /clip-download-records` → browser downloads `VIDEO_FILE_-0-<dur>.mp4` from signed CDN |
| **Export XML (Premiere/Resolve)** | same gate → `POST /engine-clips/<id>/render {"target":"ADOBE_XML"}` → poll `GET /cluster-jobs/gold:CR.<id>:<ts>.CR/progress` → zip download |
| **Upscale & download** | `POST /video-upscaling-tasks` (+ `/probe-youtube`, `/rejections`, `/q=listByOrg`) — async, credit-metered |
| **Publish** | `POST /post-tasks` or `POST /publish-schedules` (see §3.6) |
| **Duplicate** | `POST /exportable-clips/<id>/duplicate` |

**XML export contents** (34-entry zip, 37 MB for a 26 s clip):

```
<Clip Title>/result.xml                  FCP7 xmeml v4 — <sequence> 1080×1920 @30fps NDF, <clipitem> with
                                         <filter> "Basic Motion" transforms, crop/scale params,
                                         audio track, timecode 00:00:00:00
<Clip Title>/0_0.mp4                     the rendered clip video (single source file)
<Clip Title>/1_0.m4a                     extracted audio
<Clip Title>/caption/{0..16}.webp|.gif   caption phrase stills + animations (for overlay track)
<Clip Title>/captions.json               {version:2, clipFullId, videoInfo{width,height,frameRate},
                                          captionPref{…}, phrases:[{index,file,seg{id,position,scale,uri}}]}
<Clip Title>/caption.srt                 caption track
<Clip Title>/davinci_caption.srt         DaVinci-specific variant
<Clip Title>/Tutorial_Import to DaVinci Resolve/…FAQ.pdf
```

This is exactly the shape XOclip should emit: **FCP7 XML + per-phrase caption assets + captions.json** — no proprietary format, imports in both NLEs.

#### 3.4.5b AI-tool endpoints callable from the editor (templated `[BUNDLE]`)

The editor's tool rail maps to these clip-scoped endpoints (all take `<projectId>.<clipId>`):

| Tool | Endpoint(s) | Async? | Metered by |
|---|---|---|---|
| AI enhance (audio) | `GET /voice-enhancement?<clip>` → `POST /voice-enhancement` | job + poll | `credit-allowances.useCase=ai_speech_enhancement` (3 cr / 30 s) |
| Captions | `POST /exportable-clips/<id>/regenerate-captions[?taskId=]` | job + poll | included |
| B-roll | `POST /brolls/generate` → `GET /brolls?q=findByTaskId` | job + poll | `ai_stock_broll` (1 cr / 60 s) + free pool 3 |
| Hook | `POST /exportable-clips/<id>/regenerate-auto-hook` | job + poll | `ai_viral_hook` (2 cr / item) |
| Transitions | `PUT /exportable-clips/<id>` with `renderPref.selectedTransitions[]` | sync | plan flag |
| Text / Graphics | `POST /screen-overlay-assets`, `GET /motion-template-offers/library-templates` | sync | plan flag |
| Audio / music | `GET /musics`, `POST /auto-sound-effect-tasks` | sync/job | `ai_sfx_auto` (7 cr / 60 s) |
| Auto SFX | `POST /auto-sound-effect-tasks` → `GET /auto-sound-effect-tasks?q=recoverable` | job + poll | `ai_sfx_auto` |
| Eye contact | `POST /exportable-clips/<id>/eye-contact` / `GET …/eye-contact/active` | job | Pro flag |
| Auto color / zoom | `POST /exportable-clips/<id>/auto-color` `/auto-zoom` | job | Pro flag |
| Upscale | `POST /video-upscaling-tasks` (+ `/probe-youtube`) | job | `AiUpscale` |
| Dub / translate | `POST /dub-clip-tasks` (`?q=clipInfo&projectId&clipId`) | job | `VideoDubbing` |
| Voiceover | `POST /voice-overs` | job | `VoiceClone` |
| Speech cleanup | `PATCH /editor`-style via `save-and-render` (delete-word flags) | sync (client) | `FillerWordSilenceRemoval` |
| Bad takes | `POST /bad-takes/{id}/detect`, `GET /bad-takes/quota` | job | free 1 + credits |

#### 3.4.5 Editor render/latency behaviour `[OBSERVED]`

* Editor open → interactive in ~6–9 s (WASM+gzip fonts dominate: `AVEditorEngine…wasm.gz` fetched in multiple 206 ranges, fonts `.tar.gz` unzipped into `/usr/share/fonts` via Emscripten FS).
* Caption preset switch → local re-layout only (`OnDiffRenderPlan end cost time: 1387 ms`) and a Lottie template fetch; **no server round-trip**.
* Save → `editor-history-records` (≈1 s) then `save-and-render` (≈1 s) → background render ~**40 s** for a 26 s clip on the `gold` cluster (21:36:48 queued → 21:37:27 concluded).
* Export XML is produced by the same render job but the zip is packaged after `CONCLUDED` (download arrived ~6 s later).

---

### 3.5 Brand Kit & Asset Library

There are **two different concepts** with confusingly similar names (documented by OpusClip itself):

* **Brand Template** (`/brand-templates`) — *render* preset: aspect ratio, layouts, caption style/animation/font/colors, overlays, intro/outro, auto-transitions, AI emoji. **Per-project selectable**; up to 4 per plan.
* **Brand Kit** (`/brand-kits`, labelled **"Asset library"** in the nav) — *asset* container: uploaded media (images/video/audio, incl. alpha channel), custom fonts, brand vocabulary (proper nouns), curse-word lists. Centralised on Pro+ (`CentralizedBrandKit` pack).

#### 3.5.1 Brand Templates `[OBSERVED]` `[BUNDLE]`

```http
GET  /brand-templates?q=mine            → [ {templateId, name, preferences{…}, …} ]
GET  /fancy-template-presets            → 40+ preset templates, each with preview assets
GET  /brand-templates/<templateId>
POST /brand-templates                   (create; body = template definition, see below)
POST /brand-templates/<id>              (update)
PUT  /brand-templates/<id>/versions     (version bump / publish)
DELETE /brand-templates/<id>/restore    (soft delete/restore)
GET  /brand-template-migrations | POST /brand-template-migrations | DELETE …   (v1→v2 migration)
POST /seed-legacy-templates | POST /clear-seeded-templates
POST /campaign-brand-templates/<id>
```

Preset template shape (`GET /fancy-template-presets`, one entry):

```jsonc
{
  "presetId":"preset-fancy-Karaoke","templateId":"preset-fancy-Karaoke","name":"Karaoke",
  "gifUrl":"https://public.cdn.opus.pro/clip-web/images/fancy-template-thumbnails/preset-fancy-Karaoke-preview.png",
  "imgUrl":"…/preset-fancy-Karaoke.png",
  "videoUrl":"https://public.cdn.opus.pro/clip-web/videos/fancy-template-thumbnails/Karaoke-transcode.mp4",
  "riveUrl":"https://public.cdn.opus.pro/clip-web/images/fancy-template-thumbnails/rive/karaoke.riv",
  "preferences": {
    "enableAutoLayout":false,"enableFillLayout":true,"enableFitLayout":true,
    "fitLayoutCropRatio":"4:3","enableSplitLayout":true,"enableThreeLayout":true,
    "enableFourLayout":true,"enableScreenLayout":true,"enableGameLayout":null,
    "enableVisualHook":false,"enableWatermark":false,"enableCrop":true,
    "layoutAspectRatio":"portrait",
    "enableCaption":true,"enableCaptionAnimation":true,
    "captionAnimation":{"name":"word-level_karaoke_fill-pop","highlightColor":"#04f827"},
    "captionStyle":"","captionPosition":"auto",
    "enableHighlight":true,"enableEmoji":false,"emojiStyle":null,"enableUppercase":true,
    "highlightColor":{"primary":"#04f827","secondary":"#FFFD03"},
    "font":{"size":"Large","numericalSize":40,"color":"#ffffff",
            "stroke":{"enabled":true,"color":"#000000","width":8},
            "style":["900"],"textDecoration":"","family":"Montserrat",
            "shadow":{"enabled":true,"color":"#000000","x":2,"y":2,"blur":2}},
    "screenOverlay":null,"screenOverlays":[],"screenOverlayFileId":null,
    "enableBroll":null,"sceneDetThresh":3,"reduceFakeFace":true
  }
}
```
Presets are exposed by `preset-fancy-<Name>` IDs and are directly usable as `brandTemplateId` in project creation — a clean, shareable template contract. Note the **Rive** runtime (`.riv`) used for animated template previews.

Brand-template editor (`/brand-templates`) controls → data keys (`[OBSERVED]` DOM + `preferences`):

```
Clip layout settings: Aspect ratio (9:16 | 1:1 | 16:9 | 4:5)
  Applicable auto layout: Fill · Fit · Split · ScreenShare · Gameplay · Three · Four
  Fit layout crop aspect ratio: Original | 4:3 | 1:1
Caption: Select a preset · Caption lines per page (One|Two|Three) · Position (Auto|Top|Middle|Bottom)
  Animation (None|Bounce|Underline|Box|Pop|Scale|Slide left|Slide up|Seamless bounce|
             Highlighter box|Blur switch|Baby earthquake|Glitch infinite zoom|Focus|Blur in|
             With backdrop|Soft landing|Baby steps|Grow|Breathe)
  Amplified word's color (#hex) · Font (family) · Weight (Black…) · Size (px) · Font case (Uppercase|As typed)
  Font stroke (#hex, thickness) · Font shadows (#hex, x, y, blur)
  AI keywords highlighter (primary/secondary #hex)
Overlay (logo, CTA): "Choose file"
Intro/outro: Upload intro · Upload outro
AI emojis  ·  Auto transitions (e.g. Flash black)
```

#### 3.5.2 Asset Library (`/brand-kits`) `[OBSERVED]`

```
Asset library            0.00 GB / 100 GB
Censored words list (Beta)  [+ Add my list]      ← Curse words (Default) · word libraries
Brand vocabulary (0/30) (Beta) [+ Add proper nouns]
Fonts (0/2)               [Upload font] / drag-drop
Media  All | Images | Videos | Audio            [Upload video/image/audio] / drag-drop
```

```http
GET  /brand-kits?q=mine                                  → {} (empty org)
GET  /brand-kits?q=mine&type=CustomizedFont
GET  /brand-kits?q=findByIds&resourceIds=<csv>
POST /brand-kits            {type:"UploadMedia"|"CustomizedFont", resourceId, name, extension,
                             extra:{duration} | extra:{fontFamily,fontWeight,fontSubfamily,italic}}
GET  /brand-kits/delete-by-resource-id | DELETE /brand-kits/delete-by-resource-id
GET  /brand-kit-definitions?q=mine
⟵ 200 {"orgId":"org_…","kits":[],"unavailableKits":[],"canWrite":true,"canCreate":true,
        "canDelete":false,"quota":{"limit":2,"used":0},"page":1,"pageSize":100,
        "total":0,"libraryRevision":0}
GET  /brand-kit-definitions/<id>/versions/<version>
POST /brand-kits/<…>  ; POST /upload-links-v2 (usecase "UploadMedia" | "CustomizedFont")
GET  /word-libraries?q=mine  | GET /word-libraries/<id> | DELETE /word-libraries/<id>/append-words
GET  /proper-nouns?q=self | POST /proper-nouns/add-self | POST /proper-nouns/delete-self
GET  /proper-nouns/update-self
GET  /musics | GET /musics?q=findByIds&ids=… | PUT /musics/suppliers
GET  /audio-imports
GET  /org-assets/custom-lottie-animations
GET  /orgs/mine/storage-quota
```

**Upload-inside-brand-kit pipeline** (`[BUNDLE]`, verified contract):

```
1. POST /upload-links-v2 {usecase:"UploadMedia"|"CustomizedFont", extension, size(MB), duration?}
2. PUT <signed GCS url>  (browser direct)
3. POST /brand-kits {type, resourceId: uploadId, name, extension, extra}
   ↳ client validates response identity: response.orgId === current orgId && response.resourceId === uploadId
     (else throws "Brand Kit uploaded media response identity mismatch")   ← a real race guard, copy it
```

Storage quota is **org-level** (`StorageQuota` in MB; 102 400 = 100 GB) with per-asset `storageUsed`. No per-asset expiration observed (unlike projects, which are `TEMPORARY`).

#### 3.5.3 Provenance note

`brandKitRevision` exists on the org object, and `brand-kit-definitions/<id>/versions/<n>` gives versioned kits — so a project can pin the exact asset version it rendered with. `[INFERRED]` from field names.

---

### 3.6 Post Section (Calendar, Analytics & Social Media Integrations)

#### 3.6.1 Social accounts

UI: sidebar **Social accounts** (modal, no route); empty state = "Social account connections / All platforms / [Add account]".

Supported platforms in the picker `[OBSERVED]`:

```
YouTube (Channel) · TikTok (Feed or Inbox) · Instagram (Business or creator) · Facebook (Page) ·
X (Profile) · LinkedIn (Personal page or profile) · Pinterest (Pro) · Threads (Pro) · Bluesky (Pro)
```
Backend enums (`[OBSERVED]` feature packs + `[DOCS]`): `YOUTUBE, TIKTOK_USER, TIKTOK_BUSINESS, INSTAGRAM_BUSINESS, FACEBOOK, FACEBOOK_PAGE, LINKEDIN, TWITTER, SNAP, DAILYMOTION, BLUESKY, PINTEREST, THREADS, GDRIVE (source only), VIMEO/ZOOM/RUMBLE/STREAM_YARD/LOCAL_FILE (import only)`.

```http
GET  /social-accounts?q=mine                       → {"data":[]}
GET  /social-accounts/health-check?q=mine          → {"data":{"orgSocialAccount":[]}}   // token health
POST /social-accounts/generate-oauth-url           → {url} for the chosen platform
POST /social-accounts/select-sub-accounts          (FB pages / IG business / LinkedIn orgs)
DELETE /social-accounts                          (disconnect; body identifies account)
GET  /social-accounts/<id>/pinterest-boards?<params>
POST /social-accounts/health-check                (manual re-check)
POST /connect-completions | /oauth-connections | /oauth-connections/authorization-sessions
GET  /oauth-connections?q=mine&sourcePlatform=GDRIVE&needAccessToken=true
POST /oauth-connections?q=mine&sourcePlatform=GDRIVE&needAccessToken=true
GET  /oauth-authorize
GET  /v1/connected-accounts/connect | POST /v1/connected-accounts/complete   (v1 compat)
```

Account limits are enforced by the `SocialAccount` pack: **Pro/Max 6 (cap 12)**, Starter 6, Trial 6 (but only 1 platform is `isOn` for scheduling). `SocialMediaPlatform` vs `SocialMediaPublish` vs `SocialMediaScheduler` are **three separate packs** — you can connect a platform but not be allowed to schedule to it.

#### 3.6.2 Calendar / Scheduler

```http
GET  /post-tasks?endAt=<iso>&q=findByPeriodPage&size=1000&startAt=<iso>     ← the calendar query
GET  /post-tasks?projectId=<id>&q=findByProjectId
GET  /post-tasks?q=findByPostIds&postIds=<csv>
GET  /publish-schedules?startAt=<iso>&endAt=<iso>
POST /publish-schedules                    (create schedule)
POST /publish-schedules?q=<query>          (variant)
DELETE /publish-schedules?<query>
GET  /post-tasks/long-video-quotas/<subAccountId>?<params>
POST /post-tasks/long-video-sources  |  POST /post-tasks/long-video-sources/<id>
POST /social-copy | POST /social-copy/prompt            ← AI caption/hashtag generation
GET  /hashtags
GET  /project?scope=internal&q=me&page=1&pageSize=1     ← "which accounts do I have" probe
GET  /plan-social-upload-links                           (PlanSocial ingest path)
POST /post/plansocial | GET /post/callback | POST /post/blueskyOauthCallback
```

Documented schedule/publish body (`[DOCS]`, mirrors the bundle):

```jsonc
POST /publish-schedules
{
  "projectId":"P0000000demo",
  "clipId":"qU3iVMSO77",              // BARE clip id (not "project.clip")
  "postAccountId":"postAccountId_xxx1",
  "subAccountId":"subAccountId_xxx1", // FB page / IG business / LinkedIn org
  "publishAt":"2026-03-01T16:00:00.000Z",   // UTC ISO
  "postDetail":{
    "title":"My Daughter's Creepy 3 AM Visitor",
    "mediaType":"video",
    "custom":{"description":"…captions #hashtags…","privacy":"public"|"private"|"unlisted"}
  }
}
⟵ 201 {"data":{"scheduleId":"…"}}

POST /post-tasks          // instant publish; same body minus publishAt
⟵ 201 {"data":{"postId":"…"}}

POST /social-copy-jobs    {projectId, clipId, postAccountId, subAccountId, customStyle?, bypassCache?}
⟵ {"data":{"jobId":"…"}}
GET  /social-copy-jobs/<jobId>      → status COMPLETED + generated title/description/hashtags
```

```
Calendar UI: month grid (Nov 29 – Jan 2 range fetched), per-day dots for scheduled posts,
             "Schedule post" + "Upload local video" CTAs, timezone chip "GMT+01".
Bulk scheduling: "Select" mode on a project → multi-clip → Schedule; `BulkScheduler` pack gates it.
```

**Quotas / rate limits** (`[DOCS]` + pack): 500 posts / rolling 24 h per workspace; `POST /social-copy-jobs`, `/post-tasks`, `/publish-schedules` each **1 req/s**; X (Twitter) posts cost **3 credits each per account**. `PlanSocialMediaPost` pack = 3 posts on Trial.

#### 3.6.3 Analytics

`/analytics` is gated: on this tier it renders **"Coming soon — Data reflects your YouTube & TikTok accounts connected to OpusClip"**, with a `Last 7 days` range control (`27 Nov 2026 – 3 Dec 2026`) and a single "Account views" tile. No data endpoints fire (accounts list empty).

Metric endpoints exist but are **stubbed/500** at this tier `[OBSERVED]`:

```http
GET /member-activity-metrics   → 500
GET /export-metrics            → 500
GET /credit-usage-metrics      → 500
GET /activity-trend-metrics    → 500
GET /active-user-metrics       → 500
GET /compose-analytics         → 404
```
So analytics is currently **YouTube/TikTok-only, account-level, 7-day rolling**, with no per-clip performance, no cohort, no paid/organic split. This is a **very large gap** for XOclip (§5).

#### 3.6.4 Campaigns & teams (adjacent surfaces)

```http
GET  /campaigns?q=joined | GET /campaigns/<id> | GET /campaigns/<id>/close
POST /campaigns | /campaign-sources/<id>/imports | /campaign-sources/<id>/external-source-url
GET  /campaign-sources/<id> | DELETE /campaigns/<id>/sources
GET  /orgs?q=mine            → org + member page
GET  /org-members            → 400 without query ("Invalid query param: undefined"); use /orgs
POST /org-invitations        → {"inviteLink":"https://clip.opus.pro/team/invitation/<code>","inviteCode":"…","expireAt":+14d}
GET  /join/<invitationCode>  (accept page)
POST /orgs | POST /disband-mine | POST /quit-mine | GET /empty-org
GET  /sso-orgs?domains=<csv> | POST /sso-admins | GET /domain-whitelists
POST /role-assignments (roles: roleIds[] + roleStrategies[])
GET  /affiliates | POST /affiliates/bind
```

Note `/org-members` requires a query and returns `400 {"errorMessage":"Invalid query param: undefined"}` — an inconsistent API surface that a new product should not repeat.

---

### 3.7 API Access & Developer Surface

#### 3.7.1 The dashboard "API Access" dialog `[OBSERVED]`

```
Save your key  (Beta)
"Please save your secret key in a safe place… It is only visible to account owners, team
 members will not be able to access it."
[sk-…  (secret shown once)  ][Copy]
Your API access limits
  • Monthly credit cap: 15h / 900 credits, per workspace
  • Max concurrent projects: 10
  • Minimum 10 credits per project
[Need higher limits? Contact us]
[Rotate key]                    [Documentation]  [Done]
```
The key modal is opened on first visit (it **creates** a key immediately on open — `POST /api-keys` `{orgId}`):

```http
POST /api-keys            {"orgId":"org_…"}   ⟵ 201 {"id":"…","orgId":"…","secretKey":"sk-…",
                                               "createdAt":"…","updatedAt":"…","isActive":true}
GET  /api-keys?q=findByOrgId&orgId=<orgId>    ⟵ 200 {"data":[{"id","orgId","secretKey","createdAt",
                                               "updatedAt","isActive"}]}   // ← returns the SECRET again
POST /api-keys/<id>/revoke
```
> ⚠️ The list endpoint returns the **full secret key in plaintext on every read**, not just on creation. That is a genuine security-design weakness to *not* copy (XOclip should store only a hash + prefix, show once).

#### 3.7.2 Public API contract `[DOCS]` + `[OBSERVED]` parity

Base: `https://api.opus.pro/api`. Auth: `Authorization: Bearer <sk-…>` (API key, not JWT) + optional `x-opus-org-id` when the user belongs to multiple orgs.

| Endpoint | Method | Notes |
|---|---|---|
| `/clip-projects` | POST | create project (same body as §3.2.4); response = project representation |
| `/clip-projects/{id}` | GET | project + stage |
| `/clip-projects/{projectId}/update-visibility` | POST | share project |
| `/exportable-clips?q=findByProjectId&projectId=` | GET | clip list (`pageNum` 1-based, `pageSize`) |
| `/exportable-clips?q=findByCollectionId&collectionId=` | GET | |
| `/transcripts?q=findByProjectId&projectId=` | GET | `[{id,start,end,text,words:[{word,start,end}]}]` per source |
| `/upload-links-v2` | POST | presigned GCS resumable session (v1 `/upload-links` deprecated **2026-12-24**) |
| `/brand-templates?q=mine` | GET | template catalog incl. presets |
| `/collections` | POST/GET | create / list |
| `/collection-contents` | POST/DELETE | add / remove by condition |
| `/collections/{id}/export` | POST | export collection |
| `/censor-jobs` | POST | profanity censor job → `/censor-jobs/{id}` poll |
| `/generative-jobs` | POST | thumbnail jobs (`GET /generative-jobs/{jobId}`) |
| `/social-accounts` | GET | connected accounts |
| `/social-copy-jobs` | POST | AI copy generation → poll GET |
| `/post-tasks` | POST | instant publish |
| `/publish-schedules` | POST/DELETE | schedule / cancel |
| `/oauth-authorize` | POST | OAuth for social connect (API flow) |
| `/api/media/…` | — | media proxy (bundle only) |

#### 3.7.3 Rate limits, caps and concurrency `[DOCS]` (authoritative)

| Rule | Value | Error |
|---|---|---|
| Core project/clip APIs | **30 req/min per API key** | `429` |
| `GET /social-accounts` | 10 req/s | 429 |
| `POST /social-copy-jobs`, `/post-tasks`, `/publish-schedules`, `DELETE /publish-schedules/{id}` | 1 req/s | 429 |
| `GET /social-copy-jobs/{id}` | 10 req/s | 429 |
| Monthly API cap (Pro Beta/Max) | **15 h / 900 credits per workspace / calendar month** | **`403`** (deliberately not 429 so agents don't retry) with `{"code":"API_MONTHLY_CAP_REACHED","reset_at":"<iso>","upgrade_url":"…"}` |
| Concurrent projects (API) | Pro/Max **4**; Business **50**; (dashboard dialog says 10 for this account) | `429` + header `X-Cap-Reason: concurrent` |
| Workspace posting limit | **500 posts / rolling 24 h** | — |
| Per-project minimum (API only) | **10 credits** (~10 min); web app exempt | — |
| Video limits | max **10 h**, **30 GB** | — |
| Storage | default project expiry **30 days**; auto-save moves to storage | — |
| X/Twitter posts | **3 credits per post per account** | — |

> Notable inconsistency: the dashboard modal advertises **10 concurrent projects**, while the public docs say **4** for Pro/Max. The pack `ProcessingQueue` (`PRO|STARTER|TRIAL|FREE|ESSENTIAL`) is what really controls queue class.

#### 3.7.4 Webhooks `[DOCS]`

* Configured **per project** via `conclusionActions`, not a global webhook registry. There is **no** `/webhooks` CRUD endpoint (unlike Stripe-style products).
* Event types: effectively one — *project concluded* (the project representation), with `notifyFailure` toggling failure delivery. No `clip.created`, no `post.published` events.
* Verification: `HMAC-SHA256(secretKey, rawBody + X-Opus-Salt)` compared to `X-Opus-Signature`; `X-Opus-Timestamp` for freshness (not signed); replay protection left to the consumer (dedupe on salt/signature).
* Signing key = **first API key created** for the org — rotating keys silently breaks webhook verification (documented caveat).

#### 3.7.5 LLM/agent surfaces (strategic) `[OBSERVED]` `[DOCS]`

* **OpusClip MCP** is live (announced in the What's-new carousel): "Clip & edit your videos directly from any LLM agent".
* `/api-reference/agent-setup`, `/api-reference/claude-connector`, `/api-reference/sign-in-with-chatgpt`, `/api-reference/skill` in the public docs → first-class **agent distribution** (ChatGPT app, Claude connector, MCP).
* `/mini-app/launch` + `POST /auth/mini-app-token` in the app bundle → embedded mini-app inside an LLM host.
* **Agent Opus** (`agent.opus.pro`) and **AI Producer** (`producer.opus.pro`) are separately deployed products sharing the account/session. `isAgentOpus` appears on credit consumption records.

This is the most important competitive axis in the current market: OpusClip is turning the clipper into a **tool call** for agents, not just a web app.

---

### 3.8 Sub-tools & secondary surfaces (for completeness)

* **22 single-purpose tools** under `/tools/*` (converters, compressors, transcript maker, thumbnail maker, generators). Each has a `/[jobId]` result page and typically hits `POST /generative-jobs` or `POST /video-upscaling-tasks` style async jobs; `POST /grant-free-tool-credential` issues a free tool quota.
* **OpusSearch**: `/search`, `/search/results`, `/search/indexing`, `/search/onboarding` → `GET /searchable-clips?pageSize&page&q=findByQuery`, `/searchable-projects?query&pageSize&page&q=findByProjectTitle`, `/searchable-collections?q=findByCollectionName&query=…`, `/search-phrases`, `/initial-indexing-jobs?q=mine`. This is a **semantic index over transcripts and clips** — a whole search product bolted onto the clipper.
* **Live**: `/live/control-room`, `POST /live-channels`, `GET /live-channels/<id>/playlist.m3u8`, `GET /live-clips?q=mine&channelId=` → HLS-based live clipping (Twitch/YouTube live).
* **Auto-import**: per-platform channels/playlists (`/auto-import`, `/auto-import-collections`, `/importable-youtube-playlists`, `/auto-import/check-youtube-owner`, `/auto-import/add-playlist-from-url`, `/auto-import/set-config`).
* **Dub/translate/upscale/eye-contact/voice**: `POST /dub-clip-tasks`, `/translate-dub-v2`, `/video-upscaling-tasks`, `/voice-overs`, `/voice-enhancement`, `/eye-contact` (clip sub-resource).
* **B-roll**: `POST /brolls/generate|plan|sign-url`, `GET /brolls/styles`, `GET /broll-free-quota`, `GET /broll-generations?projectId&clipId`, `POST /broll-deleted-moments`.
* **Music**: `GET /musics`, `GET /musics?q=findByIds`, `PUT /musics/suppliers`, `/musics/library-metadata`.
* **Feedback/QA**: `/feedback-survey-responses`, `/feedback-popup-quota`, `/feedback-popup-histories`, `/dog-events` (product telemetry), `/report-feedback-popup-event`.

---

## 4. Inferred Database Schema & Entity Relationships

> **Status:** `[INFERRED]` from field names, IDs, query names (`q=findBy…`) and endpoint relations. Mongo-style `_id`s appear as 24-hex (`<objectId>`), plus prefixed business IDs (`user_…`, `org_…`, `P…`, `UPL_…`, `YT_…`, `CR.…`, `FP.…`, `session_…`, `client_…`). Mixing suggests **Postgres for identity/orgs** (WorkOS-synced) and **MongoDB for content** (projects/clips/EDLs), which is a very common shape at this scale.

### 4.1 Identity & tenancy

```
User ────────────────< OrgMember >──────────────── Org
 │  user_<ulid>          (roleIds[],               │ org_<id>
 │  loginId              status, joinedAt)         │  planTier, plan, seats, isSingle
 │  email(verified)                                 │  brandKitRevision, ssoOrgId, parentOrgId
 │  name/nickname/picture                          │  whiteListDomain[], autoLogoutSeconds
 │  appleAccountToken                              │
 │                                                 └──< OrgInvitation (code, inviteLink, expireAt)
 ├──< LoginUser (lang, browserLang, terminal, ftu)  │
 ├──< CreditAllowance (per useCase, price, resetAt) │
 ├──< Session (WorkOS session_…, sid, jti)          │
 └──< ImpersonationLog                              │
                                                    └──< Role (roleIds, roleStrategies)
```
* `userOrgs[]` in bootstrap proves **many-to-many** users↔orgs with per-org `status` and `permissions[]`.
* `org.isSingle` distinguishes personal workspace vs team.
* `Org.configs[]` = per-org key/value config (`enableCompetitionWatermark`).

### 4.2 Credits (double-entry, frozen/settled)

```
Credit (pool)                         OrgCreditTxn (ledger)              CreditConsumptionRecord
 ├ id, creditId (Mongo _id)           ├ projectId, clipId                ├ title, projectId
 ├ userId, orgId                      ├ creditChange (+/-)               ├ creditChange (positive)
 ├ type: TrialTime|Pack|Topup|Bonus   ├ creditChangeType: minus|plus     ├ useCase: ClipProject|…
 ├ source: OpusClipSignup|…           ├ useCase                          ├ status: SUCCESS|FAILED|CANCELED
 ├ sourceId                           ├ createdAt, isCanceled            ├ idempotencyId
 ├ target: ClipEngine|…               └ jumpUrl                          ├ source: ClipEngine
 ├ credit, creditAvailable, creditFrozen                                 └ isAgentOpus
 ├ originalAmount, expireAt
 ├ isActive, deactiveReason
 └ metadata{signupMarketTier}
                                                      CreditAllowance
                                                       ├ useCase (ai_speech_enhancement|ai_stock_broll|
                                                       │   ai_sfx_auto|ai_viral_hook|…)
                                                       ├ freeLimit/freeUsed/freeRemaining
                                                       ├ resetAt + timeZone
                                                       └ price{meter:seconds|items, unitSize,
                                                              creditsPerUnit, freeRunMaxUnits, subsidyBelow}

Consumption (settlement link)  ──  CreditConsumptionSettlement
  {projectId, clipId, useCase, expected, actual, frozenAt, settledAt, idempotencyKey}
```
Invariants implied by the API:
1. `creditAvailable = credit − Σ active freezes − Σ settled`.
2. Every consumption is keyed by `idempotencyId = projectId` ⇒ **retries cannot double-charge**.
3. `expireAt` is evaluated lazily; expired pools are deactivated (`isActive:false`, `deactiveReason`).
4. `CreditTopup` objects link Stripe `priceId` + `paymentIntent`.

### 4.3 Projects

```
ClipProject ──────────────────────────────────────────────────────────────
 id (= projectId) "P<9 chars>"
 userId, orgId
 sourcePlatform: YOUTUBE|UPLOADED|GOOGLE_DRIVE|VIMEO|ZOOM|STREAM_YARD|RUMBLE|TWITCH|…
 sourceId:  "YT_<videoId>" | "UPL_<id>" | gdrive file id
 sourceUri
 sourceInfo: {type, videoId, title, thumbnailUrl, durationMs, videoLang, wordsPerMinute,
              videoGenreData{detectedGenre{genre,subgenre,deliveryStyle}},
              channelInfo, playlistInfo[], publishAt, airStartAt, airEndAt, isHdr}
 sourceInfoList[]           // multi-source projects
 title, model: ClipBasic|ClipAnything
 stage: QUEUED|…|COMPLETE|FAILED|PARTIAL|STALLED
 error, stallCount, workerUrl, ip, ipCountry
 productTier: FREE|STARTER|PRO|MAX|TRIAL|ENTERPRISE
 curationPref: {model, clipDurations[][], skipSlicing, skipCurate, genre, customPrompt,
                enableAutoHook, disableJudgeModel, disableSwitchModel, countScaler, range}
 renderPref:   {... full renderPref (see 3.2.4) ...}
 importPref:   {hasScreenplay, enableUnifiedGenre, asrBackend{transcribeName,model},
                inputGenres[], detectGenre, detectSubgenre}
 cluster: "mud"|…            clusterJobId: "FP.<projectId>:<ts>.FP"
 storageStatus: TEMPORARY|SAVED   storageClass: STANDARD|…   storageSize (bytes)
 storageExpireAt, storageClassUpdatedAt
 viewed, isPrivate, isDeleted, isPurged, visibility: DEFAULT|PUBLIC|PRIVATE
 labels[], utm{}, conclusionActions[{type:EMAIL|WEBHOOK, notifyFailure, email|url}]
 refundStatus, dubbingOptions, upscaleOptions
 transcriptTxtUrl, transcriptSrtUrl            // signed artifacts
 clipCount
 createdAt, updatedAt
```

Relations:

```
ClipProject 1─< SourceMediaGroup   (per source; resize/video, resize/audio, audio.peaks, transcript)
            1─< CuratedClip       (pre-render curation: id 10 chars, archId RAW|TP, sources[{offsetStartMs…}])
            1─< EngineClip        (rendered/editable clip = projectId.curationId)
            1─< ExportableClip    (exportable-clips.json projection + renderPref duplicate)
            1─< SourceVideo       (metadata + preview frames)
            1─< Transcript        (array per source)
            1─< PostTask / PublishSchedule
            1─< ClipExportRecord, ClipDownloadRecord, ClipCleanupLedger
            1─< BrollGeneration, AutoSoundEffectTask, DubClipTask, VoiceOver, VideoUpscalingTask
            1─< ClipCopilotTask   (AI Producer threads)
            1─< CollectionContent >─ Collection (favorite = special collection id "favorite")
```

### 4.4 The project representation (verbatim field order, for schema parity)

```jsonc
{
 "sourceInfo": { "type":"UPLOADED","videoId":"<upload>","title":"…","thumbnailUrl":"…",
   "durationMs":129000,"videoLang":"en","wordsPerMinute":159,
   "videoGenreData":{"detectedGenre":{"genre":"educationalOrInformational","subgenre":"general",
                                      "deliveryStyle":"visual"}},
   "channelInfo":null,"playlistInfo":[],"publishAt":"…","airStartAt":null,"airEndAt":null,"isHdr":false },
 "id":"P<projectA>","userId":"…","orgId":"…",
 "isDeleted":false,"isPurged":false,"projectId":"P<projectA>",
 "sourcePlatform":"UPLOADED","sourceId":"UPL_<upload>","sourceUri":null,"sourceInfoList":null,
 "utm":{},"labels":[],"productTier":"TRIAL",
 "conclusionActions":[{"type":"EMAIL","email":"<redacted>"}],
 "stage":"COMPLETE","error":null,"stallCount":0,"workerUrl":null,"ip":"<redacted>","ipCountry":"HU",
 "model":"ClipBasic",
 "curationPref":{"model":"ClipBasic","clipDurations":[[0,180]],"skipSlicing":false,
                 "skipCurate":false,"genre":"Auto","customPrompt":"","enableAutoHook":true,
                 "disableJudgeModel":false,"disableSwitchModel":false,"countScaler":1},
 "storageSize":27194445,"storageStatus":"TEMPORARY","storageClass":"STANDARD",
 "storageExpireAt":"2026-12-12T20:58:01.560Z","storageClassUpdatedAt":"…",
 "renderPref":{ /* 39 keys, see 3.2.4 */ },
 "refundStatus":null,
 "createdAt":"2026-12-05T20:58:01.563Z","updatedAt":"2026-12-05T21:02:34.577Z",
 "clusterJobId":"FP.P<projectA>:<ts>.FP","cluster":"mud",
 "importPref":{"hasScreenplay":false,"enableUnifiedGenre":true,
               "asrBackend":{"transcribeName":"modal","model":"modal-qwen-own-r5"},
               "inputGenres":["general/general"],
               "detectGenre":"educationalOrInformational","detectSubgenre":"general"},
 "dubbingOptions":null,"upscaleOptions":null,"visibility":"DEFAULT",
 "title":"…","clipCount":5   // clipCount on list projection; full object also has it
}
```

### 4.5 Clips (three layers, deliberately denormalized)

```
CuratedClip (pre-render, "mud" cluster output)
 ├ id "<clipB>" (10 chars)        projectId
 ├ archId: RAW | TP
 ├ defects[]                          expectedDuration [min,max]
 └ sources[{offsetStartMs, offsetEndMs, trimmedStartMs, trimmedEndMs}]

EngineClip (the editable object; id = "<projectId>.<curationId>")
 ├ id, projectId, curationId, runId "<ts>.FP"
 ├ curation{ id, projectId, archId, defects[], title, description, hashtags, model, text,
 │           screenplay{desc, chapters[{i,tr,title,summary,lines[{i,tr,type,content,
 │             words[{text,tr}]}]}], _audioScene[], _visualScene[]} }
 ├ mediaUriMap{}
 └ (mutated via PUT / save-and-render)

ExportableClip (render/export projection; what the UI shows)
 ├ id "<projectId>.<clipId>", projectId, runId, curationId, orgId, userId, productTier
 ├ uriForPreview, uriForThumbnail           // signed CDN
 ├ storageUsed, durationMs, timeRanges[[startMs,endMs]]
 ├ keywords[], clipKeywords[], promptName
 ├ renderPref{...}                          // SNAPSHOT at render time
 ├ title, description, hashtags
 ├ score, judgeResult{score, curvedScore, hook/coherence/connection/trend + comments,
 │                    sponsorshipScore}
 ├ genre, rank, archId
 ├ screenplay{...}, text
 ├ isBonusClip, toolSummary{notApplied[]}
 ├ eyeContactSummary{has_eye_contact, num_eye_contact_segments, is_talking_head}
 ├ numAiBrollSuggested, numAiBrollGenerated
 └ createdAt, updatedAt

ClipEdit / EDL history
 ├ EditorHistoryRecord {projectId, clipId, contents{version, baseline:"diff-chain",
 │                       diffs(gzip b64), props(gzip b64), before(gzip b64)}, name?, checkpoint?}
 ├ clipBody.editingScript (see 3.4.2) + renderPreferenceOverride + captionLayer
 └ autosave = explicit Save (no per-keystroke autosave)
```

`score` vs `judgeResult.curvedScore` are duplicated on both EngineClip and ExportableClip, and `renderPref` is copied into project + every clip ⇒ **render settings are snapshotted per clip** so later template edits don't retroactively change rendered clips. Good pattern; document it in the PRD.

### 4.6 Assets, brand, social, posting

```
BrandTemplate
 ├ templateId (may be preset-*), name, orgId
 ├ preferences(renderPref subset)            ← see 3.5.1
 ├ versions[]  (PUT /brand-templates/{id}/versions)
 └ deletedAt (restore endpoint)

BrandKit / BrandKitDefinition
 ├ kitId, orgId, name, libraryRevision, versions[]
 ├ assets: UploadMedia {resourceId, type:image|video|audio, extra{duration, resourceType},
 │                      alpha, storageUsed, status:active|deleted}
 │         CustomizedFont {resourceId, fontFamily, fontWeight, fontSubfamily, italic}
 └ quota {limit, used}

WordLibrary { libraryId, name, libraryType:CurseWords|ProperNouns, words[{word,wordType,
              caseSensitive}], isSystemDefaultLibrary }
ProperNoun  { word, ... }        (quota: 30 per plan — "Brand vocabulary (0/30)")

SocialAccount
 ├ postAccountId, orgId, platform (enum), sourcePlatform? (GDRIVE)
 ├ extUserId, subAccounts[{subAccountId, name, type, avatar, ...}]
 ├ status / health{status, checkedAt, errorCode}
 ├ scopes[], accessToken(ref), refreshToken(ref), expiresAt
 └ limits from SocialAccount pack

PublishSchedule                  PostTask
 ├ scheduleId                    ├ postId
 ├ projectId, clipId (bare)      ├ projectId, clipId
 ├ postAccountId, subAccountId   ├ postAccountId, subAccountId
 ├ publishAt (UTC)               ├ publishedAt, status (QUEUED|PUBLISHING|PUBLISHED|FAILED)
 ├ postDetail{title,          ├ postDetail{title, mediaType,
 │   mediaType, custom{description, privacy}}   custom{description, privacy}}
 └ status                        └ platformPostId, permalink, error

Collection { id, name, orgId, type, itemCount }    CollectionContent { collectionId, projectId, clipId }
```

### 4.7 Developer surface

```
ApiKey      { id, orgId, secretKey (plaintext at rest — should be hashed), createdAt,
              updatedAt, isActive, revokedAt }
WebhookConfig  — NOT stored server-side per org; encoded per-project in
                 ClipProject.conclusionActions[] {type:"WEBHOOK", url, notifyFailure}
Job (cluster job) { jobId "FP.<projectId>:<ts>.FP" | "CR.<projectId>.<clipId>:<ts>.CR",
                    cluster, jobType, status QUEUED|RUNNING|CONCLUDED|FAILED,
                    posInQueue, progress 0..1, initiatedAt, startedAt, concludedAt,
                    targetDeliveryAt, exportableClipsGcsUri }
```

### 4.8 Entity-relationship summary (ASCII)

```
User 1──* OrgMember *──1 Org 1──* Credential(Credit) 1──* OrgCreditTxn
  │                      │ 1──* Role
  │                      │ 1──* OrgInvitation
  │                      │ 1──* BrandKit 1──* BrandKitAsset
  │                      │ 1──* BrandTemplate 1──* BrandTemplateVersion
  │                      │ 1──* WordLibrary 1──* ProperNoun
  │                      │ 1──* ApiKey
  │                      │ 1──* SocialAccount 1──* SubAccount
  │                      │ 1──* Campaign 1──* CampaignSource
  │                      └──* ClipProject 1──* SourceVideo / SourceMediaGroup / Transcript
                             ClipProject 1──* CuratedClip 1──1 EngineClip 1──1 ExportableClip
                             ExportableClip 1──* EditorHistoryRecord     (versioned EDL)
                             ExportableClip 1──* PostTask / PublishSchedule
                             ExportableClip 1──* ClipExportRecord / ClipDownloadRecord
                             ClipProject 1──* CollectionContent *──1 Collection
```

### 4.8b Sample rows (redacted) — what a real object looks like

**Org** (from `GET /orgs?q=mine`):
```jsonc
{"org":{"id":"<objectId>","orgId":"org_<redacted>","name":"","logo":"",
        "ownerUserId":"user_<redacted>","createdAt":"…","updatedAt":"…",
        "plan":"FREE","seats":0,"isSingle":true,"ssoOrgId":null,"parentOrgId":null,
        "ssoEnableAutoJoin":null,"whiteListDomain":[],"autoLogoutSeconds":null,
        "brandKitRevision":0,"isEnterprise":false,"planTier":"TRIAL"},
 "member":{"hasMore":false,"page":1,"pageSize":500,
   "users":[{"id":"<objectId>","userId":"user_<redacted>","loginId":"user_<redacted>",
             "orgId":"org_<redacted>","status":"active","roleIds":["<roleId>"],
             "workosLoginId":"user_<redacted>","name":"<name>","email":"<EMAIL>",
             "roleStrategies":["org_created"],"lastActiveAt":null}]}}
```

**ApiKey** (from `GET /api-keys?q=findByOrgId`):
```jsonc
{"data":[{"id":"<objectId>","orgId":"org_<redacted>","secretKey":"sk-<REDACTED>",
          "createdAt":"…","updatedAt":"…","isActive":true}]}
```

**CuratedClip** (from `GET /curated-clips?q=findByProjectIdAndCluster&cluster=mud`):
```jsonc
[{"id":"<clipB>","archId":"RAW","defects":[],"expectedDuration":[15,120],
  "sources":[{"offsetStartMs":76801,"offsetEndMs":101470,
              "trimmedStartMs":76801,"trimmedEndMs":101470}]}, …]
```

**ClipExportRecord** (from `PUT /clip-export-records`):
```jsonc
{"id":"<objectId>","userId":"user_<redacted>","orgId":"org_<redacted>",
 "clipExports":["<objectId>","<objectId>"],"createdAt":"…","updatedAt":"…"}
```

**DownloadRecord** (from `POST /clip-download-records`):
```jsonc
{"data":{"id":"<objectId>","userId":"…","orgId":"…","projectId":"P<projectA>",
         "clipId":"<clipA>","downloadCount":1,"createdAt":"…","updatedAt":"…"}}
```

### 4.9 Indexes implied by the query API `[INFERRED]`

```sql
clip_projects        (org_id, submit_time DESC)            -- q=mine&sortField=submitTime
clip_projects        (project_id) UNIQUE
clip_projects        (org_id, stage)                        -- count + stuck-project scans
curated_clips        (project_id, cluster, arch_id)
curated_clips        (project_id, score DESC)               -- rank
exportable_clips     (project_id, score DESC)               -- exportable-clips?projectId
exportable_clips     (org_id, project_clip_id)
transcripts          (project_id, source_id)
source_media_groups  (project_id)
clip_exports         (user_id, clip_id) + (idempotent_key) UNIQUE
org_credit_txns      (org_id, created_at DESC)
org_credit_consumption_records (org_id, created_at DESC, idempotency_id UNIQUE)
post_tasks           (org_id, publish_at)                   -- calendar period query
post_tasks           (project_id) / (post_id)
publish_schedules    (org_id, publish_at)
social_accounts      (org_id, platform) / (post_account_id)
brand_kits           (org_id, resource_id) UNIQUE
word_libraries       (org_id, library_type)
editor_history_records (project_id, clip_id, name)          -- q=findByName
jobs                 (job_id) / (cluster, status, pos_in_queue)
```

---

## 5. UX Patterns, Latency Optimizations & Competitive Gaps

### 5.1 What OpusClip does brilliantly (copy these)

| # | Pattern | Why it works | Evidence |
|---|---|---|---|
| 1 | **One object, one loop** — the project is the unit of work; every surface (home, list, detail, editor, export) is a projection of it | Users never wonder "where did my video go"; zero modal-state loss | `[OBSERVED]` |
| 2 | **Virality score with *named* sub-scores and a one-line improvement comment per dimension** | Turns "trust me" into "here's the hook critique" — the single most persuasive element in the product | `judgeResult.{hook,coherence,connection,trend}Score + *Comment` |
| 3 | **Rank + badge on the card** ("#1 88") and an A-/B+ grade strip in the modal | Sort order is *explained*, not magic | `[OBSERVED]` |
| 4 | **Pre-submit metadata resolution** (`POST /source-videos` before commit) | Shows real title/duration/thumbnail and the *actual credit cost* before the user commits | `[OBSERVED]` latency ~2 s |
| 5 | **Client-side WASM compositor over a 720p mezzanine** with captions/crops as JSON tracks | Editing feels instant; preview never re-renders; server only renders on export | engine logs `OnDiffRenderPlan end cost time:1387 ms` |
| 6 | **Dual timebase EDL** (`duration.sO/eO` vs `timeline.in/out`) and **delete-as-flag** words | Free undo, non-destructive trims, silence handling via `__silence` pseudo-words | EDL dump |
| 7 | **Diff-chain edit history with checkpoints** (`v1.1.0`, `baseline:"diff-chain"`, `before` pre-image) | Versioned, restorable, tiny payloads | `editor-history-records` |
| 8 | **Recipes = atom configs** (`atomsConfig`) shared by web + API + agents | One config object powers presets, API defaults, and agent tools | `/workflows` |
| 9 | **Brand templates as portable JSON with `preset-fancy-*` IDs** | Users can start from a preset, then fork it; API users get the same catalog | `fancy-template-presets` |
| 10 | **Export as FCP7 XML + caption assets + JSON**, not a proprietary format | Imports into Premiere & Resolve; no lock-in on the pro workflow | zip dump |
| 11 | **Inline "what's new" / Master class carousels + "Add credits" in the chrome** | Monetisation and education without interrupting the flow | `[OBSERVED]` |
| 12 | **Agent distribution** (MCP, Claude connector, ChatGPT sign-in, mini-app) | The product becomes a capability, not a destination | `[DOCS]` |
| 13 | **Identity-check on asset upload** (`response.orgId === orgId && resourceId === uploadId`) | Prevents cross-tenant asset mixups in a browser-direct upload flow | `[BUNDLE]` |
| 14 | **`prepare-assembled-basic-info`**: one call returns orgs, plans, 47 feature packs, permissions, configs | One round trip to boot the whole permission-gated UI | `[OBSERVED]` |
| 15 | **Signed CDN + 24 h TTL for all media**, public CDN for static assets | Simple, cache-friendly, no cookie requirement | `hdnts` params |

### 5.2 Where it feels slow, bloated, or restrictive (XOclip's openings)

#### 5.2.1 Speed & perceived latency

| Problem | Measured/observed | Consequence | XOclip opportunity |
|---|---|---|---|
| **Cold API bootstrap is a thundering herd** | 16+ parallel API calls after auth, each ~500–605 ms; `/users?q=mine` 985 ms | ~2–4 s of skeletons after login | Ship one **GraphQL/BFF aggregate** (`/bootstrap`) returning orgs+credits+projects+flags in <300 ms; cache with ETags |
| **No SSE/WebSocket for job progress** | polling every 2 s per open project | N projects ⇒ 30 req/min each; battery + quota burn; 2 s granularity feels laggy | Server-Sent Events per project channel + WebSocket fallback; `Last-Event-ID` resume |
| **No ETA for curation** | UI synthesises from elapsed time | User stares at a spinner for 2.5 min with no "2 min left" | Calibrated ETA model (duration, queue class, historical p50/p90) — OpusClip literally has `posInQueue` and throws it away |
| **Render on Download only** | 26 s clip took **~40 s** to render after Save/Export | Export feels like a separate "job" | Pre-render the most likely export in background as soon as the user opens the export menu; or progressive MP4 (moov-first, byte-range) |
| **WASM + gzip fonts + Lottie on editor open** | 6–9 s to interactive; 1 055-chunk bundle graph, 38 MB of JS | Editor entry is the heaviest step in the product | Lazy-load engine only on play; preload on hover; ship fonts as WOFF2 subsets |
| **9 trackers on cold load**, each with own consent path | GA4 ×2, Google Ads, TikTok, Mixpanel, Clarity, Datadog, Sentry, HubSpot, Brevo, Intercom, Canny, Stripe | ~30 % of network requests are telemetry; CLS risk | First-party proxied analytics, single SDK, sampled RUM |

#### 5.2.2 Product gaps / restrictions

| # | Gap | Evidence | XOclip angle |
|---|---|---|---|
| 1 | **Analytics is "Coming soon"** on trial, and 500s on metric endpoints | `/analytics` + 5 × 500 | Ship **per-clip performance post-publish** (views, retention, follows) joined back to the clip's editor settings — i.e. "which caption preset actually earns views" |
| 2 | **Credit pricing is opaque until you hit submit** | `Credit usage: 2` only after source resolves | Show a **live credit meter** that updates with clip length, count, and AI features; refund surplus automatically |
| 3 | **Watermark gate blocks the *first* download** with an upsell modal even on trial | `[OBSERVED]` "Upgrade to remove watermark" → Continue anyway | Don't block: export clean, monetise on volume/team |
| 4 | **API is a separate, weaker product** — monthly 900-credit cap returns 403, 4 concurrent, 10-credit minimum, no webhook registry, no post-publish events | `[DOCS]` | Make API **the same product**: per-project keys, real webhook CRUD (`clip.created`, `clip.rendered`, `post.published`, `post.failed`), concurrency = plan, per-second quota headers |
| 5 | **Webhooks are per-project and one event type** | `conclusionActions` only | Global endpoint registry, retries with exponential backoff, delivery log UI |
| 6 | **Secret key readable in plaintext forever** (`GET /api-keys` returns `secretKey`) | `[OBSERVED]` | Hash at rest, show once, rotate with overlap window |
| 7 | **No per-word diff API** — edits only persist as whole-EDL save | `save-and-render` body | Expose `PATCH /clips/{id}/edits` (JSON-patch on EDL) so agents/native clients can edit without the whole document; keep diff-chain underneath |
| 8 | **`GET /org-members` 400 without query**, `POST /clip-copilot-tasks/?q=…` (POST-as-query), `DELETE /update-visibility`, `PATCH` vs `PUT` inconsistency | `[OBSERVED]` | Clean REST: POST for create, PATCH for partial, GET for query |
| 9 | **Envelope zoo** (`{data}`, bare array, `{list,paging}`, `{total,saved}`, `text/plain Unauthorized`) | `[OBSERVED]` | One envelope `{data, meta, error}` + RFC 7807 problem+json |
| 10 | **`text/plain` 401** breaks error handling everywhere (client must sniff) | `[OBSERVED]` | JSON errors always |
| 11 | **Retention is 7 days on trial / 30 days default**, "N days left to edit" pressure on every card | `[OBSERVED]` | Clear retention + one-click "keep forever", or storage-based (pay for what you keep) |
| 12 | **Feature gating is a maze** — 47 packs × 6 plans × 3 flag systems (Statsig, `configs[]`, `branch`) | `[OBSERVED]` | 1 entitlement service, 1 flag system, explicit "why is this locked?" tooltip sourced from the same data |
| 13 | **Trial grants 5 400 credits, then hard wall** — no free daily refresh; every trial ends abruptly | `[OBSERVED]` `expireAt +7d` | Daily free minutes + watermarked unlimited, so habit forms before paywall |
| 14 | **Support is a floating Intercom pill** with no context (project, clip, error code) | `[OBSERVED]` | Deep-linked support with prefilled context; in-app "why did this fail?" diagnostic (they have `error` + `stallCount` but never show it) |
| 15 | **Scheduler is calendar-only**, no queue editor, no per-platform preview | `[OBSERVED]` `/auto-post/calendar` | List + calendar + per-platform preview + best-time suggestions |
| 16 | **No real multi-select bulk actions on clips** — "Select" exists but Download All is a tooltip change | `[OBSERVED]` banner "We've updated the 'Download All' feature" | Bulk edit captions/templates across clips (biggest time-saver in the whole workflow) |
| 17 | **`oc41_access_required`** — v2 recipes/UX exist but are gated by org; confusing "Beta" vs "gated" state | 403 | Ship one path, delete the other |
| 18 | **Music/SFX/B-roll are separate token economies** (`ai_stock_broll`, `ai_sfx_auto`, `ai_viral_hook`, `bad-takes` free quota, `broll-free-quota`) | `[OBSERVED]` | One credit unit; show "this will cost N credits" inline on every AI button |
| 19 | **The editor's timeline is hidden by default** ("Hide timeline"), and there's no keyboard-first story in the UI beyond a "Keyboard" modal | `[OBSERVED]` | Keyboard-first editing (Desk/Descript-like) with visible shortcuts |
| 20 | **Everything is 16:9-editor-first in layout** even for a vertical-video product; no "story arc" view | `[OBSERVED]` | Vertical-first canvas + narrative/beat track |

#### 5.2.3 Trust / safety gaps observed (do these differently)

* `ip` and `ipCountry` are returned to the client on every project object (`"ip":"2a02:…"`) — unnecessary PII exposure.
* `appleAccountToken` returned in bootstrap.
* API key plaintext re-readable.
* 24 h signed media URLs → any shared URL is a permanent-ish leak for 24 h; no per-view revocation.
* `client-access-control?q=ipRisk` sends the full client IP through the app server chain (expected, but worth a data-flow note in the PRD).

### 5.3 Competitive positioning summary for XOclip

```
OpusClip's moat today  = (1) clip quality/virality model, (2) editor depth (EDL + WASM),
                         (3) templates/presets library, (4) agent distribution, (5) brand.
OpusClip's weak seams   = (1) latency & polling, (2) analytics, (3) API/webhook product,
                         (4) entitlement complexity, (5) collaboration & bulk workflows,
                         (6) pricing transparency, (7) retention anxiety.

XOclip wedge (recommended):
  A. Instant-feel pipeline: SSE progress + ETA + optimistic clip placeholders.
  B. Analytics closed loop: publish → measure → recommend preset/topic (their "Coming soon").
  C. Developer-first API parity: same auth as web, webhook registry, JSON-Patch edits,
     per-second rate-limit headers, batch API with concurrency = entitlement.
  D. Collaborative review: comments on a clip/word, shareable review links, versioned EDL
     with named checkpoints, approve-before-post.
  E. Radical pricing clarity: live credit meter, auto-refund, storage-based retention.
  F. Vertical-first editor + bulk caption/template retargeting across a project.
```

---

### 5.4 Prioritised build list for XOclip (derived from §5)

P0 (must-have for parity)
1. Project object + stage machine + polling/SSE progress with **real** stages and ETA.
2. Ingestion: URL metadata pre-resolve + presigned direct upload + a single create contract.
3. Clip model: `curated → engine → exportable` with judge scores + comments, ranks, hashtags.
4. Editor: dual-timebase EDL, delete-as-flag, client-side compositing, explicit Save (diff-chain).
5. Brand templates as portable JSON + preset catalog; asset library with version pinning.
6. Export: MP4 + FCP7 XML + captions assets; async render job with progress.

P1 (differentiators)
7. SSE job channels; live credit meter + auto-refund; storage-based retention.
8. Analytics closed loop (post-publish metrics → preset/topic recommendations).
9. Webhook registry (`clip.created`, `clip.rendered`, `post.published`, `post.failed`) + delivery log.
10. JSON-Patch edit API + versioned checkpoints; bulk caption/template retargeting.
11. Collaboration: comments on clips/words, review links, approve-before-post.

P2 (platform)
12. MCP/agent surface + mini-app; recipe marketplace; scheduled auto-import per channel.

---

## 6. Appendix


### 6.1 Full API endpoint inventory (`https://api.opus.pro/api`)

Legend: ✅ observed in this session · ○ templated in bundles (not exercised) · 🔒 gated/403 · ⚠️ stubbed/500.

**Auth / identity**
```
GET    /auth/session-profile                                   ✅ 401 silent-bootstrap probe
GET    /auth/login-urls                                        ✅ PKCE login URL
GET    /auth/login-profiles                                    ✅ code→token exchange
POST   /auth/mini-app-token                                    ○  LLM mini-app
GET    /auth/auto-logout                                       ○
GET    /logout                                                 ○
POST   /login-codes/send                                       ○  email magic link
POST   /login-users/check-lang                                 ✅
POST   /login-users/check-login-identity                       ✅
GET    /login-users?q=mine                                     ✅ {"ftu":false}
POST   /login-users?q=mine                                     ○
POST   /login-users/check-disposable-domain                    ○
GET    /login-users/check-multi-accounts                       ○
POST   /login-users/ensure-onboarded                           ○
GET    /login-users/intercom-tokens?platform=web               ✅
GET    /login-users/update-lang                                ○
GET    /login-users/update-mine                                ○
GET    /login-users/login-identify-frozen                      ○
GET    /login-users/brevo-contacts?q=findByEmail&email=…       ○
GET    /update-login-user-brevo-contact                        ○
GET    /validate-email                                         ○
GET    /update-my-basic-info                                   ○
POST   /update-my-feature-configs                              ○
POST   /session-profile                                        ○
GET    /users?q=mine                                           ✅
GET    /mfa/authenticators  | POST /mfa/authenticators  | DELETE /mfa/authenticators/{id}   ○ (WorkOS)
POST   /mfa/challenge | POST /mfa/associate                    ○
POST   /questions/delete-account                               ○
GET    /client-access-control?q=ipRisk                         ✅
GET    /client-access-control?q=project                        ✅
POST   /client-events                                          ✅ (202)
POST   /dog-events                                             ✅ (201)
```

**Orgs / members / billing**
```
POST   /org-members/prepare-assembled-basic-info?sw=true       ✅  ← workspace bootstrap
GET    /orgs?q=mine                                            ✅
POST   /orgs                                                   ○
GET    /orgs/mine/storage-quota                                ✅
POST   /disband-mine  |  POST /quit-mine                       ○
GET    /org-members                                            ✅ 400 w/o query
POST   /org-invitations                                        ✅
GET    /org-members/{id}/accept | /members | /revoke | /update-role   ○
GET    /empty-org                                              ○
GET    /domain-whitelists | POST /sso-admins | GET /sso-orgs?domains=…  ○
GET    /subscriptions?q=mine                                   ✅
GET    /subscriptions/{id}                                     ○
GET    /subscriptions/{id}/check-next-payment-amount           ○
POST   /subscriptions/{id}/get-bill                            ○
POST   /subscriptions/cancel | /confirm-payment                ○
POST   /subscriptions/currency-code-operation                  ○
POST   /subscriptions/estimate-amount                          ○
POST   /subscriptions/payment-method-currency-operation        ✅
POST   /subscriptions/withdraw-cancel | /withdraw-change       ○
POST   /subscription-plans                                     ○
GET    /subscription-plans                                     ✅
GET    /subscription-coupons?q=findByUtm                       ✅
POST   /subscription-coupons?q=mine                            ○
GET    /offer-coupon-for-subscription-operation                 ○
POST   /promotions/check-free-upgrade-eligibility              ○
GET    /promotions/{id}/eligibility                            ○
POST   /dlocal-payments/latest | /dlocal-payments/{id}/change-status  ○
GET    /credit-topup-skus?source=dashboard                     ✅
POST   /credit-topups | GET /credit-topups/{id}?source=…       ○
GET    /affiliates | POST /affiliates/bind                     ○
GET    /api-keys?q=findByOrgId&orgId=…                         ✅
POST   /api-keys | POST /api-keys/{id}/revoke                  ○/✅(create)
```

**Credits**
```
GET    /org-credits?q=mine                                     ✅
POST   /org-credits/add-by-special-link                        ○
GET    /org-credits/add-by-trial-bonus-promotion               ○
POST   /org-credits/check-second-trial                         ✅
POST   /org-credits/consumptions                               ○  freeze
POST   /org-credits/consumption-settlements                    ○  settle
GET    /org-credits/renew-free-plan                            ○
GET    /org-credit-txns?q=mine&page&pageSize                   ✅
GET    /org-credit-consumption-records?q=mine&grouped=true     ✅
GET    /credit-allowances?q=mine                               ✅
POST   /share-love-bonus | PUT /share-love-bonus?feature=…     ○
```

**Projects / ingestion**
```
POST   /clip-projects                                          ○ (documented; not re-submitted)
GET    /clip-projects?page&pageSize&q=mine&sortField&sortOrder  ✅
GET    /clip-projects/{id}                                     ✅
PUT    /clip-projects/{id}                                     ○
POST   /clip-projects/{id}/sources                             ○  add sources (multi-source)
GET    /clip-projects/{id}/sources                             ✅ 404 in this setup
POST   /clip-projects/{id}/sources/{sid}/sections               ○
GET    /clip-projects/{id}/sources/{sid}/transcript            ○
POST   /clip-projects/count                                    ✅ {"total":2,"saved":0}
POST   /clip-projects/{id}/restore | /rerun | /refund          ○
PUT    /clip-projects/{id}/check-refund-eligibility            ○
POST   /clip-projects/{id}/make-public | /make-private         ○
DELETE /clip-projects/{id}/update-visibility                   ○
PUT    /clip-projects/{id}/view                                ○
POST   /source-videos                                          ✅ pre-submit metadata
POST   /source-videos?videoUrl=<url>                           ○
POST   /source-videos/{pid}.{sid}/preview-frames               ✅ {"method":"pending"}
POST   /source-media-groups?q=findByProjectId&projectId=…      ✅ (mezzanine URLs)
GET    /source-media-groups?q=findByProjectId&projectId=…      ✅
POST   /source-streams                                         ○
GET    /raw-source-media?projectId=…                           ○
POST   /upload-links-v2                                        ✅ presigned GCS
POST   /upload-links-v2/{uploadId}/complete-multipart          ○
POST   /upload-links-v2/{uploadId}/abort-multipart             ○
GET    /transcripts?q=findByProjectId&projectId=…              ✅
GET    /transcripts?q=findByProjectIdAndSourceId&projectId&sourceId  ○
GET    /audio-imports                                          ○
POST   /signed-urls   {"urls":[…]}                             ○ batch-sign arbitrary media
POST   /analysis/cache?path=<gcs> | GET /analysis/cache?path=  ○ face/scene memo
GET    /project?scope=internal&q=me&page=1&pageSize=1          ✅
GET    /project/{id}?scope=internal                             ○
GET    /project-channels | /project-playlists                  ✅
POST   /auto-import | GET /auto-import?platform=&needPopupFlag=✅
POST   /auto-import/set-config | GET /auto-import/add-playlist-from-url | GET /auto-import/check-youtube-owner  ○
GET/PUT /auto-import-collections | /auto-import-collections/{id} | /auto-import-collections/displace  ○
POST   /importable-youtube-playlists?q=…                       ○
POST   /collection-contents/batch-add | /collection-contents/sync-collection-contents  ○
POST   /batch-delete | GET /batch-delete                       ○
```

**Curation / clips / engine**
```
GET    /curated-clips?q=findByProjectIdAndCluster&projectId&cluster  ✅
GET    /curated-clips/{pid}.{cid}/feedback                     ○
GET    /curated-clips/feedback?q=findByProjectId&projectId     ✅
GET    /curated-clips/like-clips?q=mine&pageNum&pageSize       ✅
POST   /curated-clips/like-clips                               ○
GET    /exportable-clips?projectId=…                           ✅ (web form, {data,total})
GET    /exportable-clips?q=findByProjectId&projectId=&pageNum&pageSize  ○ (API form)
GET    /exportable-clips?q=findByCollectionId&collectionId     ○
GET    /exportable-clips/{pid}.{cid}                           ✅
GET    /exportable-clips/{pid}.{cid}?include=editingScript     ✅
PUT    /exportable-clips/{pid}.{cid}                           ○
POST   /exportable-clips/{pid}.{cid}/duplicate                 ○
POST   /exportable-clips/{pid}.{cid}/auto-color[/{variant}]    ○
POST   /exportable-clips/{pid}.{cid}/auto-zoom[/{variant}]     ○
POST   /exportable-clips/{pid}.{cid}/eye-contact[/{variant}|/active]  ○/✅(GET active)
POST   /exportable-clips/{pid}.{cid}/hook-images[/{id}]        ○
POST   /exportable-clips/{pid}.{cid}/preview-loop              ○
POST   /exportable-clips/{pid}.{cid}/regenerate-auto-hook[/{v}]○
POST   /exportable-clips/{pid}.{cid}/regenerate-captions[?taskId=]  ○
GET    /exportable-clips/{pid}.{cid}/debug-reports/{id}        ○
GET    /engine-clips/{pid}.{cid}                               ✅
PUT    /engine-clips/{pid}.{cid}                               ○
GET    /engine-clips/{pid}.{cid}/refine                        ○
POST   /engine-clips/{pid}.{cid}/render  {target}              ✅ (ADOBE_XML)
GET    /engine-clips/{pid}/render                              ○
POST   /engine-clips/{pid}.{cid}/save-and-render               ✅
GET    /engine-clips/{pid}.{cid}.{?}                           ○
POST   /cluster-jobs {jobType:"GEN_TITLE"} | GET /cluster-jobs/{id}  ○
GET    /cluster-jobs/{jobId}/progress                          ✅
POST   /cluster-jobs/{jobId}/progress?ms=                      ○ (worker heartbeat)
POST   /editor-history-records                                 ✅
POST   /editor-history-records/checkpoints                     ○
POST   /editor-history-records/query-file-names                ○
GET    /editor-history-records?q=findByName&name=              ○
POST   /clip-copilot-tasks | /clip-copilot-tasks/{id} | ?q=findByProjectId  ○
GET    /clip-copilot-tasks/?q=findByProjectId&projectId=       ✅
POST   /clip-cleanup-ledger | /clip-cleanup-adoption           ✅(adoption)
GET    /clip-cleanup-ledger?q=…                                ○
GET    /exportable-clips?projectId&… (see above)
GET    /clip-export-records/check-first-operation  → POST     ✅
POST   /clip-export-records/check-first-operation              ✅
PUT    /clip-export-records                                    ✅
POST   /clip-export-track                                      ✅ 204
POST   /clip-download-records                                  ✅
POST   /check-export-operation                                 ✅
POST   /check-activated-operation                              ○
GET    /brolls | POST /brolls | PUT /brolls                    ○
GET    /brolls/generate | /brolls/plan | /brolls/sign-url | /brolls/styles  ○
GET    /brolls?q=findBySearchText&searchText&stockSource&page&pageSize  ○
GET    /brolls?q=findByTaskId&taskId=                          ○
GET    /broll-free-quota?lane=editor                           ✅
GET    /broll-generations?projectId&clipId                     ○
POST   /broll-deleted-moments                                  ○
POST   /auto-sound-effect-tasks | /auto-sound-effect-tasks/{id}  ○
GET    /auto-sound-effect-tasks/{id}/consume                   ○
GET    /auto-sound-effect-tasks?q=recoverable&projectId&clipId  ✅
GET    /bad-takes/{id}/detect | POST /bad-takes/quota          ✅(quota)
POST   /bad-takes/users/{id}/quota                             ○
POST   /dub-clip-tasks  |  ?q=clipInfo&projectId&clipId        ○
GET    /voice-overs | /voice-overs?q=findByTaskId              ○
GET    /voice-enhancement | /voice-enhancement?q=findByTaskId  ○
GET    /video-upscaling-tasks?q=listByOrg                      ✅
POST   /video-upscaling-tasks | /probe-youtube | /rejections   ○
GET    /video-upscaling-tasks/standalone | /proxy-download     ○
POST   /generative-jobs | GET /generative-jobs/{id} | /quota   ○
POST   /grant-free-tool-credential                             ○
POST   /narratives                                             ○
GET    /elements?feed=&page=&pageSize=                          ○  (stock elements)
GET    /fancy-template-presets                                 ✅
GET    /motion-template-offers/active | /library-templates | /library-bundles/{id}  ○
GET    /trending-categories | /trending-clip-groups             ○
GET    /musics | ?q=findByIds | PUT /musics/suppliers          ○
GET    /musics/library-metadata                                ○
POST   /screen-overlay-assets | /screen-overlay-assets/{id}    ○
POST   /org-assets/switch-plan                                 ○
GET    /org-assets/custom-lottie-animations                    ○
POST   /auto-sfx-sounds?q=findByIds                            ○
```

**Brand / words**
```
GET    /brand-kits?q=mine                                      ✅
GET    /brand-kits?q=mine&type=CustomizedFont                  ✅
GET    /brand-kits?q=findByIds&resourceIds=                     ✅
POST   /brand-kits                                             ○
GET    /brand-kits/delete-by-resource-id | DELETE …            ○
GET    /brand-kit-definitions?q=mine                           ✅
POST   /brand-kit-definitions | /brand-kit-definitions-v2      ○
GET    /brand-kit-definitions/{id}/versions/{v}                ○
GET    /brand-kit-text-presets                                 ○
GET    /brand-templates?q=mine                                 ✅
GET    /brand-templates/{id}                                   ○
POST   /brand-templates | POST /brand-templates/{id}           ○
PUT    /brand-templates/{id}/versions                          ○
DELETE /brand-templates/{id}/restore                           ○
POST   /brand-template-migrations | GET | DELETE               ○
POST   /seed-legacy-templates | /clear-seeded-templates | /seed|/restore|/preview|/apply|/undo (data-migrations)  ○
POST   /campaign-brand-templates/{id}                          ○
GET    /word-libraries?q=mine                                  ✅
GET    /word-libraries/{id} | DELETE /word-libraries/{id}/append-words  ○
GET    /proper-nouns?q=self                                    ✅
POST   /proper-nouns/add-self | /delete-self | GET /update-self ○
GET    /workflows?q=mine                                        ✅  (recipes/built-ins)
GET    /workflows-v2                                           🔒 403 oc41_access_required
POST   /workflow-canary  …                                     ○
GET    /search-phrases | /search-phrases/{id}                  ○
GET    /searchable-clips?pageSize&page&q=findByQuery           ○
GET    /searchable-projects?query&pageSize&page&q=findByProjectTitle  ○
GET    /searchable-collections?q=findByCollectionName&query    ○
GET    /initial-indexing-jobs?q=mine                            ○
```

**Post / social**
```
GET    /social-accounts?q=mine                                 ✅
GET    /social-accounts/health-check?q=mine                    ✅
POST   /social-accounts/generate-oauth-url                     ○
POST   /social-accounts/select-sub-accounts                    ○
PATCH  /social-accounts                                        ○
GET    /social-accounts/{id}/pinterest-boards                  ○
POST   /connect-completions                                    ○
POST   /oauth-connections | /oauth-connections/authorization-sessions  ○
GET/POST /oauth-connections?q=mine&sourcePlatform=GDRIVE&needAccessToken=true  ○
POST   /oauth-authorize?<params>                               ○
POST   /v1/connected-accounts/connect | /complete              ○
GET/POST /post-tasks | /post-tasks?projectId&q=findByProjectId  ✅(GET)
GET    /post-tasks?q=findByPeriodPage&startAt&endAt&size       ✅
GET    /post-tasks?q=findByPostIds&postIds=                     ○
POST   /post-tasks/long-video-sources | /{id}                  ○
GET    /post-tasks/long-video-quotas/{subAccountId}            ○
POST   /publish-schedules | ?q=… | DELETE ?<query>             ○
GET    /publish-schedules?startAt&endAt                        ○
POST   /social-copy | /social-copy/prompt                      ○
GET    /hashtags                                               ○
POST   /plan-social-upload-links                               ○
GET    /campaigns?q=joined | GET /campaigns/{id} | /{id}/close  ✅
POST   /campaigns | /campaign-imports/{id} | /campaign-sources/{id}/external-source-url | /imports  ○
GET    /campaign-sources/{id} | DELETE /campaigns/{id}/sources  ○
GET    /project?scope=internal  (see projects)
```

**Analytics / growth / misc**
```
GET    /user-guide-use-records                                 ✅
POST   /user-guide-use-records                                 ○ (upsert)
GET    /onboarding-checklist-items/{id} | DELETE …?q=mine      ○
POST   /onboarding-checklist-items/clear                       ○
GET    /feature-spotlights                                     ✅
GET    /notifications/subscribe | POST /notifications/subscribe|unsubscribe  ○
GET    /feedback-popup-quota?surveyTypeList=Global             ✅
GET    /feedback-popup-histories | /feedback-popup-quota/reset  ○
GET    /feedback-survey-responses | POST …                     ○
GET    /report-feedback-popup-event                            ○
POST   /intercom-conversations                                 ○
GET    /member-activity-metrics                                ⚠️ 500
GET    /export-metrics                                         ⚠️ 500
GET    /credit-usage-metrics                                   ⚠️ 500
GET    /activity-trend-metrics                                 ⚠️ 500
GET    /active-user-metrics                                    ⚠️ 500
GET    /compose-analytics                                      ⚠️ 404
GET    /live-channels | POST …                                 ○
GET    /live-channels/{id}/playlist.m3u8                       ○
POST   /live-clips | GET /live-clips?q=mine&channelId=         ○
GET    /data-migrations | POST /data-migrations/{seed|preview|apply|undo}  ○
POST   /execute-integration-operation | /check-activated-operation  ○
POST   /grant-free-tool-credential                             ○
POST   /login-codes/send                                       ○
```

### 6.2 enums reference

```
Project.stage      QUEUED | COMPLETE | FAILED | PARTIAL | STALLED | PENDING | ERROR
Job.status         QUEUED | RUNNING | CONCLUDED | FAILED
ProductTier        FREE | TRIAL | STARTER | PRO | MAX | ENTERPRISE | ESSENTIAL (retired)
Plan.key           FREE | TRIAL | STARTER | PRO | MAX | ENTERPRISE | ESSENTIAL
ProcessingQueue    FREE | STARTER | PRO | TRIAL | ESSENTIAL
FeaturePack.type   CONSUMPTION | QUOTA | FUNCTION | ENUM
Credit.type        TrialTime | Pack | Topup | Bonus
Credit.target      ClipEngine | …
CreditTxn.type     minus | plus
UseCase            ClipProject | ai_speech_enhancement | ai_stock_broll | ai_sfx_auto | ai_viral_hook | …
SocialPlatform     YOUTUBE | TIKTOK_USER | TIKTOK_BUSINESS | INSTAGRAM_BUSINESS | FACEBOOK |
                   FACEBOOK_PAGE | LINKEDIN | TWITTER | SNAP | DAILYMOTION | BLUESKY | PINTEREST | THREADS
ImportPlatform     YOUTUBE | GOOGLE_DRIVE | VIMEO | ZOOM | STREAM_YARD | RUMBLE | LOCAL_FILE | …
SourceType         UPLOADED | YOUTUBE | GOOGLE_DRIVE | … (UPL_/YT_ prefixes)
CurationModel      ClipBasic | ClipAnything
ArchId             RAW | TP
ExporterType       download | exportToPr
RenderTarget       VIDEO_PREVIEW | VIDEO_FILE | ADOBE_XML
LayoutType         Fit | Fill | Split | Three | Four | Screen | Game
AspectRatio        portrait (9:16) | square (1:1) | landscape (16:9) | vertical4x5 (4:5) | no_change
CaptionStyle       "" (auto) | one-line
CaptionPosition    auto | top | middle | bottom
Visibility         DEFAULT | PUBLIC | PRIVATE
StorageStatus      TEMPORARY | SAVED
```

### 6.3 Signed-URL anatomy

```
https://signed-ext.cdn.opus.pro/media/{orgId}/{userId}/{projectId}/c.{clipId}/VIDEO_PREVIEW_-{startMs}-{endMs}.mp4
   ?v={epochMs}                    ← cache-buster / version
   &hdnts=URLPrefix={b64url(path prefix)}~Expires={epochSec}~Signature={hex}
```
* `hdnts` ACL-token format, validated by the edge, not GCS/S3 presigning.
* **Vendor correction (2026-12-06):** these hosts return `server: Google-Edge-Cache` — the media CDN is **Google Cloud CDN**, not Akamai. See `OPUSCLIP_DEEP_ARCHITECTURE.md` Appendix B.
* `Expires` is absolute; observed TTL 24 h.
* The token is **path-prefix scoped** (`URLPrefix`), so one token authorises the whole clip folder for 24 h.
* GCS upload URLs use **V4 signing** (`X-Goog-Algorithm=GOOG4-RSA-SHA256`, service account `clip-api@opuspro.iam.gserviceaccount.com`), `X-Goog-Expires=86400`, `X-Goog-SignedHeaders=content-type;host;x-goog-resumable`.

### 6.4 Polling cadence matrix

| Surface | Interval | Stop condition |
|---|---|---|
| Project detail | 2 000 ms | `stage === COMPLETE` |
| Project list cards (in-progress) | 3 000–5 000 ms | complete/failed |
| Cluster job progress (render/XML/upscale) | 2 000 ms while status not terminal | `CONCLUDED`/`FAILED` |
| Refine/copilot tasks | 2 000 ms | terminal |
| Credits / allowances | event-driven invalidation | — |
| Notifications | long-poll/refresh on focus | — |

`refetchInterval` values found in bundles: `5e3` (18 uses), `3e3` (no data yet), `2e3` (active job), `1e3` (foreground active job), plus a shared constant `: p.p`.

### 6.5 Request/response captured artifacts (this audit, on-disk)

```
.audit/raw/chunks/*.js, .audit/raw/all/*.js         1 055 prod chunks (38 MB)
.audit/raw/buildManifest.js, routes.txt, route_chunks.json
.audit/raw/cap_dashboard_boot.json                  61 intercepted calls (boot)
.audit/raw/cap_editor_boot.json                     1.1 MB editor boot capture
.audit/raw/cap_probes.json                          workflows/project/curated/transcripts/exportables
.audit/raw/net/*.json                               key response bodies (project, clip, EDL, export, uploads)
.audit/raw/exports/*.zip                            ADOBE_XML export (result.xml, captions.json, srt, assets)
.audit/snaps/*.yml                                  accessibility snapshots of every screen used
.audit/raw/docs/api/*.md                            60 public API reference pages (Mintlify mirror)
```

### 6.6 Reproduction commands (read-only)

```bash
# 1. Route inventory
curl -s https://clip.opus.pro/_next/static/<buildId>/_buildManifest.js | \
  python3 -c "import sys,re;print('\n'.join(sorted(set(re.findall(r'\"(/[^\"]+)\": \\[',sys.stdin.read())))))" 

# 2. Endpoint inventory from bundles
rg -o "\`\\\$\{[a-zA-Z_]+\}/[a-z0-9/_${}.-]+\`" chunks/ | sed 's/.*\`//;s/\`$//' | sort -u

# 3. Pre-submit metadata
curl -s -X POST https://api.opus.pro/api/source-videos \
  -H "Authorization: Bearer <JWT>" -H "x-opus-org-id: <org>" \
  -H "content-type: application/json" \
  -d '{"videoUrl":"https://youtu.be/<id>"}'

# 4. Upload link (do not use for a real render unless intended)
curl -s -X POST https://api.opus.pro/api/upload-links-v2 \
  -H "Authorization: Bearer <JWT>" -H "content-type: application/json" \
  -d '{"type":"Upload","usecase":"LocalUpload","supportsMultipart":true,"fileSizeBytes":13064510}'
```

### 6.7 Error catalogue observed

| HTTP | Body | Where | Meaning |
|---|---|---|---|
| 401 | `Unauthorized` (text/plain, 12 B) | any API call w/o valid JWT | expired/in-memory-only token after reload; client re-bootstraps silently |
| 400 | `{"errorMessage":"Invalid query param: undefined","errorName":"BadRequestError"}` | `GET /org-members` | missing required `q` |
| 403 | `{"errorMessage":"this organization does not have the OC 4.1 pages","errorName":"ForbiddenError","errorCode":"oc41_access_required"}` | `/workflows-v2` | feature-gated UI |
| 404 | `{"message":"Cannot GET /api/…","error":"Not Found","statusCode":404}` | `/clip-projects/{id}/progress`, `/notifications/subscribe` | route absent (NestJS default) |
| 500 | `{"message":"Internal Server Error","statusCode":500}` | `*-metrics` endpoints | stubbed analytics |
| 429 | `Rate limit exceeded` | core API > 30 rpm | `[DOCS]` |
| 429 | + header `X-Cap-Reason: concurrent` | concurrency cap | `[DOCS]` |
| 403 | `{"code":"API_MONTHLY_CAP_REACHED","reset_at":"…","upgrade_url":"…"}` | API monthly cap | `[DOCS]` |
| 4xx | `{"errorName":"price_changed"}` | submit after price change | client must re-quote |

### 6.8 Render preference full key list (canonical, 39 keys)

```
enableAutoLayout, enableFillLayout, enableFitLayout, fitLayoutCropRatio,
enableSplitLayout, enableThreeLayout, enableFourLayout, enableGameLayout,
enableScreenLayout, enableVisualHook, enableWatermark, enableCrop,
layoutAspectRatio, enableCaption, enableCaptionAnimation, captionStyle,
captionPosition, enableHighlight, enableEmoji, emojiStyle,
enableUppercase, highlightColor{primary,secondary}, font{size,numericalSize,color,stroke,style[],
textDecoration,family,shadow,type}, screenOverlay, screenOverlays[], screenOverlayFileId,
enableAutoTransition, selectedTransitions[], enableVoiceEnhancement, intro, outro,
skipReframe, captionAnimation{name,templateUrl,fonts[]}, sceneDetThresh, reduceFakeFace,
brandTemplateId, disableFitBackgroundBlur, autoHeadline{enabled,promptGenre},
faceDetectFps, enableEyeContact, speakersColor
```

### 6.9 Glossary

* **CPct / TS**: coordinate-percentage and time-span units in the EDL. `TS` = milliseconds.
* **curationId** (10 chars, e.g. `<clipA>`): the pre-render clip identity. Full clip id is `<projectId>.<curationId>`.
* **archId**: curation architecture variant — `RAW` (transcript-first) vs `TP` (talking-head pipeline).
* **mud / gold**: worker clusters for curation/ingest vs render/export.
* **hdnts**: edge ACL token param (validated by Google Edge Cache).
* **atomsConfig**: recipe configuration (captions, headline, pauses, B-roll, zoom, color, SFX, transitions, audio enhance, motion graphics, output).
* **expectedCredits / useAmount / totalAmount**: credit freeze & storage counters mirrored on submit/upload responses.
* **useCase**: metered feature key (`ClipProject`, `ai_speech_enhancement`, `ai_stock_broll`, `ai_sfx_auto`, `ai_viral_hook`).
* **oc41**: "OpusClip 4.1" release gate (`oc41_access_required`).

---

## 7. Change log / provenance

| Item | Source | Confidence |
|---|---|---|
| Domains, hosts, CDN, queue names | network capture + bundle constants | high |
| Bootstrap payload & 47 feature packs | `/org-members/prepare-assembled-basic-info` response | high |
| Project representation | `GET /clip-projects/:id` response | high |
| EDL schema | `save-and-render` request body (full) | high |
| Render progress contract | `/cluster-jobs/.../progress` responses | high |
| Upload handshake | live `upload-links-v2` response + docs + bundle uploader | high |
| XML export contents | downloaded zip | high |
| API rate limits / webhooks / caps | public docs | high (may drift) |
| DB schema | inferred from fields + query names | medium |
| Index list | inferred | low–medium |
| Latency numbers | one session, single network | medium (order of magnitude reliable) |

*End of audit.*
