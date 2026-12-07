# Intake Redesign Audit

Unified OpusClip-style intake for **Home** and **Videos**: one link bar that resolves a Twitch recording as it is
pasted, a single **Clip** button that lights up when the recording is clippable, a three-button action row, and a
time-range selector inside **Options** that applies to pasted links and uploaded files alike.

The **Creator** section keeps its existing workflow and is out of scope.

---

## Findings from the existing code

| Area | State found | Consequence |
| --- | --- | --- |
| `saas/api/twitch.py:165` `submit_vod` | Requires `creators.find(...)["twitch_channel"]`, raising `channel_not_connected` | **A public Twitch VOD cannot be imported unless its channel was registered as a creator.** This is the blocker for Exit Gate 2. |
| `saas/api/public_sources.py:54` | `POST /v1/public/twitch-vod` resolves metadata with **no session** via Twitch's public GraphQL | The resolve half already works without a creator; only submission is gated. |
| `saas/web/features/projects/twitch-vod-preview.tsx` | Has a manual **Preview link** button, and lives only inside Creator | Home has no Twitch intake at all. |
| `saas/web/features/projects/local-link-preview.ts:18` | `linkDelay()` debounces by URL shape but requires a submit to resolve | Nothing resolves on paste. |
| `upload_sessions` | `source_start_seconds` / `source_end_seconds` exist (migration `0026`) and the worker honours them | The range plumbing is already correct end to end; only the UI and the admission gate are missing. |

---

## Work log

### Round 1 — inspection
- Read `public_sources.py`, `twitch.py`, `local-home.tsx`, `local-library.tsx`, `hosted-dashboard.tsx`,
  `twitch-vod-preview.tsx`, `local-link-preview.ts`.
- Confirmed the range columns and worker trim path already carry a chosen window (verified live earlier: source
  `218ad022` at 30–150 s downloaded 10,907,264 bytes for a 930 s recording).
- **Vision provider was unavailable** for both reference screenshots (Gemini 503); proceeding from the written
  specification and retrying the images later.

### Round 1 (cont.) — creator-free Twitch import, proven live

**Backend: `POST /v1/public/twitch-vod/jobs?workspace_id=…`** (`saas/api/public_sources.py`)
- Imports a public recording without requiring any registered creator. It reuses `uploads.acquiring_active_for` /
  `create_acquiring`, so there is still one admission path and one idempotency rule (G1.3, D7).
- `video_id` is re-derived from the URL with `_video_id`, never taken from the body, so a caller cannot point the
  downloader at a video the link did not name.
- Rejects a half-specified window, an out-of-bounds window, and anything over `MAX_SOURCE_SECONDS`.
- `tests/test_public_vod_submit.py` — **6/6**, asserting the public path has no `channel_not_connected` /
  `creators.find` / `twitch_channel` gate while the creator route keeps its own.

**Proxy:** `deploy/nginx-local-creator.conf:96` listed only `public/twitch-vod`, so the submit returned nginx 404
(identical to BUG-01). Widened to `public/twitch-vod(/jobs)?`; `tests/test_proxy_allowlist.py` 3/3.

**Live evidence — a VOD from a channel that is not a creator:**
- shroud `2951235053`, a **23,584 s** (6h33m) broadcast; shroud is **not** among the workspace's creators
  (`sano`/`alois_nl`, `khan`, `abudl bari`/`dantes`).
- Submitted window `0–120 s` through the **public** route with no `creator_id` at all.
- Source `14fa8c55` → `ready`, **17,374,043 bytes**, `source_start_seconds 0`, `source_end_seconds 120`,
  `acquisition_reason NULL`. The range was honoured on a 6.5-hour recording.

**Correction to the Round-1 finding.** The creator gate was *not* scoped to the video's own channel: the old route
only required that the *creator passed in the path* had any connected channel. I verified both routes accept a
shroud VOD when a connected creator is named — so the practical blocker was that Home had **no Twitch intake at
all**, and the creator route additionally demanded a creator record with OAuth. The new public route removes both
requirements. Corrected here rather than left as originally written.

### Round 1 (cont.) — the Home intake bar, live

- `saas/web/features/projects/intake-link-bar.tsx` — one link field, **no Preview button**. Typing settles for
  350 ms, the link is classified, and the recording is checked in the background with the request aborted if the
  text changes again. `classifyLink` separates a recording (`twitch.tv/videos/<id>`) from a **live channel page**
  (which is refused with an explanation) and from providers this bar cannot resolve yet (YouTube/Kick/Dailymotion).
- `saas/web/features/projects/intake-range.ts` — `clipRangeFor(duration)`: over 20:00 defaults to `0–1200`,
  otherwise the whole file. `intake-range.test.mjs` **6/6**, including the exact 20:00 boundary and a 6.5-hour
  recording.
- `saas/web/features/projects/hosted-intake.tsx` — the resolve → fetch → follow → **Clip** flow, with the range
  fields and the "Long recording — defaulted to the first 20:00" note shown only when the default is in force.
- `saas/api/public_sources.py` — added `GET /v1/public/twitch-vod/status` so the bar can follow an import without
  a creator. `deploy/nginx-local-creator.conf:96` widened again to `public/twitch-vod(/(jobs|status))?`.
- `hosted-library.ts` now exposes `workspaceId`, which the public routes take as a query parameter.

**Live run (Chrome, against the deployed API):**
1. Typed `https://www.twitch.tv/videos/2951235053` — no button pressed.
2. Card appeared by itself: **thumbnail** (inline JPEG), title *"CHAPTER IV NEW ME NEW LIFE TOMAS WILL BE RICH"*,
   meta *"shroud · 393:04 · Recorded video"*.
3. Range defaulted to `00:00`–`20:00` with the long-recording note — the 6h33m recording got the 20-minute rule.
4. **Fetch recording** → button became **Clip** on its own once the source reached `ready`.
5. **Clip** → job `cb4c02de`, `status: done`, `creator_id` unset (it is a workspace import, not a creator's).

**Honest note on that run:** the job produced **0 clips** because `ai.selection_block` reported
`word_count: 0` / `skipped_reason: too_few_words` — shroud's first two minutes contain no narration to transcribe,
so curation had nothing to work from. The intake, the range, the download and the admission all worked; the
material did not. A speech-bearing recording is needed to prove clip output through this bar.

### Known gaps (not yet done)
- The **three-button row** (`Upload` / `Options` / `Creator`) is not yet the layout: Home still renders the existing
  composer beneath the bar, and Options has no time-range fields yet.
- The **Creator** page keeps its own intake untouched (intended).
