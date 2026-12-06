# XOclip — carried-over session memory

`AGENTS.md` is the map. [PRD.md](../PRD.md) (what and why), [PROGRESS.md](../PROGRESS.md) (dated decision log and
current handoff), [ROADMAP.md](../ROADMAP.md) (delivery order) and [EXECUTION.md](../EXECUTION.md) (task steps and
checks) are **authoritative**. This file never overrides them. It holds only what they do not: what earlier sessions
decided in passing, and the errors already paid for.

Current work is tracked in [Execution R1–R3](../EXECUTION.md#responsiveness-rollout-and-traffic-capacity).

## Provenance

10 Codex sessions, 2026-11-26 → 2026-12-04 (`INDEX.md`, `sessions/`).

| Where it ran | Sessions | Note |
|---|---|---|
| this worktree, `clip/saas-foundation` | 2 | hosted rollout, M1–M4 |
| `~/Desktop/XOclip`, branch `saas` | 7 | rebrand, design, Next.js migration |
| `~/peakcut` | 1 | pre-rename |

Two known defects in the mechanical layer. The three largest digests (`2026-11-30-01a22a2b`, `2026-12-01-01a22a2b`,
`2026-12-03-01a22a2b`) are three spans of **one session id**, so "10 sessions" overstates distinct sessions. And
`2026-12-01-01a22a2b` records `cwd: ~/Desktop/XOclip` in its header while `INDEX.md` files it under this worktree.
Trust `PROGRESS.md` over both.

`saas`-branch sessions are product history, not this tree's state. Verify any path before acting on it.
`docs/PIPELINE-COMPARISON.md` exists only in `~/Desktop/XOclip/docs/archive/`, not here.

## Where the last session stopped

- **M1–M4 are implemented and committed** (`a3b68cf` → `523a724`). M4 is complete end to end. M2 and M3 have one
  open item each, and both now point at the shared [R1–R3 rollout](../EXECUTION.md#responsiveness-rollout-and-traffic-capacity).
- **R1a is recorded.** The serving frontend is the static export in `saas/web/out`, served by the
  `xoclip-creator-local` nginx container. The default upstream is **US East**; EU is opt-in through
  `X-XOclip-API-Canary: eu` on GET/HEAD only. Modal reports compute and routing `eu-west`, max 2 containers,
  minimum containers unset (it scales to zero), concurrency 4.
- **Next is R1b**: re-run the four export fixtures (`hosted-bootstrap`, `hosted-home`, `cloud-library`,
  `local-delete-undo`) with `XOCLIP_WEB_TEST_EXPORT=1`. Then R1c measures a regular invited account, R2 promotes,
  and R3 measures capacity.

## The finding that explains the missing speed-up

**CORRECTED 2026-12-06: this finding is stale.** Measured against 8769, `GET /v1/me/bootstrap` returns
**401** while a route that genuinely does not exist (`/v1/me/definitely-not-a-route`) returns **404**. A
missing route gives 404; 401 means the route is present and auth rejected the anonymous probe. So bootstrap
is reachable on the deployed upstream and the fallback is no longer forced. The original claim, kept below
for history because it shaped earlier decisions, was: `GET /v1/me/bootstrap` returns **404 on the default
upstream**, the client taking its documented older-deployment fallback (`readBootstrap` in
`hosted-library.ts`), so a cold Home load issues
`POST /workspaces/personal` → `GET /jobs` → `/library` → `/usage` → `/creators`. That fallback is correct
defensive code, but it is the permanent state, so the one-request path never runs.

Measured from one signed-in browser: warm in-app navigation is already fixed (Home → All Videos **0 requests,
about 101 ms**, document kept), and warm EU bootstrap is **283 ms** with `jwt 1.03` and no `auth_http`. Cold Home
against the default upstream ends at about **8.1 s**, with a 2,051 ms 404 gating the fallback. Do not read the
milestones as ineffective — they are un-promoted, not broken.

The serving export was built from a working tree rather than from a commit, so treat provenance as unproven until
R2 rebuilds from a reviewed revision. The `@theme inline` block that binds the XOclip tokens to Tailwind was
missing from `523a724` and is now committed separately.

## Numbers worth not re-deriving

- **Budget: $30 per month free trial, confirmed by the owner.** Older lines in `PROGRESS.md` still say `$1`, and
  `EXECUTION.md` mentions `$25`; R2a reconciles them. December metered spend so far is **$0.52**. An always-warm
  EU API container estimates **$8.71 per 30 days** at minimum resources, about 29% of the allowance.
- **Capacity is a config dial, not a rewrite.** The API is 2 containers × 4 inputs = **8 concurrent**. Rendering is
  **2 containers**, 2 CPU and 4 GiB, with no GPU. Average source is **318 s**; transcription runs about 0.7× realtime,
  so one job takes 5–6 minutes and the ceiling is roughly **525 jobs a day**. Serving 10,000 users is a funding and
  pricing decision, not an engine rewrite.
- **Deploy name.** `modal deploy --name xoclip-cloud-api -m saas.workers.modal_api` sets the deployed app name; the
  `modal.App("xoclip-recorded-worker")` literal in `modal_app.py` is only the pre-deploy default. The
  `worker_app = "xoclip-cloud-api"` reference in `modal_api_eu.py` is therefore **correct**. An earlier review
  reported it as a bug and was wrong; `modal.Function.from_name(...).hydrate()` shows the deployed apps are
  `xoclip-cloud-api` and `xoclip-cloud-api-eu`.
- **Transcription dominates.** A 15-minute source took 12:27 end to end: 10:27 local transcription and 21 s finding
  moments. Do not optimise the review step and call it a speed-up.

## Errors already paid for

- **A `next build` leaves the nginx bind mount stale.** `out/` is replaced wholesale, so the container keeps the old
  inode and serves 403s or a stale page. Always `docker restart xoclip-creator-local` after building, and confirm with
  `docker exec … grep` instead of assuming.
- **CI breaks on a fresh install.** Nothing pins `opentelemetry-api`; 1.46.0 made `get_logger()`'s arguments
  keyword-only while FastAPI 0.162.5 passes them positionally, so every request raises `TypeError`.
  `opentelemetry-api==1.45.0` is the working pin.
- **The hosted dashboard does not call Studio.** Every remaining `"/api/…"` call sits behind a `hosted` guard or a
  `{legacy && …}` render, and a hosted `/settings/profile/` load makes zero `/api/` requests. Studio still runs on
  8768 and the proxy still forwards `/api/*`; that reachability, not a migration backlog, is what remains.
- **`.env` lacks `XOCLIP_R2_ENDPOINT` and `XOCLIP_R2_ACCESS_KEY_ID`**, so `R2Store.from_env()` returns `None` locally.
  Studio's names (`XOCLIP_R2_ACCOUNT_ID`, `_KEY_ID`, `_SECRET`) differ from the hosted app's four. Modal injects all
  four through the `xoclip-worker-r2` secret.
- **Secrets and addresses.** Three review screenshots render the owner's email; they are gitignored.
  `supabase/.temp/` holds the project ref and pooler host and is gitignored. Never commit either.

## How this stays true

Regenerate the mechanical layer with
`node ~/.dsh/codex-memory.mjs --all --repo ~/.codex/worktrees/xoclip-foundation/XOclip` — it rewrites `INDEX.md` and
`sessions/`, never this file. When a decision changes, record it in the dated Decision Log in `PROGRESS.md` and
adjust `PRD.md`; that remains the mechanism. Change this file only when the carried-over history it describes becomes
inaccurate. Keep it under about 120 lines — memory, not a transcript.
