# Twitch VOD to playable clip

Plan written 2026-12-05 after the responsiveness work. Capacity experiments are stopped; current EU capacity and nginx
settings are kept for the pilot. This document covers the feature path only.

## What exists today

| Layer | State |
| --- | --- |
| Twitch channel connect | Done — `twitch_channel` on `xoclip.creators` |
| VOD list | Done — `GET /v1/workspaces/{ws}/creators/{cid}/twitch-vods`, paged from Twitch Helix |
| VOD preview | Done — `POST .../twitch-vod/preview`, resolves a URL to metadata and validates a selected range |
| Job admission | Done for uploads — requires an `xoclip.upload_sessions` row with `status = 'ready'` |
| Render worker | Done — `render_attempt` stages the source from R2 by object key, then renders |
| **VOD downloader** | **Done** — `saas/workers/twitch_source.py` prepares and verifies an MP4 with yt-dlp, including a time-window fetch |
| **VOD to job** | **Missing** — nothing calls the downloader from the application |

The gap is a single missing step, and it is architectural rather than cosmetic:

```
VOD metadata (Twitch Helix)
        │
        ▼
  prepare_twitch_source(...)             ← EXISTS, tested, but only called by a script
        │
        ▼
   [ MISSING: upload to R2 + session row ]  ← the actual gap
        │
        ▼
xoclip.upload_sessions row, status='ready', object_key
        │
        ▼
job admission (unchanged)  →  dispatch  →  render_attempt  →  clips
```

**Correction to the first draft of this plan.** I wrote that VOD acquisition had to be built. It largely does not:
`saas/workers/twitch_source.py::prepare_twitch_source` already downloads a VOD with yt-dlp, enforces a
`max_seconds` limit, supports `--download-sections` for a time window with `--force-keyframes-at-cuts`, caps the file at
512 MB, and verifies the produced MP4's duration against the request. It builds the public VOD URL itself so a
browser-supplied media URL cannot reach yt-dlp. Its only caller is `scripts/check_audio_first_hls.py`.

So the work is narrower than the first draft implied: **wire the existing downloader into a hosted job path**, add the
R2 upload and session row it needs, and surface acquisition state. No new download mechanism and no new dependency.

`jobs.ready_source` requires an `upload_sessions` row with a real `object_key`, and `run_attempt` calls
`store.stage(claim.key, ...)`. A VOD has metadata but **no object in R2**, so no VOD can become a job. Nothing in the
current API writes one.

## Verified constraints for 03a (signed-out visitors, no Twitch credentials)

03a is narrower and stricter than the authenticated flow this plan first described: it requires **signed-out visitors**
and must work **with Helix unavailable and no Twitch app credentials**. The existing
`POST /v1/workspaces/{ws}/creators/{cid}/twitch-vod/preview` cannot serve that: it is workspace- and creator-scoped and
needs a bearer token.

Checked 2026-12-05 against live Twitch, with no credentials in the environment:

| Need | Result |
| --- | --- |
| Public metadata without auth | **Works** — `POST https://gql.twitch.tv/gql` with the public web client id returns id, title, `lengthSeconds`, `broadcastType`, owner login and display name |
| Real VOD sample | id `2947296751`, "GTAVI Countdown", **4,255 s**, owner `twitch` |
| Thumbnail | `previewThumbnailURL` with `{width}x{height}` placeholders; substituting `320x180` returns **200 `image/jpeg`** |
| Unavailable / expired / restricted VOD | returns **`{"video": null}`**, not an error — so the client must treat null as "not available", not as a transport failure |
| yt-dlp metadata | also reaches Twitch without credentials (reports "does not exist" rather than an auth error), but **the hosted API image does not install yt-dlp** |
| API image contents | `saas/api/requirements.txt` only — `yt-dlp` is declared in the root `requirements.txt`, which only the **render** image installs |

**Consequence for the design.** 03a's metadata step should be a small server-side GQL lookup, not a yt-dlp call: it needs
no new dependency in the API image, no Twitch credentials, and it returns everything the source card displays. yt-dlp
stays where it already is — in the render image for actual acquisition (03b/03c).

