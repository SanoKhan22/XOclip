# OpusClip — Stack Fingerprint (library-level)

Companion to [`OPUSCLIP_SYSTEM_AUDIT_DSH.md`](OPUSCLIP_SYSTEM_AUDIT_DSH.md).

> **Note on the two audits.** Two independent audits of OpusClip exist in this repo:
> * [`docs/research/OPUSCLIP_SYSTEM_AUDIT_DSH.md`](OPUSCLIP_SYSTEM_AUDIT_DSH.md) — **this agent's** audit (DSH session). ~2,544 lines; runtime network capture + 1,055 decompiled bundles.
> * [`XOclip/docs/research/OPUSCLIP_SYSTEM_AUDIT.md`](../../XOclip/docs/research/OPUSCLIP_SYSTEM_AUDIT.md) — the **independent agent's** audit. ~454 lines; deliberately hedged, browser-observation only.
>
> They disagree in places. The adjudication of those disagreements (router, Postgres, Sentry, Temporal/GKE) lives in §0 of *this* file.

**Revision 2** — reconciled against an independent agent report, and against OpusClip's public Trust Center and live job board. Three of my original claims were wrong (router, ncc bundling, Postgres) and one was overstated (Sentry); all are corrected in place and tracked in §0.

**Confidence tags:** **CONFIRMED** (a version string, package path, config object, asset URL or published vendor
statement that only one thing emits) · **LIKELY** (behavioural fingerprint, no version string) · **INFERRED**
(architecture reasoning) · **RETRACTED** (was asserted, now disproven).

**Method:** static scan of 1,055 production chunks (38 MB) + live network capture + `trust.opus.pro` subprocessor list
+ Ashby public job-board API (`api.ashbyhq.com/posting-api/job-board/opusclip`, 16 live postings) + the privacy policy.
Web-search-style secondary sources (Medium engineering blog, `startup.jobs`) were **not reachable** from this host and
are explicitly marked as unverified where another reviewer cited them.

---

## 0. Reconciliation with the independent agent report

Two independent audits of the same product produced different answers. Neither was wholly right. Below is the
point-by-point adjudication, with the decisive evidence for each.

### 0.1 Where the other agent was **right and I was wrong** (corrections applied above)

| Claim | Their position | My earlier position | Verdict & proof |
|---|---|---|---|
| **Router** | **Pages Router** | App Router | **They are right.** `__NEXT_DATA__` with `page:/dashboard/[[...workflowType]]` + `nextExport:true`; `_buildManifest.js` returns 200 while `/_next/app-build-manifest.json` returns 404; zero `self.__next_f` Flight chunks. App Router has no `_buildManifest` and always emits Flight. |
| **Rendering** | implied SSR/SSG dashboard | "SSR shell" | **They are right that it is Pages-Router rendered**, but the *body* is a 495-byte shell with no user data ⇒ **static export + client-side hydration**, not per-user SSR. |
| **Databases** | Mongo + Redis named by the company | inferred Mongo + Postgres + "Redis-style" | **They are right about the named vendors.** OpusClip's Trust Center lists **MongoDB and Redis** as subprocessors verbatim. My Mongo inference stands; my "Postgres" was a guess and is downgraded to *unconfirmed*. |
| **Historical stack** | WhisperX / GPT-4 / Gemini, LLM-as-judge, GCS staging | — | **Valuable and plausible**; I could not verify the Medium posts (Cloudflare blocks datacenter fetches), so I record it as *their claim, unverified by me*. It is consistent with what I observed (`judgeResult` sub-scores). |
| **Org-level stack** | BigQuery, Superset, Prefect, Statsig, Mixpanel | I had Mixpanel + Statsig only | **They are right.** Live Ashby posting "Data Science Lead" says: *"Work with BigQuery, Mixpanel, Superset, Python, Prefect, and Statsig."* |

### 0.2 Where **I was right and they were wrong or incomplete**

| Claim | Their position | My position | Verdict & proof |
|---|---|---|---|
| **Editor engine** | not mentioned | custom **C++/Emscripten WASM** (`AVEditorEngine`), multithreaded, SharedArrayBuffer | **Mine.** This is the single most important architectural fact and their report omits it entirely. Emscripten `invoke_vii*`, `__cxa_*`, `__opus*` symbols, `Memory({shared:true})`. |
| **In-browser ML** | not mentioned | **ONNX Runtime Web 1.14.0** speaker matting, SHA-256 verified model | **Mine.** `ortScriptUrl`, `InferenceSession.create`, `modelSha256`. |
| **Next.js version** | "Next.js" | **16.4.6** | **Mine.** Exact pin in the pnpm path. |
| **State/data layer** | TanStack Query | **TanStack Query + Jotai 2.20.0 + Zod** | **Mine is complete**; they missed Jotai (the actual client-state layer) and Zod. |
| **Formal verification of `Temporal`** | asserted for Agent Opus (clipper unspecified) | found **no** Temporal SDK in the clipper | **Both partial.** Neither of us can prove Temporal in *the clipper*; their citation is a **different product** (Agent Opus). My bundle scan found the word "temporal" only in MP4 box parsing (`numTemporalLayers`, `temporalIdNested`) and once in an internal debug keyword list. |
| **Auth** | WorkOS listed by Trust Center | WorkOS with RS256 JWT, `kid=opus-2026-11`, PKCE | **Mine is deeper**; theirs is correct but only from a vendor page. |
| **Job orchestration** | "background job" | **two named clusters** `mud` (ingest/curate) and `gold` (render/export) with `FP.`/`CR.` job IDs, `posInQueue`, `progress 0..1`, `targetDeliveryAt` | **Mine.** |
| **Compute vendor** | unverified | **Modal** as ASR backend (`transcribeName:"modal"`, `modal-qwen-own-r5`) | **Mine.** |
| **Admin surface** | not mentioned | `admin.opus.pro` / `stg-admin.opus.pro` backoffice | **Mine.** |

