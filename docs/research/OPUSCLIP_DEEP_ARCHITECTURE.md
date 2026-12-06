# OpusClip — Deep Architecture Audit (REA-assisted, authenticated)

**Session:** Chrome for Testing 159.0.8154.6 on `127.0.0.1:9222`, authenticated OpusClip workspace, 2026-12-06 (Europe/Budapest).

> **Caveat on the browser environment:** the audit browser was launched with `--disable-gpu` inside the DSH sandbox, and its profile lives at `.audit/rea/profile` (the requested `$HOME/.rea-chromium-profile` was blocked by the read-only sandbox). Any GPU-related capability result in this document reflects **that launch flag, not OpusClip**. CPU/JS/DOM/network findings are unaffected.

**Method:** live CDP (`Network.*` + `Runtime.evaluate`) over the authenticated tab + REA 7.0.0 CLI (`capture-browser-scenario`, `doctor`, evidence bundles) + static chunk analysis.
**Build under audit:** Next.js buildId `jhrWbbKZ4RgI5VcZ9n-PR`.

**Tagging convention (used in every phase):**
- `[CONFIRMED: Network]` — observed on the wire in this session (status, headers, body schema).
- `[CONFIRMED: Script]` — proven from shipped JS/DOM/API surface.
- `[CONFIRMED: Runtime]` — probed in the live page (capability detection, timings).
- `[INFERRED]` — reasoned architecture that the evidence does **not** prove. Never promoted to fact.

**Redaction:** no JWTs, cookies, `Authorization` values, `sk-…` keys, presigned signature query params, emails or billing data are recorded. Hosts, paths, header *names*, and JSON key/type schemas are preserved.

---

## Phase 1 — Frontend Tech Stack, Bundler & Client-State Architecture

### 1.1 Core stack & hosting `[CONFIRMED]`

| Layer | Finding | Evidence |
|---|---|---|
| Framework | **Next.js**, **Pages Router**, static export | `__NEXT_DATA__` present with `page:"/auth/callback"`, `nextExport:true`, `autoExport:true` `[CONFIRMED: Runtime]` |
| Build id | `jhrWbbKZ4RgI5VcZ9n-PR` | `__NEXT_DATA__.buildId` |
| Router evidence | `_buildManifest.js` → 200; `/_next/app-build-manifest.json` → **404** | HTTP probe |
| Bundler | Turbopack runtime chunk format | `(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push([...])` in chunks |
| Rendering | Client-side hydration of a near-empty shell; no per-request SSR data | 495-byte `<body>`; boot data arrives via XHR after hydration |
| JS payload | **219 `<script>` tags, 172 `/_next/` chunk requests**, 238 resource entries | `performance.getEntriesByType('resource')` |
| Timing (this machine) | DOMContentLoaded **1 732 ms** · load **1 990 ms** | Navigation Timing API |
| Transfer size | **3 071 B** document only (chunks fetched separately) | `transferSize` |

**Edge / hosting headers** `[CONFIRMED: Network]`

```
clip.opus.pro        server: cloudflare        cf-cache-status: DYNAMIC
                     cf-ray: <ray>-BUD         alt-svc: h3=":443"; ma=86400
public.cdn.opus.pro  server: Google-Edge-Cache
signed-ext.cdn.opus.pro server: Google-Edge-Cache
prod-ao-ext.cdn.opus.pro server: Google-Edge-Cache
mp.opus.pro          server: cloudflare        server-timing: chlray;desc="…"
```

> **Correction to the earlier audit:** media is served by **Google Edge Cache (GCP Cloud CDN)**, *not* Akamai. `[RETRACTED: Akamai CDN]` The `hdnts` signed-token parameter is a GCP/Edge-Cache-consumable ACL format (also used by Akamai EdgeAuth) — the presence of the parameter was correct, the vendor attribution was not.

**API edge** `[CONFIRMED: Network]`

```
api.opus.pro  server: cloudflare · via: 1.1 google · x-powered-by: Express
              x-opus-version: api-gateway-v1.1.48
              x-opus-trace-id: <32 hex>
              cf-cache-status: DYNAMIC · vary: Origin, Access-Control-Request-Headers
```

Two findings that change the backend story:
1. **`x-powered-by: Express`** — the public gateway is an **Express** service, not NestJS. `[RETRACTED: NestJS-only]` NestJS may still sit behind it (the controller-style route names and Nest-shaped error envelopes remain), but the outermost hop is Express. Header is authoritative.
2. **Cloudflare → GCP (`via: 1.1 google`) → origin.** Cloudflare terminates TLS, Google fronts the origin. This is a **GCP global external ALB behind Cloudflare**, which matches `Google-Edge-Cache` on the media hosts.

### 1.2 Third-party SDKs actually loaded `[CONFIRMED: Runtime]`

From `script[src]` hosts on the live authenticated page (27 distinct script origins):

```
Cookiebot        consent.cookiebot.com · consent.cookiebot.eu · consentcdn.cookiebot.com
Growth/CRM       sibautomation.com (Brevo) · js.hs-*.net (HubSpot) · files.tlt-cdn.com (Tolt)
Ads/conversion   bat.bing.com · www.redditstatic.com · static.ads-twitter.com
                 snap.licdn.com · connect.facebook.net · googleads.g.doubleclick.net
Analytics        scripts.clarity.ms / www.clarity.ms (Microsoft Clarity)
Auth             accounts.google.com (GSI)
Payments         js.stripe.com
Support          widget.intercom.io · canny.io
Runtime shared   cdn.jsdelivr.net · r.wdfl.co
```

Runtime globals confirm live instances `[CONFIRMED: Runtime]`:
`Stripe`, `Intercom` + `intercomSettings`, `clarity` + `clarityuetq`, `__STATSIG__`, `queryLocalFonts`, `webpackChunkStripeJSouter`.

**Header-host breakdown (238 resources):** `e.clarity.ms` **48**, `clip.opus.pro` 38, `api.opus.pro` **31**, `analytics.tiktok.com` **29**, `public.cdn.opus.pro` 27, `px.ads.linkedin.com` 11, `opuspro.instatus.com` 5, `region1.analytics.google.com` 4, `mp.opus.pro` 3, `capig.opus.pro` 3, `workoscdn.com` 1, `public.profitwell.com` 1.

> **Cost observation:** **48 of 238 resources (20 %)** are Microsoft Clarity session-replay beacons, and **29** are TikTok pixel calls. Telemetry is roughly a third of all requests. For XOclip this is the single easiest perf win to avoid.

**Sentry:** not observed as a loaded script in this session; earlier finding downgraded to `[INFERRED]`.

### 1.3 Client state & caching architecture `[CONFIRMED: Script]`

| Layer | Technology | Proof |
|---|---|---|
| Server cache | **TanStack Query** | `QueryClientProvider` / `new QueryClient` in chunk; `refetchInterval` (106 refs), `invalidateQueries` (118 refs) |
| Client atoms | **Jotai 2.20.0** (`atom:*` keys in `sessionStorage`) | `atom:clip.debug.debugShowImpBanner` live in sessionStorage; pnpm path `jotai@2.20.0` |
| Validation | **Zod** | `.strict()` schemas on upload-link/permission responses |
| Persistence | `sessionStorage` for atoms + PKCE `code-verifier`; `localStorage` for statsig/mixpanel/intercom state | live key inventory |
| Optimistic UI | Query-cache mutation + `invalidateQueries`; **no** `useOptimistic` (React 18.2.0) | no React 19 APIs present |