This also means the signed-out metadata lookup cannot reuse the workspace-scoped preview route. It needs its own
anonymous endpoint with its own rate limit, because it is the first route in this API that answers without a session.

## Design

### 1. A VOD is a source that must be acquired

Reuse `upload_sessions` as the source table rather than adding a parallel concept. A VOD row is an upload row whose media
is fetched from Twitch instead of from a browser. This keeps `ready_source`, `create`, dispatch and the worker unchanged —
the worker still stages from R2 by key, and never needs to know where the bytes came from.

Add one column to distinguish provenance:

```sql
ALTER TABLE xoclip.upload_sessions
  ADD COLUMN source_kind text NOT NULL DEFAULT 'upload',
  ADD COLUMN source_ref text;         -- Twitch video id for a VOD, null for an upload
```

`source_kind IN ('upload', 'twitch_vod')`. A partial index on `source_ref` where it is not null supports deduplication of
concurrent requests for the same VOD.

### 2. Acquisition runs off the request path

Downloading a multi-hour VOD cannot happen inside a POST. Admission creates the source row as `acquiring`, and a worker
fills it:

```
POST /twitch-vod/jobs
  → validate via existing preview logic (channel ownership, duration, quota)
  → insert upload_sessions(source_kind='twitch_vod', source_ref=<video id>, status='acquiring')
  → spawn acquire_vod(session_id) on the worker app
  → return 202 with the session id

acquire_vod(session_id)
  → resolve the VOD's media playlist
  → stream to a temporary file, honouring source_range if given
  → upload to R2 under the workspace prefix, compute etag and size
  → UPDATE upload_sessions SET status='ready', object_key, object_etag, size_bytes, source_seconds
  → on failure: status='failed' with a reason the API can surface
```

The dashboard then admits the job exactly as it does for an upload, against the now-`ready` source row. This reuses the
existing admission, quota and idempotency paths rather than duplicating them.

### 3. Reuse the range selection

`preview` already validates a `source_range` and checks it against the daily source-seconds quota. Acquisition should
accept the same range and download only that window where Twitch allows it, which keeps the download bounded and matches
what the user selected. When a precise range fetch is not possible, download the whole VOD and let the existing clip
range apply — but record which happened, because the cost difference is large.

### 4. Eligibility and admission

The feature needs the same gates an upload has, and R4d's fresh-account fixture is the right tool to verify them:

- Twitch channel connected for that creator
- pilot invite allowlist satisfied
- daily job count and daily source-seconds quota not exhausted
- the VOD belongs to the connected channel (already enforced in `preview`)
- one acquiring source per `(workspace, source_ref)`, so a double click does not download twice
- a failed acquisition is retryable without leaving an orphan R2 object

This is where R4d earns its place: it verifies onboarding and admission behaviour a user actually meets, rather than
sitting on an abstract capacity list.

### 5. Cost control

A VOD can be hours long and byte-heavy. Before building, decide and record:

- the maximum VOD length accepted, and whether to reject or clamp
- egress and storage cost of one acquired VOD against the A3 budget, for a 1 h and a 6 h VOD
- whether to delete the R2 source object once all clips are rendered and the job is terminal

Without those numbers this feature can spend more in R2 than the pilot earns. That is a pricing question, not an
engineering one, and it should be answered before the acquisition worker is written.

### Answered 2026-12-06

Rates from the [Cloudflare R2 pricing page](https://developers.cloudflare.com/r2/pricing/) (fetched 2026-12-06,
"Last updated Oct 30, 2026"): **Standard storage $0.015 per GB-month**, **egress free**, and
**`AbortMultipartUpload` is a free operation**. Free tier is 10 GB-month of storage per month.

Bitrate is an **assumption**, not a measurement: no local sample VOD exists in this tree, so the arithmetic uses
Twitch's own source-quality ladder and shows the working so a reader can substitute their own figure.

