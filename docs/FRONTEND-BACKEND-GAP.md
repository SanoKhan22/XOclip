# XOclip frontend and backend gap review

Rechecked on 2026-12-02 against application commit `1d1f51a`, the static Next.js export running on port 8769, the HTTPS staging API, and the staging Supabase database. The creator interface in React remains the product reference. The target architecture and the outstanding feature contracts are in the [PRD](PRD.md) and [execution guide](EXECUTION.md#published-clip-metadata-and-project-view).

## How the two workflows diverged

The owner commissioned two related deliverables: a faithful Next.js port of the creator dashboard, and a hosted backend for those same workflows. The original HTML, CSS and JavaScript on 8768 define the behavior to preserve. The migrated React screens on 8769 are the product UI. The HTTPS pilot provided a place to exercise authentication and processing while the migration was underway. This chronology uses commit order on `clip/saas-foundation`. Commit authorship alone cannot identify the AI harness used for each edit.

| Date | Git evidence | What it established |
|---|---|---|
| Nov 26–Dec 1 | `39be000`, `04c0655`, `095f3bb` | Original release, extraction of the reusable Python engine, then hosted upload, worker recovery and private artifact delivery. |
| Dec 1 | `e321e92`, `e07d10b`, `36ba78f`, `78f9669`, `ff317b8` | The initial Next.js preview gave way to the built-in design baseline. React gained local results, editing, posting and collections using Studio data and actions. |
| Dec 1 | `712f592`, `0ccd36f`, `1b54410`, `7e9623a`, `2c6e3dc` | A Next.js staging upload page proved a hosted job. In overlapping commits, creator Setup and card controls landed in the React migration, and a multipart cloud upload was verified. |
| Dec 1–2 | `bf55dbd`, `83ffe87`, `324d54d`, `2fc9160` | The pilot flow moved into Home and All Videos. The unification deleted the staging uploader but introduced a reduced hosted results panel. Sharing a route still allowed different data, actions and layouts inside it. |
| Dec 2 | `e2b756d`, `5b90ccf`, `d55b53a`, `2fc95d7` | The architecture correction called for a single cloud app. With both preview flags enabled, Home still selected Studio first while Videos selected FastAPI first. This caused the second upload prompt. The fix made Home open the specific hosted job it created. |
| Dec 2 | `1d1f51a`, `93d149c` | Batch 1 removed the reduced panel, reused the migrated project view, and deployed richer clip metadata. The rollout verified actual R2 media on both origins. Posting, remake and collections still need hosted operations. |

## What the creator sees today

| Workflow | Current evidence | Gap |
|---|---|---|
| Home MP4 upload and All Videos | The combined build selects the hosted route first. Home submits the signed-in workspace upload and opens the returned job. All Videos lists hosted jobs and gets clip links on demand. | A new signed-in production-style render across all services was outside this review. A browser fixture alone cannot certify it. |
| Open a generated video on 8769 | Selecting a job opens the shared project view. Download and Copy post text sit outside the disabled action group. The browser checks exercised card download, modal playback and download, and copying the full fixture post. | New outputs include thumbnail and selection metadata. Older outputs lack those fields. The rollout sample used loudness fallback and supplied empty post description and tags. |
| Edit, post and save | The shared dialog renders the edit fields, posting controls and collections. Pending cloud operations are disabled with the owner-requested “Connecting to cloud” label. | FastAPI needs workspace-scoped mutation endpoints, persisted state and retry handling before a button can perform these operations. |
| Home activity, Creators, Live, Settings | The shell selects hosted Home, Videos, Profile and Usage. Only the remaining local routes mount LocalCreatorsProvider on the combined build. The creator route itself requires the local build flag. | Hosted creator storage, channel setup, live monitoring, notifications, social accounts, posting queue, link intake, and AI usage remain outstanding. A locally working creator tab does not demonstrate hosted workspace isolation. |
| Bulk operations | The library supports grid/list, filtering and sorting. Per-clip download requests a signed URL. | ZIP, bulk delete/undo and saved-library mutations still lack hosted implementations. The cancel-job endpoint exists separately. |

Sources: [shell](../saas/web/components/workspace-shell.tsx), [All Videos](../saas/web/features/projects/local-videos.tsx), [project and clip dialog](../saas/web/features/projects/project-detail.tsx), [card action boundaries](../saas/web/features/library/card-actions.tsx), [clip editor](../saas/web/features/projects/local-clip-controls.tsx).

## Supabase, FastAPI and Modal

A read-only transaction through the staging API database role counted **18 clip artifact rows** across staging. This count establishes neither ownership by a particular user nor the number of playable files. Before migration the table had eight columns: attempt ID, clip ID, object key, ETag, size, title, start and end. The staging worker database role lacked SELECT on the table. The API role completed the read. This role separation is consistent with the deployed reader/writer design.

Before rollout the deployed HTTPS OpenAPI schema advertised five fields on Clip: `id`, `title`, `start`, `end`, `size`. Its published routes cover identity, profile, usage, workspaces, multipart upload, jobs, cancellation, clip links, admission controls and operator job lookup. It exposes no creator, collection, remake, social posting or live-stream endpoints. Migration 0008 and the deployed worker/API now provide private JPEG delivery and richer metadata for new outputs. Applying the schema alone cannot reconstruct discarded metadata for the 18 existing rows. [Migration](../saas/data/migrations/0008_clip_metadata.sql) · [Worker delivery](../saas/workers/delivery.py) · [API](../saas/api/jobs.py)

The checked-in staging API dispatches accepted jobs to Modal. The render function requests two CPUs and 4096 MiB, and the image fetches the speech model at build time. Speech transcription and AI highlight selection are separate stages. The selection engine can fall back to loudness when the AI provider is unavailable. The engine tracks model, tokens and selection notes in its job state. The hosted runner checkpoints block/clip counts and progress, discards the engine's text log, and does not publish per-job model or token usage. A completed MP4 therefore cannot establish which selector produced a historical clip. No per-job model provenance or billing measurement was obtained in this review. [Modal entry points](../saas/workers/modal_app.py) · [Runner](../saas/workers/runner.py) · [Selection engine](../studio/brain.py)

## Requests verified at the deployment boundary

These probes used no bearer token. A JSON 401 verifies routing to the authentication boundary. It does not exercise authorized reads or writes.

| Request | Port 8769 | HTTPS staging | Interpretation |
|---|---|---|---|
| GET /v1/me | HTML 404 | JSON 401 | Bare identity route missing from preview proxy. |
| GET /v1/ops/admission | HTML 404 | JSON 401 | Operator admission route missing from preview proxy. Operator job lookup also falls outside the checked-in allowlist. |
| GET /v1/me/profile, /v1/me/processing-usage and workspace jobs | JSON 401 | JSON 401 | Both origins reach the auth boundary. |
| GET workspace uploads | JSON 405 | JSON 405 | Upload creation uses POST. |
| POST workspace uploads | JSON 401 | JSON 401 | Correct method reaches authentication. |
| PUT /api/creators/{id} | HTML 404 | Studio-only route | On 8768 an invalid body reached request validation and returned JSON 422. Saving through the 8769 preview lacks a proxy route. No creator was modified. |
| GET /api/creators/{id}/avatar for a nonexistent creator | JSON 404 | Studio-only route | Direct Studio returned the same JSON 404. The read route is explicitly forwarded. Rendering an existing creator's actual image was not tested. |

Reproduce with the [preview nginx allowlist](../deploy/nginx-local-creator.conf), a synthetic workspace UUID and an exact method and origin. Compare HTTP status **and** content type. For uploads, send the preview origin on the POST. Fetch the staging OpenAPI document and inspect the Clip schema before diagnosing the client. For database readback use the staging API role, a read-only transaction, information_schema.columns and an aggregate count only.

## Recovery order and acceptance checks

1. **Batch 1 is deployed.** A synthetic render and both dashboard media checks passed. Verify the creator journey with a personal Google session. [Rollout evidence](PROGRESS.md#cloud-cutover-verification)
2. **Make model use observable.** Record the selection method, model identifier, reported token usage and a safe fallback reason per attempt. Verify an AI-selected run and a fallback run. Keep source minutes, provider tokens and Modal compute as separate measurements.
3. **Repair route parity where a real screen needs it.** Verify preview and HTTPS against identical HTTP methods. Cover operator authorization with an ordinary account and an operator before enabling mutations. Track the Studio creator-save defect as a temporary testbed issue. The product path is a hosted creator API.
4. **Connect the existing panels in batches.** First collections, favourites and clip remake, then posting accounts, queue, recorded links and creator composer. Add the separate hosted live workflow and its allowance checks. Keep the existing controls visible as requested. Verify each batch against a real workspace as well as deterministic browser fixtures.

Re-ran both hosted browser suites against 8769 with fixture sessions and API responses: **16 passed** on desktop and mobile. This review did not submit a billable generation, change the schema, or deploy application code.