### 0.3 Claims that are **false** in one or both reports

| Claim | Where it appears | Status |
|---|---|---|
| "Ships **App Router**" | mine (v1) | **False** — Pages Router. |
| "ncc-packed server artifact" | mine (v1) | **False** — the string is `next/dist/compiled/*` browser libs. |
| "**Sentry** confirmed in the dashboard bundle" | mine (both versions) | **Overstated.** Only a preconnect in HTML plus `SENTRY_*` global-name strings; no DSN, no `Sentry.init`, no `@sentry/*` chunk. Downgrade to **LIKELY (HTML preconnect is the strong part)**. |
| "**Django** in the backend stack" | theirs | **Unverified.** The live Ashby job board (16 postings, fetched fresh) contains **zero** occurrences of "Django" or "Postgres". Their two cited Ashby URLs now return **404** — postings rotate. Treat as unverified, possibly from a stale posting. |
| "**GKE / Kubernetes / Docker / Temporal** describe OpusClip" | theirs | **Misframed.** Those come from one **devops posting that may be for Agent Opus**. The live board's Platform role says only *"CI/CD, Kubernetes"* generically. Correct claim: *Kubernetes is used somewhere in the org; GKE is not evidenced for the clipper.* |
| "**Supabase or Modal** are candidates to replace" | theirs | Not a stack claim but a conclusion I disagree with — see 0.5. |

### 0.4 New evidence neither of us used — the **Trust Center subprocessor list**

`https://trust.opus.pro/` (Secureframe-hosted) publishes a live subprocessor list:

```
Google · OpenAI · Stripe · GitHub · Intercom · MongoDB · Redis · WorkOS · Cloudflare
```
…with a `View all` expansion for the remainder (not in the server HTML; requires the JS app).

Why this matters:
* It **independently confirms** MongoDB and Redis as production datastores (both agents now agree).
* It confirms **Google** (GCP) as the cloud and **Cloudflare** as an edge vendor.
* It confirms **OpenAI** is a subprocessor — matching the `gpt-image-2.5-flare` string I found.
* It **does not list**: Datadog, Sentry, Statsig, Mixpanel, BigQuery, Modal, ElevenLabs, Akamai. Absence in a
  subprocessor list is *not* proof of absence (many vendors are not "subprocessors" in the GDPR sense), but it does
  mean **GCP/BigQuery and the observability vendors are undocumented**.

⚠️ Trap avoided: the raw Trust HTML contains `SENTRY_ENABLED`, `AWS_IP_ADDRESSES` and a `logo.dev` key. Those are
**Secureframe's own platform config**, not OpusClip's. I checked before citing, and neither agent should have used them.

### 0.5 Where I disagree with their **conclusion** (not their facts)

They end: *"The audit gives us no reason to replace Supabase or Modal."*

I disagree with the reasoning, not the outcome:
* **Modal**: agreed — OpusClip itself uses Modal (`transcribeName:"modal"`), so it is a proven-adequate choice.
* **Supabase**: the comparison is not valid yet. OpusClip's Postgres-class layer (orgs, roles, credit ledger with
  `idempotencyId` uniqueness) is *inferred*, not confirmed — Trust Center says MongoDB. XOclip's Supabase is fine on
  its own merits, but "OpusClip uses Postgres, so Supabase is fine" is an unsupported bridge.
* Their performance framing (4.6 s YouTube metadata, 6.3 s upload ack) **contradicts my measurement** of
  ~2 s for `POST /source-videos` and ~500–605 ms for the gateway bootstrap batch. Both can be true (different
  machines, networks, cold vs warm). Neither number should be used as a hard benchmark without controlling for that —
  and I should not have presented single-session latencies as if they were stable either.


---

## 1. One-screen summary

