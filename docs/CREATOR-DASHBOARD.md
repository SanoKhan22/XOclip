# XOclip creator dashboard implementation plan

> **Partly superseded 2026-12-02.** This plan was written while `saas/web/` was being ported to match the
> built-in dashboard on port 8768. Since [AGENTS.md](../AGENTS.md) and [PRD.md](PRD.md) moved the frontend to
> the cloud contract (Supabase Auth, FastAPI in `saas/api/`, Modal, R2), the built-in app is no longer the
> review surface.
>
> **Still current:** [Feature parity before cutover](#feature-parity-before-cutover), which describes how to
> verify any screen before replacing it, and the screen inventory as a record of what the legacy app did.
> **Superseded:** the Stage A layout decisions and any step that treats Studio as the data source. For the
> live gap between the current frontend and backend see [FRONTEND-BACKEND-GAP.md](FRONTEND-BACKEND-GAP.md).

**Status** The cloud build is the creator surface. The built-in dashboard is a behaviour reference only.
The Stage A prototype was reviewed and its layout declined.

Agents should start with [AGENTS.md](../AGENTS.md), confirm scope in the [PRD](PRD.md), and use the [execution checklist](EXECUTION.md#13a-creator-dashboard) and [progress log](PROGRESS.md) for phase status. Use the executing-plans skill when implementing this plan. Keep the boxes open until the stated checks pass. Record the command, result, revision, and job ID when applicable in [PROGRESS.md](PROGRESS.md).

Use the [creator workspace migration plan](CREATOR-WORKSPACE-MIGRATION.md) for the detailed creator picker, Clips, Setup, Activity and recording parity checks. The [dashboard parity audit](DASHBOARD-PARITY-AUDIT.md) inventories the remaining controls and layouts across the built-in app.

## Stage reviews

- [x] Build Stage A's sample screens and verify the exported preview on desktop and a mobile viewport.
- [x] Record owner feedback on Stage A. The built-in Home and clip results are the approved visual references.
- [ ] Review the Next.js port of the built-in layout with the owner on the same six-clip project before advancing the dashboard migration.
- [ ] Review Sano's static logo, five reactions, and liquid shape motion separately using the [brand and mascot plan](SANO-MASCOT.md). Capture owner approval before replacing the current mark or integrating motion.
- [ ] Review Stage B's Projects contract and verify it against the current backend.
- [ ] Review Stage C's signed-in shell and Google callback.
- [ ] Review Stage D's browser upload, recovery, and admission.
- [ ] Review Stage E's real job progress, playback, and download.
- [ ] Review Stage F's staging evidence, release checks, and rollback.

Pause after each stage for owner review before beginning the next one. Run the fixture preview with `npm ci`, `npm run build`, and `npm run preview -- --listen tcp://127.0.0.1:8769` from `saas/web/`. For the browser checks, install Playwright Chromium with `npx playwright install chromium` and run `XOCLIP_WEB_TEST_URL=http://127.0.0.1:8769 npm run test:e2e` against the running preview.

## 1. The creator's path

An invited creator with a podcast, interview, or commentary recording should be able to sign in, submit one MP4, come back while it is processing, and find a captioned clip worth downloading. Someone returning for the third time should be able to find last week's clip by its source video and go straight to playback.

Keep the built-in **Home** as the signed-in landing page, with the link and upload composer first and the activity and usage cards below. **All videos** leads to saved projects. One submitted video processing job is one project for this release. Results keep the source-video summary, grid/list toolbar, and portrait clip cards with their existing controls.

## 2. Research and design choices

This comparison is based on official product documentation and walkthroughs. The XOclip choices are design hypotheses to test with invited creators.

| Reference | Documented pattern | XOclip choice |
|---|---|---|
| OpusClip | Project controls cover the source and generation settings. Results can be reopened through saved projects, and processing failures have their own recovery guidance. | Give each result a durable project link. Lead with the file upload and defaults. Show plain-language failure advice in context. [Project setup](https://help.opus.pro/docs/article/what-changed-in-opusclip-4-0) · [Saving projects](https://help.opus.pro/docs/article/saving-your-projects) · [Processing issues](https://help.opus.pro/docs/article/why-did-my-project-fail) |
| YouTube Studio | A visible upload entry leads into a staged flow. Checks can run in the background. The Content area gives creators a place to return. | Keep **Upload video** visible and separate file-transfer progress from processing. Put jobs back in Projects as soon as the API accepts them. [YouTube Studio upload flow](https://support.google.com/youtube/answer/57407?hl=en) |
| Descript | Creators can locate a moment by text and turn it into a separate editable clip while retaining the source. | Start with clip titles and source time ranges. If beta users regularly want to adjust cuts, prototype transcript search and trim in a dedicated editor reached from the selected clip. [Descript clipping workflow](https://www.descript.com/tools/video-clip-maker) |

**Owner decision, 2026-12-01.** The built-in creator dashboard is the design and behavior baseline for the Next.js, TypeScript, Tailwind and shadcn/ui migration. Use the working built-in Home and results routes and the owner’s screenshots as the visual references. Match the navigation, layout, card density, and placement of actions using the same project before asking for review. Changes to the built-in interaction patterns require owner approval.

For the current visual treatment, follow the [dashboard component goals](PRD.md#dashboard-component-and-design-goals). Keep the proven screen layout and controls while applying the updated XOclip palette, tokens, shared components and Lucide icons.

### Visual and playback acceptance checks

- [ ] Match the built-in Geist typography, including the heading, card title and secondary text sizes, weights, and spacing. Compare Home and the clip results at the same viewport and zoom.
- [ ] Use the built-in icon designs and placements for navigation, Grid and List, playback, and card actions. Preserve the controls’ labels, tooltips, and keyboard access.
- [ ] From a clip card, open its player and existing controls in a dialog over the results page. Keep the results route and the grid or list behind it. Verify playback, Close, Escape, backdrop dismissal, and return to the same clip card. Check the dialog at desktop and mobile widths.

### Creator migration inventory

| Workflow | Available today | Missing from the hosted creator experience |
|---|---|---|
| Browse a video's clips | The local dashboard has grid/list views, durations, titles, scores, filter and sort. Stage A has sample cards and individual playback/download. | [ ] Match the built-in layout with a six-clip fixture. Verify card density, keyboard and touch access, sorting, filters and list mode. Add real thumbnails and score metadata before displaying them for hosted jobs. |
| Organize and act on clips | The local dashboard has favorites, collections, multi-select, ZIP downloads and posting controls. | [ ] Port these in individually reviewed slices. Saved items need workspace persistence. ZIP export and posting need hosted services and permission checks. |
| Find and generate real projects | The hosted API supports workspace identity, upload sessions, job admission, status, cancellation, and signed clip links. Modal/R2 delivery was verified in staging. | [ ] Add paginated project history and connect Google sign-in, resumable uploads, automatic dispatch, progress and playback through the browser. |
| Creator sources and capture | The local app has creator profiles, link input, live capture and layout/caption controls. | [ ] Port these after reviewing hosted source support, limits, and cost per workflow. |
| Additional product features | The roadmap covers editing, branding, paid usage, operations and integrations. | [ ] Decide timing separately for transcript/silence editing, reusable presets and brand assets, Sano, billing, team access, publishing analytics, mobile clients and public API/MCP. |

### Feature parity before cutover

The inventory above groups work for planning. Before replacing a screen, expand its row into a checklist of every reachable action, shortcut, setting, and saved result. Use the running legacy screen, its route and event handlers, and existing tests to establish the baseline. Include actions behind menus, on mobile, and under different account roles.

- [ ] For each action, record the starting data, steps, expected result and persistence after reload. Capture a baseline fixture or test before porting it.
- [ ] Run the same tasks against both implementations with equivalent data. For example, open a six-clip project, filter it, select two clips, download the ZIP, and verify that it contains exactly the selected media. Check the visible result and the stored state.
- [ ] Verify previously saved projects, links, clips, settings and memberships on an isolated upgrade fixture wherever the change affects them. Exercise failure, retry and cancellation for operations that can leave partial work.
- [ ] Record the checks, failures fixed, remaining gaps, and rollback procedure in the progress log. Keep the existing route available for every outstanding behavior. Switch the default only after parity is verified, rollback is tested, and the owner reviews the replacement. Any deliberate change to an existing feature requires an explicit product decision.

## 3. Screen and interaction specification

| Screen | First action | Behavior and copy |
|---|---|---|
| Sign in | **Continue with Google** | Explain that XOclip turns a long video into captioned clips. Use small helper text to describe pilot access. If Google is cancelled or the session has expired, show a clear sign-in action and recover the same internal route. |
| Home and All videos | **Make clips** | Keep the built-in Home composer and activity layout. Keep All videos as the entry to saved projects. Show pagination once the project history needs it. |
| Upload | **Choose MP4** | Offer drag and drop as a convenience alongside the native file chooser. State **MP4, up to 512 MiB** and explain that the video needs audio. Once selected, show filename and size. **Make clips** starts the transfer. Display bytes confirmed by R2 and any current in-flight transfer separately from server processing. |
| Processing | **Back to Projects** | Use queued and worker stages from the API, such as **Writing the transcript** and **Finding the best moments**. Explain that processing can continue after leaving once the job is accepted. Offer **Cancel processing** with confirmation and show **Cancelling** until the server confirms the final status. |
| Clip review | **Play a clip** | Keep the built-in source summary, Select, Filter and Sort toolbar, and the card layout with hooks, titles, scores, durations and actions. Verify both Grid and List against the existing dashboard. Open playback and clip controls in a dialog over the results. |
| Failed or empty | A next step the creator can take | Use **Choose another video** for invalid input or no clips. For a service or processing failure, show a short message, what the creator can do, and a copyable job reference once one exists. Show **Try again** only for operations the app can retry safely. |

### First-load, recovery, and media details

- Do not require a separate tour. Give small help text at the point of action. Reserve the Projects sidebar for destinations that exist. Place advanced clip controls, collections, brand kits, URL import, public sharing, and publishing in later work.
- Treat opening the file chooser, selecting a file, and submitting as distinct actions. Preserve selection until submission or explicit replacement. Before acceptance, tell creators to keep the page open during transfer. If they return after leaving or refreshing, ask them to reselect the same file unless bytes have already been verified and finalized.
- Keep upload recovery state scoped to the signed-in user and workspace. Save only a pending session ID, file verification metadata, and the UUID admission key. Before reusing completed parts, prove the reselected file matches via a content fingerprint or hashes of the existing chunks. If verification is unavailable or fails, restart the upload instead of combining bytes from different files. Clear the checkpoint after admission or sign-out. Do not retain signed URLs, media bytes, or auth tokens in upload checkpoints.
- Show a connection message after repeated polling failures and keep the last known state with a refresh action. Back off polling, pause in hidden tabs, refresh when the tab becomes visible, and stop on terminal status. If the backend lacks a reliable timing estimate, show the current stage and elapsed time.
- Treat a completed job with an empty clip list as **No clips found**. Distinguish that from a clips request that is still loading or failed. Preserve the selected clip by its ID on refresh where possible. Render titles and filenames as text. Use a simple media placeholder until a real thumbnail contract exists.
- Request preview URLs for the active clip only and reissue a link once on an expiry-related playback failure, restoring available playback position. Request a fresh attachment link when the user clicks download. Record **download requested** unless there is separate evidence that the file reached the device.
- Use visible focus, native controls, and text status labels. Announce stage changes and important errors once, without repeatedly reading percentages. Provide a keyboard path to choose a file, select a clip, and download. Verify 320px reflow, touch controls, 200% zoom, and WCAG 2.2 AA contrast. Check dark text on the orange action fill. [WCAG 2.2](https://www.w3.org/TR/WCAG22/)

## 4. Engineering boundaries and contracts

| Location | Job |
|---|---|
| `saas/web/app/` | Next.js shell, sign-in and auth return, Projects, and the project view. Keep creator and later admin routes in the same app. |
| `saas/web/features/projects/` | Projects list, job state mapping and polling, clip picker, and media player. |
| `saas/web/features/uploads/` | Browser transfers, part retry, file verification, finalization, and checkpoint recovery. |
| `saas/web/lib/` | Supabase browser auth integration, typed client generated from FastAPI OpenAPI, and request error handling. |
| `saas/api/jobs.py`, `saas/data/jobs.py` | Server-side authorization, list/read contracts, and admission. |
| `saas/workers/modal_app.py`, deployment configuration | Bounded worker dispatch, lease recovery, deployed revision, and runtime secrets. |
| `saas/web/e2e/`, `tests/test_hosted_jobs.py`, `.github/workflows/ci.yml` | Browser, API, and build verification. |

- Keep the static Next.js deployment defined in the PRD. Use known routes such as `/sign-in`, `/auth/callback`, `/projects`, and `/project?job=<uuid>`. Resolve the workspace and read private project data after session bootstrap. Runtime UUIDs cannot be enumerated at build time for static export. The API checks access even if a user opens a direct link. [Next.js static exports](https://nextjs.org/docs/app/guides/static-exports)
- Reuse `GET /v1/me`, `POST /v1/workspaces/personal`, multipart upload routes, and existing job, cancel, clips, and clip link routes. Add a workspace-scoped, cursor-paginated `GET /v1/workspaces/{workspace_id}/jobs` with newest-first ordering by `created_at, id`, bounded page size, and `source_filename` joined from the matching upload in the same workspace. Add the same filename to the job-detail response. Verify inaccessible workspaces use the same response as a missing workspace. Check the query plan before adding an index and keep any required migration additive.
- Use the Supabase SDK for session refresh and Google redirects. Protect the entire project path with FastAPI bearer auth. Prefer same-origin routing to FastAPI if the static host and API deployment support it. If serving across origins, explicitly allow the app origin and required headers, including `Authorization`, `Content-Type`, and `Idempotency-Key`. Package the Supabase URL, publishable key, and API base for the browser. Keep database and R2 credentials server-side. [Supabase Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
- The browser PUTs signed multipart data directly into R2 with bounded part concurrency and retries. The API validates the parts and MP4 audio/video streams before admitting a job. Compare server-confirmed part state after a lost response. Reuse the same admission key if the admission response is lost. Configure CORS for the actual staging origin and headers used by the browser. Test preflight and real parts on that origin. [Cloudflare R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/)
- The FastAPI factory currently accepts a dispatcher dependency and defaults to no dispatcher. The current Modal dispatcher runs on demand. A hosted pilot needs a deployed admission dispatch path and bounded recovery for queued and expired attempts, including an API-to-worker smoke test with ordinary browser admission. A manually started worker run can diagnose staging. Count the browser flow as complete only when an ordinary upload proceeds without the operator starting its attempt.
- Keep account access and job admission gated server-side before inviting pilot users. Collect API and worker events under the same job ID. Use the existing safe worker stage labels, with a generic fallback for an unknown stage. Keep member authorization on each clip link request and the R2 bucket private.

## 5. Build order and proof

| Task | Completion evidence |
|---|---|
| A. Screen-flow prototype | [ ] Use fixture states for an empty account, an in-progress job, a failed job, and three clips. Review 1440px and 390px renders with the founder. Capture the agreed navigation, labels, and layout before wiring providers. |
| B. Projects contract | [ ] Add failing API checks for ordering, cursor boundaries, cross-workspace isolation, and the source filename. Implement the contract and rerun `python tests/test_hosted_jobs.py` against the disposable PostgreSQL configuration used by CI. Regenerate the typed client and verify contract drift is detectable. |
| C. Static shell and sign-in | [ ] Build the Next.js app, Projects list and empty state, signed-out redirects, and safe session return. Verify refresh and direct navigation on exported output. Test session refresh, missing workspace bootstrap, sign-out, and a real Google sign-in in staging. |
| D. Upload and admission | [ ] Connect file checks, transfer progress, resume behavior, finalization, and admission. Exercise a dropped PUT response, network failure, expired session, a different file on resume, duplicate submit, and capacity limits. Prove a multi-part browser upload reaches one accepted job in staging. |
| E. Status and clip review | [ ] Add reliable polling, project return, cancel, result and empty states, playback, and download. Test a reload during processing, stale network, zero clips, expired playback URL, and selection/download identity. Verify one playable captioned result on desktop and a mobile viewport. |
| F. Release path | [ ] Wire and test deployed dispatch and lease recovery. Run the signed-in staging flow, interrupt a test worker, verify one published result, and confirm the logs can explain the entire attempt. Add web build, type-check, and browser jobs to CI. Save the staging URL, revision, job ID, timings, evidence and rollback version. |

For local browser tests, use a small deterministic fixture for fast runs and a fixture spanning several parts for transfer behavior. Add the web lockfile and document the clean install, type-check, production build, and Playwright commands when their scripts exist. Run browser fixtures in CI. Keep authenticated provider smoke tests in staging with synthetic or rights-cleared media and include at least one real mobile browser check.

To debug a blocked browser flow, follow the first boundary that did not complete: Google callback, workspace load, R2 part preflight or PUT, finalize, admission, dispatcher, worker stage, publication, then link fetch and media response. Record the operation, status, safe failure category, job or upload reference, revision, and next action. Review browser traces for credentials or signed URLs before saving or sharing them. For rollback, restore the previous compatible web/API release and keep durable jobs and upload records. See [the execution guide](EXECUTION.md#release-and-agent-handoff).

## 6. Creator validation and next decisions

With the first 5–10 invited creators in Phase 2, observe a first-time upload, a return to a processing job, and a clip download. Include both a person who has used an AI clipper and one coming from a manual editing workflow. Give them the outcome and avoid narrating the buttons. Ask which clip they would publish, what they would change, and whether they can find it again later.

Track how many complete each task without help, the point where they stop, accepted-job-to-first-playable time, and whether they choose to use any result. Record failed uploads, repeat submissions, and download requests separately. Review small cohorts as directional evidence. Treat repeated confusion about status or downloads as a usability issue. Use repeated requests to correct an AI cut or caption as evidence for what to bring into the editor first.