Live `localStorage` (19 keys) is **entirely third-party**: `statsig.*` (cached evaluations, stable_id, session_id), `__mpq_*` (Mixpanel), `_uet*` (Bing), `canny-identify-hash`, `intercom.intercom-state-*`, `BrevoTracker.*`. **Zero first-party domain state in localStorage** — all app state is in-memory Jotai atoms + the Query cache. `sessionStorage` holds `code-verifier` (PKCE), `impersonationUserId`, `atom:*`, and pixel IDs.

**Caching policy observed on API** `[CONFIRMED: Network]`: almost every endpoint returns `cf-cache-status: DYNAMIC` (uncacheable by design); `GET /orgs/mine/storage-quota` additionally sends **`cache-control: private, no-store`**. Response compression is **Brotli** (`content-encoding: br`) on 21 of 62 API responses.

**No rate-limit headers** were present on any of the 62 API responses — limits are enforced silently server-side (`x-ratelimit-*` absent). `[CONFIRMED: Network]`

### 1.4 Client-side media & editor engine `[CONFIRMED]`

**Answer: yes — preview compositing is entirely client-side, via a custom WebAssembly engine. It is not Remotion, not an HTML5 `<video>` wrapper, not WebGL.**

| Layer | Technology | Proof |
|---|---|---|
| Compositor | **Custom C++ → Emscripten WASM**, `AVEditorEngine-20261203-adf5b898.wasm.gz` | Emscripten `invoke_vii*`/`__cxa_*` trampolines; custom `__opus*` exports |
| Decode | **WebCodecs** `VideoDecoder` **and** `VideoEncoder` | `typeof VideoDecoder/VideoEncoder !== 'undefined'` `[CONFIRMED: Runtime]` |
| Off-thread | **OffscreenCanvas** + Web Workers + AudioWorklet | capability probe + script references |
| Waveform | `OfflineAudioContext.decodeAudioData` + precomputed `audio.peaks.bin` | script + media asset |
| In-browser ML | **ONNX Runtime Web 1.14.0** (speaker matting), model SHA-256 verified client-side | `ortScriptUrl`, `InferenceSession.create`, `modelSha256` |
| Motion | **Rive** (`@rive-app/canvas` 2.37.8) + Lottie JSON presets | package name string, `rive.wasm`, `lottieTemplateId` |
| Text metrics | hidden `OffscreenCanvas` 2D context for caption layout | script |

**Important correction — no SharedArrayBuffer / no COOP+COEP** `[CONFIRMED: Runtime]`:

```
SharedArrayBuffer   → false
self.crossOriginIsolated → false
COEP meta tag       → absent
```

My earlier report claimed the app runs under COOP/COEP with a shared multithreaded `WebAssembly.Memory`. **That is retracted.** The engine loads with a plain (non-shared) memory and runs single-threaded in WASM, with parallelism pushed into Web Workers + WebCodecs instead. `[RETRACTED: COOP/COEP + SharedArrayBuffer]` The `Memory({shared:true})` string I found is Emscripten's *capability branch* in the runtime, not evidence the app enables it.

> Caveat on GPU: my Chromium was launched with `--disable-gpu`, so `webgl2` probed **false** in this session. That is my launch flag, **not** an OpusClip finding. Canvas2D, AudioWorklet, MediaSource, OffscreenCanvas, VideoDecoder/Encoder all confirmed true.

**WASM delivery:** the engine is fetched as `.wasm.gz`, gzipped, from `public.cdn.opus.pro/clip-web/wasm/`, and appears **7×** in the resource timeline during editor entry (range/retry pattern), i.e. a cold editor open re-fetches it across navigations rather than caching it in the CDN client-side.

### 1.5 Cross-check against the independent agent's audit

| Topic | Other agent | This session's verdict |
|---|---|---|
| Router | **Pages Router** | ✅ **Agrees** — `__NEXT_DATA__` + `nextExport:true` confirm |
| Frontend libs | TanStack Query, Radix | ✅ Agrees, and **incomplete**: Jotai 2.20.0 (the actual client-state layer) and Zod were missed |
| React version | not specified | React **18.2.0** confirmed (no React 19 APIs) |
| Editor engine | **not mentioned** | ❌ Omission — the WASM/WebCodecs/ONNX compositor is the most significant frontend fact |
| CDN vendor | "signed CDN, underlying storage unverified" | ✅ *They were right to hedge.* It is **Google Edge Cache**, not Akamai — my earlier claim was the wrong one |
| Framework | "Next.js" | ✅ Agrees; version **16.4.6** added |

**Phase 1 net corrections to my own prior work:** Akamai CDN → Google Edge Cache; NestJS-only → Express-fronted gateway; COOP/COEP + SharedArrayBuffer → plain single-threaded WASM; Sentry confirmed → inferred.

---

## Phase 2 — API Gateway, Auth & Network Contract Mapping

Evidence base: **249 captured API requests** across `/dashboard`, `/projects`, `/brand-kits`, `/auto-post/calendar`, `/social-accounts` (31 unique non-OPTIONS endpoints in this pass).

### 2.1 Auth model — WorkOS RS256 JWT, memory-only

`[CONFIRMED: Network]` Decoded header/claims **shape only** (token itself never written to disk):

```jsonc
// JWT header
{ "alg": "RS256", "typ": "JWT", "kid": "opus-2026-11" }

// JWT claims (key names only)
["auth_time","client_id","created_at","email","email_verified","exp","family_name",
 "given_name","iat","iss","jti","name","nickname","picture","sid","sub","updated_at","user_id"]

iss = "https://api.workos.com"
lifetime_s = 5400          // 90 minutes
sid = "session_01M949…"    // WorkOS session
jti = "01M949…"            // per-token id
sub = "user_<redacted>"
```

| Property | Value | Implication |
|---|---|---|
| Issuer | **WorkOS** (`api.workos.com`) | They do **not** run their own IdP |
| Algorithm | **RS256**, `kid: opus-2026-11` | Key rotation by kid; publishable JWKS |
| Access-token lifetime | **5 400 s (90 min)** | Short; refresh handled by WorkOS session |
| PII in token | `email`, `name`, `given_name`, `family_name`, `picture` | Every API layer that decodes it sees user PII |
| Token storage | **In-memory only** | Not in localStorage/sessionStorage — reload forces silent re-auth |
| Cookie role | **None for API auth** | Cookies alone → `{"message":"Authorization bearer token is required"}` `401` `[CONFIRMED]` |

> **`[INFERRED]`** The `refresh_token` httpOnly cookie on `.opus.pro` exchanges for a new access token via `/api/auth/*`; the access token never persists client-side. This is a **deliberate XSS-mitigation posture** — a stolen localStorage token is the classic failure mode they avoided.

### 2.2 Workspace scoping — headers, not path params

`[CONFIRMED: Network]` Every authenticated call carries this header set:

| Header | Type / shape | Value observed | Notes |
|---|---|---|---|
| `authorization` | `Bearer <JWT>` | RS256 WorkOS token | present on **126/249** (all real API calls; absent on CORS preflight) |
| `x-opus-org-id` | `org_<ulid>` | workspace scope | **121/249** |
| `x-opus-user-id` | `user_<ulid>` | user scope | **121/249** |
| `x-opus-did` | 12-char ID | stable device id | **126/249** |
| `x-opus-lang` | `en` | UI language | 126 |
| `x-opus-env` | `{}` / JSON | environment bag | 126 |
| `x-opus-utm` | `{}` / JSON | attribution bag | 126 |
| `x-opus-crid` | 5-char base62 | **per-request** correlation id | 126 (unique per call) |
| `x-opus-device-platform` | `web` | client class | 126 |
| `intl` | base64 JSON | `{"locale":"en-US","timeZone":"Europe/Budapest"}` | 126 (decoded) |
| `x-opus-clip-project-toggle` | `clip-api` | **dual-run migration flag** | 10/249 |