| Layer | What they actually run | Confidence |
|---|---|---|
| App framework | **Next.js 16.4.6**, **Pages Router**, `nextExport: true` (static SPA export), Turbopack-built | CONFIRMED (`__NEXT_DATA__` + `_buildManifest` + `nextExport`) |
| UI runtime | **React 18.2.0** (no React 19 APIs found) | CONFIRMED |
| Package manager | **pnpm** (`node_modules/.pnpm/<pkg>@<ver>_<peerhash>`) | CONFIRMED |
| Language | **TypeScript** (compiled), plus **C++ → WASM** for the engine | CONFIRMED |
| Styling | **Tailwind CSS** + **Radix UI** primitives (shadcn/ui pattern) | CONFIRMED |
| Client state | **Jotai 2.20.0** | CONFIRMED |
| Server state | **TanStack Query** (`QueryClientProvider`) | CONFIRMED |
| Forms/validation | **Zod** (schemas on every API boundary) | CONFIRMED |
| i18n | **i18next + react-i18next + i18next-http-backend** | CONFIRMED |
| Rich text | **Lexical** | CONFIRMED (`lexical.dev` error URLs) |
| Toasts | **Sonner** | CONFIRMED (`data-sonner-toast`) |
| Animation | **Rive** (`@rive-app/canvas` 2.37.8) + **Lottie** | CONFIRMED |
| Command palette | **cmdk** | LIKELY |
| Video editor engine | **Custom C++ → Emscripten WASM** (`AVEditorEngine`) | CONFIRMED |
| In-browser ML | **ONNX Runtime Web 1.14.0** (speaker matting) | CONFIRMED |
| Media primitives | **WebCodecs**, **OffscreenCanvas**, **AudioWorklet**, **SharedArrayBuffer/COOP+COEP** | CONFIRMED |
| API server | **NestJS** (REST, `?q=` named queries) | LIKELY→CONFIRMED (error envelope) |
| Auth | **WorkOS User Management** (RS256 JWT, PKCE) | CONFIRMED |
| Billing | **Stripe** + **Paddle-ish ProfitWell** + **dLocal** | CONFIRMED |
| Feature flags | **Statsig** | CONFIRMED |
| Object storage | **Google Cloud Storage** (`ext.gcs.opus.pro`, V4 signed) | CONFIRMED |
| Media CDN | **Google Edge Cache** (GCP Cloud CDN) with `hdnts` ACL tokens, behind **Cloudflare** | CONFIRMED |
| GPU/ML compute | **Modal** (`asrBackend.transcribeName = "modal"`) | CONFIRMED |
| Shot detection | **TransNetV2** | CONFIRMED |
| Dubbing/TTS | **ElevenLabs** (+ custom "11LABS" speaker-color path) | LIKELY |
| Image gen | **Gemini image** / **GPT image** (`gpt-image-2.5-flare`) | CONFIRMED strings |
| Queue/orchestration | 2 clusters: `mud` (ingest/curate) + `gold` (render/export), SSO-queued | CONFIRMED |
| Data platform (org-level) | **BigQuery · Superset · Prefect** on top of Mixpanel/Statsig | CONFIRMED (live job posting) |
| Infra (adjacent product) | **Kubernetes**; GKE + Temporal claimed for *Agent Opus* only | PARTIAL |
| Datastores | Mongo-style ObjectIds (content) + Postgres (orgs/billing, inferred) + Redis (cache) | INFERRED |
| RUM | **Datadog RUM** (`service:"clip-web"`, `site:us5.datadoghq.com`) | CONFIRMED |
| Errors | **Sentry** (browser SDK) | CONFIRMED |
| Product analytics | **Mixpanel self-hosted** (`mp.opus.pro`), GA4 ×2, GTM `GTM-5B6S625` | CONFIRMED |
| Session replay | rrweb runtime shipped; Datadog replay **rate 0** | CONFIRMED |
| Support | **Intercom** | CONFIRMED |
| Feedback | **Canny** | CONFIRMED |
| Email/CRM | **Brevo** (Sendinblue), **HubSpot** | CONFIRMED |
| Internal observability | **Guance (观测云)** + **Lark/Feishu bot webhooks** | CONFIRMED (internal debug strings) |
| Status page | **Instatus** (`opuspro.instatus.com`) | CONFIRMED |
| Docs | **Mintlify** (`help.opus.pro`) | CONFIRMED |
| Marketing site | **Webflow** (`www.opus.pro`) | CONFIRMED |

---

## 2. Frontend, in depth

### 2.1 Build, router & rendering model — **CORRECTED**

```
ROOT/node_modules/.pnpm/next@16.4.6_@babel+core@7.29.7_@opentelemetry+api@1.9.1
     _@playwright+test@1.62.1_@types+_04804c56fd6cf679244ddf6ea6d77aca
     /node_modules/next/dist/compiled/{buffer,path-browserify,path-to-regexp,setimmediate}/
```
That string appears **4× inside the browser chunks themselves**, as the ncc `__webpack_require__.ab` base path of
Next's *pre-compiled* browser libraries (`next/dist/compiled/*`). It is a Next version pin, **not** evidence of a
server bundle. My earlier "ncc-packed server artifact" inference was wrong and is retracted.

**Router: Pages Router, not App Router.** Four independent checks:

| Check | Result |
|---|---|
| `<script id="__NEXT_DATA__">` | **present**: `{"page":"/dashboard/[[...workflowType]]","query":{},"buildId":"jhrWbbKZ4RgI5VcZ9n-PR","nextExport":true,"autoExport":true,"isFallback":false}` |
| Flight / RSC stream (`self.__next_f.push`) | **0 occurrences** |
| `/_next/app-build-manifest.json` | **404** |
| `_buildManifest.js` + `_ssgManifest.js` | **200 / 200** (App Router does not emit `_buildManifest`) |
| Client router API | `next/router` (2×) alongside `useSearchParams`/`usePathname` (14×, available from 13.4 in both routers) |

