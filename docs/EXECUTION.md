# XOclip engineering execution plan

> Work through one task at a time. Use the harness's planning, debugging, test, and verification skills when available. The commands and acceptance checks in this guide also work without those skills.

**Goal** — Get a creator from upload to a playable, captioned clip with clear progress and a recoverable job. Use that workflow to learn what creators keep, how long it takes, and what it costs.

**Architecture** — Keep the shared Python engine separate from the local application and hosted services. The hosted web app calls FastAPI. PostgreSQL owns job state, Modal runs the engine, and private Cloudflare R2 holds media. Keep the local Docker workflow runnable throughout the migration.

**Tech stack** — Python 3.10+ and FFmpeg for local development. Use the PRD for hosted providers and component boundaries.

**Source of truth** — [PRD](PRD.md) for what we build and why. [Progress log](PROGRESS.md) for current status and dated decisions. This guide describes how to implement, verify, diagnose, and hand off the work.

## Start here in any coding agent

1. Read [AGENTS.md](../AGENTS.md), then the [PRD](PRD.md), [PROGRESS.md](PROGRESS.md), and the section for the next unchecked task here. Use [CONTRIBUTING.md](../CONTRIBUTING.md) for the repository workflow.
2. Run the preflight below from the XOclip repository root. Confirm the worktree and branch before editing. The integration branch is `clip/saas-foundation`.
3. Inspect the files for the selected task and their callers. Note any existing edits. If two sessions are changing the same files, coordinate ownership before either rewrites the other's work.
4. State the task, acceptance check, and expected files. Verify a baseline before changing `studio/`. For a behavior change, reproduce the failing case, make the smallest fix, then rerun the case and the repository suite.
5. Update [PROGRESS.md](PROGRESS.md) with the actual outcome and next step. Update the [PRD](PRD.md) and add a dated decision if the agreed design changes. Record the evidence in the handoff so the next agent can pick up from Git.

Use `[ ]` for pending tasks and checks. Change a box to `[x]` after you observe its expected result. A task is complete when its required checks pass and the progress log records the commands, results, and environment. Record any skipped or blocked check beside its unchecked box.

```bash
git status --short --branch
git worktree list
git log -5 --oneline
git diff --stat
```

This applies to Codex, DeepSeek-based tools, Copilot, Antigravity, and other agents. Use the host's supported skill and instruction mechanisms. If it expects a different instruction filename, point it to `AGENTS.md` and these three docs. Keep reusable instructions and decisions in the repo so switching agents needs only a short handoff.

### Use skills where they add value

| Situation | Workflow |
|---|---|
| Small known change | Read the relevant code, add a focused regression check when behavior changes, and verify. |
| New component or cross-component change | Use brainstorming and writing-plans for interfaces, dependencies, and acceptance checks. Use the existing PRD for agreed decisions. |
| Unexplained failure | Use systematic debugging. Reproduce and trace the first failing boundary before choosing a fix. |
| Feature or bug fix | Use test-driven development where available. Run the focused check first and the repository suite before declaring success. |
| Auth, billing, recovery, or release | Review the diff for failure and rollback behavior. Use verification-before-completion and verify from a clean checkout in the appropriate environment. |

Use one implementer per task as the normal workflow. Use separate worktrees when work needs isolation, and delegate only when the user requests it or the active instructions call for it. Avoid running multiple planning or review workflows over the same small change.

## Repository layout and ownership

| Path | Role |
|---|---|
| [studio/](../studio/) | Shared Python engine and current local runtime. The recorded entry point is [recorded.py](../studio/recorded.py). Local state, queueing, and notices are in [jobs.py](../studio/jobs.py) and [job_queue.py](../studio/job_queue.py). |
| [web/](../web/) | Current local dashboard shell, styles, scripts, and assets. |
| `saas/api/`, `saas/workers/`, `saas/web/` | Planned hosted entry points. Add a directory with its first runnable implementation. Hosted Python services call the engine. The web app consumes the API contract. |
| [tests/](../tests/), [CI workflow](../.github/workflows/ci.yml) | Local regression suite and GitHub checks. Add component checks as hosted entry points ship. |
| [deploy/](../deploy/), [Dockerfile](../Dockerfile) | Deployment configuration and images. Keep credentials and user media outside Git. |
| [PRD](PRD.md), [progress log](PROGRESS.md), [execution guide](EXECUTION.md) | Requirements, status and decisions, and implementation and operations instructions. |