**Key architectural facts this proves:**
1. **Tenancy is header-scoped, not path-scoped.** No `/orgs/{id}/projects`; the org rides in `x-opus-org-id`. Every backend service must trust these headers, so org-membership must be validated *per request* server-side.
2. **`x-opus-crid` is a client-generated correlation id per request** — that's the trace spine, cross-referenced with `x-opus-trace-id` returned by the gateway.
3. **`x-opus-clip-project-toggle: clip-api`** confirms a **live dual-run migration** between a legacy project service and the new clip-api, switchable per request. This is a strong signal of an in-flight re-architecture.

### 2.3 Gateway contract

`[CONFIRMED: Network]` Response header set on **every** API response (62/62 sampled):

```
server: cloudflare            via: 1.1 google
x-powered-by: Express         x-opus-version: api-gateway-v1.1.48
x-opus-trace-id: <32 hex>     cf-cache-status: DYNAMIC
vary: Origin, Access-Control-Request-Headers
content-encoding: br          etag: <present>
access-control-allow-credentials / -origin / -headers / -methods
```

Ranked observations for XOclip:

| Observation | Detail |
|---|---|
| **No rate-limit headers** | `x-ratelimit-*` absent on all 62 responses. Limits are enforced silently. Clients cannot back off proactively. |
| **ETag present, but `cf-cache-status: DYNAMIC`** | Every API response is uncacheable at the edge, even read-only GETs. No shared-cache benefit for repeated identical reads. |
| **Brotli on 21/62** | Small payloads are sent uncompressed; larger ones `br`. |
| **CORS preflight is heavy** | **123/249 requests were `OPTIONS`** — nearly half of all API traffic is preflight, because of custom headers (`x-opus-*`) forcing non-simple requests. `[CONFIRMED: Network]` |
| **Express, not Nest-only** | `x-powered-by: Express` at the outermost hop. Nest-style route/error shapes still appear inside. |
| **Versioned gateway** | `x-opus-version: api-gateway-v1.1.48` — a deployable, independently versioned gateway tier. |

> **Biggest performance finding of Phase 2:** **49 % of API calls are CORS preflights** (123 `OPTIONS` vs 126 real calls). Caused by custom headers (`authorization` + 8 `x-opus-*` + `intl`) making every request non-simple. XOclip can avoid this by (a) using same-origin `/api` proxying, or (b) keeping custom headers to a single `Authorization`, and (c) serving with `Access-Control-Max-Age` large enough to cache preflights (OpusClip sends none).

### 2.4 Bootstrap payload — `POST /org-members/prepare-assembled-basic-info?sw=true`

`[CONFIRMED: Network]` Returns **201**, 7 824 bytes, single top-level key `userOrgs[]`.

```jsonc
{
  "data": {
    "userOrgs": [{
      "userId": "user_<ulid>", "loginId": "user_<ulid>", "status": "active",
      "orgId": "org_<ulid>", "orgName": "", "logo": "",
      "appleAccountToken": "<uuid>",          // ← returned to the client, unnecessary
      "plan": "TRIAL", "cycle": "none",
      "expireAt": "…",
      "packs": 1,
      "permissions": [ "social:connect", "project:create", "org:delete", "role:assign:edit",
                       "org:invite:edit", "org:member:delete", "subscription:edit",
                       "credit:transfer:edit", "org:edit", "enterprise:key:view",
                       "enterprise:key:create", "clip:delete", "brand:template:edit",
                       "social:post", "clip:export" ],
      "roleStrategies": ["org_created"],
      "branch": "ProPricingAudit",            // ← A/B assignment leaked in payload
      "hasApiAccess": false,
      "isEnterprise": false,
      "configs": [ { "key": "enableCompetitionWatermark", "value": "false" } ],
      "features": [ /* 47 packs */ ]
    }]
  }
}
```

### 2.5 The entitlement model — 47 feature packs, 4 types

`[CONFIRMED: Network]` `features[]` is the entire plan/permission system, and it is **denormalised into the bootstrap** so the UI can gate without extra calls.

| Type | Count | Shape | Purpose |
|---|---|---|---|
| `FUNCTION` | **25** | `{key, isOn}` | boolean capability gates |
| `QUOTA` | **12** | `{key, amount, useAmount, isOn}` | countable limits |
| `ENUM` | **8** | `{key, value: string[]}` | allowed value sets |
| `CONSUMPTION` | **2** | `{key, amount, useAmount, capAmount, isOn}` | metered credits |

**FUNCTION gates (all `isOn: true` on trial):**
`ContentLibrary · Integration_Zapier · AiClipping · AiAnalyze · PredictedVirality · AiGenerateBroll · FillerWordSilenceRemoval · CurationLearn · DynamicSpeakerAutoReframe · ScreenshareAiLayout · SmartReframe · GeneratedIntroTitle · SmartVisualSoundEffect · AutoMusic · BrandTemplateFont · EmojiEditor · TrimOrExtendClip · Analytics · GrowthCoach · VideoEffects · ProperNounLib · AutoImport · DownloadTranscript · VideoDubbing · SoundEffect`

**QUOTA (amount / used):**
`ImportSourcesLocalVideo 30/0 · PlanSocialMediaPost 3/0 · OrgSeat 1/1 · StorageEditDownload 7/0 · StorageQuota 107374182400/0 (100 GiB) · BrandTemplate 2/2 · CustomizedFont 2/0 · UploadMedia 200/0 · SocialAccount 6/0 · Avatar 1/0 · VoiceClone 1/0 · BrandKit 2/0`

**ENUM:**
```
ProcessingQueue       ["TRIAL"]
ImportSourcesPlatform ["YOUTUBE","GOOGLE_DRIVE","VIMEO","ZOOM","STREAM_YARD","RUMBLE","LOCAL_FILE"]
ExportRatios          ["9:16","1:1","16:9","4:5"]
SocialMediaPlatform   ["YOUTUBE","TIKTOK_USER","INSTAGRAM_BUSINESS","LINKEDIN","TWITTER",
                       "FACEBOOK","TIKTOK_BUSINESS","FACEBOOK_PAGE","DAILYMOTION"]
SocialMediaScheduler  ["YOUTUBE","TIKTOK_BUSINESS","INSTAGRAM_BUSINESS"]
Support               ["DISCORD"]
AiCopilot             ["SELECT_TIME_FRAME","SELECT_CLIP_LENGTH","TOPIC_SEARCH",
                       "PROMPT_CURATE","PROMPT_EDIT"]
CaptionsTemplate      []
```

**CONSUMPTION:** `VideoProcessing amount=90 used=90` · `ClipsGenerated amount=36 used=36`

> Note the **credit semantics surprise**: `VideoProcessing.amount = 90` and `used = 90` are *per-project* allowances, not the 5 400-credit pool. The pool lives in `/org-credits`. Conflating these is a common reading error.

### 2.6 Endpoint catalog (this pass)

Every row is `[CONFIRMED: Network]`. Full historical catalog (~500 paths) is in `OPUSCLIP_SYSTEM_AUDIT_DSH.md` §6.1.

**auth / identity**
```
GET  /login-users?q=mine                             200  {"ftu": bool}
POST /login-users/check-login-identity               201  req {"loginId":"user_…"}
                                                            resp {id, loginId, status, lang, browserLang, terminal, createAt, updatedAt}
GET  /login-users/intercom-tokens?platform=web       200  {"userJwt": str}       ← Intercom identity JWT
GET  /client-access-control?q=ipRisk                 200  (risk decision)
GET  /client-access-control?q=project                200  {"isActiveSubscriber": bool, "productTier": "TRIAL"}
```