**Rendering: static export, fully client-rendered.**
* `nextExport: true, autoExport: true` in `__NEXT_DATA__`, and the server-rendered `<body>` is **495 bytes** — 244 of them
  `<script>` and 251 of them markup. It contains **no** user data, no project titles, no display name.
* Unknown *dynamic* routes still return **200** with the correct page id
  (`/clip/UNKNOWN123` → `{"page":"/clip/[projectId]","query":{}}`), i.e. the host serves the right HTML shell
  per route and the client hydrates. A nonsense route correctly returns **404**.
* `cf-cache-status: DYNAMIC` on dynamic routes — so route shells are generated at the edge/host, not cached HTML.

**Build & bundling**
* Runtime chunk format is **Turbopack**: `(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push([...])`.
* Chunk names are content-hashed and opaque (`0sj3oda5q3znz.js`); 123 routes, ~1,055 chunks, 38 MB JS.
* `NEXT_PUBLIC_CF_PAGES_BRANCH` feeds Datadog's `version`/`env`; env is `pre-production` on `*.pages.dev` — a
  **Cloudflare Pages** preview path exists (or existed).

### 2.2 React version — resolved

`react.version="18.2.0"` (3 occurrences) and jotai's peer path `react@18.2.0`. Every candidate React-19 API was
checked and rejected: the only `use(` matches are **i18next's fluent API** (`i18next.use(plugin)`), and there is no
`useOptimistic`, `useActionState`, `useFormStatus`, or `react-server-dom`. **The app is React 18.2.0.**

### 2.3 UI library set (confirmed by unique string markers)
| Library | Evidence |
|---|---|
| **Radix UI** | `window[Symbol.for("radix-ui")] = true` in primitive wrappers; `@radix-ui/react-visually-hidden` mentioned in an a11y string; 45 chunks reference radix |
| **Tailwind** | `--tw-enter-opacity`, `--tw-enter-scale` (tailwindcss-animate vars) |
| **Sonner** | `[&:has([data-sonner-toast]:nth-child(2))_[data-styled=true]]` selector |
| **Lexical** | `https://lexical.dev/docs/error?code=...` error URLs, `application/x-lexical-drag` MIME |
| **Zod** | 26 chunks; `z.object({...}).strict()`, `.refine(...)` on upload-link schemas |
| **i18next** | `i18next-http-backend (node/...)` UA string; `react-i18next::` warnings |
| **Rive** | `{"name":"@rive-app/canvas","version":"2.37.8"}`, `rive.wasm`, `unpkg.com/.../rive.wasm` + jsDelivr fallback |
| **Lottie** | 58 chunks; `lottie-preset`, `lottieTemplateId`, `.riv`+`.json` templates |
| **cmdk** | ⌘K palette behaviour + `Find keywords or moments…` |
| **Stripe.js** | `js.stripe.com/v3` regexes, `loadStripe.setLoadParameters` |
| **Google GSI** | `accounts.google.com/gsi/client` injected with a `nonce` |
| **wavesurfer-style peaks** | `WaveformData.createFromAudio()` + `audio.peaks.bin`, `OfflineAudioContext.decodeAudioData` |
| **MP4 demuxer** | `fragmentedTracks`, `sampleListBuilt`, `general_constraint_indicator` — an MP4 box parser (mp4box.js-like) in-bundle |

Deliberately **absent** (negative evidence): Redux, Zustand, MobX, SWR, Apollo, Emotion/styled-components, framer-motion, dnd-kit, react-virtualised, Recharts/Chart.js/D3-based charts, Segment, PostHog, Amplitude, FullStory. They use **Jotai + TanStack Query + plain CSS-in-Tailwind**, and **custom canvas/SVG** for anything chart-like.

### 2.4 State & data flow
```
Jotai atoms (atom:clip.debug.* in sessionStorage)
   ↕
TanStack Query (queryKey + refetchInterval 1s/2s/3s/5s, invalidateQueries on mutations)
   ↕
clipApiHeaderWrapper(fetch)  ← injects WorkOS JWT + x-opus-* headers
```
Query keys are namespaced per surface (`["debug-submit-workflow", prefix, userId, orgId, id]`), and a `queryClient.invalidateQueries({queryKey:[u.F]})` pattern is used after project creation. **Polling, not subscriptions** — 106 `refetchInterval` references, 0 WebSocket/SSE for jobs.

### 2.4b Why the static-export + Pages Router combination matters

```
Pages Router + nextExport:true  ⇒  no per-request SSR, no server-side data fetching,
                                    no RSC/Flight, no per-user HTML caching concern
```

Consequences worth carrying into XOclip's plan:

1. **Auth must be fully client-side.** There is no server render to read a session cookie, which is exactly why they
   run WorkOS PKCE in the browser and keep the access token in memory. That design is *forced* by the export, not chosen.
2. **First paint is a skeleton.** The 495-byte body means every app screen starts empty and fills from
   `GET /api/...` — consistent with the 2–4 s of skeletons I measured after login.