## Phase 0 — Engine foundation

Use the [progress log](PROGRESS.md#up-next) to identify the active work. The original release, repo setup, and reusable recorded-job boundary are already in the branch history. Confirm the behaviour at the target revision before changing it.

### 0.2 — Verify transcript-cache failure paths

**Files** — [studio/transcripts.py](../studio/transcripts.py) and [tests/test_transcript_cache.py](../tests/test_transcript_cache.py). The cache is keyed by the audio block and recognizer fingerprint within one owner's directory. The job still has its own transcript checkpoint.

At revision `550970f`, a disposable Docker check reproduced two cases. Reading an expired entry returned its old words, and reading a cache file containing `[]` raised `AttributeError`. These are follow-ups to the initial cache implementation.

- [x] In a scratch data folder, test a repeat hit, a different owner or model, truncated JSON, a valid JSON array where an entry object is expected, and a read after expiry without a write. Invalid and expired entries trigger normal transcription.
- [x] Fix entry validation and expiry at the cache read boundary. Verify that write limits and deletion behavior still pass. Keep cache failure recoverable and preserve saved job transcripts.
- [x] Run `python tests/test_transcript_cache.py` and `python tests/run.py`. See the [progress log](PROGRESS.md#completed) for the recorded results.

### 0.3 — Filter overlapping recorded clips

**Files** — [studio/brain.py](../studio/brain.py) for candidate selection and [studio/recorded.py](../studio/recorded.py) for offsets and delivery. Add `tests/test_clip_overlap.py` and register it in [tests/run.py](../tests/run.py).

- [ ] Test recorded candidate pairs covering no intersection, touching bounds, identical bounds, a nested short clip, exactly 0.35, and just over 0.35. Include an invalid or zero-length span that cannot cause division by zero. Assert rejection is symmetric and the stronger valid candidate wins.
- [ ] Use intersection length divided by the shorter positive duration. Allow exactly 0.35. Apply the rule after snapping bounds, while candidates are ranked and before committing a duplicate to render. Check where the existing AI and loudness paths converge. `brain._overlaps` has other callers, so protect live behavior with a regression check if you change the shared predicate.
- [ ] Test candidates from distinct selection windows and around recorded block boundaries. Confirm final displayed timestamps and clip count remain correct. Run `python tests/test_clip_overlap.py`, `python tests/run.py`, and one recorded upload through the dashboard.

### 0.4 — Place captions clear of source captions

**Files** — [studio/quality.py](../studio/quality.py) or a focused detector beside it, [studio/recorded.py](../studio/recorded.py) for source and clip metadata, and [studio/render.py](../studio/render.py) for caption geometry. Add `tests/test_source_caption_bands.py`.

- [ ] Build repeatable fixtures for captioned and clean footage, gameplay HUD and persistent lower-thirds, and an uncertain or unreadable source. Use synthetic media or a clip you have permission to use.
- [ ] Sample representative frames with bounded work. Return a band only when evidence recurs confidently. Keep source-space detection separate from layout-specific output coordinates. Apply placement in the renderer and preserve the caption-off setting and fallback placement.
- [ ] Confirm preview and export stay readable in crop, blur, and gameplay layouts. Run focused detector and caption tests plus `python tests/run.py`. Save fixture details and the observed placement with the task outcome.

### Phase 0 exit check

- [ ] Run the full regression suite.
- [ ] Generate a playable MP4 through the normal local upload route. Check decoding and caption placement using a known short sample.
- [ ] Record the commit, source class, elapsed time, output dimensions, and observed result.

Phase 0 uses local tools and fixtures. Provider credentials enter the work when Phase 1 reaches staging.

## Phase 1 — Hosted upload to playable clip

Start with one working vertical slice. Keep proposed entry points under the directories named above. Record exact schemas, route names, and worker interfaces in the PRD when the task chooses them.

### 1.1a Identity and workspace

- [ ] FastAPI entry point, Google sign-in using Supabase Auth, authenticated user lookup, workspace membership, and migrations in the hosted API and data modules.
- [ ] Test expired or invalid sessions and cross-workspace access. Confirm the server determines the owner and workspaces cannot read each other's data.

### 1.1b Upload session

- [ ] Issue scoped, short-lived R2 upload URLs. Add finalize and expiry. Verify object ownership, upload size, and approved media before marking the source ready.
- [ ] Interrupt and resume an upload. Finalize twice and get one usable source. Reject an oversized file, wrong key, and finalized object from another account.

### 1.1c Durable admission

- [ ] Add PostgreSQL job and attempt records, idempotent submission, quotas, stages, and cancellation state. Record admission durably before dispatch.
- [ ] Retry the same submission, fail dispatch after acceptance, and recover the queued record. Verify a rejected request leaves no admitted job and no consumed quota.

### 1.2a Worker claim

- [ ] Add a Modal worker that claims the attempt, stages the source, calls the shared engine, and reports checkpoints and progress.
- [ ] Run a prepared upload through a real worker. Interrupt it and verify an expired claim is recoverable. A stale attempt cannot overwrite the current job.

### 1.2b Deliver output

- [ ] Upload artifacts to attempt-scoped keys. Publish clip metadata only for the current attempt. Issue signed preview and download URLs after checking access.
- [ ] Retry artifact delivery and verify exactly one visible result. Test failed staging, playback, download, URL expiry, and independent access by two workspaces.

### 1.3a Creator dashboard

- [ ] Create the single Next.js sign-in, upload, progress, preview, and download flow. Reuse typed FastAPI contracts.
- [ ] Open a fresh session and complete the flow. Test upload retries, pending and failed states, and a playable result on desktop and a mobile viewport.

### 1.3b Operations and release

- [ ] Add correlated event logs, a small admin view, pause admission, CI checks for hosted entry points, and a staging deploy. Link deployment revisions and incident evidence.
- [ ] Start an invited job, inject a failure, and locate its ID and failed stage from the ops view. Verify a release can be rolled back and the admission switch works.

For a task that changes job state, record what happens on retry, timeout, cancellation, and rollback. Changes to PostgreSQL schemas need a migration, a clean-database test, and an upgrade test on existing data where applicable. Keep actual staging credentials in provider settings. Record the presence of configuration in the handoff and keep the values private.

### Phase 1 exit check

- [ ] Sign in from a fresh browser session, upload privately, see real progress, and download a playable clip.
- [ ] Repeat with a worker interruption and verify one published result.
- [ ] Record the deployment revision, run date, job ID, and time from accepted job to first playable clip.

## Phases 2 and 3 — Learn, then expand

- [ ] **2.1 Private pilot cohort.** Invite 5–10 creators, cap usage and spend, and record consent before saving any clip samples for review. Test invite admission and pausing.
- [ ] **2.2 Measure creator outcomes.** Review first-playable time, jobs that finish, clips downloaded or kept, missed moments, repeat submissions, and compute cost. Report sample size and group by source length. Use feedback to order improvements.
- [ ] **3.1 Paid credits.** Add an append-only ledger, an auditable quota or reservation, payment event deduplication, and refunds. Test replay, concurrent submissions, failed jobs, and reconciliation in test mode before live billing.
- [ ] **3.2 Expand creator workflows.** Choose the next editor, live clipping, brand, publishing, or team capability based on observed demand. Give each feature its own task, flag if needed, release check, and rollback.
- [ ] **3.3 Grow capacity and integrations.** Load-test approved concurrency in staging and measure the actual bottleneck. Use versioned API contracts for future Flutter, API, and MCP clients. Recheck cost and recovery before widening access.

## Logging and debugging runbook

### Check the local app first

Run these commands from the machine hosting the preview. The foundation container name and port are the current local convention. Check the actual running container and revision if they change.

```bash
docker ps --format '{{.Names}} {{.Image}} {{.Status}} {{.Ports}}'
docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' xoclip-saas-foundation-preview
git rev-parse --short HEAD
curl -fsS --max-time 5 http://127.0.0.1:8768/healthz
docker logs --since 15m --tail 150 xoclip-saas-foundation-preview
```

A direct `/healthz` response proves the listening app responded. Compare the image revision with Git before assuming a preview shows a new change. The historical [Dockerfile](../Dockerfile) probes port 8765. A host-network preview on 8768 can respond successfully while Docker reports it unhealthy. Check the configured health check and the app port separately.

For a failed local job, start with the stage and error on the dashboard. Use the job ID to locate its record under the data directory. With the Docker data mount, both account and creator job records can be found under `/data/users`.

```bash
job_id='replace-with-the-job-id'
docker exec xoclip-saas-foundation-preview find /data/users -type f -path "*/$job_id/job.json" -print
```

Open the matching `job.json` locally and inspect `status`, `stage`, `progress`, `done_blocks`, and clip states. If present, `error.log` beside it contains the exception recorded by [jobs.py](../studio/jobs.py). `words.json` holds private transcript data. The `clips/` directory holds outputs and per-clip metadata. Share a redacted excerpt plus the job ID, stage, revision, and timestamp.

If a change needs a reproduction, use a small authorized sample in a separate data directory. Run the test runner before and after modifying `studio/`. The suite uses a temporary data directory and defaults to port 8799. For a manually started throwaway server, first check that the chosen port is free.

```bash
xoclip_scratch=$(mktemp -d)
XOCLIP_DATA="$xoclip_scratch" DATABASE_URL= XOCLIP_ACCOUNTS=0 \
  XOCLIP_HOST=127.0.0.1 XOCLIP_PORT=8769 XOCLIP_PUBLIC_URL=http://127.0.0.1:8769 \
  XOCLIP_AI_KEY= XOCLIP_AI_KEY_FILE= XOCLIP_ASR_URL= XOCLIP_UPDATE_CHECK=0 \
  python -m studio.server
```

### Trace a failed job to its stage

| Symptom | First evidence | Check next |
|---|---|---|
| App unavailable | Health response, port, image revision, and startup logs | Bind address, port conflicts, database setup, missing dependencies |
| Upload failed | Browser result and upload session state | Limits, expiry, finalized object metadata, and owner |
| Job stuck queued | Admission time, job stage, and worker availability | Queue age, dispatch, available slots, active lease, and retries |
| Missing words or wrong captions | Transcript stage and source settings | Speech model, audio stream, cached versus fresh words, caption flag, and placement |
| Duplicate or missed clip | Candidate times and scores | Snapped boundaries, overlap rule, source offset, and fallback selection |
| Clip failed to play or download | Clip status, job and attempt ID, artifact metadata | FFmpeg failure, file existence, container format, signed link and access scope |
| Cost or latency rises | Recent job timings and usage by stage | Source mix, cold starts, model traffic, retries, R2 operations, and concurrency |

First reproduce the symptom and record the expected result. Isolate the first failed stage, change one variable at a time, and add a regression check once the cause is known. Verify the original reproduction and adjacent paths before expanding scope.

### Add hosted observability as part of the pilot

At the hosted boundary, emit a small structured event on admission, claim, stage change, clip delivery, retry, and failure. Keep the same request ID, job ID, attempt ID, and revision across FastAPI and Modal. Use a short error category and an elapsed duration. Persist creator-facing status and progress in PostgreSQL so reconnecting to the dashboard still works.

```json
{"event":"job.stage","request_id":"req_example","job_id":"job_example","attempt":1,"component":"worker","revision":"example-sha","stage":"render","status":"failed","duration_ms":1430,"error_code":"render_failed"}
```

Use Modal logs for worker execution and add Sentry to the API and worker for grouped exceptions once those components ship. Link errors to the job and revision. Keep raw transcripts, media URLs, OAuth tokens, API keys, and unredacted stderr out of routine logs. Add log retention and sampling before widening the pilot, with enough detail to diagnose job failures.

Track queue wait, time from acceptance to first playable clip, failure and retry rate, and cost per successful job. Label each by environment and input size or duration bracket when possible. Confirm that a known synthetic failure appears in logs and in the admin view. Add thresholds after measuring a baseline. Until then, flag a stuck queue, repeated failures, or an approaching budget limit for inspection.

## Release and agent handoff

For each change, record the exact verification command and its result. For a deployed change, also record the environment, image or commit, migrations run, health and smoke results, and rollback revision. Roll back by redeploying a known-good compatible revision. Use the job-admission pause for a serious hosted failure while preserving job and artifact state for diagnosis.

Keep handoffs short enough to paste into another tool. Put durable facts in [PROGRESS.md](PROGRESS.md) and keep temporary notes in the handoff. Save credentials in their proper service or credential store.

```text
Branch and commit:
Working tree and other active edits:
Current phase and task:
Files changed:
Verification command and result:
Preview or staging revision and job ID, if applicable:
Open issue or dependency:
Next concrete action:
Read: AGENTS.md, docs/PRD.md, docs/PROGRESS.md, docs/EXECUTION.md
```