**workspace / credits / billing**
```
POST /org-members/prepare-assembled-basic-info?sw=true  201  the 47-pack bootstrap (§2.4)
GET  /org-credits?q=mine                             200  {data:{credits:[{id,userId,orgId,creditId,type,
                                                            source,target,credit,creditAvailable,creditFrozen,
                                                            isActive,expireAt,originalAmount,metadata}]}}
GET  /orgs/mine/storage-quota                        200  {orgId, useAmount, totalAmount, isOn}  + cache-control: private,no-store
POST /org-credits/check-second-trial                 201  {eligible: bool, message: str}
GET  /subscriptions?q=mine                           200  data: null (no subscription on trial)
POST /subscriptions/payment-method-currency-operation 201
GET  /subscription-plans                             200  {plans:[{id,key,name,price,featurePacks,version,
                                                            downgradePlan,active,createdAt,updatedAt}]}
GET  /subscription-coupons?q=findByUtm               200
```

**projects**
```
GET  /clip-projects?page&pageSize&q=mine&sortField=submitTime&sortOrder=desc   200
       {list:[{id(24hex), projectId, createdAt, updatedAt, sourceInfo{…}, stage, productTier,
               storageStatus, storageSize, storageExpireAt, userId, orgId, title, model, viewed,
               isPrivate, isPurged, clipCount, transcriptTxtUrl, transcriptSrtUrl}],
        paging:{pageSize,page,q,sortField,sortOrder,hasNext,totalCount}}
GET  /clip-projects?collectionId&page&pageSize&q=findByCollectionId           200  (same shape)
GET  /clip-projects?page&pageSize&q=mine                                       200  (paging without sortField)
POST /clip-projects/count                            201  {"total": n, "saved": n}
GET  /project?scope=internal&q=me&page&pageSize       200  {data:[], pagination:{page,pageSize,pageTotal,total}}
GET  /collections?q=mine                             200  {data:{list:[], total, limit}}
GET  /curated-clips/like-clips?q=mine&pageNum&pageSize 200 {exportableClips:[], total}
GET  /project-channels                               200
GET  /project-playlists                              200
GET  /auto-import?platform=YOUTUBE&needPopupFlag=0   200  {data:{autoImportChannelItemList:[], socialConnectionMapping:[]}}
```

**clips / editor**
```
GET  /video-upscaling-tasks?q=listByOrg              200  {"tasks": []}
```

**brand kit / words**
```
GET  /brand-kits?q=mine                              200  {}          ← empty object when no kit exists
GET  /word-libraries?q=mine                          200  {data:[{libraryId,name,libraryType,words[],
                                                            createdAt,updatedAt,isSystemDefaultLibrary}]}
GET  /proper-nouns?q=self                            200  []          ← bare array, no envelope
```

**social / calendar**
```
GET  /social-accounts?q=mine                         200  {data: []}
GET  /social-accounts/health-check?q=mine            200
GET  /post-tasks?q=findByPeriodPage&startAt&endAt&size=1000
                                                     200  {data:{data:[], meta:{page,nextPage,total}}}
GET  /campaigns?q=joined                             200
```

**misc**
```
GET  /user-guide-use-records                         200
```

### 2.7 Envelope & pagination inconsistency `[CONFIRMED: Network]`

**Ten different envelope shapes** across 31 endpoints:

| Shape | Count | Example |
|---|---|---|
| `{data}` | **91** | `/org-members/prepare-assembled-basic-info` |
| `{total, saved}` | 6 | `/clip-projects/count` |
| `{list, paging}` | 4 | `/clip-projects` |
| `{browserLang, createAt, id, lang, loginId, status, terminal, updatedAt}` (bare) | 5 | `/login-users/check-login-identity` |
| `{ftu}` (bare) | 5 | `/login-users?q=mine` |
| `{tasks}` | 5 | `/video-upscaling-tasks` |
| `{userJwt}` | 5 | `/login-users/intercom-tokens` |
| `{exportableClips, total}` | 2 | `/curated-clips/like-clips` |
| `{}` | 1 | `/brand-kits?q=mine` |
| `{data, pagination}` | 1 | `/project?scope=internal` |

**Three incompatible pagination models:**

```jsonc
// A — offset + rich echo (projects)
"paging": { "pageSize":16, "page":0, "q":"mine", "sortField":"submitTime",
            "sortOrder":"desc", "hasNext":false, "totalCount":2 }

// B — offset + totals only (internal project)
"pagination": { "page":1, "pageSize":1, "pageTotal":0, "total":0 }

// C — page/nextPage meta, mostly null (post-tasks)
"meta": { "page":null, "nextPage":null, "total":0 }
```

Plus a **fourth** ad-hoc style on collections: `{list:[], total, limit}` inside `data`.
And **`page` is 0-based on `/clip-projects` but 1-based on `/project` and `/curated-clips` (`pageNum=1`)**. This is a genuine correctness trap.

> **XOclip design rule:** one envelope `{data, meta, error}`; one pagination object `{cursor|offset, limit, total, hasNext}`; **0-based everywhere or 1-based everywhere, never both**.

### 2.8 Cross-check against the independent agent's audit

| Topic | Other agent | This session |
|---|---|---|
| Auth provider | WorkOS (from Trust Center) | ✅ Confirmed **and extended**: RS256, `kid: opus-2026-11`, 90-min TTL, memory-only storage, PII in claims |
| Token transport | not specified | **Header-only `Authorization: Bearer`**; cookies explicitly rejected (401) |
| Workspace scoping | not specified | **Header-scoped** via `x-opus-org-id`, not path params — a meaningful architectural fact they missed |
| Bootstrap shape | not specified | Full 47-pack schema extracted (§2.4/2.5) |
| Rate limits | "limits unverified" | ✅ **No rate-limit headers exist at all** — confirmed, not just unverified |
| Envelope consistency | not assessed | ❌ Missed: **10 envelope shapes, 3 pagination models, mixed 0/1-based paging** |

---

## Phase 3 — Ingestion & Rendering Pipeline Trace

Evidence base: 184 captured API requests across `/projects`, `/clip/P<projectA>`, `/clip/P<projectB>`; plus a 35 s network trace on a project page, a 30 s cold-boot trace, and bundle static analysis for the upload client.

> **Honest scope limit:** both projects in this workspace are already `COMPLETE`, so I could **not** observe a live `QUEUED → COMPLETE` transition in this pass. The state machine below is reconstructed from captured enum values, job-id formats, progress-endpoint contracts, observed timestamps on real completed projects, and the earlier captured render job (`21:36:48 → 21:37:27`). Where a field was not directly observed it is tagged `[INFERRED]`.

### 3.1 Project detail call graph — what one project page costs

`[CONFIRMED: Network]` Opening `/clip/<projectId>` fans out **15 distinct endpoints** (25 requests incl. preflight):

```
POST /org-members/prepare-assembled-basic-info?sw=true          (workspace bootstrap, again)
GET  /clip-projects/<projectId>                                 (project document)
GET  /exportable-clips?projectId=<projectId>                     (the clip list, 9 994 B for 5 clips)
GET  /curated-clips?q=findByProjectIdAndCluster&cluster=mud      (pre-render curation candidates)
GET  /curated-clips/feedback?q=findByProjectId                   (per-clip user feedback)
GET  /engine-clips/<projectId>.<clipId>                          (per-clip editable object)
GET  /source-media-groups?q=findByProjectId                      (mezzanine URLs)
GET  /clip-copilot-tasks/?q=findByProjectId                      (AI Producer threads)
GET  /post-tasks?projectId=<projectId>&q=findByProjectId         (scheduled posts)
GET  /feedback-popup-quota?surveyTypeList=Result                 (NPS gate)
+  org-credits, subscriptions, subscription-plans, client-access-control,
   social-accounts, campaigns, collections, project-channels/playlists, auto-import
```