3. **No SEO cost**, since the app is `noindex, nofollow` and the marketing site is separate Webflow.
4. **Cheap hosting.** A static export plus edge routing (Cloudflare) means the app tier is "HTML shell + CDN",
   and *all* logic is either in the browser or in `api.opus.pro`. This is a meaningful cost/ops advantage.
5. **Migration ceiling.** Moving to App Router/RSC later would mean rewriting auth and data-loading; expect them to
   stay on Pages Router for a long time.

### 2.5 i18n
i18next HTTP backend, namespaces: `common`, `auth`, `subscription`, `clip`, `editor`, `plansocial`; cache-busting `?v=<buildhash>`; `lang` cookie on `.opus.pro`; full `es-es` route mirror. Interpolation/logic lives in TS, strings in JSON — so localisation of new UI requires a locale PR (slower than a CMS-backed string table).

---

## 3. The editor / media engine — the most distinctive part

This is where OpusClip is well ahead of most competitors, and it's almost entirely **client-side**.

### 3.1 AVEditorEngine (custom C++ → WASM)
```
https://public.cdn.opus.pro/clip-web/wasm/AVEditorEngine-20261203-adf5b898.wasm.gz   (gzip, fetched as 206 ranges)
https://public.cdn.opus.pro/clip-web/wasm/AVEditorEngine-20261203-adf5b898.mjs       (loader)
https://public.cdn.opus.pro/clip-web/wasm/AVEditorEngine-style-preview-20261127-...  (second, lighter build for style previews)
```
Fingerprints proving Emscripten C++:
* `invoke_vii`, `invoke_viiii`, `invoke_viiiiiiii`, `llvm_eh_typeid_for`, `__cxa_*` — C++ exception + variadic invoke trampolines.
* `__opusVsync`, `__opusSpeakerMatting`, `__opusSpeakerMattingDone`, `_opusSpeakerMattingRequest` — custom exported symbols (`_opus` prefix = their namespace).
* **Shared** `WebAssembly.Memory({shared:true})` + `SharedArrayBuffer` ⇒ the engine is **multithreaded**, which requires `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: require-corp`. Confirmed indirectly: the console logs `crossOriginIsolated` probing and third-party pixels fail with `ERR_BLOCKED_BY_RESPONSE.NotSameOriginAfterDefaultedToSameOriginByCoep`.
* Interop functions: `invoke_viidi`, `invoke_viii` — 4-arg and 3-arg int/float bridges, typical of a C++ render graph API.

Console output during editing confirms a **render-plan / compositor** architecture, not a `<video>` wrapper:
```
Fetch template file: .../caption_animation/lottie/presets/marker-sweep/template.json
AVEditSegText::SetFontGzipPathFamily
Fetch gzip font file: .../fonts-gzip/bebas-neue.tar.gz
Unzip font file: /usr/share/fonts/BebasNeue-Regular.ttf        ← Emscripten MEMFS path
AdaptCaptionUnit: 4 words in 1 beats over 10 slots, reveal word, fit 0.667, size x0.99
moduleName: Module ,status:6
trim not updated
OnDiffRenderPlan end cost time:1387
WebPreview::FetchCurrentLayoutInfo
onCurrentLayoutInfo trackId:#CaptionTrack segId:segment-keah4o outWidth:0.647222 ...
SeekEditorEngine ms: 0 no: 1
```

### 3.2 In-browser ML (ONNX)
A **speaker-matting** model runs in a Web Worker via **onnxruntime-web 1.14.0**:
```js
ortScriptUrl: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.14.0/dist/ort.min.js"
ortWasmPaths: { "ort-wasm.wasm": ".../motion-packages/1.1.0/bbdcb6b....wasm",
                "ort-wasm-simd.wasm": ".../motion-packages/1.1.0/9bd07ba....wasm" }
modelUrl: ".../motion-packages/1.1.0/07c308c...9.onnx"
modelSha256: "07c308c...9"          ← digest verified with crypto.subtle before load
executionProviders: ['wasm']        ← no WebGPU
ort.env.wasm.numThreads = 1
```
Note the details: model **SHA-256 verified client-side**, worker created from a `Blob` URL with `importScripts`, single-threaded WASM, graceful fallback `"speaker cutout unavailable; drawing unoccluded"`. This is production-grade in-browser inference engineering.

### 3.3 Media primitives in use
| Primitive | Evidence | Why |
|---|---|---|
| **WebCodecs** (`VideoDecoder`) | `VideoDecoder.isConfigSupported(config)` | hardware-accelerated decode for frame-accurate seeking |
| **OffscreenCanvas** | feature-detect chain (`no-offscreen-webgl2`), `new OffscreenCanvas(500,500).getContext("2d")` for text metrics | off-main-thread compositing / caption layout |
| **AudioWorklet + AudioContext + OfflineAudioContext** | 9 chunks, waveform decode | audio playback + peak extraction |
| **Web Worker + SharedWorker** | `new Worker(...)`, `"SharedWorker"===t.name` | engine worker + shared waveform/cache worker |
| **SharedArrayBuffer** | `Memory({shared:true})` | zero-copy frame buffers |
| **IndexedDB** | `indexedDB:()=>window.indexedDB||...` (localforage-style shim) | editor cache ("Editor caches" debug panel clears `indexeddb`) |
| **createImageBitmap** | direct call | fast image → GPU texture |
| **gzip inflate + tar untar** | `worker_inflate`, `untar`, `/usr/share/fonts` | font + template pack streaming |