| VOD | At 3 Mbps (720p) | At 6 Mbps (1080p60) | At 8 Mbps (1080p60 high) |
| --- | ---: | ---: | ---: |
| 1 h, held 30 days | 1.35 GB → **$0.020** | 2.70 GB → **$0.041** | 3.60 GB → **$0.054** |
| 6 h, held 30 days | 8.10 GB → **$0.122** | 16.20 GB → **$0.243** | 21.60 GB → **$0.324** |
| 6 h, deleted same day | 8.10 GB → **$0.004** | 16.20 GB → **$0.008** | 21.60 GB → **$0.011** |

**Decisions.**

1. **Maximum length: 6 hours, reject above it** rather than clamp. A clamp would silently deliver a partial
   recording the creator did not ask for, and the whole 6 h worst case costs $0.32 even held a full month — far
   below the cost of the render itself, so there is no reason to be clever. Rejecting is also a typed refusal the
   UI can explain.
2. **Cost against the A3 budget: negligible.** The worst case is $0.324, about 1% of the $30 monthly allowance,
   and that is with the VOD held 30 days at the highest assumed bitrate. There is no pricing obstacle to the pilot.
3. **Delete the R2 source once the job is terminal.** Deleting is free and reduces the 6 h case from $0.243 to
   $0.008 — a 30× reduction. The clips are what the creator keeps; the source is an input. This also matches how
   a failed acquisition already cleans up after itself (see `uploads.release`).

The free tier (10 GB-month) covers roughly a dozen 6 h VODs held a month, so the pilot's storage cost is
effectively zero until it reaches that volume.

## Order of work

1. **Schema**: `source_kind`, `source_ref`, partial unique index, migration `0021`.
2. **Acquisition worker**: `acquire_vod(session_id)` in the worker app. It calls the existing
   `prepare_twitch_source`, uploads the result to R2 (`store.put`/`store.upload`), and sets the session row `ready` — or
   `failed` with a reason. This is the only genuinely new code in the feature, and it is mostly plumbing around functions
   that already exist.
3. **Admission endpoint**: `POST /twitch-vod/jobs`, reusing preview validation, returning 202.
4. **Status surface**: `GET` the source's acquisition state so the dashboard can show "Fetching from Twitch…" and a
   failure reason. This is user-visible, so it needs a real empty, pending and failed state.
5. **UI**: wire the existing preview component's confirm action to the new endpoint, and show acquisition progress on the
   All Videos card the same way an upload shows processing.
6. **Verification**: R4d's fresh-account fixture for eligibility; a fixture VOD for the happy path; a failed acquisition
   for retry; a duplicate request proving one download.

## Explicitly not in scope

- Changing capacity settings. Current EU deployment stays for the pilot.
- Live-stream clip capture. Only recorded VODs.
- Serving VOD media from Twitch at playback time. Clips are rendered to R2 as today; only the *source* is acquired.
- R3c, R3d-1, R4e. They wait until before a wider pilot, and only if they expose a defect in this release.

## Open questions

**Answered by reading the existing downloader:**

1. ~~Download mechanism~~ — **yt-dlp in the worker image**, invoked through `prepare_twitch_source`. No new dependency.
2. ~~Range fetch~~ — **yes**, `--download-sections` with `--force-keyframes-at-cuts`, already implemented and already
   used by the existing verification script. A range download is the default path, not a fallback.

**Still open:**

3. **Maximum accepted length.** `prepare_twitch_source` takes `max_seconds` and the worker caps the file at 512 MB, but
   the value the app should pass is a product decision. A 512 MB cap probably binds before a duration cap does at 720p.
4. **Retention.** Whether the source R2 object is deleted after a terminal job.
5. **Concurrency.** How many acquisitions may run at once, given `max_containers=2` on the worker app and that
   acquisition competes with rendering for the same container budget.
6. **Where the acquisition runs.** The downloader lives in the worker image, so acquisition should be a worker function
   rather than API-side code. Confirm the worker app's container budget can hold a download and a render at once.