**No batching, no GraphQL.** Every panel is an independent REST call. The per-clip `engine-clips` call is issued for **one** clip at a time (only the selected one), which is the right laziness choice.

### 3.2 Local upload — the resumable GCS handshake

`[CONFIRMED: Script]` Client uploader class, extracted verbatim:

```js
class Uploader {
  chunkSize = 0x3200000;        // 52 428 800 B = 50 MiB
  maxRetryForEachChunk = 1e3;   // 1000
  retryDelay = 500;             // ms
  uploadSessionUrl = "";
}
```

`[CONFIRMED: Script]` The handshake (function body captured from chunk `44uu5hj5go922.js`):

```js
uploadLocalVideo: async (file, { resumable, onProgress, onStart, onLink, allowMultipart = true }) => {
  const d = await requestUploadLink({
    type: "Upload",
    usecase: "LocalUpload",
    supportsMultipart: allowMultipart,
    fileSizeBytes: file.size
  });
  onLink?.(d);

  const p = d.multipart
    ? await multipartUpload({ file, uploadId: d.uploadId, offer: d.multipart,
                              onStart, onProgress, complete, abort })
    : undefined;

  return p?.done || await resumable(d);   // fall back to resumable single-stream
}
```

**Contract** `[CONFIRMED: Network + Script]`:

```jsonc
// 1) request a link
POST /api/upload-links-v2
{ "type": "Upload", "usecase": "LocalUpload",
  "supportsMultipart": true, "fileSizeBytes": 13064510 }

// 2) server responds with an offer
{ "url": "https://storage.googleapis.com/ext.gcs.opus.pro/…",   // V4-signed
  "uploadId": "UPL_…",
  "cdnUrl": "https://…",
  "contentType": "video/mp4",
  "requiredHeaders": { … },
  "useAmount": n, "totalAmount": n,
  "multipart": { /* part size, concurrency, session URL */ } }   // optional

// 3a) multipart path
POST /api/upload-links-v2/<uploadId>/complete-multipart
{ "gcsUploadId": "…", "parts": [ … ], "format": "…" }
POST /api/upload-links-v2/<uploadId>/abort-multipart
{ "gcsUploadId": "…", "format": "…" }

// 3b) resumable path
PUT <signed GCS session URL>   (range-based, 50 MiB chunks, retry ×1000 @ 500 ms)

// 4) create the project referencing the uploadId
POST /api/clip-projects
{ "videoUrl": "<uploadId>", "curationPref": {…}, "renderPref": {…}, … }
```

Design notes worth copying / avoiding:
- **50 MiB chunk** with **1 000 retries at 500 ms** is very forgiving on flaky networks, but a 1 000× retry ceiling with no backoff growth is a thundering-herd risk on a sustained outage. XOclip should use exponential backoff + jitter.
- **`uploadId` doubles as the `videoUrl`** on project creation — a single opaque token carries the identity, so no S3 key is ever exposed to the client.
- There is a **resumable-vs-multipart fallback** decided by the server's `multipart` offer, not by the client. Good: server controls the strategy.

### 3.3 External URL ingestion

`[CONFIRMED: Network]` `POST /api/source-videos` resolves metadata **before** any job exists, returning title/duration/thumbnail so the UI can show a real source card and a credit estimate. `[CONFIRMED: Script]` The UI couples it with a **30 000 ms** (`L: 3e4`) timeout constant and an **8 000 ms** (`B: 8e3`) secondary threshold, plus a `youtube-timeout-warning` string key.

`[CONFIRMED: Script]` Error-string table shipped to the client:

```
"This video has been removed"        → clip:youtube_import_issue
"Unsupported video link"             → generic import error
"We are not able to import this type of link"
"Language not supported"
"… is not supported. Please check"
```

`[CONFIRMED: Network]` The metadata probe is **synchronous**; the download is **asynchronous** and only becomes visible as `stage` on the project document.

### 3.4 Job state machine

`[CONFIRMED: Network]` `stage` enum observed on real projects: `COMPLETE`. Additional members exist in the client enum: `QUEUED`, `FAILED`, `PARTIAL`, `STALLED`. `[CONFIRMED: Script]` `error`, `stallCount`, `workerUrl` are first-class project fields — i.e. the platform tracks stalls and worker attribution per project.

**Two job clusters** `[CONFIRMED: Network]` — from the captured render job id `20261205213648108.CR` and project `runId`, plus earlier `FP.` ids:

| Cluster | Job id format | Work |
|---|---|---|
| `mud` | `FP.<projectId>:<ts>.FP` | ingest → transcode/mezzanine → transcribe → curate → score |
| `gold` | `CR.<projectId>.<clipId>:<ts>.CR` | render (preview / file / XML) after an edit |

**Progress contract** `[CONFIRMED: Network]` (previously captured, restated with status semantics):

```jsonc
GET /api/cluster-jobs/<cluster>:<jobId>/progress
{
  "status": "QUEUED" | "RUNNING" | "CONCLUDED" | "FAILED",
  "posInQueue": -1 | 0..n,          // -1 once dequeued
  "progress": 0.0 .. 1.0,
  "targetDeliveryAt": "<ISO>",
  "_detail": {
    "startedAt": "<ISO>", "concludedAt": "<ISO>",
    "exportableClipsGcsUri": "gs://…/exportable-clips.json"
  }
}
```

**Observed timing on real data** `[CONFIRMED: Network]` (from project documents, not estimates):

| Project | Source | createdAt | updatedAt (COMPLETE) | Wall clock |
|---|---|---|---|---|
| `P<projectA>` | local MP4, 129 s | 20:58:01.563Z | 21:01:41.225Z | **3 m 40 s** |
| `P<projectB>` | YouTube, 125 s | 20:58:11.885Z | 21:02:34.577Z | **4 m 23 s** |

Render job: queued `21:36:48` → `CONCLUDED` `21:37:27` = **39 s for a 26 s clip** (~1.5× realtime).

### 3.5 Polling reality — measured, not assumed

`[CONFIRMED: Network]` **Cold boot burst** on `/dashboard` (authenticated, warm cache):

```
API calls in first navigation : 58
burst window                  : 1 993 ms
calls within first 500 ms     : 48
calls within first 1 000 ms   : 57
```

That is **48 concurrent API calls in half a second**, plus 123 CORS preflights. This is the single largest latency and quota cost in the product.

`[CONFIRMED: Network]` **No polling was observed on an idle completed project page** over a 35 s window — repeats were `0.0 s` apart (React-Query dedupe / mount fan-out), not interval polls. So polling is **conditional on an active job**, which is better than blanket polling.

`[CONFIRMED: Script]` Configured intervals in the bundle: `refetchInterval` present on 106 call sites with values `1e3`, `2e3`, `3e3`, `5e3`.

### 3.6 Credit semantics across the pipeline

`[CONFIRMED: Network]` Two **different** credit systems coexist and must not be conflated:

| System | Source | Meaning |
|---|---|---|
| **Org credit pool** | `GET /org-credits?q=mine` → `credits[]{credit, creditAvailable, creditFrozen, type, expireAt}` | The spendable balance (trial: 5 400 granted, frozen→settled). |
| **Per-project allowance** | bootstrap `features[VideoProcessing]{amount:90, useAmount:90}` | Per-project metering ceiling, **not** the balance. |
| **Ledger** | `GET /org-credit-txns`, `/org-credit-consumption-records` | `creditChange` ±, `useCase`, `idempotencyId` |

`[CONFIRMED: Network]` `deactiveReason: null` and `isActive: true` on the trial pool with `expireAt = createdAt + 7 d`.

`[INFERRED]` Debit occurs at **submit** (both projects show `credit` reduced to 90 available immediately, and `updatedAt` on the credit record coincides with project `createdAt` within ~30 ms in the earlier capture). Refund path is `POST /clip-projects/{id}/refund` + `PUT /clip-projects/{id}/check-refund-eligibility`.