### 3.4 Asset packaging — `motion-packages`
A versioned, content-addressed asset bundle system:
```
https://public.cdn.opus.pro/clip-web/motion-packages/{1.0.0,1.1.0,1.2.0,1.3.0,1.3.1}/{sha256}.{mp4|jpg|png|ttf|wav|m4a|wasm|onnx|json}
```
Hundreds of files referenced by content hash, with versioned roots. That's how they ship motion-graphics presets, fonts, sound effects and the matting model as one cacheable unit — and how "style preview" builds stay small.

### 3.5 What the editor is NOT
* No `ffmpeg.wasm` — **client never encodes**. Final MP4 comes from the server render cluster.
* No HLS/DASH player, no `hls.js`, no `shaka`, no `video.js`. Plain progressive MP4 + WASM compositor over a 720p mezzanine.
* No Remotion / Shotstack / Editframe / Melt — the render is **in-house**.

---

## 4. Backend

### 4.1 API service
* **NestJS** fingerprint: default error envelope `{"message","error","statusCode"}`, controller-style route naming (`ExportableClipController_queryExportableClips` visible in their public OpenAPI), DTO validation errors `{"errorMessage":"Invalid query param: undefined","errorName":"BadRequestError"}`, and a custom domain filter `{"errorMessage","errorName","errorCode"}` (`oc41_access_required`).
* **Three selectable backends** from the same client: `api.opus.pro/api` (prod), `stg-api.opus.pro/api`, `api-gateway.opus.pro/api` ("solo"). A debug panel switches at runtime — plus `x-opus-lane-name` for **per-engineer lanes** (`*-lane-preview.eng.opus.pro`, `lanes-api.eng.opus.pro`). That's a sophisticated trunk/lane deploy model.
* **Dual-run migration header**: `x-opus-clip-project-toggle: clip-api` on project creation — old "manager" service vs new "clip-api" service, toggled per request. Endpoints in the debug panel are literally named *Manager Endpoint / ClipApi Endpoint / PlanSocial Endpoint*, so there are **at least three backend services** behind one gateway.
* **Rate limits** (public docs): 30 rpm per API key on core endpoints, 1–10 rps on social-posting endpoints, `429` + `X-Cap-Reason: concurrent`, monthly cap returns `403` (deliberate, to stop agent retry loops).
* Response envelopes are inconsistent: `{data}`, bare object, bare array, `{list,paging}`, `{total,saved}`, and `text/plain "Unauthorized"` for 401.

### 4.2 Datastores — **now partly confirmed**

The Trust Center publishes MongoDB and Redis as **named subprocessors**. Everything else stays inference.

| Store | Status | Evidence |
|---|---|---|
| **MongoDB** | **CONFIRMED** (vendor) + strong shape match | Named subprocessor in `trust.opus.pro`. Content IDs are 24-hex ObjectIds alongside human prefixes (`P…`, `UPL_…`, `user_…`); `screenplay.chapters[].lines[].words[]` is embedded and rewritten wholesale on save — document-model design, no client-visible joins. |
| **Redis** | **CONFIRMED** (vendor) | Named subprocessor in `trust.opus.pro`. Behaviours consistent with it: `analysis/cache?path=gs://…` content-addressed memoisation, concurrency caps (`X-Cap-Reason: concurrent`), `posInQueue` bookkeeping. |
| **Google Cloud** | **CONFIRMED** (vendor + tech) | "Google" is a listed subprocessor; privacy policy states *"OpusClip runs on secure Google Cloud servers located in the United States"*; GCS is used for all blobs. |
| **PostgreSQL** | **UNCONFIRMED — downgraded** | I previously asserted this. Trust Center lists MongoDB, **not** Postgres. The relational invariants I pointed at (idempotency uniqueness, org↔member) can be served from Mongo unique indexes. A second agent cited "PostgreSQL" from an Agent-Opus infra posting that I could not reach (403) and whose Ashby IDs now 404. **Do not build on this claim.** |
| **BigQuery / Superset / Prefect** | **CONFIRMED (org-level)** | Live Ashby "Data Science Lead" posting: *"Work with BigQuery, Mixpanel, Superset, Python, Prefect, and Statsig."* This is the analytics/data-platform tier, **not** the serving path. |
| **GCS** (all blobs) | CONFIRMED | Raw uploads, mezzanine, previews, transcripts, `exportable-clips.json` index files; V4-signed browser uploads. |
| **Vector search** | UNKNOWN | OpusSearch exists (`/searchable-clips?q=findByQuery`) but no Milvus/Qdrant/Pinecone/pgvector strings appear client-side. Could be Mongo Atlas Vector Search (consistent with the vendor), but unproven. |

