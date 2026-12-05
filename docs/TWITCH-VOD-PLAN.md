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
| **VOD to job** | **Missing** — the link does not exist |

The gap is a single missing step, and it is architectural rather than cosmetic:

```
VOD metadata (Twitch Helix)
        │
        ▼
   [ MISSING: fetch media into R2 ]     ← nothing here today
        │
        ▼
xoclip.upload_sessions row, status='ready', object_key
        │
        ▼
job admission (unchanged)  →  dispatch  →  render_attempt  →  clips
```

`jobs.ready_source` requires an `upload_sessions` row with a real `object_key`, and `run_attempt` calls
`store.stage(claim.key, ...)`. A VOD has metadata but **no object in R2**, so no VOD can become a job. Nothing in the
current API writes one.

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

## Order of work

1. **Schema**: `source_kind`, `source_ref`, partial unique index, migration `0021`.
2. **Acquisition worker**: `acquire_vod` with a bounded download, R2 upload, and terminal states.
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

## Open questions to settle before step 2

1. **Download mechanism.** Twitch exposes an HLS playlist for VODs; which client does the worker use, and does it need a
   new dependency in the worker image?
2. **Maximum accepted length.** Needs a number, not a policy paragraph.
3. **Range fetch.** Can Twitch give a byte or time window cheaply, or is the only option to pull the whole recording?
4. **Retention.** Whether source objects are deleted after a terminal job.
5. **Concurrency.** How many VOD acquisitions may run at once, given `max_containers=2` on the worker app and that
   acquisition competes with rendering for the same container budget.