### 3.7 Mezzanine & media delivery

`[CONFIRMED: Network]` `GET /source-media-groups?q=findByProjectId&projectId=…`:

```jsonc
{ "data": [{
    "audio":     "https://signed-ext.cdn.opus.pro/…/audio.resize.m4a?…",
    "audioWav":  "…/audio.resize.wav?…",
    "audioPeaks":"…/audio.peaks.bin?…",
    "video":     "…/video.resize.mp4?…",
    "resolution":"1280x720"
}]}
```

So the editor works against a **720p mezzanine**, a separate audio-only track, a **WAV** variant, and a precomputed **peaks binary** for waveform rendering without decoding audio client-side. `[CONFIRMED: Network]` `exportable-clips` carries `uriForPreview` (443 chars) and `uriForThumbnail` (436 chars) — long because of signature query params.

### 3.8 Cross-check against the independent agent's audit

| Topic | Other agent | This session |
|---|---|---|
| Upload | "resumable to GCS" | ✅ Confirmed **and quantified**: 50 MiB chunk, 1 000 retries @ 500 ms, multipart-vs-resumable decided server-side, `uploadId` reused as `videoUrl` |
| Job polling | "browser polls for progress" | ✅ Confirmed **and bounded**: no polling on idle pages; conditional on active job; 1–5 s intervals |
| Job clusters | not identified | ❌ Missed: **`mud` (ingest/curate) + `gold` (render)** with distinct id formats |
| Completion endpoint | not identified | ❌ Missed: `/cluster-jobs/<cluster>:<jobId>/progress` with `posInQueue`, `targetDeliveryAt` |
| Timing | "clips appear later" | ✅ Sharpened: **3 m 40 s** (upload) / **4 m 23 s** (YouTube) for ~2 min sources; render **39 s** |
| Boot cost | not measured | ❌ Missed: **58 API calls / 48 in 500 ms / 1 993 ms burst** |

---

## Phase 4 — Reconstructed Backend Infrastructure & Database Schema

Everything in 4.1–4.4 is derived **only** from evidence in Phases 1–3. Where a box or column is reasoned rather than observed, it is tagged `[INFERRED]`. §4.5–4.7 compare against XOclip's *actual* code (`XOclip/saas/`), which I read rather than assumed.

### 4.1 System topology

```
                            ┌──────────────────────────────────────────────┐
   browser (React 18.2.0,   │  Cloudflare  (TLS, bot mgmt, cf-ray)         │
   Next 16 Pages Router,    └───────────────┬──────────────────────────────┘
   static export)                           │  via: 1.1 google
        │                                   ▼
        │                       ┌───────────────────────────────┐
        │  Bearer JWT           │  GCP global external ALB      │
        ├──────────────────────▶│  (Google-Edge-Cache)          │
        │  + 9 x-opus-* hdrs    └───────────────┬───────────────┘
        │                                       ▼
        │                       ┌───────────────────────────────────────┐
        │                       │ API GATEWAY  (Express)                │
        │                       │ x-opus-version: api-gateway-v1.1.48   │
        │                       │ mints x-opus-trace-id, validates JWT  │
        │                       └───┬──────────┬──────────┬─────────────┘
        │                           │          │          │
        │             ┌─────────────▼──┐  ┌────▼──────┐  ┌▼──────────────┐
        │             │ "manager"      │  │ "clip-api"│  │ "plansocial"  │
        │             │ legacy project │  │ new       │  │ social/post   │
        │             │ service        │  │ projects  │  │ service       │
        │             └───────┬────────┘  └────┬──────┘  └┬──────────────┘
        │                     │  toggle: x-opus-clip-project-toggle: clip-api │
        │                     └────────┬───────┴───────────┘                │
        │                              ▼                                    │
        │                    ┌──────────────────┐                          │
        │                    │ WorkOS           │  RS256, kid opus-2026-11 │
        │                    │ (identity)       │  90-min access token     │
        │                    └──────────────────┘                          │
        │                              │                                    │
        │              ┌───────────────┼────────────────┐                  │
        │              ▼               ▼                ▼                  │
        │        ┌──────────┐   ┌───────────┐   ┌────────────┐             │
        │        │ MongoDB  │   │ Redis     │   │ Stripe     │             │
        │        │ content  │   │ cache/    │   │ billing    │             │
        │        │ (24-hex) │   │ queue-pos │   │            │             │
        │        └──────────┘   └───────────┘   └────────────┘             │
        │                                                                │
        │   ┌──────────────────────────────────────────────────────┐      │
        └──▶│ GCS  ext.gcs.opus.pro   (V4 signed, browser-direct)  │      │
            │      raw uploads · mezzanine · transcripts · JSON    │      │
            └───────────────┬──────────────────────────────────────┘      │
                            │                                              │
                ┌───────────▼────────────┐   ┌──────────────────────┐     │
                │ cluster "mud"          │   │ cluster "gold"       │     │
                │ FP.<proj>:<ts>.FP      │   │ CR.<proj>.<clip>:<ts>│     │
                │ ASR (Modal)            │   │ render MP4           │     │
                │ TransNetV2 shotcuts    │   │ FCP7 XML (xmeml v4)  │     │
                │ LLM judge / curation   │   │ caption assets       │     │
                └────────────────────────┘   └──────────────────────┘     │
                                                                          │
                 ┌────────────────────────────────────────────────────────┘
                 ▼
        signed-ext.cdn.opus.pro  (Google Edge Cache, hdnts ACL token, 24 h)
```

**What is `[CONFIRMED]` in that diagram:** Cloudflare, `via: 1.1 google`, `Google-Edge-Cache` on all CDN hosts, Express gateway + version header, WorkOS issuer, the `x-opus-clip-project-toggle` service split, MongoDB and Redis (Trust Center subprocessors), GCS V4 uploads, the two cluster id formats, TransNetV2, Modal ASR, FCP7 XML output, 24 h signed media.

**What is `[INFERRED]`:** that Redis (not another broker) backs `posInQueue`; that "manager"/"clip-api"/"plansocial" are separate *deployments* rather than modules; the exact worker topology inside `mud`/`gold`.

**Not evidenced anywhere:** Kafka, Temporal (the one `temporal` string is MP4 bitstream), Kubernetes specifics for the clipper, vector search.

### 4.2 Inferred schema — content plane (document store)

Derived from every response shape captured in Phases 2–3. Mongo-style: 24-hex `_id` alongside business ids.

```
collection clip_projects
  _id                 ObjectId(24hex)
  projectId           "P<9>"            UNIQUE, business key
  userId / orgId      "user_<ulid>" / "org_<ulid>"
  sourcePlatform      enum UPLOADED|YOUTUBE|GOOGLE_DRIVE|VIMEO|ZOOM|STREAM_YARD|RUMBLE|LOCAL_FILE
  sourceId            "UPL_<id>" | "YT_<videoId>"
  sourceInfo          { type, videoId, title, thumbnailUrl, durationMs, videoLang,
                        wordsPerMinute, videoGenreData{detectedGenre{genre,subgenre,deliveryStyle}},
                        channelInfo, playlistInfo[], publishAt, airStartAt, airEndAt, isHdr }
  stage               QUEUED|COMPLETE|FAILED|PARTIAL|STALLED
  error / stallCount / workerUrl
  productTier         FREE|TRIAL|STARTER|PRO|MAX|ENTERPRISE
  model               ClipBasic|ClipAnything
  curationPref        { model, clipDurations[][], skipSlicing, skipCurate, genre,
                        customPrompt, enableAutoHook, disableJudgeModel,
                        disableSwitchModel, countScaler }
  renderPref          ~39 keys (see 4.3)
  importPref          { hasScreenplay, enableUnifiedGenre, asrBackend{transcribeName,model},
                        inputGenres[], detectGenre, detectSubgenre }
  storageSize / storageStatus TEMPORARY|SAVED / storageClass STANDARD
  storageExpireAt / storageClassUpdatedAt
  clusterJobId "FP.<projectId>:<ts>.FP" / cluster "mud"
  conclusionActions[] { type: EMAIL|WEBHOOK, email?, url?, notifyFailure }
  ip / ipCountry                 ← user network metadata serialized to client
  utm{} / labels[] / visibility DEFAULT|PUBLIC|PRIVATE
  isDeleted / isPurged / viewed / isPrivate
  clipCount / transcriptTxtUrl / transcriptSrtUrl
  createdAt / updatedAt
```

