# XOclip dashboard migration handoff

> **Superseded 2026-12-02. Studio parity work is closed.**
>
> This document told implementers to build `saas/web/` against the Studio app on port 8768 and to treat
> `saas/api/` as read-only. [AGENTS.md](../AGENTS.md) and [PRD.md](PRD.md) changed that on 2026-12-02:
> `saas/web/` targets the cloud contract (Supabase Auth, FastAPI in `saas/api/`, Modal, R2), and the Studio
> proxy is to be removed as cloud replacements pass verification.
>
> Read this file only as a **behaviour reference** for what the legacy screens did. Do not follow its
> ownership, read-only or cutover instructions; those describe a target that no longer exists. Active
> implementation guidance is in [EXECUTION.md](EXECUTION.md#cloud-dashboard-cutover).
>
> Why this banner exists: between 2026-12-01 15:48 and 2026-12-02 02:08 this file and AGENTS.md disagreed
> about what the frontend was for. Two agents followed the two documents and built against different
> backends. The disagreement is recorded in [FRONTEND-BACKEND-GAP.md](FRONTEND-BACKEND-GAP.md).

Reference date 2026-12-01 for the behaviour it describes. Implementation snapshot `4b52865` on
`clip/saas-foundation`.

The goal is to port the built-in XOclip interface to Next.js while preserving the original design, every user-facing control, existing data, and the behavior behind each control. The built-in interface at `http://127.0.0.1:8768/app` is the reference and the fallback. The local Next.js review build is at `http://127.0.0.1:8769/`. A route can be implemented, tested, and ready for review while the complete workflow still depends on the built-in interface. Cutover requires the owner's approval for that slice.

Use the [PRD](PRD.md) for product and service decisions, the [progress log](PROGRESS.md#phase-1-verification) for dated evidence, and [execution plan](EXECUTION.md#13a-creator-dashboard) for task status. This handoff gives the work order and acceptance checks. The [dashboard audit](DASHBOARD-PARITY-AUDIT.md#source-level-action-index) tracks the original actions, and the [creator workspace plan](CREATOR-WORKSPACE-MIGRATION.md#implementation-slices) gives field-level requirements. The audit predates C1. Use the status below and the progress log when old entries describe a gap a later commit addressed.

## 1. Stack, ownership, and scope

| Layer | Current implementation and responsibility |
|---|---|
| Web framework | Next.js 16.4.6 App Router and React/React DOM 19.3.1, TypeScript 5.9.3. See [package.json](../saas/web/package.json) and [Next configuration](../saas/web/next.config.ts). |
| Interface | Tailwind CSS and its PostCSS plugin 4.3.5, Geist 1.9.2, Lucide React 1.84.0, repository-owned shadcn/ui-style primitives, CVA, clsx and tailwind-merge. Existing layout and style live in [globals.css](../saas/web/app/globals.css) and the component files. Prefer the existing primitives and interaction patterns; the shadcn/ui styling is implemented in the repository. |
| Route and delivery model | Static export with trailing slashes. The browser resolves runtime data on static routes such as `/project/?localJob=…` and `/creators/?id=…&tab=clips`. The loopback nginx service serves `saas/web/out` and forwards explicitly allowed requests to Studio. Use relative API and media URLs through [the existing proxy](../deploy/nginx-local-creator.conf). |
| Local service, read-only dependency for this migration | Studio serves the original UI and API. Python/FastAPI, its configured SQLite or PostgreSQL storage, FFmpeg and the speech pipeline remain the owners of jobs, creators, renders, sessions and persisted settings. Read [server.py](../studio/server.py) to confirm methods, status codes, response shape and authorization. |
| Hosted service, separate PRD work | Hosted FastAPI, Supabase Auth, PostgreSQL, Cloudflare R2, Modal containers and the shared Python engine. A local preview or local Studio test supplies no evidence for a hosted workflow. |
| Verification | Playwright 1.65.1 with the desktop and phone projects in [playwright.config.ts](../saas/web/playwright.config.ts), supplemented by isolated Studio and side-by-side browser checks. |

### Mandatory frontend-only boundary

- Write application code only in `saas/web/`. Add browser tests there and keep migration records in `docs/`. The sole infrastructure exception is a narrowly scoped route/method mapping for an **already existing** endpoint in `deploy/nginx-local-creator.conf`. Preserve the loopback binding, origin checks, existing authorization, rate and upload limits, private media handling and method denial. Review that mapping as part of the frontend slice.
- Treat `web/`, `studio/`, `saas/api/`, `saas/data/`, `saas/workers/`, migrations, provider/callback configuration, credentials, data formats, and worker and engine rules as read-only. Keep the existing API payloads, database and storage identifiers, session and ownership rules, and validation intact. Reused logic belongs in the React feature or frontend API adapter. Session or account/creator authority came from Studio. **Superseded:** identity now comes from the verified Supabase session and FastAPI workspace membership; see [AGENTS.md](../AGENTS.md).
- If the current contract cannot support parity, document the exact legacy action, expected behavior, existing contract, first failing request and fallback URL. Keep that action or related screen on the built-in app and leave the verification unchecked. Backend work, new endpoints, changes to callback configuration, and removal of the fallback require separate scope and owner approval.

## 2. What was migrated and how

| Surface | Implementation at the reference commit | Evidence and remaining limit |
|---|---|---|
| Design and completed project | The early sample pages established the UI skeleton. Following owner review, the original project page became the visual reference. The applied project route uses source metadata above portrait clips, Geist, orange play buttons, Grid/List, and a clip dialog over the results. `project-detail.tsx` uses `local-project.ts` to read the saved job and resolve actual media. | The same six clips were read from Studio in a prior check. Post text, playback, byte-identical download and HTTP 206 seeking were verified. Other job states and several project controls remain open. |
| Home and shell | `local-home.tsx` renders live local overview data, summary tiles, activity and the AI summary. The shared shell routes to Next.js Home, All videos, Settings and creator entry. The existing project links still provide a fallback. | Historical local read verified summary data. Queue controls, notices, several navigation details and creator panels remain open. |
| All videos and saved items | `local-videos.tsx` and `local-library.tsx` use local job/library data with thumbnails, Grid/List, filters, sorts, Favourites and Collections. Existing keys represent saved videos and membership. Completed results have an in-app destination. | Read-back from the live local service and browser fixture mutations were tested. Standalone collection details, rename/delete, per-video actions and batch operations remain open. |
| Home and All videos composer | `local-link-preview.ts`, `local-upload.ts`, `local-clip-options.tsx` and `local-composer-draft.ts` share link-preview and upload logic. Drafts are separate within the tab. Link/file batches pass the same existing captions, duration, count, layout, facecam, quality and source range options. Small files go directly to Studio and large files use its existing multipart flow. | Isolated Docker admitted synthetic direct and multipart jobs. Fixture checks covered successful remote link admission and retrying an individual multipart part. A targeted Home submission still goes to built-in creator Clips. |
| Clip dialog and actions | `project-detail.tsx` and `local-clip-controls.tsx` open the saved clip and expose timing (trim/extend), hook, title/description, caption and layout options, rendering, copy/download, favourite and collection membership, Post now and queue. A render uses the existing endpoint and refreshes the saved media revision. | Isolated Docker extended a synthetic clip from 3.0 to 3.5 seconds and played revision 2. Provider posting was fixture-tested. Card-level controls and visual/dialog acceptance remain open. |
| Settings | Local Next.js routes exist for Storage, AI, Connected apps, Profile and Security. The frontend calls the existing local storage, AI, account and app APIs, masks saved credentials and leaves provider callbacks on their established routes. | Prior local reads matched Studio. Profile and password changes, sign-out, session revocation and deletion were tested with a disposable account. Storage moves and provider callbacks still need real isolated evidence. |
| Creator entry (C1) | `local-creators.tsx` shares API-backed creators, avatars and initials across the sidebar and picker. New creator reuses channel preview and Studio creation. `local-creator-workspace.tsx` resolves the selected ID and safe initial tab and provides links to the built-in sections. The shared composer respects caption inheritance until an explicit override. | Earlier build, type check, nginx configuration and 58 Chromium tests passed. An isolated run verified two same-name creators retain distinct IDs. C1 owner review, actual creator Clips, Setup, Activity, recording and targeted Home return remain open. |

The migration has used one repeatable path. Start with raw legacy markup, rendered DOM and the JS handler, trace the existing request or local behavior, then port the complete interaction as a small React slice. Where two surfaces share a workflow, use one feature implementation and preserve each surface's state, available actions and destination. Use fixtures to reproduce response failures and scheduling races, isolated Studio for real API writes and restart checks, and read-only owner data for final layout and data checks. Leave the working built-in entry available during review.

Details worth keeping during refactors include converting submitted source minutes to seconds once (1.5–3 minutes becomes 90–180 seconds), calculating upload progress from bytes sent ÷ file bytes × 100 and capping displayed progress at 99% until admission, and preserving range requests for seeking. Fixture success, isolated Studio success, read-only live observation, owner approval and hosted staging are separate kinds of evidence. Historical test counts above come from [PROGRESS.md](PROGRESS.md#phase-1-verification).

To inspect the changes themselves, use `git show <commit>` on these checkpoints. The commit subjects and dated progress log identify the checks each slice ran.

| Change | Commits |
|---|---|
| Restore the built-in visual reference, port playback, then connect real saved results | `e07d10b`, `36ba78f`, `2f531aa`, `78f9669` |
| Connect Home, All videos, Favourites and Collections | `520348c`, `0f12635`, `a88d32d` |
| Port Storage, AI, Connected apps, Profile and Security | `3a848da`, `3da8400`, `d3ef9e3`, `8eaa312` |
| Add file upload, multiple links, options and independent Home/library drafts | `1e164f1`, `bbf19eb`, `c84491e` |
| Add clip editing, posting and saved actions inside the open clip | `ff317b8` |
| Record the raw migration audit and port creator navigation and creation | `af846f1`, `4b52865` |

## 3. How to audit each slice before coding

- [ ] Record the current Git commit and the built-in and Next.js URLs. Read [AGENTS.md](../AGENTS.md), the corresponding execution and progress entries, and any previous owner review. Reproduce the workflow in the built-in UI before selecting implementation files. Use the same synthetic snapshot for destructive paths. Establish whether the workflow is in local-owner, signed-in, signed-out or owner-admin mode.
- [ ] Read the raw [app HTML](../web/index.html), [dashboard JS](../web/dashboard.js) and [dashboard CSS](../web/dashboard.css) for the slice. For owner, login or public work, read the corresponding raw HTML and its inline CSS/JS and links. Review every renderer, handler, legacy state branch, CSS selector and media rule for the surface. Start with the index of 89 dashboard actions and 11 owner actions. Also inventory native links/forms, labels and input types, data attributes, JS-generated menus and dialogs, click delegation, key and pointer events, keyboard shortcuts, drop areas, deep links, disabled guards and UI conditional on data, roles or the device.
- [ ] For each control, capture its label, icon, role, selector/source symbol, placement, trigger, visible/enabled conditions, confirmation and cancellation, existing request method/path/body, pending/error/recovery, successful destination, persistence and responsive arrangement. Include hidden actions, keyboard and touch access, empty states and long text. A control that renders in multiple contexts needs evidence in each context.
- [ ] Compare the built-in and migrated pages at 1440, 390 and 320 CSS pixels and immediately below and above the affected legacy CSS breakpoints. For example, check the project header around 620px, Settings around 860px and the shell around 900px. Test short viewports, hover capability and reduced motion where the CSS uses them. Use the same data, scroll position and control state. Check font loading and weights, token colors, original orange/cream/dark palette, border and corner treatment, content width and gutters, grid/list geometry, portrait media, sticky elements, icons, tooltips, visible focus, overflow, modal body scroll and focus return. Check hover, touch and keyboard as separate inputs. Keep the built-in layout and composition; any design change requires owner approval.
- [ ] When available, use Impeccable in its product/Operate mode to audit hierarchy, density, responsive cohesion, accessibility and interaction states. Use the Anthropic frontend-design skill to preserve XOclip's distinct typography, composition and visual identity in the port. Apply the repository's existing patterns before adding a component or dependency. If a skill is missing in another agent's runtime, use the raw files and comparison procedure here. Skill output alone does not establish parity.
- [ ] Give every inventory row an implementation location, test reference and status. Reconcile all source rows with an equivalent, a documented fallback, or a separately approved product decision. Choose the smallest working slice with a way to roll it back. Add targeted tests when parity can regress, then update [EXECUTION.md](EXECUTION.md) and [PROGRESS.md](PROGRESS.md) with results. Commit the verified slice and pause for the owner's review before starting the next one.

Copy this evidence table into the active slice notes as needed.

| Built-in source and visibility | Action, presentation and contract | Next.js location | Evidence and disposition |
|---|---|---|---|
| File, renderer/handler, selector, route, role and state | Label/icon, order, trigger, request/response, visible error, success/navigation, persisted behavior, responsive rule | Route, component, adapter and test | Built-in and new result, environment, width/device, approved difference or working fallback, open check and next step |
| `web/dashboard.js`, `clipHtml`, `[data-act="copy"]` and the delegated `copy` handler | Copy post text with the original copy icon and accessible name. Read the selected job and clip from the control, copy the exact saved text, and keep the results open. Inventory card, list and dialog separately. | `features/projects/project-detail.tsx` on `/project/?localJob=…`. Locate clipboard coverage under `e2e/`. | Historical saved-project check copied the same text. Recheck each appearance with keyboard and touch when changing the toolbar or dialog. |

## 4. Implementation tasks and subtasks

Each task below is open at the reference commit. Follow the [creator workspace plan](CREATOR-WORKSPACE-MIGRATION.md) for C1–C4. Complete and review small slices in sequence. Shared controls may be implemented once in their proper feature and verified again on every consumer. If C2 depends on an open shared library control, integrate what exists, retain a working fallback for the dependency, and keep the affected acceptance item open.

### M0. Confirm the baseline and close C1 review

- [ ] Identify which URLs and statuses on 8769 are actual, fixture-backed or built-in handoffs. Test link destinations with an existing creator, a missing ID and a saved project. Preserve the built-in path when the new workflow is unavailable.
- [ ] Review the creator sidebar and picker with No creator, duplicate names, missing avatars, Live/Rec markings, name-only and link-backed creation, delayed preview and quota failure. Confirm that link and creator navigation return to the correct app and tab.
- [ ] Review C1 with the owner before changing creator destinations. Record approval and any explicitly accepted visual difference.

### M1. Creator Clips and composition (C2)

- [ ] Port `drawAdd`, `jobOptions`, `showingJobs` and `drawJobs` behavior into the shared composer and library components. Scope stable lists and drafts by creator ID and retain older unassigned videos. On creator Clips, lock the active creator for the submission. Use existing creator defaults, including captions inheritance until the composer is explicitly overridden. Verify batch options, ordering, partial failure, removal, keyboard/drop, file reselect and stale preview handling.
- [ ] Capture the selected creator and options at submission time so switching creators or tabs during a pending job cannot change the job association. After a successful Home submission, open that creator's Next.js Clips when ready. Keep submissions without a creator on All videos. Check fallback and reload/back/forward with duplicate names, unknown IDs, and a deleted creator.
- [ ] Reuse results and collection controls in the creator library. Preserve original Grid/List, filter/sort, source details and counts, saved-item and post actions, selection/ZIP/delete where the built-in surface offers them. Pass an explicit validated return context for All videos, Creator Clips and collection entries. Check refresh/deep links and never navigate to a destination supplied as an arbitrary URL.
- [ ] Verify two creators with different saved defaults and old jobs, both Home and creator submissions, concurrent navigation during upload or preview, and round-trip persistence after isolated Studio restart. Compare layout and review with the owner.

### M2. Creator Setup and Activity (C3)

- [ ] Map all fields and set/update triggers in `drawCreatorForm`, `channelRows`, `saveChannels`, `creatorForm`, `saveCreator` and `drawLog`. Port Their stream, How the AI decides, Clips and Posting as organized sections matching the legacy layout. Use the existing `PUT /api/creators/{cid}` contract. Reflect server state after saves without overwriting dirty fields when polling or switching tabs.
- [ ] Preserve YouTube/Twitch/Kick add/remove and primary Record from selector, previews, profile status and auto-record/auto-watch. Keep immediate channel and checkbox saves and the legacy Save changes/Discard workflow for ordinary fields. Auto-post enable has confirmation and restores the previous switch value on cancel. Verify rollback of optimistic controls when a save fails.
- [ ] Preserve interval, clip cap/hour, both/either judges, minimum score, forced cadence, minimum gap, trigger phrases and the periodic-call estimate. At three minutes, `round(60 ÷ 3 × 2)` gives about 40 calls/hour. Retain the explanation for event-triggered checks. Port caption settings, length/count/buffer, layout, game override, and facecam position/split/percentage with existing units and validation.
- [ ] Preserve selected posting accounts, threshold, delay, daily cap, privacy, pay per 1,000 views and footer. Keep Open Settings for the empty-account state. One account may be selected for two creators independently. Use isolated fixtures for enablement and saving to avoid unexpected live recordings or posts.
- [ ] Port Activity events with the same timestamps, order, counts, links and empty state. Port typed-name deletion using the existing `DELETE /api/creators/{cid}`; busy 409 must retain the creator and related rows. Check another creator's data survives a successful fixture deletion. Verify API errors, refresh, saved preferences after restart and owner review.

### M3. Creator live recording (C4)

- [ ] Trace `drawStream`, `playerSrc`, `liveOn`, `liveHtml`, `everyPick`, `golive`, `stoplive`, `clipnow` and channel switching. Preserve platform-specific watch destinations, Twitch numeric-host fallback, viewers/followers and elapsed time, recording stats, loudness/chat meters, AI decisions, transcript and available clips.
- [ ] Preserve existing start/stop/clip methods, `POST /api/creators/{cid}/live`, `POST /api/live/{jid}/stop`, `POST /api/live/{jid}/clip` and existing creator update for cadence. Keep the player mounted during tab changes and status refreshes and reload only on stream change. Scope existing status/sync reads, stop work when finished and drop stale responses. Preserve Start recording, Record this stream, stop confirmation, 30s/60s manual clips and pending-limit feedback.
- [ ] Verify offline, no channel, multiple live platforms, start failure, already recording, cancelled/confirmed stop, manual clips, pending limit, changing cadence, tab changes and retention of clips after stop. Use an isolated media source and controlled live responses. Log the IDs and observed transitions, then review with the owner.

### M4. Real job states and project details

- [ ] Trace `openproj` and the built-in renderers from `drawJobs` and `clipHtml` through the status branches used by the underlying job. Build the route on `GET /api/jobs/{jid}` and the existing status services where needed. Keep fixture paths `/projects/` and `/upload/` separate from real jobs. For queued, processing, live/recording, stopped, failed, finished and no-clip states, trace the exact status, progress/ETA, partial outputs, error and recovery actions from raw JS. Preserve reported-stage copy, AI note/report when visible and the source summary with duration and thumbnails.
- [ ] Test queued-to-playing, existing partial clips, cancellation/stopped, error and retry where supported, missing job, slow response after another job opens and reopening after reload. Confirm any emitted clip becomes visible without resetting the active dialog or scroll. Check back links from All videos, creator and collection.
- [ ] Restore project/clip toolbar Filter and Sort with the original labels, values and semantics. Check score, duration, posted and captions filters plus best score, newest, longest and title sorting. Restore removable chips, reset, counts and Escape/outside dismissal where the legacy surface implements them.
- [ ] Reconcile all per-video/menu and card/row variants. Restore source download-all and per-video management, portrait thumbnail and play treatment, duration and score badges, card/row favourite, folder, Post, delete, selection and posted/status displays. Inventory controls shown on hover, focus and touch. Revisit the dialog's spacing, backdrop and account avatars. Exercise save/render failure, source-bounded extension, captioned remake, updated media/playback, exact copy text, byte equality and HTTP 206 seeking, plus test-provider proof for publishing before claiming it.

### M5. Saved items, collections and batch operations

- [ ] Audit `web/dashboard.js` collection and saved-item actions. Port the standalone collection view, return path, All/Videos/Clips tabs, counts, covers, last updated and empty copy. Support rename, confirmed deletion and direct removal from favourites or a collection. Use `GET /api/library`, `POST /api/library/favourite`, the existing collection create/update/delete endpoints and membership actions. Keep original IDs and remove only the intended membership when deleting a collection. Verify existing bookmarks, reload/restart, updated counts, coexistence of multiple collections and persistence across a second tab.
- [ ] Rebuild Select, item checkboxes, selected count, Select all/Unselect all, Cancel and Escape in all applicable views. Select all applies to visible filtered eligible items; a selected source covers its clips. Check mixed data with active jobs and locked/disabled rows, filter changes and reset. Capture the precise legacy payload from `web/dashboard.js`.
- [ ] Use existing `GET /api/clips.zip`, `POST /api/bulk/delete` and single-item delete endpoints where applicable. Verify original filenames, content and expected handling of skipped items. Preserve the eight-second Undo window and existing close/reload behavior. Check Undo just before commit, failed delete restoration and partial result reconciliation. Use synthetic content for all deletion. Compare only after pending time elapses and refresh from Studio before marking success.

### M6. Home queue, AI usage, shell and support

- [ ] Port Home's creator count/greeting, next-step cards, creator/recording/auto-post table and context-sensitive actions. Match the patterned hero, activity totals for clips/posts/views/earnings, chart axes, labels, hover values and phone stacking. Compare Star/Follow visibility and destinations against the original.
- [ ] Restore posting queue rows with paused and resumed states, creator and account labels, schedule and posted link, failure details, cancel and retry, and available views/reach/comments. Verify the raw pause setting and action parameters with Studio; posting actions use `POST /api/posts/{pid}/{action}`. Verify queue pause leaves recording and clip processing operational and that an ambiguous retry produces no duplicate submission.
- [ ] Port AI Usage from `GET /api/usage`: daily graph, all-time totals, purpose/creator breakdowns and recent calls. Compare all denominators, rounding, date grouping, cost units, estimates and zeros with the original.
- [ ] Restore the desktop collapse control and persisted state, phone menu/scrim and focus, active navigation, All videos badge/count, account and AI tray, and authorized-only Admin entry. Inventory navigation prefs and test persistence with the canonical origin used for release.
- [ ] Restore notification bell, unread marker, mark one/all read, chime, toast dismissal and target routing with `/api/notifications` and `/api/notifications/read`. Port tour and replay, feedback and report-error, update copy instructions and remind-later, and the conditional disk/FFmpeg/AI/email-verification banners and recovery actions. Retain original privacy and throttling. Test preference persistence, safe destinations and new event counts across navigation and reload.

### M7. Settings and signed-out authentication

- [ ] Compare all built-in settings tabs against the migrated sections, including original sticky navigation, mobile layout, form disabled/empty/save/error states, keyboard behavior, provider reset/switch, credential masking, permission badges and account removal. Verify storage open/pick, scheduled move and undo in disposable storage. Check drive values and formula with 100 GB total and 60 GB free yielding 40% used.
- [ ] Test Connected apps against an explicitly approved test OAuth account when available. Preserve existing start/callback routes and separate-tab behavior, reconnect/disconnect, and provider-specific options. Verify cancellation, denied consent, successful callback and refreshed saved state. Record any live-provider check still open. Keep settings work through existing contracts.
- [ ] Read [auth.html](../web/auth.html) and [reset.html](../web/reset.html) along with server route gates. Port login/signup, Google entry, password visibility, validation and retry, forgot/reset, reset token errors, verification/resend and post-auth destinations. Capture existing entry paths, verification query parameters, cookie attributes, redirect behavior and authorization. Keep tokens out of logs. Preserve callbacks on the built-in host when the existing configuration requires that host.
- [ ] Test local-owner mode and account-enabled access separately. Within isolated account-enabled Studio use separate owner, ordinary and signed-out sessions. Check correct logout/deletion, expired session, unauthorized deep link, refreshed auth, safe return destinations and exact behavior of Forgot it?, password reset and email verification. Verify supported Google and email workflows separately with test configuration. If required auth behavior cannot be delivered through current routes, keep the built-in entry and log the blocker.

### M8. Owner admin

- [ ] Inventory [admin.html](../web/admin.html) with the 11 actions from the source audit plus links and native controls. Port Overview, Users, Activity and Feedback, status and capability cards, counters and charts, Refresh, searching/filtering/sorting users and opening detail. Verify the admin link and every request against the server's own access checks. Check on a direct URL as well as navigation.
- [ ] Preserve enable/disable, typed deletion and recovery from stale/failed writes, plus feedback filters, seen/done/reopen, reply-by-email and logout. Use existing admin endpoints. Test owner access, ordinary/signed-out denial, rendering with empty data, long strings and a failed fetch. Verify account writes only against synthetic users and retain the original behavior for account and feedback details. Email preview/test endpoints exist in Studio but have no built-in controls in the audited HTML; record them as separate scope if requested.
- [ ] Verify desktop and phone layouts, table density, focus and dialogs, redaction and correct action/permission state after refresh. Review before changing any owner route.

### M9. Public routes and legal pages

- [ ] Review scope with the owner before changing the local root or publishing anything. Audit [landing.html](../web/landing.html), [legal.html](../web/legal.html) and [data-deletion.html](../web/data-deletion.html) and their route conditions. Catalog section anchors, demos, audience tabs, expandable FAQ, Get clips/auth handoff and all footer and policy/deletion links. Preserve implemented controls, current text and submission semantics using established routes.
- [ ] Verify Terms, Privacy, Acceptable Use, Data Deletion, section/bookmark URLs and existing callback compatibility. Test anonymous and signed-in routing, mobile layout, keyboard access, failed submissions and redirect safety. Keep any existing route that cannot be reproduced within the frontend-only boundary. This task does not change policy language or launch the hosted product.

### M10. Cutover and rollback

- [ ] Rerun the whole source inventory across the seven HTML files, dashboard JS and relevant CSS. Every control, role and state needs matching behavior with evidence, an approved exception, or a retained built-in route with an open check. Review original layout visuals and navigation alongside the feature checks. Track release-blocking gaps in the execution and progress docs.
- [ ] Run both builds against the same controlled snapshot. Check old and new bookmarks, query parameters, stale/missing IDs, host/port, deep-link/back/forward, cookies, origin-scoped storage/preferences, asset paths, caching and range/attachment handling. Avoid copying old browser storage between origins. If prior preferences cannot be carried across with current contracts, record and review the impact explicitly. Verify that media, IDs, retained passwords/sessions where applicable, job state, collections and settings survive changing the entry point.
- [ ] Rehearse rollback to the built-in links or stopping the separate 8769 frontend. Confirm saved and running jobs and creator management still work through 8768, with no data conversion. Get explicit approval before switching any default route. Complete only the slices whose required checks and owner review passed.

## 5. Verification and debugging

### Commands and evidence

Run from the repository root unless entering `saas/web` below. Use the existing review container and confirm its mapping from [execution](EXECUTION.md#local-nextjs-results-backed-by-the-running-app). Use a separate Studio instance and isolated equivalent frontend/proxy when tests make real writes. Review artifacts, logs and private comparisons stay out of Git.

```bash
git status --short --branch
git diff --check
cd saas/web
npm ci
env -u XOCLIP_REVIEW_FIXTURE NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS=1 npm run build
npm run typecheck
docker exec xoclip-creator-local nginx -t
XOCLIP_TEST_LOCAL_HOME=1 XOCLIP_WEB_TEST_URL=http://127.0.0.1:8769 npm run test:e2e -- --workers=2
```

- [ ] Use the local-data export for migration tests. Confirm the served files are the intended build. If the mounted export was replaced, reload the review service as documented. Run the affected browser cases first and the full suite before review. Include a happy path, saved data, invalid input, server rejection, loading/empty state, keyboard and phone behavior as applicable. Existing UI tests can intercept calls and assert exact methods/payloads. Keep real writes on isolated data.
- [ ] Observe a complete action against the isolated service when the feature persists or changes data. Compare Studio read-back, restart results, neighboring entity ownership and events. For upload, render, recording, and posting, record each supported state transition. Log job/attempt ID when emitted, request method, redacted route/status, timestamp, elapsed duration and first failing stage. Use synthetic media and identities. Leave unavailable external cases open.
- [ ] Compare same-data screens at 1440, 390 and 320 CSS pixels as described above. Check browser console errors, clipping/horizontal overflow, blank media and failing network calls. Reproduce at least one failure that could cause data loss, duplicate work or a dead end for that slice. Check authorization and origin behavior for each newly mapped method.
- [ ] Inspect the final diff and staging area. Only frontend/tests/docs and the explicitly permitted existing proxy mapping may change. Record the checks, exact fixture/isolated/read-only coverage, which actions still use 8768, any open regressions, and where the owner can try the slice. Commit with subject and body covering design source, behavior, checks/results and remaining work. Pause for review after the commit.

### Failure checklist

| Symptom | Find the first failing step and recover |
|---|---|
| A click jumps from 8769 to 8768 | Check the actual anchor/router redirect and browser Network redirect chain. Compare against the intended parity inventory. Keep an intentional handoff visible and documented. If unintended, trace the static route, query parameter, callback contract and missing nginx mapping before changing code. |
| 404 or empty data | Inspect route export, ID format, trailing slash and content type. Separate missing/unauthorized old records, unproxied API requests and an HTML fallback returned to a JSON client. Test a known ID and a missing ID. |
| 401/403 or unexpected owner UI | Inspect local-owner mode, current session, Host and Origin checks, allowed method and actual local scope. Verify signed-out, ordinary and owner cases. Keep existing server permissions and denial behavior in force. |
| 400/409/429 or stalled update | Surface the existing validation/conflict message and preserve input and saved state. Reconcile source, upload or render status on conflict. Respect existing rate limits and Retry-After when supplied. Ignore a late response for a previous entity. |
| Lost response or 5xx during a mutation | Locate the last confirmed state and reread it before offering a retry. Retry only an operation whose current contract supports it, such as a known failed multipart part. Avoid repeating a possibly admitted job, post or deletion. Clean up only the isolated upload/session created for the test. |
| Playback stalls or an edited clip is stale | Check the media revision, Range request and HTTP 206 response, response type, attachment filename and source expiry. Compare direct Studio and proxied requests and verify the actual clip can seek and download. |
| Wrong creator, counts or preferences after navigation | Check saved ID versus display name, submit-time scope, stale API response, polling state and the origin of the preference key. Compare Studio read-back and repeat rapid tab switching, reload and back navigation. |
| Layout mismatch or missing interaction | Reopen the original in the same viewport and state. Trace CSS/DOM and delegated handler, including hidden elements hovered/focused, mobile collapse, sticky boundaries and modal viewport. Record before/after evidence and compare behavior with keyboard and touch. |
| Provider, recording or email state cannot be proved | Keep the external check open and name the required test account or controlled stream. Use a fixture for error/readback mechanics and label it as such. Avoid publishing or contacting a real user during ordinary verification. |

Record one handoff summary per slice with the commit, built-in and Next.js paths, source-action cross-reference, browser cases and command results, isolated state transitions, unresolved links, rollback route, and owner review status. Keep an incomplete task unchecked and name the next concrete action. This allows another agent to reproduce the slice without conversation history.