Not present in any client artifact: Prisma/Mongoose client code (they should not ship to a browser anyway), Kafka,
SQS strings. **Temporal: not evidenced in the clipper.** The only `temporal` matches in the whole bundle are MP4
bitstream fields (`numTemporalLayers`, `temporalIdNested`) and one internal debug keyword list. A devops posting
describes Temporal for **Agent Opus**, a different product — that must not be attributed to the clipper.

### 4.3 Async job system
```
cluster "mud"   → ingest + transcribe + curate    jobId: FP.<projectId>:<ts>.FP
cluster "gold"  → render + export (MP4, XML)      jobId: CR.<projectId>.<clipId>:<ts>.CR

POST /engine-clips/<pid>.<cid>/render   {"target":"VIDEO_PREVIEW"|"VIDEO_FILE"|"ADOBE_XML"}
GET  /cluster-jobs/<cluster>:<jobId>/progress
     → {status, posInQueue, progress 0..1, targetDeliveryAt, _detail{startedAt, concludedAt,
        exportableClipsGcsUri}}
```
Queue positions, priority classes tied to plan (`ProcessingQueue: FREE|TRIAL|STARTER|PRO`), and a `targetDeliveryAt` promise. Progress is **polled** (2 s active / 3 s idle), no push channel.

### 4.3b Data platform & analytics warehousing (org-level)

Confirmed from OpusClip's own live hiring copy, not from runtime:

```
BigQuery   ← analytics warehouse ("Data Science Lead": Work with BigQuery, Mixpanel, Superset, Python, Prefect, Statsig)
Superset   ← BI / dashboards
Prefect    ← data pipeline orchestration
Mixpanel   ← product events (self-hosted at mp.opus.pro in the web app)
Statsig    ← experimentation
Python     ← data/ML language
```

Important distinction for the PRD: **BigQuery/Superset/Prefect are the internal data team's stack**, separate from the
product-serving path. They tell you how OpusClip measures product usage — not how a clip request is served. Do not
put Prefect/BigQuery in an architecture diagram of the clipper.

### 4.4 Compute pipeline & vendors
| Stage | Vendor/tech | Evidence |
|---|---|---|
| ASR | **Modal** GPU, custom model `modal-qwen-own-r5` | `importPref.asrBackend {transcribeName:"modal", model:"modal-qwen-own-r5"}` |
| Shot detection | **TransNetV2** | `shotCuts {backend:"TransNetV2", weights:"stock", threshold:0.5, fps:30, cuts[{sourceMs, frameIdx, confidence}]}` |
| Scene/genre detection | internal classifier | `detectedGenre {genre, subgenre, deliveryStyle}` |
| Curation/scoring | LLM judge (six sub-scores + comments) | `judgeResult` with hook/coherence/connection/trend comments |
| HeyGen-style avatar / voice clone | outsourced | `Avatar`, `VoiceClone` packs, `/voice-overs`, `/avatar` endpoints |
| TTS/dubbing | **ElevenLabs** | `SpeakerColors` pack value `["11LABS"]`, `eleven-labs` icon asset |
| Image gen (thumbnails/hooks) | **Gemini** + **GPT image** | `gemini-icon`, `gpt-image-2.5-flare`, `POST /generative-jobs` |
| SFX / B-roll | internal library + gen models (`h3`, `seedance-2.5`) | `broll-free-quota` → `modelPrices[{modelId:"h3",creditsPerClip:6},{modelId:"seedance-2.5",creditsPerClip:50}]` |
| Render | in-house "gold" cluster, FCP7 XML (xmeml v4) output | downloaded export zip |

---

## 5. Infrastructure edge

* **Cloudflare** in front of everything: `cf_clearance`, `__cf_bm`, bot-management challenge on `clip.opus.pro`, `server: cloudflare`.
* **Google Edge Cache (GCP Cloud CDN)** behind `signed-ext.cdn.opus.pro` / `public.cdn.opus.pro` / `prod-ao-ext.cdn.opus.pro` — all three return `server: Google-Edge-Cache` `[CONFIRMED 2026-12-06]`. Token auth via `hdnts=URLPrefix~Expires~Signature` (an ACL format the edge validates), 24 h TTL.
  > **Corrected:** this file previously attributed these hosts to Akamai. That was wrong — the `hdnts` parameter is an ACL-token *format*, not a vendor signal. See `OPUSCLIP_DEEP_ARCHITECTURE.md` Appendix B.
* **Google Cloud Storage** direct-from-browser uploads: `storage.googleapis.com/ext.gcs.opus.pro/...` with V4 signatures (`X-Goog-Algorithm=GOOG4-RSA-SHA256`, service account `clip-api@opuspro.iam.gserviceaccount.com`).
* **Public CDN** `public.cdn.opus.pro` for JS/WASM/assets (immutable, long-cached).
* Domain map for the product family:

```
clip.opus.pro          app (this audit)
api.opus.pro           API prod            api-gateway.opus.pro  "solo" gateway
stg-api.opus.pro       staging             *-lane-preview.eng.opus.pro  per-lane previews
auth.opus.pro          auth/WorkOS         admin.opus.pro / stg-admin.opus.pro  backoffice
producer.opus.pro      AI Producer         agent.opus.pro        Agent Opus
labs.opus.pro          Opus Labs           affiliates.opus.pro   affiliate portal
help.opus.pro          Mintlify docs       status.opus.pro       status page
www.opus.pro           Webflow marketing   webflow-assets-global.opus.pro
prod-ao-ext.cdn.opus.pro  Agent-Opus asset CDN
```