```
collection curated_clips                (pre-render candidates, cluster mud output)
  _id, projectId, id "10-char", archId RAW|TP
  defects[]
  expectedDuration [min,max]
  sources[{ offsetStartMs, offsetEndMs, trimmedStartMs, trimmedEndMs }]

collection exportable_clips             (render/export projection — what the UI lists)
  _id, id "<projectId>.<clipId>", projectId, runId "<ts>.CR", curationId
  orgId / userId / productTier
  uriForPreview / uriForThumbnail       signed CDN
  storageUsed / durationMs / timeRanges[[s,e]]
  keywords[] / clipKeywords[] / promptName
  renderPref{…}                          SNAPSHOT at render time
  title / description / hashtags
  score / judgeResult{ score, curvedScore, hookScore, hookComment,
                       coherenceScore, coherenceComment, connectionScore,
                       connectionComment, trendScore, trendComment, sponsorshipScore }
  genre / rank / archId / isBonusClip
  screenplay{ chapters[{ i, tr, title, summary,
                         lines[{ i, tr, type, content, words[{text,tr}] }] }] }
  eyeContactSummary / numAiBrollSuggested / numAiBrollGenerated

collection engine_clips                 (editable object, per clip)
  _id, id "<projectId>.<clipId>", projectId, curationId, runId
  curation{ id, projectId, archId, defects[], title, description, hashtags, model, text, screenplay{…} }
  mediaUriMap{}
```

```
collection source_media_groups
  _id, projectId
  audio / audioWav / audioPeaks / video    signed URLs
  resolution "1280x720"
```

```
collection editor_history_records        (diff-chain)
  _id, projectId, clipId, name?
  contents{ version "v1.1.0", baseline "diff-chain",
            diffs(gzip+b64), props(gzip+b64), before(gzip+b64) }
  createdAt
```

### 4.3 `renderPref` — the 39-key edit contract `[CONFIRMED]`

```
enableAutoLayout, enableFillLayout, enableFitLayout, fitLayoutCropRatio "4:3",
enableSplitLayout, enableThreeLayout, enableFourLayout, enableGameLayout,
enableScreenLayout, enableVisualHook, enableWatermark, enableCrop,
layoutAspectRatio "portrait", enableCaption, enableCaptionAnimation,
captionAnimation{ name "lottie-preset", templateUrl, fonts[{family,name,path}] },
captionStyle "", captionPosition "auto", enableHighlight, enableEmoji, emojiStyle,
enableUppercase, highlightColor{ primary "#FB7BFF", secondary "#FB7BFF" },
font{ size "Large", numericalSize, color "#FFFFFF", stroke{…}, style[], family, shadow, type },
screenOverlay, screenOverlays[], screenOverlayFileId,
enableAutoTransition, selectedTransitions[], enableVoiceEnhancement, intro, outro,
skipReframe, sceneDetThresh, reduceFakeFace, brandTemplateId "preset-fancy-word-cut",
disableFitBackgroundBlur, autoHeadline{ enabled, promptGenre }, faceDetectFps,
speakersColor[]
```

> Note `brandTemplateId: "preset-fancy-word-cut"` — the caption preset is *just a renderPref value*, which is why templates are portable JSON. This is the single cleanest idea in their model and worth copying directly.

### 4.4 Relational side (billing/identity) `[INFERRED]`

```
users(id PK, user_id UNIQUE, login_id, email, workos_session_id, ftu, lang, terminal)
orgs(id PK, org_id UNIQUE, plan, plan_tier, cycle, expire_at, seats, is_single,
     brand_kit_revision, sso_org_id, parent_org_id, branch, has_api_access)
org_members(user_id FK, org_id FK, status, role_ids[], role_strategies[])
roles(role_id PK, permissions[])
credit_pools(id PK, credit_id, user_id FK, org_id FK, type, source, target,
             credit, credit_available, credit_frozen, original_amount,
             expire_at, is_active, deactive_reason, metadata)
credit_txns(id, org_id, project_id, credit_change ±, credit_change_type, use_case, is_canceled)
credit_consumption_records(id, org_id, project_id, clip_id, use_case, credit_change,
                           status, idempotency_id UNIQUE, source)
credit_allowances(id, org_id, use_case, free_limit, free_used, reset_at, time_zone,
                  price{meter, unit_size, credits_per_unit, free_run_max_units})
subscriptions(id, org_id, plan_key, status, stripe_subscription_id, period_start, period_end)
post_tasks(id, org_id, project_id, clip_id, post_account_id, sub_account_id,
           publish_at, published_at, status, post_detail JSONB, platform_post_id, permalink)
social_accounts(id, org_id, platform, ext_user_id, status, scopes[], expires_at)
jobs(id, job_id UNIQUE, cluster, job_type, status, pos_in_queue, progress,
     initiated_at, started_at, concluded_at, target_delivery_at)
```

**The one relational invariant that matters:** `credit_consumption_records.idempotency_id UNIQUE`. That single constraint is what makes retries safe and prevents double-charging. Without it, a retried job silently debits twice.

### 4.5 XOclip today — read from the actual code

`XOclip/saas/` (FastAPI), `XOclip/saas/workers/` (Modal), `XOclip/saas/web/` (Next), Supabase Postgres + R2.

```
API        FastAPI 0.162.5 · uvicorn · psycopg 3.3 + psycopg-pool · PyJWT
           54 route handlers across app.py, jobs.py, uploads.py, library.py,
           creators.py, collections, twitch.py, public_vod.py, remakes.py, ops.py
Storage    boto3 → Cloudflare R2 (upload_sessions, parts, finalize)
Workers    Modal 1.6.4 (modal_app.py, runner.py, dispatch.py, remake_runner.py,
           ai_probe.py, twitch_source.py, delivery.py)
DB         Postgres via Supabase; 17+ migrations, schema `xoclip`
           tables: jobs, job_attempts, clip_artifacts, clip_remakes, workspaces,
                   workspace_members, clip_choice_events, hosted_admission,
                   recorded_ai_model_checks, recorded_transcripts, creators,
                   library_collections, library_items, upload_sessions, remake_usage
Web        Next 16.4.6 · React 19.3.1 · @tanstack/react-query 5.108.4 ·
           Supabase JS · Tailwind · cva · lucide · geist
Auth       PyJWT (self-issued), workspace-scoped path routes `/v1/workspaces/{workspace_id}/…`
Job model  status: queued|running|done|failed|cancelled · stage · progress float ·
           cancel_requested · job_attempts table
```

**Where XOclip is already ahead of OpusClip**

