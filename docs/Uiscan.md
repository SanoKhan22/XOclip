# XOclip web actions and latency audit

**Date** 2026-12-05
**Source snapshot** `c9dd3f8` on `clip/saas-foundation`
**Runtime** Signed-in Chromium on `http://127.0.0.1:8769`. nginx served the static export from `saas/web/out` and its loaded configuration used the EU Modal API by default. This audit covers the hosted Next.js dashboard, its preview and Studio-gated routes, and the cloud services those actions reach.

## Counts and how to read them

- **15 Next.js page entries** across [the App Router](../saas/web/app). Eight are hosted destinations or the authentication callback, three are preview or Studio bridges, and four are local-only Settings routes. Query-driven views such as a selected video or Creator Activity are separate screens within those routes. The generated 404 artifacts are outside the 15.
- **402 JSX callback declarations across 53 TSX files** under `saas/web/app`, `components` and `features`, including **206 `onClick`, 73 `onChange`, and 14 `onSubmit`**. This exact source count includes shared, repeated, legacy and component callbacks. Links, browser events and hook effects can navigate or fetch without such a declaration. A variable number of cards, transcript lines, accounts and filters is rendered per workspace, so a count of physical clicks or buttons across all users would vary.
- **53 explicit FastAPI method decorators** in `saas/api/*.py`, including health, config and read, write and delete variants. This counts source operations, not automatically generated framework endpoints or Studio `/api/*`.
- The [action catalog](#action-catalog) lists **101 stable action families**, with separate rows where the backend effect differs. Timings are attached to a measured action and environment. A dash means timing remains open. Browser automation latency includes the measurement harness and visibility checks. A 900 ms page-observation window does not guarantee every background request completed.
- The new session performed page visits and read actions. Browser analytics can post automatically during clip review. State-changing controls were traced in source and matched to existing evidence where available. Fresh render jobs, provider inference tests and destructive actions were excluded. The read-only Find models action did contact the provider through the Modal diagnostic.

## All 15 routes and what they show

The listed live times are **navigation to DOMContentLoaded**, not time to fully loaded account data. All 15 navigations received HTTP 200 from the local static server in this run. Four show a 404 heading because the hosted export serves a pre-rendered not-found document at those URLs. [Source route gates](../saas/web/app/settings/page.tsx) · [Static export setup](../saas/web/next.config.ts)

| URL | Appearance and availability | Live DCL | Requests observed in the initial window |
| --- | --- | ---: | --- |
| `/` | Hosted Home with composer and three Recent Jobs cards | 53 ms | Bootstrap 670 ms TTFB, processing usage 615 ms TTFB. Both returned 200. |
| `/videos/` | Hosted All Videos with grid/list, project cards, Favourites and Collections. `?job=…` opens clip cards in this route | 39 ms | Bootstrap 435 ms, usage 401 ms, saved library 364 ms and two distinct or repeated detail requests visible at the route-template level, 190 and 357 ms. |
| `/creators/` | Creator entry. A selected creator has Clips, Setup, Activity and a hosted Live placeholder | 39 ms | Bootstrap 156 ms and creator list 188 ms. |
| `/usage/` | Processing allowance and usage. AI, Live and billing accounting are separate outstanding capabilities | 36 ms | Processing usage 291 ms. |
| `/settings/profile/` | Settings shell and account profile | 38 ms | Profile 98 ms. |
| `/settings/ai/` | Hosted operator AI tab in Settings. The initial observation showed a loading state | 35 ms | Profile 94 ms in the initial observation. See the dedicated AI timing below. |
| `/staging/ops/` | Operator queue, job lookup and pause/resume | 32 ms | Admission 301 ms, queue 231 ms. Both returned 200 in the available operator session. |
| `/staging/` | Auth callback or return entry. Existing signed-in session returned to Home | 38 ms | Home bootstrap 163 ms, usage 236 ms, creators 217 ms and three project detail prefetches at 283, 354 and 438 ms. |
| `/settings/` | Local Studio settings entry. Hosted response shows a 404 screen | 34 ms | No matching API response in the window. |
| `/settings/security/` | Studio password, recovery and account controls. Hosted response shows a 404 screen | 35 ms | No matching API response. |
| `/settings/apps/` | Studio Connected Apps. Hosted response shows a 404 screen | 23 ms | No matching API response. |
| `/settings/storage/` | Studio storage settings alias. Hosted response shows a 404 screen | 27 ms | No matching API response. |
| `/upload/` | Sample Upload page and file picker. Hosted submissions use the shared composer | 31 ms | No matching API response. |
| `/projects/` | Preview projects list | 40 ms | No matching API response. |
| `/project/` | Preview or Studio project bridge. Without an ID this run showed Project unavailable | 28 ms | No matching API response. |

## How to attribute an action

| Layer | What to measure or expect |
| --- | --- |
| Browser | Click to first visible feedback, click to enabled content, and request count. A React state update, Next route transition, or query-cache hit can finish without a FastAPI call. Track menu open separately from its selected action. |
| App transport | nginx forwards relative hosted API requests to the default EU Modal web API. Capture response status, request TTFB, and total response time. A fast HTML document can coexist with slow account data. |
| Supabase Auth | Google sign-in redirects through Supabase. Protected API routes verify ES256 in the API and use cached JWKS. Key fetch, eligibility refresh and privileged checks can add distinct phases. Postgres checkout and SQL are separate from Auth HTTP. |
| Supabase PostgreSQL | FastAPI uses psycopg and scoped data-access functions. Most user operations enforce workspace membership at the API boundary. Measure `db_pool` and `sql`. The latter includes client query round-trip, so it differs from PostgreSQL executor time. |
| R2 | Authorized API responses provide signed URLs. The browser uploads parts, plays media and downloads directly. Transcript reads can bring private JSON from R2 through FastAPI. Measure R2 transfer and first frame separately from API signing. |
| Modal processing | Modal hosts the FastAPI service, a diagnostic function and separate render/remake workers. Many clicks reach the API container without starting a worker. For a job, record acceptance, queue wait, claim, processing stages, publication and first playable frame separately. |

Sources include [API registration and timing middleware](../saas/api/app.py), [auth](../saas/api/auth.py), [database dependency](../saas/api/dependencies.py), [pool and SQL timing](../saas/api/db_pool.py), [storage](../saas/storage/r2.py), [EU API deployment](../saas/workers/modal_api_eu.py), and [worker functions](../saas/workers/modal_app.py).

## Observed service phases

| Live sample | Browser TTFB | Server-Timing details |
| --- | ---: | --- |
| First sampled Home bootstrap | 670 ms | API 448.92 ms, JWT 160.34 ms including JWKS 159.15 ms, Auth HTTP 143.07 ms, checkout 0.08 ms, SQL 97.39 ms, signing 2.95 ms |
| Warmer bootstrap on Creators | 156 ms | API 68.59 ms, JWT 1.31 ms, checkout 0.03 ms, SQL 22.49 ms, signing 2.06 ms |
| All Videos library | 364 ms | API 105.43 ms, JWT 1.02 ms, checkout 0.03 ms, SQL 62.69 ms |
| Creator list | 188 ms | API 103.96 ms, JWT 1.13 ms, checkout 0.03 ms, SQL 60.90 ms |
| Processing usage page | 291 ms | API 62.99 ms, JWT 0.87 ms, checkout 0.02 ms, SQL 19.82 ms |
| Profile | 98 ms | API 3.61 ms, JWT 0.62 ms. No DB phase was reported. |
| Ops admission / queue | 301 / 231 ms | Auth HTTP 51.54 / 37.36 ms, checkout 0.04 / 0.03 ms, SQL 21.53 / 64.01 ms |
| Three detail prefetches after callback → Home | 283 / 354 / 438 ms | Checkout 78.57 / 74.98 / 94.23 ms. SQL 43.01 / 38.90 / 39.65 ms. |

The initial Home response shows a key fetch and eligibility work. Those headers alone do not prove container cold start. JWT includes JWKS and API includes its own subphases, so adding every field would double-count time. The prefetch run shows checkout contention in one burst. Repeat with prefetch enabled and disabled under the same workload before concluding it degrades ordinary clicks.

## Action catalog

`W` means `/v1/workspaces/:workspace`. `J` means `W/jobs/:job`. `C` means `J/clips/:clip`. The browser always runs UI and navigation. The service column lists additional effects. When a table says “browser”, opening the control itself does not need a data mutation. A subsequent choice, link activation, prefetch or media request may still make a network call.

### Shell, Home and submission

[Shell](../saas/web/components/workspace-shell.tsx) · [Home](../saas/web/features/home/local-home.tsx) · [Composer](../saas/web/features/projects/local-library.tsx) · [Upload client](../saas/web/features/staging/staging-client.ts) · [Upload API](../saas/api/uploads.py#L112) · [Job admission](../saas/api/jobs.py#L158)

| ID | Control or trigger | Browser → service effect |
| --- | --- | --- |
| S01 | Initial Home or reload | Restore session, read bootstrap. Supabase PostgreSQL supplies workspace, jobs and favourite IDs. Creators and usage may follow or run in parallel. |
| S02 | XOclip logo or Home sidebar | Next Link to Home. Reuse query data where available. Hydrate only missing or stale data. |
| S03 | All Videos sidebar or View all videos | Next Link. Reuse bootstrap jobs. Saved library, detail prefetches, and pagination have their own reads. |
| S04 | Recent Jobs sidebar anchor | Scroll to section in the same Home document. |
| S05 | Creators sidebar | Navigate to Creator selection or profile. Authorized creator query reads `xoclip.creators` and scoped jobs when opening Clips. |
| S06 | Profile or Settings sidebar | Hosted Settings entry targets Profile. `GET /v1/me/profile` reads session identity, with no PostgreSQL phase in the sample. |
| S07 | Usage sidebar | `GET /v1/me/processing-usage` when the shared query needs data. PostgreSQL aggregates recorded source usage. |
| S08 | Collapse sidebar, open/close mobile rail, Skip to content | Browser layout, focus, and preferences. |
| S09 | Sign in with Google | Supabase OAuth redirects through Google. Callback restores the session before protected reads. The browser auth config is inlined on the promoted build, with an endpoint fallback. |
| S10 | Sign out | Supabase session sign-out and identity reset. The account-scoped query client and pending hosted UI state must clear. |
| S11 | Retry loading Home or library | Refetch the failed query. The legacy fallback is possible only when the bootstrap route returns 404. |
| H01 | Choose/drop MP4 or Add another | Browser file picker, attachment list and local validation. Network transfer begins in the submission flow. |
| H02 | Remove attachment or clear preview | Browser state. An earlier failed upload may still have its own rejected or pending server state. |
| H03 | Recipe pill, Options open/close | Browser state until submission. Recipe changes supported duration fields. |
| H04 | Creator picker and options edits | Loaded creator defaults and browser draft. Selected creator/overrides go in job admission. |
| H05 | Make clips or retry eligible upload | Create/resume upload session in PostgreSQL, sign part URLs via FastAPI, upload bytes directly to R2, finalize in FastAPI, then submit `POST W/jobs`. |
| H06 | Finalize multipart upload | R2 head/list/complete, object verification and duration probe. PostgreSQL upload session becomes ready or rejected. Invalid/short media can return 422 and fail before job admission. |
| H07 | Admit a clip job | Join workspace, check idempotency, admission pause, ready source, account/workspace quotas and overrides. Create queued job and attempt and reserve usage. Commit before background worker dispatch. |
| H08 | Worker processes job | Claim attempt, read R2 source, transcribe/select/render, publish artifacts and transcript to R2 and update PostgreSQL. At no usable speech the job can complete with zero clips. |
| H09 | Recent Jobs thumbnail | Next Link to selected project. Detail cache/prefetch reuse when available, otherwise `GET J/detail`. Published preview grants and thumbnails are signed here. |
| H10 | Show refusal, retry or remove invalid row | Client exposes rejected upload result. Backend finalize returns 422 for a policy rejection. A rejected upload has no admitted job, worker or processing usage reservation. |

### All Videos, favourites and collections

[All Videos](../saas/web/features/projects/local-videos.tsx) · [Card actions](../saas/web/features/library/card-actions.tsx) · [Mutation cache and saved-item reads](../saas/web/features/staging/hosted-marks.ts) · [Library API](../saas/api/library.py#L69) · [Library SQL](../saas/data/library.py) · [Undo Delete](../saas/web/features/staging/hosted-query.tsx)

| ID | Control or trigger | Browser → service effect |
| --- | --- | --- |
| V01 | Videos, Favourites and Collections tabs | Browser view state. Saved view consumes `GET W/library` and hydrates referenced jobs/clips with separate reads where needed. |
| V02 | Grid/list, Filters, Sort | Browser preferences and transformations of loaded rows. A local list filter cannot match unrequested pages. |
| V03 | Apply/clear filter, close toolbar | Browser state, with no hosted write. |
| V04 | Load more videos | Cursor-based `GET W/jobs?before=…`. PostgreSQL reads the next workspace page. |
| V05 | Open video thumbnail or menu Open | Client route/history change. Reuse detail when warm. Read `J/detail` on a miss. |
| V06 | Hover/focus card, idle likely destinations | Query prefetch for completed projects. Idle list warmup can fetch up to three details. Expensive media is requested separately on demand. |
| V07 | Job-level Favourite heart | Optimistic feedback and ordered mutation. `PUT/DELETE W/favourites/job/:job` changes `library_items` and returns the saved library snapshot. |
| V08 | Open or close collection picker | Browser menu using the loaded library. |
| V09 | Add to/remove from a collection | `PUT/DELETE W/collections/:collection/items/:kind/:item`. PostgreSQL updates membership and FastAPI returns the library snapshot. |
| V10 | New collection | `POST W/collections`. PostgreSQL inserts a collection scoped to the current account and workspace. |
| V11 | Rename collection | `PATCH W/collections/:collection`. PostgreSQL updates the authorized collection and returns updated library. |
| V12 | Delete collection | `DELETE W/collections/:collection` removes that collection and its membership rows. Original videos and clip artifacts remain. |
| V13 | Choose a collection or return to all collections | Browser section selection. A saved-item read may be necessary if referenced objects are missing from the view. |
| V14 | Video Delete | Hide immediately and offer Undo. On expiry `DELETE J` checks owner and active job/remake, then soft-hides the video in PostgreSQL. Failure restores UI. |
| V15 | Undo a pending delete | Cancel the timer and restore UI across client routes. A timely Undo sends zero deletes. The window is eight seconds, which is an intentional delay. |
| V16 | Select items or download all/ZIP where offered | Browser selection, followed by download where wired. Studio ZIP is `/api/clips.zip`. Hosted individual downloads use signed links. Verify a separate hosted batch ZIP contract before claiming parity. |
| V17 | Retry saved items or library | Re-run the failing hosted reads within the account scope. |

### Project and clip cards

[Project view](../saas/web/features/projects/project-detail.tsx) · [Inspector controls](../saas/web/features/projects/local-clip-controls.tsx) · [Transcript](../saas/web/features/projects/recorded-transcript.tsx) · [Project API](../saas/api/jobs.py#L241) · [Remake API](../saas/api/remakes.py#L47)

| ID | Control or trigger | Browser → service effect |
| --- | --- | --- |
| P01 | Open or reload project deep link | `GET /v1/me/bootstrap?job_id=…` can provide authorized detail on a cold document. Fallback or a cache miss can need `GET J/detail`. API reads job/artifacts and signs ready preview URLs. |
| P02 | Back to All Videos, browser Back/Forward | Browser history and shared caches. Direct navigation still must restore the correct selected record. |
| P03 | Poll active project, retry detail | `GET J/detail` on active project polling or explicit retry. PostgreSQL reports worker progress. Reads do not spawn workers. |
| P04 | Stop generation opener or Keep generating | Browser confirmation. No cancellation request until confirmed. |
| P05 | Confirm Stop generation | `POST J/cancel`, PostgreSQL state update subject to ownership/status. Worker observes cancellation at checkpoints. Previously accepted usage follows the existing reservation policy. |
| P06 | Clip grid/list, sort, filter or select | Browser transforms loaded clip list. Impression tracking can run with changed visibility. |
| P07 | Clip thumbnail/play card or select another clip | Browser opens/switches inspector. Reuse a valid preview grant or `GET C/links` on fallback, then direct R2 range requests. |
| P08 | Close inspector, Escape or Back | Restore focus and selection/history. No clip content write. |
| P09 | Native player play/pause, seek or fullscreen | Browser/media controls. The player can issue R2 byte-range reads. No SQL or render for ordinary playback. |
| P10 | Retry failed/expired preview | API authorizes the clip and issues signed URLs, then media reloads from R2. Count redundant requests during expiry/retry separately. |
| P11 | Download clip | Use a download grant when appropriate or resolve `C/links`. File comes from R2. A download-intent event may be emitted separately. |
| P12 | Copy caption/post text | Clipboard copy plus feedback. Copy and video rendering are separate operations. |
| P13 | Score or reason display | Render stored AI metadata from project detail; opening the inspector does not recompute the score. |
| P14 | Clip Favourite on a card or in inspector | Same ordered optimistic library mechanism as job heart with `clip` item kind. |
| P15 | Inspector collections picker, checkbox, Done, Cancel | Picker/draft is local. Done sends one membership write per changed collection via `W/collections/…/items/clip/…`. Cancel closes without saving the draft. |
| P16 | New collection from the inspector | Create through `POST W/collections`. If a clip is then assigned, membership is a distinct write. |
| P17 | Clip Delete or Undo | Same shell timer pattern. `DELETE C` soft-hides the authorized clip after the delay and checks for active remakes. |
| P18 | View transcript | Mount panel and `GET J/transcript`. FastAPI checks metadata in PostgreSQL, stages word JSON from R2, validates it and signs the source video. The browser can then read source media directly. |
| P19 | Hide or reopen transcript, Retry | Hide unmounts and can abort the request. Reopen starts the effect again. Retry sends another transcript read. |
| P20 | Click transcript timestamp | Browser seeks the source video after metadata is ready. R2 can serve a new range. |
| P21 | Open edit controls or choose start/end, caption, layout, facecam | Draft fields are local. Hosted editor can read workspace `/clip-options` and per-clip `/remakes` to initialize. |
| P22 | Save title and description only | `PATCH C/details` updates artifact metadata after membership and concurrent remake checks. No re-render. |
| P23 | Save and re-make clip | `POST C/remakes` validates edit, checks current state and reserves remake work. Commit precedes background dispatch. Dedicated Modal remake worker reads source, renders and publishes a revision. |
| P24 | Remake status, retry or open revised clip | Poll `C/remakes/:id` while active, refresh detail when complete, and obtain playback for the updated revision. |
| P25 | Clip impressions and download-intent analytics | `POST J/clip-choices` validates clip membership and media revision and records choice events in PostgreSQL. Can fire without clicking a mutation button. |
| P26 | Post now, queue, choose social account where offered | Wired Studio controls use `/api/accounts` and `/api/posts`. Hosted social publishing remains a separate release. |
| P27 | Report error or choose another video | Browser navigation or report behavior when supplied by the active surface, with no hosted retry job implied by choosing a new source. |


### Creator, Source and Live

[Creator sidebar and writes](../saas/web/features/creators/local-creators.tsx) · [Creator tabs](../saas/web/features/creators/local-creator-workspace.tsx) · [Setup and Activity](../saas/web/features/creators/local-creator-setup.tsx) · [Twitch API](../saas/api/twitch.py) · [Creator SQL](../saas/data/creators.py)

| ID | Control or trigger | Browser → service effect |
| --- | --- | --- |
| C01 | Open or switch creator in sidebar | Next Link preserves the document. Bootstrap and creator data are reused when in cache. |
| C02 | New Creator dialog open/cancel | Browser dialog and draft. |
| C03 | Save new creator | `POST W/creators` checks membership and inserts creator. Browser updates creator cache and routes to the new workspace view. |
| C04 | Clips tab | Same document. Uses the creator-filtered `GET W/jobs?creator_id=…` cache. The creator-scoped composer can submit an MP4. |
| C05 | Creator Clips view, cards, filters and pagination | Same card/detail behaviors as All Videos, scoped to the creator. View preferences are local. Pagination uses creator ID and cursor. |
| C06 | Setup tab | Existing creator record supplies stored defaults and linked Twitch identity. Mounting the tab does not require a second creator read while cache is fresh. |
| C07 | Change setup fields, discard, save | Draft changes are local. Hosted save sends `PATCH W/creators/:creator`. PostgreSQL updates supported name/defaults and returns the creator. Studio exposes a broader set of settings. |
| C08 | Connect or disconnect Twitch channel | Authorized PUT or DELETE on the creator's `/twitch-channel`. Connect can call Helix for identity before persisting metadata. |
| C09 | Browse Twitch recordings or load more | Creator-scoped `GET …/twitch-vods` calls Twitch metadata using the linked channel and pagination. Choosing a returned item can reuse its metadata. |
| C10 | Paste, preview, clear or check Twitch range | Existing creator-scoped POST preview validates link and range and can read usage and Twitch metadata. Clear is client-side. Preview starts no render and makes no processing reservation. Public Home and guest intake remain separate roadmap work. |
| C11 | Activity tab | Creator-scoped jobs read on a cache miss. Render job and attempt summary from the existing rows. |
| C12 | Load older Activity or retry | Creator jobs API with cursor or repeat the failed read. |
| C13 | Activity row → project | Next Link preserves cache and opens the hosted project. |
| C14 | Live tab | Hosted placeholder. Studio has separate start/stop, manual last-30/60-second clips, monitoring and stream opens. The hosted Live contract and allowance are open. |
| C15 | Delete creator and full Studio automation/posting defaults | Studio-only controls use local creator routes. The hosted FastAPI creator router has GET, POST and PATCH operations. |

### Profile, AI, Usage and Operations

[Settings shell](../saas/web/features/settings/local-storage-settings.tsx) · [Profile hook](../saas/web/features/staging/hosted-profile.ts) · [AI UI](../saas/web/features/settings/local-ai-settings.tsx) · [Ops UI](../saas/web/features/staging/hosted-ops.tsx) · [FastAPI Ops](../saas/api/ops.py#L111) · [Usage UI](../saas/web/features/usage/local-usage.tsx)

| ID | Control or trigger | Browser → service effect |
| --- | --- | --- |
| A01 | Profile display or Retry profile | `GET /v1/me/profile` verifies identity and returns ID/email. Route-local hook can read again on a remount. |
| A02 | Usage display and Refresh usage | `GET /v1/me/processing-usage` reads account processing allowance and usage. UI can refresh around the UTC reset. |
| A03 | Open AI Settings or retry status | Profile and operator-gated `GET /v1/ops/recorded-ai`. Status calls the Modal AI diagnostic function synchronously and PostgreSQL supplies the saved default when applicable. It is separate from selecting clips on a production recording. |
| A04 | Find models | `GET /v1/ops/recorded-ai/models`, authorized operator, synchronous Modal AI diagnostic and provider model discovery. The handler declares no PostgreSQL connection dependency. |
| A05 | Search/select a discovered model or enter model ID | Browser filtering and candidate draft. Model calls happen on Test. |
| A06 | Test connection | `POST /v1/ops/recorded-ai/test` reads the saved default and waits for the Modal diagnostic and provider response. No default activation. |
| A07 | Test candidate model | `POST /v1/ops/recorded-ai/test-candidate` waits for provider inference on a synthetic sample. A passing result records a test in `recorded_ai_model_checks`. Provider timing displayed by this UI excludes surrounding overhead. |
| A08 | Save as default | `PUT /v1/ops/recorded-ai/default` activates a valid recent successful test scoped to the operator. New jobs pin the chosen model. This does not re-test the provider or rerender earlier jobs. |
| A09 | Queue and admission status, refresh queue | Operator Auth then `GET /v1/ops/queue` and/or `GET /v1/ops/admission`. SQL reads queue state and bounded recent failures. |
| A10 | Pause/resume new admissions | `PUT /v1/ops/admission` updates the admission control record. Existing jobs can continue. |
| A11 | Look up a job or attempt | `GET /v1/ops/jobs/:job` reads job and attempt history. Tracking details are not public. |
| A12 | Studio-only Storage, Security, Connected Apps | Device folder browse/move, password/account maintenance and OAuth controls use Studio's `/api/*` paths or provider redirects. These four hosted Settings routes show a 404 screen. |
| A13 | Billing, credits and advanced analytics | Planned features. Hosted processing allowance and clip-choice events already exist, with separate accounting semantics from billing or full analytics. |

### Other automatic events and preview surfaces

[Hosted library](../saas/web/features/staging/hosted-library.ts) · [Hosted marks](../saas/web/features/staging/hosted-marks.ts) · [Auth session](../saas/web/features/staging/hosted-session.ts) · [Dispatch](../saas/workers/dispatch.py) · [Studio shell controls](../saas/web/features/shell)

| ID | Control or trigger | Browser → service effect |
| --- | --- | --- |
| B01 | List polling while jobs are active | About every 3 s, active IDs can each issue a status GET. Completion can invalidate a list. A visit with only completed jobs avoids those active polls. |
| B02 | Detail polling while the selected job is active | About every 2.5 s, the active detail query refetches. It stops when the job becomes terminal or the relevant condition is false. |
| B03 | Remake polling while a revision is active | First timer about 1.5 s, later polls about 2 s. Timers are planned intervals rather than observed response latencies. |
| B04 | Recovered dispatch and expired lease handling | Worker scheduling and attempt reservation run separately from browser clicks. Manual smoke and scheduled recovery have distinct verification in Execution. |
| B05 | Next Link prefetch, stale query, identity change | Next route assets and account-scoped query data have separate caches. Auth changes reset the account query client, with private media authorization still enforced at the server. |
| B06 | Thumbnail and media element loads | Browser fetches authorized thumbnails and video data. Prefetched JSON can include grants without fetching the media bytes. |
| B07 | Studio notifications, tour, update, feedback and posting queue | Studio state and endpoints power these controls when enabled. Hosted shell coverage must be verified by mode before promising notification or posting parity. |
| B08 | Sample Projects, Upload, or Project bridge interactions | Fixture data, preview file input and local project links. The actual hosted Make clips path is H05–H08. |

## Timing evidence for individual controls

The table gives the best identified evidence available to this audit. Times to show a selected tab or button response are distinct from time to data and from persistence. A blank current timing means the action still needs a controlled measurement. The catalog above remains the implementation map for those rows.

| Action | Measured timing | What the number does and does not cover |
| --- | --- | --- |
| Home / All Videos warm sidebar | 54 / 43 ms, current live | Time to a video card. No API responses in those action windows. |
| Project fast-click | 11 / 11 / 13 ms, prior promoted-build live smoke | Recent idle-prefetch change. Earlier miss took 287 ms with detail 261 ms TTFB and a separate clip-choice API call. A project outside the prefetched set can still miss. |
| Favourites view / Collections view | 33 / 36 ms, current live click completion | Not a saved-content-ready measure. Each produced two job reads and two clip-list reads in this sample. Job TTFB 151–287 ms, clip-list 174–210 ms. The two per-job requests are sequential in source. |
| Favourite heart | 65 / 78 ms, prior desktop/mobile fixture | Optimistic feedback while response was deliberately held for 350 / 979 ms. Current signed-in write confirmation has no controlled live sample here. |
| Collection create, rename, delete, membership | — | Service calls and DB effects traced. Track feedback and committed state separately and test a many-membership edit. |
| Creator entry and tabs | Entry 67 ms to tabs. Setup 53 ms, Activity 46 ms, Clips 46 ms, Live 45 ms to selected state, current live | Same document. The entry also issued usage and creator-job reads, at 170 and 295 ms TTFB. The tab action windows showed zero API responses. Prior promoted-build smoke measured 101–103 ms to content in a cached loop. |
| View transcript | 835 ms to rows or confirmed empty state, current live | Transcript TTFB 385 ms, API 151.46 ms and SQL 19.82 ms. A separate reopen took 363 ms TTFB. Hide completed in 37 ms without an API response in that observation. |
| Direct project and open clip | 379 ms to first cards on a direct project load, then 61 ms to show the inspector and another 116 ms to media ready, current live | Direct link used bootstrap (171 ms TTFB). No `/links` response was recorded. Editor settings and remake state loaded in the background (227 / 214 ms TTFB). Close took 81 ms. A prior EU canary measured 265 ms to media ready and 286 ms to advancing playback. |
| Delete/Undo | Eight seconds planned Undo window | Existing fixtures demonstrate hide, Undo, failure rollback and cross-route confirmation. Fresh live click-to-persist timing remains open. |
| AI Settings status | 842 ms to actionable controls, current live | Profile TTFB 137 ms. AI status TTFB 493 ms, API 380.57 ms, Auth HTTP 131.99 ms and SQL 20.41 ms. Diagnostic hop is inside API time. |
| Find models | 843 ms to model search/catalog UI, current live | Catalog API 426 ms TTFB, API phase 231.39 ms and Auth HTTP 51.45 ms. No database phase in the response. A prior deployment recorded 31 available models. |
| Test connection | — | Prior release recorded successful connection. Current time includes Modal diagnostic and provider response. |
| Test model | 12,014 ms in one prior provider-timeout sample | Provider inference timeout, not a typical result or browser total. |
| Save model, clip details or creator settings | — | Write contracts mapped. Measure separately on synthetic state. |
| Upload/finalize/admission/worker | Older EU sample 1,941 ms finalize, 412 ms admission, 61,151 ms worker | This older short MP4 produced a clip before the 45-second rule. Later promoted default synthetic smoke reached running at t+10 s and done at t+20 s with zero clips. Those results do not replace a timed valid 45+ s end-to-end publish test. |
| Remake, download, Stop and Twitch metadata | — | Separate API acknowledgement, external/R2 bytes, job progress and user-visible completion. Earlier correctness checks exist for some paths. |

Historical evidence comes from [promotion, navigation, and prefetch results](PROGRESS.md#home-project-and-creator-navigation-investigation), [optimistic actions and media](PROGRESS.md#responsiveness-milestone-3), and [AI model checks](EXECUTION.md#b1-ai-selection-and-usage-parity). The older pre-promotion `404` and fallback trace remains in [the loading investigation](loadingdetails.md). The current page sweep returned `200` for authenticated bootstrap with no observed provisioning write.


## Corrections after review

Three figures from the first version of this audit were revised after re-checking, and one recommendation was wrong.
They are corrected in place below rather than removed, so the reasoning that produced them stays visible.

| Claim | Status | Corrected position |
| --- | --- | --- |
| Connector and callback counts | Confirmed | 53 endpoint declarations (46 `@router.*` plus 7 `@app.*`) and 206 `onClick` declarations both re-counted against source. |
| Query planning dominates execution "about 50×" | Corrected | The 8.4 ms planning sample was a **first-call** measurement. Warm samples on the real bootstrap query shape are planning 0.74–0.84 ms against execution 0.18–0.20 ms, so about **4×**, with both sub-millisecond. No index change is justified by the plan alone. |
| "8 API slots against 4 DB connections is a designed queue" | Corrected | Supabase serves `6543` in **transaction mode**, so PostgreSQL connections are multiplexed server-side. What remains is the **two-slot psycopg pool per API container**, which does bound simultaneous application checkouts. The **75–94 ms** checkout waits in the prefetch trace are real observations but their cause is not yet reproduced under matched load. |
| Most request time is TLS | Corrected | Three anonymous probes took **182–243 ms** TTFB against **1.54–1.97 ms** API time, so roughly 99% sits outside the measured handler. That does **not** attribute the whole gap to TLS and does not describe signed-in routes. The separate nginx measurement showed **89–159 ms** to establish an upstream connection including TLS, which is why reuse deserves an early production-shaped test — not why one worker is the production answer. | **R5b-1 later showed the shipped configuration does reuse warm connections** (18/20, 42/60) and that worker count, not pool size, sets the hit rate; the 0/12 result was a cold-pool artefact. |
| `/settings/ai/` at 3,420 ms | Relabelled | Kept as a separate sample alongside the **842 ms** observation. Modal logs show no container-start event for that window, so it is **not** labelled a cold start. Operator AI settings stays behind the dashboard's main latency work. |
| Prefetch adds about 540 ms to page load | Corrected | The added requests overlap, so `3 × 180 ms` is cumulative request time. The useful figures are the request counts, **3 → 6 on Home** and **4 → 7 on All Videos**, and they are now the basis of a bounded-prefetch task rather than a headline cost. |
| Disable prefetch on mobile | **Withdrawn** | Wrong recommendation. Touch has no hover or focus, which is exactly the case prefetch was added for. Any mobile rule must follow a touch measurement, not precede it. |

**Later measurement, added after this table.** R5b-1 re-ran the upstream-reuse experiment and the shipped
configuration **does** reuse warm connections: 18/20 and 42/60 warm sequential, against 6/20 immediately after a
container restart. The earlier 0/12 result was taken in that cold window. Worker count is the real variable — warm
reuse was 38/48 at four workers, 36/48 at six and 30/48 at twelve — and `keepalive 4` against `keepalive 32` changed
nothing. Warm mean TTFB was **119 ms at two workers against 169 ms at twelve**, and 40 requests at 20 parallel took
**551 ms against 815 ms**. Nothing has been changed in the shipped configuration; choosing a worker count is a
production decision for R5b-1 under the R3d-1 profile.

**Tracking.** The three follow-ups live in [Execution](EXECUTION.md#responsiveness-rollout-and-traffic-capacity) so
completion is recorded in one place: `R5b-1` for a production-shaped reuse configuration and its new baseline,
`R4c-2` for the bounded prefetch policy, and `R3d-1` for the three-way capacity gate.

## Alignment with Execution and where to focus

| Area | Evidence from this audit or the repository | Next completion check |
| --- | --- | --- |
| R2 / R4b bootstrap and Creator navigation | EU really is default now. Live bootstrap succeeds, and the fresh Creator tab run held the same document. Earlier US fallback and full reload results are a baseline. | Keep these as regression checks on the actual export, including OAuth, direct project links and Back/Forward. |
| R4c project prefetch versus shared API capacity | The prior browser smoke improved quick clicks after warming. Current callback-to-Home prefetches encountered 75–94 ms of checkout delay in one burst. Several details still make their own DB round-trips and sign preview URLs. | Compare with and without idle prefetch at controlled rates. Measure wasted prefetches, cache hits, pool wait, bytes and time to real content on touch and desktop. Preserve first-view responsiveness and limit speculative work. |
| Saved library state is only partly shared | The marks list is cached, but `useSavedHostedJobs` hydrates references using a mount-scoped effect and up to two serial requests per job. The current Favourites and Collections trace showed the pattern. Multi-collection Save issues sequential writes with full-library snapshots returned. | Measure small and large saved libraries. Reuse the authorized cached detail/summary where shape and privacy match. Consider one bounded summary request or a batched write only after request count, response size, and sequential failure behavior are measured. |
| Transcript, Profile and editor have route-local loading | Transcript reopening repeats an R2-backed API read. Profile uses an effect. Editor settings and the latest remake can load each time the selected editor mounts. | Capture correct first and repeat timings, empty/transcript failure, stale or revoked media, and account switches. Reuse account/job-scoped data selectively. A cached transcript and its expiring source grant need separate freshness handling. |
| Operator AI status is expensive for a Settings visit | AI controls were available at 842 ms in this run. Status uses strict operator auth and waits for a separate Modal function. Catalog and inference also wait on the provider. | Record config/status, catalog, connection test and model inference as four metrics. Consider showing saved status promptly and probing live health on explicit intent if the current status contract permits it. Keep authorization enforcement server-side. |
| Docker/nginx transport and Auth tail | R5 recorded upstream-connection reuse differences by nginx worker and current Home had a JWKS + eligibility sample. There is also a warm sample with materially lower API time. | R5b/R5d/R5e should isolate browser→proxy, proxy→Modal, Modal execution, Auth and DB work using matching revisions and input. Compare cold/idle, warm and burst. A cheap 13-row SQL plan does not settle concurrent behavior. |
| R1 and R2 completion evidence needs qualifiers | R1c's timing evidence used an exempt account and code inspection. The promoted short synthetic job demonstrated accounting and completion with no clips. A later source minimum excludes that input. | Keep a regular invited account route matrix and a valid spoken 45+ s synthetic job through publication open until observed on the current deployment. Earlier same-document timings are still valid for the conditions reported. |
| R4e release tests and R3 representative load are open | A documented fixture injects auth settings through an endpoint bypassed by the inlined production build. The current action timings are single-user samples. | Verify test auth injection works on the deployed-style export. Then run the real mixed-browser model with empty, typical and large workspaces, actively processing jobs, and regular versus operator accounts. |
| Studio and hosted parity is uneven | Four hosted static routes display 404 under HTTP 200. Preview routes remain directly reachable. Hosted Creator Live and posting are incomplete. Usage reports processing allowance while AI tokens, plan credits, advanced analytics and billing remain separate roadmap work. | Record supported environments/roles per route, and verify nav/link, unauthorized, unavailable and empty states. Give new routes an explicit UI and API contract before exposing them as production functionality. Check whether hosted soft-404 paths should serve a real 404 via the deployment layer. |

[Responsiveness runbook](EXECUTION.md#responsiveness-rollout-and-traffic-capacity) · [Hosted Live](EXECUTION.md#c-hosted-live) · [Cloud cutover](EXECUTION.md#cloud-dashboard-cutover) · [Capacity baseline](CAPACITY.md#local-api-and-database-load-check)

## Appearance and state coverage to carry into a larger UI

| Surface | Current visual structure | States to verify on each release |
| --- | --- | --- |
| Home / library | Espresso shell, composer, recent cards, or media grid/list with state badges and card actions | Signed out, first account empty, short/rejected/in-progress upload, interrupted upload, populated and paged, optimistic/failed save, active and stopped jobs |
| Project / clip inspector | Project header and clip grid/list, dialog with navigation, video and detail panels | Cold/warm detail, no clips, playing/failed/expired link, keyboard focus return, clip-list updates, transcript empty/long, edit/save/remake pending and complete |
| Creator workspace | Creator header, Clips / Setup / Activity / Live tabs and scoped content | No profiles, selected profile, new/renamed profile, empty/long activity, linked/unlinked Twitch, creator-isolation cases, hosted Live placeholder |
| Profile / AI / Usage | Shared Settings shell, operator AI controls, processing allowance | Regular vs operator, stale/error, saved default, catalog empty, model timeout, allowance exhausted/reset, loading with previous data visible |
| Ops | Admission state, recent failures, queue and job/attempt detail | Regular-account denial, queue idle and backlog, partial failure, old retry, pause/resume, job lookup missing and transient errors |
| Preview / local-only | Sample routes and host-gated settings | Correct status, clear availability, working direct URLs, and no broken production navigation to unsupported features |

The live pass sampled desktop appearance through headings, cards, buttons, roles and status text. Prior fixtures cover some mobile layouts. This audit leaves representative screenshots, visual-diff coverage and full touch/browser parity open.

## A practical measurement system for future features

1. **Keep one action inventory.** Reuse the stable IDs above in Playwright tests and audit notes. For each new button or route record role, entry point, confirmation, browser feedback, API operation, DB tables read/written, background worker, expected calls on a cache hit and miss, and error/retry behavior. File out-of-scope Studio or preview controls alongside their mode.
2. **Measure three clocks.** Use Playwright for click → usable content and action acknowledgement, response/`Server-Timing` for the proxy and API path, and job/attempt events for asynchronous completion. Include first frame, provider inference, upload bytes and task publication as separate measures. Record request templates and timing phases without credentials, signed media links, filenames, transcript words, or private account data.
3. **Add controlled synthetic timing for the open actions.** Seed an ordinary and an operator account in isolated staging with an empty and populated creator, a clip-ready project and disposable library entries. Measure each write followed by a read-back and rollback/cleanup. Run stubs for scripted provider/worker error cases. Run bounded real model discovery, connection and candidate tests separately so cost or a third-party timeout does not block the rest of the matrix. Measure deliberately stale/expired grants and missed prefetch as well as hits.
4. **Hold interactive and background work to different budgets.** Keep Execution's under 200 ms p75 to usable warm navigation and under 300 ms p95 for warm interactive API responses. Record optimistic feedback independently of write confirmation. Define separate service targets for provider calls, upload transfer, render/remake queue time and first decoded frame. Video generation can stay queued while navigation and saves stay responsive.
5. **Use measured request rates to grow.** In R3, start with 100 synthetic active sessions mixing login, normal navigation, project misses, writes and status. Repeat at higher measured capacity before expanding the pilot. With 100 tabs each polling one job every 3 s, status alone is about 33 requests/s. With active list and project polling, multiple open tabs and speculative detail reads, the load can be higher. Test those combinations, then add a synthetic render backlog separately. Monitor pool pressure, error rate, R2 behavior, worker queue age and provider saturation. Scale existing API capacity and render workers independently from evidence.
6. **Keep screens isolated by concern as XOclip grows.** Keep a bounded bootstrap for first visible content. Load analytics, billing, editor/transcript detail and Live subscriptions when their screens need them. Reuse workspace-scoped queries with bounded pagination and keep explicit write invalidation. Billing or credits need auditable transactions and replay-safe provider events. Analytics reads need bounded dates and account/workspace scopes. Live needs separate lifecycle, usage and worker capacity. These can share the dashboard shell without all being part of Home startup.

**Open coverage.** The current runtime scan covered all 15 route URLs plus selected live actions. It did not time every possible interaction, mutation branch, user role, browser, or load profile. Blank timings remain work to verify, with existing implementation and historical measurements listed separately. No application, database, deployment or execution-plan changes were made for this audit.

## Proposed delivery plan

**Decision proposed.** Keep one Next.js static dashboard, one modular FastAPI application, Supabase PostgreSQL as the system of record, private R2 media, and separate Modal worker functions. Use this audit as the inventory and [Execution](EXECUTION.md#responsiveness-rollout-and-traffic-capacity) as the task tracker. The plan below sequences the existing R3–R5 work and identifies the additional scope we would need to approve before coding.

### Likely causes and how to prove them

| Symptom | Evidence and likely mechanism | Controlled check before changing architecture |
| --- | --- | --- |
| Saved views feel quick at first, then fill in | The Favourites and Collections tabs switched in 33–36 ms. Each produced two job reads and two clip-list reads in the sampled workspace. The effect scopes its result to the current saved keys and walks job → clips per completed job. Browsing larger libraries can multiply reads even when tabs appear immediate. | Trace the same small and large saved sets on first open, second open and tab revisit. Compare unique job IDs, hit rate, bytes and GET count. Hold one response and check that previous content remains useful. |
| Prefetch helps fast clicks but may contend with first views | Three callback-to-Home prefetches observed 75–94 ms of pool checkout time. One sample establishes contention during that burst. How strongly prefetch causes it at representative load remains open. | Compare the same revision and arrival pattern with prefetch enabled and disabled. Measure click misses, used and unused prefetch, checkout p95, and realistic touch behavior. |
| Transcript repeats a heavier read | Reopening mounts the panel again. The API reads transcript metadata, stages word JSON from R2 and signs the source grant. One live reopen took 363 ms to first byte. The measured 835 ms to rows includes browser and service time. That trace did not isolate R2 staging as the dominant phase. | Measure SQL, R2 staging, JSON processing, payload and UI separately. Compare first vs repeat on short and long transcripts, including an expired grant. |
| AI settings delays controls | Status already calls a Modal diagnostic function over a synchronous API hop. Find models also reaches the provider. The live samples were 842 ms to AI controls and 843 ms to the catalog. Inference has its own cost and failure modes. | Label saved default, service readiness, provider discovery, connection test and sample inference separately. Measure provider and queue latency before deciding which status can render from a stored snapshot. |
| Cold requests remain variable despite faster navigation | The first Home sample contained a JWKS fetch and Auth HTTP check. Authenticated requests and pooled SQL also pay upstream transport. Fast HTML plus fast repeat navigation makes the static document an unlikely cause of those specific waits. | Complete R5b/R5d/R5e with matching account and revision. Record browser→proxy and proxy→Modal time, API phases, auth freshness and pool wait. Carry cold and warm runs as separate cohorts. |

### Implementation order and pass conditions

| Phase | Work and owning files | Why now and how to verify |
| --- | --- | --- |
| **1. Make verification repeatable** | Finish R4e and the measurement portion of R5. Reuse the fixtures under `saas/web/e2e`, the auth config in `features/staging/browser-auth-config.ts` and phase timing in `saas/api/timing.py`. Document each action ID with expected reads, writes and background effects. | Production-style builds must pass the hosted browser suite with realistic auth injection. Record baseline and after-change numbers for the same build mode, workspace, identity role and action. Include empty, regular, operator, slow network, expired preview and failed-write cases. |
| **2. Reduce saved-library fan-out** | Start in `saas/web/features/staging/hosted-marks.ts` and `hosted-library.ts`. Reuse the authorized cached projection for a job/clip where shape and freshness match. Keep the existing mutation ordering and rollback. Review `saas/api/library.py` only if cache misses or large multi-collection edits still dominate. | The current cost grows with the number of saved jobs and can recur on a tab switch. Pass when a fresh-cache return makes zero duplicate job/clip reads and a larger fixture has a bounded request count. Verify recently deleted items, pagination, account switch and failed saves. |
| **3. Keep transcript and AI work out of ordinary navigation** | Reuse a job-scoped transcript read during the session in `recorded-transcript.tsx` if the trace confirms repeated staging cost. Handle an expiring source grant independently from transcript text. In `local-ai-settings.tsx` and `saas/api/ops.py`, evaluate rendering saved settings before optional provider checks. | Transcript reopen should reuse authorized text while the grant follows its own validity rules. AI form can show persisted settings while it checks service status, provided the UI distinguishes saved state, checked state and unavailable state. Time discovery, connection test and inference separately. |
| **4. Run the first capacity gate** | Use R3 and `scripts/check_hosted_capacity.py` for database/backlog checks, then a budgeted isolated staging run for 100 active sessions. Mix cache hits, misses, signed-in startup, Favourites, collection saves and active status reads. Repeat with a queued render backlog. | Pass at under 200 ms p75 to usable warm navigation and under 300 ms p95 for tested warm interactive APIs. Verify no lost or duplicate writes, account isolation and continued playback. Record achieved requests per second, request mix, error rate and first saturated layer. |
| **5. Scale the part that saturates** | Adjust API instance/input limits against the shared DB connection budget, and worker limits against measured job duration, queue age and cost. Investigate lighter polling or targeted progress events if status traffic is the measured limit. Retest each change with the same fixed-arrival workload and a controlled rollout. | Raise staging load in measured steps. Keep the highest verified load in the release evidence. Replaying a 10,000-job database fixture measures backlog behavior. A live 10,000-user claim requires a separate representative arrival-rate test. |

For a performance fix, record the failing case, smallest reproduction, before/after command or browser trace, relevant automated checks, and review result. Keep the parent item open until the required live results pass. [Existing task tracker](EXECUTION.md#responsiveness-rollout-and-traffic-capacity)

## Future infrastructure if this becomes the XOclip baseline

| Layer | Baseline design | Why it can grow |
| --- | --- | --- |
| Browser and edge | Serve versioned static assets near users. Preserve the signed-in shell and use account/workspace-scoped TanStack Query for private data. Bootstrap only identity and first-view summaries, then load feature data on navigation or likely intent. | Static traffic can grow independently of private database reads. A backlog in rendering does not need to slow an already loaded screen. |
| Interactive FastAPI | Keep one modular regional API beside PostgreSQL. Separate lightweight browse/save routes from external calls and queue admission. Use bounded input concurrency, bounded DB pools and a tested overload response. | Horizontal API capacity can increase within Postgres connection limits. If an API replica increases pool capacity by two connections, plan for those two connections per replica alongside other roles and workers. |
| PostgreSQL | Keep membership, workspace state, jobs and accounting authoritative. Prefer bounded projections, cursor pages, and indexes supported by query plans. Keep counters, reservations and job creation consistent through transactions and idempotency keys. | Most writes remain in one consistency boundary. Add a read projection or replica only for a measured read bottleneck and check which screens tolerate lag, especially after a write. |
| Media and processing | Send uploads and playback directly to private R2 with short-lived grants. Use durable job and attempt records with separate Modal recorded, remake and diagnostic workloads. Preserve commit-before-dispatch and retain recovery from missed dispatch. | Large media transfers bypass FastAPI. Worker scale and spending can change independently of dashboard traffic. Queue wait can rise while the dashboard remains usable. |
| Live, analytics, billing | Live gets its own session, allowance and progress contract. Analytics uses time-bounded summaries. Billing uses an auditable ledger and idempotent provider events. Keep each feature's initial data inside its screen. | Expensive reads and frequently updated metrics do not become part of every Home startup. Billing and usage writes retain an audit trail while analytics can refresh asynchronously. |
| Observability and release | Correlate a UI action ID, sanitized request timings, job/attempt stages and revision. Publish per-route latency, errors, database waits, queue age and cost. Use release checks and a known-good rollback pair. | The team can see which feature raised traffic or cost and scale or roll it back with evidence. |

**Capacity model.** Browser count is a scenario input. Use measured actions per second multiplied by API reads and writes per action, then add startup and background traffic. If 1,000 active tabs each poll once every three seconds, polling alone is about **333 requests per second**. That is an illustrative upper-bound scenario for that mix, not a measured XOclip workload. Test with 100 active sessions first and report the mix, sustained rate, burst behavior and safe limits before widening traffic.

### Patterns from published engineering work

| Published example | Apply to XOclip | When to consider the more complex version |
| --- | --- | --- |
| Figma loads the current page or frame and primes reachable frames selectively. [Figma engineering](https://www.figma.com/blog/speeding-up-file-load-times-one-page-at-a-time/) | Keep Home small. Warm a few likely detail views without requesting all clips, transcripts and media. | Extend intent-based loading when measured misses dominate and warmup fits API and database budgets. |
| Linear keeps a client-side workspace database and catches up through a checkpointed delta sync. [Linear engineering](https://linear.app/now/rebuilding-delta-sync-read-path) | Preserve cached authorized data during navigation and revalidate it in the background. | Evaluate durable private metadata or delta sync once long gaps, offline work or multi-device consistency become product requirements with evidence. Account switching, revocation and media-grant expiry must remain safe. |
| Google SRE describes load shedding, limiting work and retry behavior during overload. [Google SRE](https://sre.google/sre-book/handling-overload/) | Prioritize interactive requests, use bounded worker and provider concurrency, and defer discretionary prefetch or new render admissions when overloaded. Keep jobs visible and retries idempotent. | Add more isolation only where a shared resource repeatedly makes one workload harm another. |
| TanStack Query documents prefetching and flattening dependent request waterfalls. [TanStack Query](https://tanstack.com/query/latest/docs/framework/react/guides/prefetching) | Use the same query definitions for prefetch and rendering and share account-scoped data across views. | Re-evaluate authenticated server hydration if direct and returning visits remain too slow after fixing unnecessary reads and measuring the first-view path. |

OpusClip remains an experience benchmark. The published examples above describe their own implementations. They do not establish which components OpusClip uses.

**Decision point.** Keep the static export if the measured first-view and re-entry experience meets the agreed budget after R4/R5. Prototype authenticated server hydration if those paths still miss and the trace shows that moving the first private read into the server response would help. Defer a server cache, read replica, separate analytics store, realtime fanout or new service until the relevant layer is demonstrably limiting the product. This is a proposed baseline, with production capacity still to be verified.
