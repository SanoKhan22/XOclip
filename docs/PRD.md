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

Start from the known initial release recorded in the [progress log](PROGRESS.md). Separate the current code by responsibility while keeping its behavior stable. Move the job execution boundary into an engine interface before wiring the first hosted worker. Design for measurable recovery and concurrency before promising throughput at high load. Keep the engine MIT-licensed and record the licensing scope of new hosted modules.

Use the [progress log](PROGRESS.md) to track work and the reasons behind decisions.