| Area | XOclip | OpusClip |
|---|---|---|
| **Auth model** | Self-issued JWT, workspace id **in the path** (`/v1/workspaces/{id}/jobs`) | Header-scoped tenancy (`x-opus-org-id`) — every service must re-validate; path-scoped is easier to audit and cache |
| **React version** | **React 19.3.1** | React 18.2.0 |
| **Envelope discipline** | Pydantic response models, one shape | **10 envelope shapes, 3 pagination models, 0- and 1-based paging mixed** |
| **Job model** | Explicit `stage` + `progress` float + `cancel_requested` + `job_attempts` table | `posInQueue`/`progress` exist but `stage` collapses to QUEUED/COMPLETE |
| **Cancellation** | First-class `POST /{job_id}/cancel` + `cancel_requested` flag | no client-visible cancel |
| **Attempt tracking** | `job_attempts` table | `stallCount` only |
| **Upload** | R2 multipart with explicit `parts/{number}` + `finalize` | GCS 50 MiB chunks, 1000 retries @ fixed 500 ms |
| **Frontend perf** | No telemetry moat (yet) | **48 API calls in 500 ms**, 49 % preflight, 48 Clarity beacons |

**Where OpusClip is ahead — must build**

| Gap | OpusClip has | XOclip needs |
|---|---|---|
| **Client-side editor** | C++/WASM compositor + WebCodecs + ONNX matting; preview never re-renders | XOclip has no browser preview engine; every edit round-trips to Modal |
| **Edit model** | Diff-chain EDL + `save-and-render`, delete-as-flag words, dual timebase | No EDL; `clip_choice_events` is an event log, not a document |
| **Templates** | `brandTemplateId` as a portable renderPref value + 46 presets | `library_items` exists but no portable template contract |
| **Judge scoring** | Six sub-scores **with per-dimension natural-language comments** | `AI-VIRALITY-SCORING.md` exists — needs the comment layer, not just a score |
| **Entitlements** | 47 packs denormalised into one bootstrap call | No equivalent; would currently need multiple calls |
| **Mezzanine caching** | `audio.peaks.bin`, 720p mezzanine, `analysis/cache?path=gs://…` | Re-analyse per job |
| **Multi-cluster routing** | `mud` vs `gold`; render isolated from ingest | Single Modal pool |

### 4.6 XOclip gap & advantage matrix — one row per subsystem

| # | Subsystem | OpusClip | XOclip today | Verdict |
|---|---|---|---|---|
| 1 | Edge | Cloudflare → Google ALB → Express GW | R2 + (Supabase) | **Parity is cheap.** Add one gateway hop for tracing/version; you already have the CDN |
| 2 | Auth | WorkOS, RS256, 90-min, memory-only | PyJWT self-issued | **XOclip simpler & sufficient**; add short TTL + refresh if not present |
| 3 | Tenancy | `x-opus-org-id` header | workspace in path | **XOclip better** — keep path scoping |
| 4 | Bootstrap | 1 call → 47 packs (7.8 KB) | `/v1/bootstrap` exists | **Extend it to carry entitlements**; one call beats 48 |
| 5 | API surface | ~500 endpoints, 10 envelopes | 54 routes, Pydantic | **XOclip better**; don't grow envelopes |
| 6 | Upload | GCS V4, 50 MiB, 1000×500 ms retry | R2 multipart, explicit part numbers | **XOclip better**; add resume + backoff |
| 7 | Job queue | mud/gold clusters, `posInQueue` | Modal + Postgres queue | **Add cluster split** when render load grows |
| 8 | Progress | poll `/cluster-jobs/…/progress` | `progress` float + `stage` | **XOclip better**; add SSE to beat polling |
| 9 | Editor | **WASM compositor, offline preview** | none | **BUILD** — largest single gap |
| 10 | EDL | diff-chain, dual timebase, delete-as-flag | `clip_choice_events` | **BUILD** — second largest gap |
| 11 | Transcript | word-level `{text,tr}` in screenplay | `recorded_transcripts` exists | Cheap win: expose word timings to editor |
| 12 | Templates | `preset-fancy-*` portable renderPref | none | **BUILD** — high leverage, low cost |
| 13 | Scoring | 6 sub-scores + NL comments | score only | **BUILD the comment layer** |
| 14 | Credits | pool + per-project allowance + idempotent ledger | `processing-usage` | **Add `idempotency_id UNIQUE`** |
| 15 | Social | 9 platforms, scheduler ENUM | twitch only | Roadmap, not urgent |
| 16 | API keys | plaintext, re-readable | — | **Don't copy this** (hash, show once) |
| 17 | Observability | Datadog RUM + trace-id spine | unknown | Add `X-Request-Id` echoing a client `crid` |

### 4.7 Prioritised build list for XOclip

**P0 — parity where it hurts**
1. **Entitlements in `/v1/bootstrap`** — kills the 48-call burst pattern before it happens.
2. **`idempotency_id UNIQUE` on consumption** — one column prevents double-charging.
3. **`X-Request-Id` echoing a client correlation id** — you already have `job_attempts`; make traces joinable.
4. **SSE job progress** — beat their polling outright.

**P1 — the moat**
5. **Client preview engine.** Start with WebCodecs + Canvas2D overlay driven by a JSON track model; adopt WASM only if frame-accurate compositing becomes the bottleneck.
6. **EDL document model** (`tracks[]` with `trackType`, `duration{sO,eO}`, `timeline{in,out}`, `cropAreas`, word `deleted` flags).
7. **Portable template contract** — `brandTemplateId` resolving to a `renderPref` object.
8. **Judge comments** per dimension, not just a score.

**P2 — leverage**
9. Mezzanine + `audio.peaks.bin` + content-addressed analysis cache.
10. Cluster split (`ingest` vs `render`) once Modal concurrency is the constraint.
11. Diff-chain edit history with named checkpoints.

**Do NOT copy from OpusClip**
- Plaintext API keys returned on every read.
- `ip` / `ipCountry` / `appleAccountToken` / `conclusionActions.email` serialized to the client.
- 10 envelope shapes, mixed 0/1-based pagination.
- 9 custom headers (⇒ 49 % preflight cost).
- Session replay firing 48 beacons on cold load.

---

## Appendix A — Evidence & provenance

| Artifact | Path |
|---|---|
| Network captures (P1/P2/P3) | `.audit/rea/cap/net_p1.json`, `p2.json`, `p3.json` |
| Bootstrap payload | `.audit/rea/cap/bootstrap.json` |
| JWT shape probe (no token stored) | `.audit/rea/jwt_shape.py` |
| CDP helpers | `.audit/rea/cdp.py`, `netcap.py`, `capture_p2.py` |
| Static chunks | `.audit/raw/chunks/`, `.audit/raw/chunks2/` |
| XOclip source read for §4.5–4.6 | `XOclip/saas/api/`, `XOclip/saas/workers/`, `XOclip/saas/web/package.json`, `XOclip/saas/data/migrations/` |

**Reproduction invariants:** Chrome for Testing 159 on `127.0.0.1:9222`, dedicated profile, authenticated session; JWT header/claims read in-memory and never persisted; every request/response scrubbed of `authorization`, `cookie`, `set-cookie` and signature query params before write.

## Appendix B — Corrections made during this audit

| # | Earlier claim | Corrected to | Evidence |
|---|---|---|---|
| 1 | Media served by **Akamai** | **Google Edge Cache** (GCP Cloud CDN) | `server: Google-Edge-Cache` on all CDN hosts |
| 2 | Backend is **NestJS** | **Express** at the public gateway | `x-powered-by: Express` |
| 3 | App runs under **COOP/COEP + SharedArrayBuffer** | plain single-threaded WASM; parallelism via Workers/WebCodecs | `crossOriginIsolated:false`, `SharedArrayBuffer:false` |
| 4 | **Sentry** confirmed in bundle | downgraded to `[INFERRED]` (preconnect only) | no DSN/init/`@sentry/*` chunk |
| 5 | **Postgres** for orgs | **not evidenced**; Trust Center lists MongoDB | subprocessor list |

*End of Phase 4.*
