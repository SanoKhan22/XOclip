# XOclip creator workspace migration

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

- [ ] Build Setup as explicit sections for Their stream, How the AI decides, Clips, and Posting. Use the existing `PUT /api/creators/{cid}` validation and merge semantics. Channel edits save immediately as in the built-in app. Ordinary edits keep Save changes and Discard. The existing checkbox handler saves immediately. When enabling Auto-post, confirm before saving and revert the switch on cancel. Refetch saved values after a write and preserve the dirty form when background data refreshes.
- [ ] **Their stream.** Connect or remove YouTube, Twitch and Kick, select the primary recording channel, display profile/avatar/live state, and retain auto-watch. A setting that enables auto-watch can start a live recording, so verify it against an isolated fixture.
- [ ] **How the AI decides.** Preserve check interval, live clip cap per hour, both/either judges, minimum score, forced clip cadence, minimum gap, and comma-separated trigger phrases. Keep the existing estimate `round(60 ÷ interval_minutes × 2)` calls per live hour for periodic checks. Three minutes gives about 40 calls/hour. Treat it as a periodic estimate and keep the existing explanation of event-triggered checks. Engine thresholds and scheduling come from the backend.
- [ ] **Clips.** Preserve captions on/off, style, layout, gameplay facecam overlay/split, corner or panel and percentage, game override, minimum and maximum seconds, clips per video and buffer minutes.
- [ ] **Posting.** Preserve selected connected accounts, automatic posting, score threshold, gap, daily cap, privacy, pay per 1,000 views and footer. Keep Open Settings for the empty-account state. Verify sharing one posting account between creators keeps their selections independent. Test publishing with fixtures or explicitly configured test accounts.
- [ ] **Activity and deletion.** Preserve the legacy event list and empty state. Before deletion, require the creator's name and keep the warning about their recordings, clips and settings. The existing `DELETE /api/creators/{cid}` can reject busy creators with 409. Verify successful deletion and retained data for another creator only in an isolated data directory.
- [ ] Verify save, readback, discarded changes, validation failures, busy deletion, and pre-existing values across a restart. Review the complete Setup and Activity tabs before moving the last controls.

### C4. Live recording and cutover

- [ ] Map only the necessary local live routes in `deploy/nginx-local-creator.conf`. Use `POST /api/creators/{cid}/live`, `POST /api/live/{jid}/stop`, `POST /api/live/{jid}/clip`, and the existing creator update for AI cadence. Preserve backend ownership, verification, origin checks, throttling and active limits.
- [ ] Keep the player mounted during tab switches and background status updates. Change the embed only when the selected stream changes. Preserve Twitch's numeric-host fallback and the platform watch link. Subscribe to the existing state or poll only while necessary, stop after completion, and reconcile stale requests without altering the selected creator.
- [ ] Verify no channel, offline, multi-platform live, already recording, start rejection, stop cancellation, confirmed stop, 30s and 60s manual clips, pending clip limits, cadence changes, and preserving finished clips after stop. Use an isolated media source and controlled live responses. Keep actual remote posting outside routine tests.
- [ ] Compare built-in and Next.js with the same snapshot of two creators, sources, jobs, accounts and settings. Check old and new bookmarks, player continuity, retained saved associations, logs, reload, keyboard navigation and 320px reflow. Document residual gaps and review with the owner before changing the default dashboard.

## Verification and rollback

- [ ] Each implementation slice adds targeted Playwright coverage in `saas/web/e2e/`. Run `NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS=1 npm run build`, `npm run typecheck`, the Docker nginx config check, and `XOCLIP_TEST_LOCAL_HOME=1 XOCLIP_WEB_TEST_URL=http://127.0.0.1:8769 npm run test:e2e -- --workers=2`. Run the repository's `studio/` regression suite before and after any backend edit.
- [ ] Exercise writes with an isolated XOclip data directory and synthetic accounts and media. Compare persisted creator IDs, settings, job memberships and log entries after a restart. Record the path through preview, create, update and live events in the progress log using synthetic IDs, result codes and timings. Keep raw media, private links, tokens and credentials out of Git and logs.
- [ ] Keep the existing folders and IDs. The local port uses current storage and requires no schema migration. Roll back by returning navigation to the built-in routes or stopping the separate 8769 service. Confirm the built-in dashboards can still open the same creator data and running jobs.
