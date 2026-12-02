# XOclip creator workspace migration

> **Superseded 2026-12-02 as a target. Studio parity work is closed.**
>
> Parts of this file assume the Studio app on 8768 is the data source and the destination to match. From
> 2026-12-02 [AGENTS.md](../AGENTS.md) and [PRD.md](PRD.md) put `saas/web/` on the cloud contract instead
> (Supabase Auth, FastAPI in `saas/api/`, Modal, R2).
>
> Keep this file as a **behaviour reference** for what the legacy screens did. For active implementation see
> [EXECUTION.md](EXECUTION.md#cloud-dashboard-cutover); for the route-by-route gap between the current
> frontend and backend see [FRONTEND-BACKEND-GAP.md](FRONTEND-BACKEND-GAP.md).

A creator is a named workspace inside the local XOclip account. It groups a streamer's channels, source videos, clips, recording settings, posting defaults, and activity. An account can manage multiple creators and share a connected posting account between them. The Next.js port should open the same saved workspaces and perform the same actions as the built-in dashboard.

Use the built-in dashboard on port 8768 as the reference and the Next.js app on port 8769 for slice reviews. The local API and its owner checks remain the data source. Hosted creator storage and permissions are future work under the [PRD](PRD.md). Track implementation and checks in [EXECUTION.md](EXECUTION.md#creator-workspace) and dated results in [PROGRESS.md](PROGRESS.md).

## Source and controls

| Surface | Built-in source | Behavior to preserve |
|---|---|---|
| Sidebar and picker | `web/index.html`, `drawShell`, `picker`, `statusBadge`, `cav` in `web/dashboard.js` | Creators section, avatar and initial fallback, selected creator, Live and Recording indicators, New creator, and the same creator choices under File under creator on Home and All videos. Keep No creator available there. Changing the picker inherits the selected creator’s captions setting until the user explicitly overrides captions in that composer. |
| New creator | `newcreator` handler and `/api/channel-preview`, `POST /api/creators` | Optional YouTube/Twitch/Kick channel, debounced preview with avatar, follower details, editable suggested name, required name, Cancel, and Create workspace. A channel opens Clips. A name-only workspace opens Setup. Preserve typed names when a late preview arrives. |
| Workspace navigation | `pathFor`, `fromPath`, `go`, `setTab`, `drawShell` | Clips, Setup, Activity, tab counts, refresh/back/forward, direct navigation, creator title and status, recording action in the header, correct tab on creation, and a valid back link from results. |
| Creator clips | `drawAdd`, `jobOptions`, `drawJobs`, `showingJobs`, `makeClips` | Creator-specific draft and defaults, file/drop and pasted-link batches, videos and clips for that creator, grid/list, filter, sort, selection and existing card actions. Passing a creator on submission must preserve the association even when switching workspaces mid-request. |
| Setup and channels | `drawCreatorForm`, `channelRows`, `saveChannels`, `creatorForm`, `saveCreator` | Connect and remove each platform channel, choose Record from when several channels exist, profile status and statistics, auto-record, unsaved-changes bar, Save changes, Discard, and typed deletion confirmation. |
| Activity | `drawLog`, `drawShell`, `/api/creators` | Existing timestamped recording, clip and posting entries, count, ordering and empty state. A reload keeps saved activity. |
| Live | `drawStream`, `playerSrc`, `liveOn`, `liveHtml`, `everyPick`, `golive`, `stoplive`, `clipnow` | Embedded player and platform switching, Twitch numeric-host fallback, viewer/follower and elapsed status, Start recording, Record this stream, confirmed Stop recording, manual 30s and 60s clips, live AI interval, recording stats, loudness/chat meters, AI decisions, transcript and available clips. |

## Implementation slices

### C1. Creator entry, creation, and navigation

- [x] Add local creator API types in `saas/web/features/creators/` and a shared creator list for the sidebar, picker and filters. Use the existing `GET /api/creators` response and avatar route. Use creator IDs as keys and fall back to initials when the image is missing.
- [x] Add an addressable static-export route `/creators/?id=<id>&tab=clips|setup|activity`. Resolve runtime IDs from the local API. Keep old bookmarks on 8768 valid, and show a useful missing-creator state on 8769. Link any workspace tabs still in migration to their working built-in destinations.
- [x] Rebuild the New creator dialog and connect it to `GET /api/channel-preview` and `POST /api/creators`. Limit preview to deliberate channel entry, cancel or disregard superseded responses, and keep typed content after an error.
- [x] Test two creators, identical display names with different IDs, existing avatars, name-only and channel-backed creation, cancelled creation, stale preview and quota errors. Verify desktop and phone navigation, keyboard focus and browser history.
- [ ] Review before switching more creator entry points.

### C2. Creator clips and composition

- [x] Reuse the library composer, upload client, options and results. Drafts are keyed per creator, so each creator keeps its own attachments within the tab. The target creator is preselected and locked on the creator page. Options open on that creator's saved clip settings, and the same options apply to each link or file in the batch. `local-composer-draft.ts`, `local-library.tsx`, `local-clip-options.tsx`, `local-creator-workspace.tsx`.
- [x] Return a successful Home submission to the selected creator's Next.js Clips tab. Unassigned jobs stay in All videos. Filtering, Grid/List, sorting and source navigation are preserved on the creator list; selection, saved items, Post, delete/undo and batch ZIP stay on the built-in workspace. `local-home.tsx`, `local-creator-workspace.tsx`.
- [x] The chosen creator is captured when the batch starts, so switching pages mid-upload cannot move a job to another creator. Older saved jobs appear under the right creator because the list filters on the job's saved `creator` field.
- [ ] Review the creator Clips page and submission behavior with the owner.

### C3. Setup, activity and posting defaults

- [x] Build Setup as explicit sections for Their stream, How the AI decides, Clips, and Posting. Uses the existing `PUT /api/creators/{cid}` contract. Channel edits and every switch save immediately; ordinary fields keep Save changes and Discard. Auto-post asks before enabling and leaves the switch unchanged when the answer is no. Saved values are re-read after a write, and a background refresh cannot overwrite a dirty form. `local-creator-setup.tsx`.
- [x] **Their stream.** YouTube, Twitch and Kick connect and remove, the primary recording channel is chosen when several exist, and profile picture, name, followers and live state are shown. Auto-record is a switch. Channel links are normalised to `https://` and checked against the platform before sending.
- [x] **How the AI decides.** Check interval, live clip cap per hour, both/either judges, minimum score, forced clip cadence, minimum gap and comma-separated trigger phrases are all present. The estimate is `round(60 ÷ interval_minutes × 2)` calls per live hour: three minutes reads "About 40 AI calls per live hour at most", five reads 24. The event-triggered explanation is kept.
- [x] **Clips.** Captions on/off, style, layout, gameplay facecam overlay/split, corner or panel and percentage, game override, minimum and maximum seconds, clips per video and buffer minutes. Facecam fields appear only for the gameplay layout, matching the built-in form.
- [x] **Posting.** Selected connected accounts, automatic posting, score threshold, gap, daily cap, privacy, pay per 1,000 views and footer. The empty-account state offers Open Settings. Account selections are per creator, so sharing an account keeps each creator's choice independent.
- [x] **Activity and deletion.** The event list keeps the saved timestamps, order and empty state from `read_log`. Deletion requires the creator's name to be typed. A busy creator returns 409 and keeps its data and the page, with the server's message shown.
- [ ] Review Setup and Activity with the owner before the live recording slice.

### C4. Live recording and cutover

Source: `drawStream`, `playerSrc`, `liveOn`, `statusBadge`, `liveHtml`, `everyPick`, `spark`, `golive`, `stoplive` and `clipnow` in `web/dashboard.js`. Contracts: `POST /api/creators/{cid}/live`, `POST /api/live/{jid}/stop`, `POST /api/live/{jid}/clip`. The live state comes from `job.live` in [`live.py`](../studio/live.py), which already publishes elapsed, buffer seconds, loudness, chat rate, checks, verdicts, transcript lines and pending clips.

**Plan.** Build the Live tab in four reviewable steps rather than one: (1) player and stream identity, (2) recording controls, (3) the live card with meters and AI decisions, (4) the clip strip. Each step keeps the built-in route working until the whole tab is reviewed.

- [x] **Player and stream identity.** `playerSrc` per platform: Twitch `player.twitch.tv/?channel=<embed>&parent=<hostname>`, YouTube `youtube-nocookie.com/embed/<embed>`, Kick `player.kick.com/<embed>`. Keep the player mounted across tab changes and status refreshes, and swap the embed only when the selected stream changes. Twitch on a numeric host shows the "plays inside sites with a web address" panel with the watch link, because Twitch refuses a numeric parent. Show platform mark, live badge, title, channel name, viewers, time live and followers. When several channels are live, offer a platform switch that keeps the chosen stream while `liveOn` still lists it.
- [x] **Recording controls.** `POST /api/creators/{cid}/live` with the watched channel. Capture the creator before the request, because starting takes seconds and the person may open another creator meanwhile. Show Starting…, then keep Start on the watched stream even when another channel is live (`data-url`). Stop asks first ("Clips already made are kept. The rest of the buffer is cleared."), clears the local live state immediately and tolerates a failed stop. Manual clips post `seconds` 30 or 60, toast on acceptance, and surface 429 and 400 messages as-is.
- [x] **Live card.** Elapsed, buffer minutes, AI checks (period count with `skipped`/`rejected`), clips so far and pending clips. Loudness sparkline over `level` (−55 to −8 dBFS) and chat messages-per-second sparkline when `chat` is present, scaled to `max(4, peak)`. Latest four `verdicts` with words and reaction scores. Last five transcript lines, or "Listening…". A per-recording AI interval picker writes `ai_every_min` through the creator contract.
- [x] **Clip strip.** Newest-first clips for the running recording, reusing the project clip card and the existing clip dialog so posting and collections behave the same as after a finished video. Stop polling at terminal status and drop stale responses.
- [ ] Verify offline, no channel, multiple live platforms, already recording, start rejection, cancel and confirm on stop, 30s and 60s clips, the pending limit, cadence changes, tab changes and retained clips after stop, using an isolated media source and controlled live responses. Record the job IDs and observed transitions.
- [ ] Compare built-in and Next.js with the same two creators, sources, jobs, accounts and settings. Check old and new bookmarks, player continuity, retained saved associations, logs, reload, keyboard navigation and 320px reflow. Document residual gaps and review with the owner before changing the default dashboard.

## Verification and rollback

- [ ] Each implementation slice adds targeted Playwright coverage in `saas/web/e2e/`. Run `NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS=1 npm run build`, `npm run typecheck`, the Docker nginx config check, and `XOCLIP_TEST_LOCAL_HOME=1 XOCLIP_WEB_TEST_URL=http://127.0.0.1:8769 npm run test:e2e -- --workers=2`. Run the repository's `studio/` regression suite before and after any backend edit.
- [ ] Exercise writes with an isolated XOclip data directory and synthetic accounts and media. Compare persisted creator IDs, settings, job memberships and log entries after a restart. Record the path through preview, create, update and live events in the progress log using synthetic IDs, result codes and timings. Keep raw media, private links, tokens and credentials out of Git and logs.
- [ ] Keep the existing folders and IDs. The local port uses current storage and requires no schema migration. Roll back by returning navigation to the built-in routes or stopping the separate 8769 service. Confirm the built-in dashboards can still open the same creator data and running jobs.