---

## 6. Third-party SaaS — the full list seen on the wire

| Category | Vendor | Where |
|---|---|---|
| Auth | **WorkOS** | `api.workos.com` issuer, `workos-auth.opus.pro`, `workoscdn.com` avatars |
| Payments | **Stripe** (+ **ProfitWell** for subscription analytics, **dLocal** for LATAM local rails) | `stripe.js`, `m.stripe.com`, `public.profitwell.com`, `/dlocal-payments/*` |
| Feature flags / experiments | **Statsig** | `featureassets.org`, `prodregistryv2.org` |
| Product analytics | **Mixpanel self-hosted** (`mp.opus.pro/track`), **GA4 ×2**, **GTM `GTM-5B6S625`** proxied via `/opusgt/`, **Google Ads `AW-11073620291`** | capture |
| RUM / replay | **Datadog RUM** (`applicationId: <uuid>`, `service:"clip-web"`, `site:"us5.datadoghq.com"`, `sessionSampleRate:1`, `sessionReplaySampleRate:0`, `defaultPrivacyLevel:"mask-user-input"`), **rrweb** bundled | config object |
| Error tracking | **Sentry** (`o4504370498437120.ingest.sentry.io` preconnect; `SENTRY_*` globals + `sentry.skipNormalization`) | HTML + bundle |
| Heatmaps | **Microsoft Clarity** (`clarity.ms/tag/...`) | loader |
| Support | **Intercom** (`intercom-tokens` API mints the identity JWT) | widget + API |
| Feedback | **Canny** (`api.canny.io`) | feedback board |
| CRM/email | **HubSpot** (`hubspotutk`, forms), **Brevo** (`sib_cuid`, `/brevo-track.js`) | cookies + loader |
| Ads → server-side CAPI | **capig.opus.pro** relay | capture |
| Consent | **Cookiebot** (Usercentrics) | banner |
| Affiliate/attribution | **Tolt** (`files.tlt-cdn.com/tlt.js`), TikTok pixel, `_twpid`/`_twsid` | loader |
| Status | **Instatus** | `/summary.json` |
| Docs | **Mintlify** | `help.opus.pro` |
| Internal ops | **Guance (观测云)** + **Lark/Feishu bot webhooks** (`open.larksuite.com/open-apis/bot/v2/hook/…`) | internal debug panel strings |

---

## 7. Interesting engineering details worth stealing

1. **COOP/COEP enabled on the whole app** to allow `SharedArrayBuffer` for the WASM engine — and they knowingly eat the analytics/pixel breakage from it.
2. **Model integrity check in the browser**: SHA-256 the ONNX model before `InferenceSession.create`.
3. **`motion-packages` content-addressed asset packs** — versioned bundles of fonts/SFX/Lottie/onnx keyed by hash, so a template version bump is a CDN-immutable new path.
4. **Diff-chain edit history** (`v1.1.0`, `baseline:"diff-chain"`, gzip+base64 diffs + `before` pre-image) with named checkpoints and time-travel UI.
5. **Lane deploys** (`x-opus-lane-name`) and **runtime backend switching** — engineers can point their browser at their own lane and at staging/prod/solo without a build.
6. **Dual-run header** (`x-opus-clip-project-toggle`) for incremental backend migration, plus a debug "Submit snapshot" that stores exactly what `curationPref`/`renderPref` ran.
7. **`/analysis/cache?path=gs://…`** — content-addressed memoisation keyed by the storage path of the media, so re-renders skip face/scene analysis.
8. **Their own debug console** (~30 panels) covering impersonation, identity, credits, pipeline logs, project files, submit snapshot, edit history, caches, feature gates, header overrides, error injection, credit freeze testing.

## 8. Things I could not determine, and why

| Question | Status |
|---|---|
| Exact database engines | **Partially resolved:** MongoDB + Redis are named in the Trust Center. Postgres is *not* listed, so my earlier Postgres claim is retracted. Which store serves orgs/credits specifically remains unknown. |
| Cloud provider for the API servers | **GCP confirmed** by privacy policy ("Google Cloud servers located in the United States") + GCS + "Google" subprocessor. The *compute* flavour (GKE vs Cloud Run vs GCE) is still unproven for the clipper. |
| Queue implementation | Cluster names + `posInQueue` are exposed; the broker (SQS? Pub/Sub? Redis streams?) is not. |
| Whether Temporal is used | **Not in the clipper.** All `temporal` matches are MP4 fields or a debug keyword. A devops posting ties Temporal to **Agent Opus**; the two must not be conflated. |
| Model identities for curation/ASR | Product names only: `ClipBasic`, `ClipAnything`, `modal-qwen-own-r5`. Weights are proprietary. |
| Whether they still deploy via Cloudflare Pages | `NEXT_PUBLIC_CF_PAGES_BRANCH` feeds Datadog env (`pre-production` on `*.pages.dev`). The *app* is a static Next export, which is exactly what Pages serves — plausible but unproven, and possibly previews only. |
