# XOclip product requirements and technical design

XOclip helps creators turn long videos and live streams into captioned short clips. The first hosted release should let an invited creator sign in with Google, upload a video they can use, see meaningful job progress, and download a playable clip. Start with one end-to-end workflow and measure clip quality, time to first playable clip, and cost per usable export.

## Repository boundaries

| Component | Location | Responsibility |
|---|---|---|
| Shared Python engine | `studio/` | Transcription, selection, framing, rendering, and the current local application entry point. Extract responsibilities within this package as their boundaries become clear. |
| Local dashboard | `web/` | The existing HTML interface, its styles and browser code, and local assets. Move to the shared web build after it covers the workflows people use. |
| Hosted API | `saas/api/` when implemented | FastAPI entry point, identity, workspace access, upload sessions, job status, and credit admission. |
| Hosted workers | `saas/workers/` when implemented | Modal entry points that claim jobs, call the engine, report progress, and save completed media. |
| Shared hosted rules | `saas/` when implemented | Hosted data model and business rules for jobs, entitlements, and billing. |
| Hosted web | `saas/web/` when implemented | The single Next.js, TypeScript, Tailwind and shadcn/ui application for creators and operators. |
| Verification and delivery | `tests/`, `.github/workflows/`, `deploy/` | Tests, CI and deployment configuration. |

Keep the dependency direction from hosted Python services to the shared engine. Clients depend on typed API contracts. Put provider integration at the boundary that uses it. Review moves separately from behavior changes so regressions are easy to attribute and undo.

## Hosted pilot

Use Supabase Auth and PostgreSQL, private Cloudflare R2 for uploads and exports, and a bounded Modal CPU worker for the existing FFmpeg and Parakeet pipeline. Host the Next.js web build as static assets while the screens can use FastAPI for authenticated runtime data. Keep local mode runnable from Docker or the Python entry point.

1. Ship a signed-in upload, durable job, playable preview, and download.
2. Verify upload limits, workspace isolation, cancellation, duplicate submission, and recovery after a worker stops mid-job. Use PostgreSQL for durable claims and progress and R2 for shared media.
3. Invite 5–10 creators. Gate access and job admission in the API. Track first-playable time, successful exports, missed moments, repeat uploads, and operating cost. Start the ops view with accounts, jobs, errors, spend, and a pause switch.
4. Add paid credits through an append-only ledger after usage and cost measurements. Expand editing, brand kits, creator history, live clipping, publishing, and teams according to creator demand.

Add separate build and staging checks as each hosted component becomes runnable. Promote verified revisions explicitly and keep a rollback path. Keep feature rollout controlled by API permissions and workspace entitlements. Build versioned OpenAPI contracts and resumable uploads for later Flutter, public REST API, and authenticated MCP clients.

## Engineering sequence

Use `clip/saas-foundation` as the integration branch for this rebuild. Keep the initial release runnable as a reference. Separate code by responsibility in small changes and verify each change on the branch before starting the next one. Use a short-lived branch when a change spans several independent components or needs separate review. Keep the engine MIT-licensed and record the licensing scope of new hosted modules.

| Step | Build | Verify before advancing |
|---|---|---|
| 0.1 Engine entry point | Move "run a recorded video" out of the local scheduler. Pass the job, creator's game when known, progress and checkpoint functions, and clip-ready callback. Keep queueing, local notifications, and publishing callbacks in the local adapter. | The local worker uses the entry point. A caller can run a prepared upload with its own checkpoint callback and receive the finished clip. The existing regression suite stays green. |
| 0.2 Transcript reuse | Cache word timestamps per owner by audio-block hash and recognizer fingerprint. Define the cache's lifetime and eviction path. | Reprocessing the same audio block reuses words, changes to audio or model miss, and an interrupted write can be retried. Verify owner isolation. |
| 0.3 Clip overlap | Reject redundant candidates using timestamp intersection divided by the length of the shorter clip. Keep the strongest-ranked candidate when the ratio exceeds 0.35. | Test equal bounds, nested clips, exactly 0.35, just above it, and separate moments. Check real examples so similar timestamps still yield the most useful cut. |
| 0.4 Source captions | Detect a recurring burned-in caption band from sampled source frames. Use it to adjust generated caption positions when confidence is high. | Verify captioned and clean sources plus gameplay and lower-thirds. Keep the default placement for uncertain detections. |
| 1.1 Hosted job contract | Add a FastAPI entry point, Supabase sign-in and workspace checks, private R2 upload sessions, and PostgreSQL job state. Add idempotent submission and server-side quota checks. | Pause for interrupted uploads and resume, reject cross-workspace access, and prove that retrying admission creates one job. |
| 1.2 Worker and delivery | Stage the authorized source into a Modal worker, claim a job with a lease, call the shared engine, and publish playable artifacts and progress. | Kill a worker mid-job. A replacement claims it, stale attempts cannot publish results, and exactly one result is visible to the creator. |
| 1.3 Web and staging | Build the Next.js sign-in, upload, status, playback, download, and minimum admin views. Wire separate CI build checks and one staging smoke test. | A creator can reach one playable clip in a fresh session. An operator can find a failed job and pause admission. Measure first-playable time and compute cost. |
| 2. Private pilot | Invite 5–10 creators with usage limits, expiry, and explicit operator spending controls. | Review successful downloads, repeat submissions, misses, failure rates, and cost by source length. Use feedback to order editor, live, and billing work. |
| 3. Paid and expanded use | Introduce the verified credit ledger and paid plans. Add requested editing, live, publishing, or integration features in separate releases. | Verify payment replay, refunds, restore, and sustained concurrency before increasing capacity or making speed promises. |

Keep Postgres migrations and API compatibility part of each hosted change. Record the checks run and revise the rollout or rollback plan when a change affects data or deployment.

### Recorded engine contract

`studio.recorded.run()` accepts prepared job state with `dir`, `source`, normalized `options`, `title`, `uploader`, and
`creator`, which can be empty. It uses a writable scratch directory with a `clips/` subdirectory. Resume state and
the existing transcript checkpoint stay in that directory for the local runner. The caller establishes the job
owner's context and supplies state update, checkpoint, log, and clip-ready callbacks. Callbacks can run on engine
threads. The engine writes the transcript and clip artifacts, and the caller decides how to store or deliver them.

The local runner still owns admission, job records, notifications, and posting. The hosted worker will supply
its own checks for a current lease and its own artifact storage before exposing clips. Add the hosted adapter
after the engine regression checks are repeatable.

### Transcript cache acceptance

Start with local speech recognition on uploaded files. Store word timestamps under the owner’s data directory.
Key each block with a hash of that block’s audio and a fingerprint of the recognition model, so a different
video, a trimmed part, or a changed model can never be handed the wrong words. Write complete entries atomically.
On an absent, invalid, or unreadable entry, transcribe the block and continue. Keep the cache disposable with a
bounded size and expiry. Check that dropping cached data preserves saved job transcripts, and that account
deletion clears the account’s cache.

Use the [progress log](PROGRESS.md) to track work and the reasons behind decisions. See the [execution guide](EXECUTION.md)
for task steps and operational checks.
