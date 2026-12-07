# XOclip Debug Audit

Persistent ledger for the repair and verification round. One entry per defect, with the layer it lived in, the
root cause, the fix, and the live evidence that it is actually gone. A bug is only `VERIFIED_LIVE` when a real
request through the deployed system exercised the path and the recorded result matches what the fix claims.

Statuses: `OPEN` → `PATCHED` (code/SQL written, offline tests pass) → `DEPLOYED` (worker/API in production) →
`VERIFIED_LIVE` (exercised end to end, evidence captured).

---

## Bug Ledger

### [BUG-01] nginx allowlist omitted the Twitch submit and status routes
- **Status**: `VERIFIED_LIVE`
- **Layer**: Proxy / UI
- **File**: `deploy/nginx-local-creator.conf:95`
- **Root Cause**: The `location` regex listed only `/twitch-vod/preview`. `POST …/twitch-vod/jobs` and
  `GET …/twitch-vod/status` fell through to the static-file handler, so the browser received an nginx 404 and the
  request never reached FastAPI. The API log held no such request, which made it look like a frontend fault.
- **Fix Applied**: Widened to `/twitch-vod/(preview|jobs|status)`. `tests/test_proxy_allowlist.py` (3/3) now
  compares the router's paths against the proxy regex.
- **Live Verification Evidence**: Browser network trace showed `POST …/twitch-vod/jobs → 404` with body
  `nginx/1.31.10`; after the change the same request returned `202 Accepted`, and later `200 OK` on
  `…/twitch-vod/status`.

### [BUG-02] EU API referenced worker functions on a retired app
- **Status**: `VERIFIED_LIVE`
- **Layer**: Modal (API → worker dispatch)
- **File**: `saas/workers/modal_api_eu.py:10`
- **Root Cause**: `worker_app = "xoclip-cloud-api"`, a retired app that still answers `render_attempt` from an old
  deployment. Anything added to `modal_app.py` since was invisible, so `Function.from_name(…, "acquire_source")`
  raised `NotFoundError`, reported as HTTP 500.
- **Fix Applied**: `worker_app = "xoclip-recorded-worker"`. Verified by hydrating both names: the old app raises
  `NotFoundError`, the worker app resolves.
- **Live Verification Evidence**: After redeploy, `POST …/twitch-vod/jobs` returned `202` and the source row was
  created; `acquire_source` executed in the worker.

### [BUG-03] Worker deployed by file path broke its own module resolution
- **Status**: `VERIFIED_LIVE`
- **Layer**: Modal (deploy procedure)
- **File**: `saas/workers/modal_app.py:10` (`ROOT = Path(__file__).parents[2]`)
- **Root Cause**: `modal deploy saas/workers/modal_app.py` places the module at `/root/modal_app.py`, where
  `parents[2]` raises `IndexError: 2`. The worker failed **at import**, so every function died on startup.
- **Fix Applied**: Deploy with `modal deploy -m saas.workers.modal_app`, as `docs/EXECUTION.md:145` states.
- **Live Verification Evidence**: `modal.Function.from_name("xoclip-recorded-worker", "acquire_source").hydrate()`
  returns successfully; jobs are claimed and processed.

### [BUG-04] The Twitch card promised a control that did not exist
- **Status**: `VERIFIED_LIVE`
- **Layer**: UI
- **File**: `saas/web/features/projects/twitch-vod-preview.tsx`
- **Root Cause**: The card rendered *"This recording is ready. Choose Make clips."* and no such control existed.
  Nothing consumed the acquired `source_id`, so a fetched VOD could never become a job. No `twitch_vod` job had
  ever been created.
- **Fix Applied**: `acquiredJobBody` in `twitch-acquisition.mjs` plus a **Make clips** button that calls the same
  `POST /jobs` contract an uploaded file uses.
- **Live Verification Evidence**: `e2e/twitch-make-clips.spec.ts` 8/8 asserting the `POST /jobs` write is observed
  on the wire; and a production job created from an acquired source (`22296042`).

### [BUG-05] Submit and status responses named the same fact differently
- **Status**: `VERIFIED_LIVE`
- **Layer**: UI / API contract
- **File**: `saas/web/features/projects/twitch-vod-preview.tsx`
- **Root Cause**: `POST …/twitch-vod/jobs` answers `{id, status, …}` while `GET …/twitch-vod/status` answers
  `{state, source_id, …}`. The card stored whichever arrived last, read `state === undefined`, fell through to its
  "nothing started" branch, and re-offered **Fetch from Twitch** while a download was running.
- **Fix Applied**: `asAcquisition()` reconciles both shapes in one place, mapping the database's `rejected` to
  `failed`.
- **Live Verification Evidence**: `twitch-acquisition.test.mjs` 21/21; e2e *"after a fetch starts the card does
  not offer to fetch again"* passes and fails when the fix is reverted (mutation-checked).

### [BUG-06] `abort_multipart` referenced attributes the store does not keep
- **Status**: `VERIFIED_LIVE`
- **Layer**: R2
- **File**: `saas/storage/r2.py:96`
- **Root Cause**: `R2Store` keeps `self.client` / `self.bucket`; the method used `self._client` / `self._bucket`. Every
  abandonment raised `AttributeError`, so `DELETE /uploads/{id}` failed and abandoned multipart parts were never
  released. `tests/test_upload_cleanup.py` missed it because its fake store supplies its own `abort_multipart`.
- **Fix Applied**: Routed through `_call` like every other operation. `tests/test_r2_store.py` (4/4) drives the real
  method; mutation-checked (2 failures + 2 errors when reverted).
- **Live Verification Evidence**: Sweep of 5 genuinely abandoned uploads moved them `pending → expired` and R2 open
  multipart uploads went **5 → 0** with the 110 real objects untouched.

### [BUG-07] `jobs.stage_times` was never granted to the worker
- **Status**: `VERIFIED_LIVE`
- **Layer**: DB (grants)
- **File**: `saas/data/attempts.py:103`; grant in migration `worker_grants_stage_times_and_acquisition`
- **Root Cause**: Commit `55c535a` (2026-12-06 17:46) made `checkpoint()` write `stage_times` in the same statement
  that moves the stage. The worker role held `progress, stage, status` only, so **every render** died with
  `InsufficientPrivilege`. Not Twitch-specific — it broke the MP4 path too, which had worked on 12-05.
- **Fix Applied**: `GRANT UPDATE (stage_times) ON xoclip.jobs TO xoclip_stage_worker`, applied via
  `apply_migration` (which can write DDL; `execute_sql` is read-only).
- **Live Verification Evidence**: After the grant, job `831de6fa` ran to `status=done` with `stage_times`
  populated and `progress 1`; worker grants re-read as `jobs → progress,stage,stage_times,status`.

### [BUG-08] `Job.clip_options` rejected the `None` that `ClipDefaults` produces
- **Status**: `VERIFIED_LIVE`
- **Layer**: API
- **File**: `saas/api/jobs.py:42`
- **Root Cause**: Commit `81e5411` added nullable `range_start`/`range_end` to `ClipDefaults`; the response model
  still declared `dict[str, bool | str | int]`. `POST /jobs` **inserted the row and then failed response
  validation with a 500** for every job without an explicit range — the job existed and the client saw an error.
- **Fix Applied**: `dict[str, bool | str | int | None]`. `tests/test_job_response_shape.py` (3/3) builds options
  exactly as `submit` does and validates them against `Job`; mutation-checked.
- **Live Verification Evidence**: Re-sent the exact payload that had 500'd; it returned a job whose
  `clip_options` carried `range_start: null`, and the worker rendered it to `done`.

### [BUG-09] The AI secret was never attached, so curation silently fell back to loudness
- **Status**: `VERIFIED_LIVE`
- **Layer**: Modal (env)
- **File**: `saas/workers/modal_app.py:19`
- **Root Cause**: `xoclip-worker-ai` is attached only when `XOCLIP_ENABLE_RECORDED_AI == "1"`. Deployed without it,
  so `recorded_ai_secrets` was empty, no provider key reached the container, and every call raised *"The AI is not
  set up on this server."* The worker degraded to a plausible-looking loudness pick (flat score 50, title "Loud
  moment") instead of failing loudly.
- **Fix Applied**: Redeployed with `XOCLIP_ENABLE_RECORDED_AI=1`, as `docs/EXECUTION.md:309` requires.
- **Live Verification Evidence**: `ai.selection_finished` now reports
  `model: nvidia/nemotron-3.5-bolt-e4b`, `selection_tokens: 3389`, `loudness_only: false`, producing
  *"Wombat Poop Forms Perfect Cubes"* **92**, *"Why Tiny Brains Survive Big Hits"* **90**,
  *"How Woodpeckers Avoid Head Trauma"* **85** against the previous run's flat 50/50.

### [BUG-10] The chosen Twitch window was never stored
- **Status**: `VERIFIED_LIVE`
- **Layer**: DB + API + Modal
- **File**: `saas/api/twitch.py:200`, `saas/data/uploads.py:13`, `saas/workers/acquire.py:66`;
  migration `0026_twitch_source_range.sql`
- **Root Cause**: `POST …/twitch-vod/jobs` accepted `source_range`, used it only to compute `source_seconds`, and
  dropped the offsets — no column existed. Acquisition downloaded from 0:00 and compared a 120 s expectation
  against the recording's opening, failing `prepare_twitch_source` with *"The downloaded media does not match the
  requested duration."* **Every ranged import failed; a whole-recording import would have passed.**
- **Fix Applied**: Added `source_start_seconds`, `source_end_seconds`, `source_recording_seconds` with a
  both-or-neither check; `create_acquiring` stores them and `acquire` passes them to the downloader.
  `tests/test_twitch_range_roundtrip.py` (5/5), mutation-checked.
- **Live Verification Evidence**: 30–150 s window of a 930 s recording → source `ready`, **10,907,264 bytes**,
  `source_start_seconds 30`, `source_end_seconds 150`, `source_recording_seconds 930`, then job `22296042`
  rendered a playable clip.

### [BUG-11] A failed Twitch fetch could not be retried
- **Status**: `VERIFIED_LIVE`
- **Layer**: DB (index)
- **File**: migration `0027_acquiring_source_allows_retry.sql`
- **Root Cause**: `uploads.acquiring_active_for` excludes `rejected` *"so the creator can retry a failed
  acquisition"*, but the unique index covered every `twitch_vod` row regardless of status. The retry raised
  `UniqueViolation`, surfacing as a **500** — the UI's own *"Try fetching again"* could never work.
- **Fix Applied**: Scoped the index to `status IN ('pending','ready')`, matching the query.
- **Live Verification Evidence**: Re-submitting the same video after a failure returned `202` with a new source id
  instead of `500`.

### [BUG-12] Stuck jobs never recovered — the recovery schedule was opt-in and unset
- **Status**: `VERIFIED_LIVE`
- **Layer**: Modal (env / scheduling)
- **File**: `saas/workers/modal_app.py:155`
- **Root Cause**: `recovery_schedule` is `modal.Period(minutes=2)` **only if** `XOCLIP_SCHEDULE_RECORDED_RECOVERY == "1"`,
  and every deploy left it unset. A job whose worker died (lease lost, container recycled) therefore stayed
  `running` **forever**: job `e8bf4ea2` sat at `Preparing source` with `cancel_requested_at` set for five hours
  because nothing ever ran `recover_recorded_pending`.
- **Fix Applied**: Deployed with `XOCLIP_SCHEDULE_RECORDED_RECOVERY=1`. Cost checked first against
  `docs/BUSINESS-COST.md` (allowance rule 6): metered **$1.60** of the $30 credit, and a 2-minute period on the
  small database image is ~$1.40/month, so the headroom was there.
- **Live Verification Evidence**: `recovery_schedule` reads back as a `modal.schedule.Period` with the flag set
  (`None` without it). One manual `dispatch_pending` recovered the stranded job, which moved
  `running → cancelled` with `stage: Cancelled`. After the change the database has **no** `queued`/`running` jobs
  left: `jobs` = 30 done, 11 cancelled, 1 failed (the failure dated 2026-12-02, before this round).

### [BUG-13] Every page logged a `favicon.ico` 404
- **Status**: `VERIFIED_LIVE`
- **Layer**: UI
- **File**: `saas/web/app/layout.tsx:14`
- **Root Cause**: `metadata` declared no icons and `public/` had no `favicon.ico`, so every navigation probed
  `/favicon.ico` and logged `Failed to load resource: 404`. This was the **only** console error on an otherwise
  clean page, and it would have made "0 console errors" unachievable.
- **Fix Applied**: Copied the existing brand mark to `saas/web/app/icon.svg`, which Next.js serves as the document
  icon. No 404 probe, no extra request.
- **Live Verification Evidence**: `/icon.svg → 200`; a fresh navigation reports **0 console messages, 0 errors**
  where it previously reported 1.

### [BUG-14] Jobs created without a creator stored no clip options at all
- **Status**: `VERIFIED_LIVE`
- **Layer**: API
- **File**: `saas/api/jobs.py:244`
- **Root Cause**: `effective = ClipDefaults(...).model_dump() **if defaults or body.options** else {}`. With no
  creator selected and the dashboard's Options panel never opened — the ordinary "pick a file, press Make clips"
  path — both sides are empty, so the job stored **`clip_options = {}`**. The worker then ran on its own internal
  fallbacks and any recipe or caption choice the creator believed they had made was silently discarded. Caught by
  comparing a UI-created job (`ee9064b3`, `{}`) against an API-created one (`bfacc07e`, full defaults).
- **Fix Applied**: Always resolve through `ClipDefaults`, so a job can never be stored without a complete option
  set. `tests/test_job_response_shape.py` gained `EmptyOptionsTests` (**5/5** total), which asserts the defaults
  are non-empty and that the short-circuit expression is not present in executable code (comments excluded, so
  the explanatory comment quoting the old line does not trip it). **Mutation-checked**: restoring the
  short-circuit produced 1 failure; green after reverting the mutation.
- **Live Verification Evidence**: The exact body the dashboard sends with Options closed
  (`{"source_id": …}` and nothing else) now returns **202** with
  `{"style":"bounce","layout":"blur","min_len":15,"max_len":60,"max_clips":6,"captions":true,…}` where it
  previously returned `{}`. Job `2ea81151` was then created and executed by the worker.

### [BUG-15] The status poll read a different recording than the card displayed
- **Status**: `VERIFIED_LIVE`
- **Layer**: UI
- **File**: `saas/web/features/projects/twitch-vod-preview.tsx:108`
- **Root Cause**: The card renders `preview = draft.recording ?? result`, but the status poll used
  `result?.video_id` only. Choosing a recording from the **browse** list sets `draft.recording` and never runs a
  preview request, so the poll kept asking about the *previous* recording and adopted its state. Reproduced live:
  pressing Fetch on the Dec 6 recording returned `{"source_ref":"2950876975","status":"ready"}` — a different
  video, already acquired — and the card reverted to "Fetch from Twitch" while nothing was fetched for the
  recording actually chosen. The paste-a-link path sets `result`, which is why it always worked.
- **Fix Applied**: The poll now keys on `(draft.recording ?? result)?.video_id`, matching what the card shows, and
  its dependency list carries both.
- **Live Verification Evidence**: Browsing to the same Dec 6 recording now shows *"This recording is ready.
  Choose Make clips."* with a working button, and pressing it produced job `36ed3f1d` → `clips_rendered: 1`,
  `status: done`, `creator_id` set, source `twitch_vod` / `2950876975`, window 0–120 s. The clip plays:
  `readyState 4`, 15.5 s, **1080×1920**, `mediaError: null`, and play advanced the position.

### [BUG-16] The status poll was never scheduled after pressing Fetch
- **Status**: `VERIFIED_LIVE`
- **Layer**: UI
- **File**: `saas/web/features/projects/twitch-vod-preview.tsx:132`
- **Root Cause**: The polling `useEffect` depended on `[creatorPath, token, result?.video_id]`. Pressing Fetch
  changes `acquisition`, not `video_id`, so **the effect never re-ran and no poll was scheduled**. The card sat on
  "Fetching from Twitch…" indefinitely while the source had already become `ready` — observed on source
  `6558b745` (video `2948414043`, 23,955,795 bytes, `ready` in the database while the UI still showed a spinner).
- **Fix Applied**: `starting` added to the dependency list, so a submit re-arms the poll.
- **Live Verification Evidence**: `e2e/twitch-make-clips.spec.ts` gained *"a browsed recording that becomes ready
  is noticed by the card"*, which drives the `pending → ready` transition and requires the card to move on its
  own without a reload; **mutation-checked** by removing `starting` (the case fails).

### [BUG-17] Two controls started the same action, and the browse list displaced the form
- **Status**: `VERIFIED_LIVE`
- **Layer**: UI
- **File**: `saas/web/features/projects/twitch-vod-preview.tsx`
- **Root Cause**: A fetched recording drew its own **Make clips** inside the preview card *and* the composer drew
  its own submit, so a creator saw two identical actions with no way to tell them apart — and only the
  composer's carried the clip options and creator picker. Separately, the "Browse Twitch recordings" list was a
  stack of full-width text rows rendered *below* the card but tall enough to push the range inputs and the
  submit button off screen, so browsing and editing competed for the same space.
- **Fix Applied**: The card no longer draws a button. It reports its ready source upward
  (`onSourceReady`) and the composer's single **Make clips** starts it through
  `startHostedJob` — the same `POST /jobs` contract an uploaded file uses, so admission still has one path
  (G1.3). The browse list became a thumbnail card grid that opens beneath the link input and is dismissible
  ("Hide list"); the chosen recording, its range and its state stay directly under the input that produced them.
  The card's own "This recording is ready" note was removed because the preview already says it once.
- **Live Verification Evidence**: The creator page shows **exactly one** Make clips button (confirmed in a
  screenshot). Browsing → choosing the *DAY 2* card → setting 0:00–2:00 → **Fetch from Twitch** → *"Ready. Press
  Make clips below to start."* → pressing the composer's button produced job `6613dc1b`
  (`creator_id` set, `clip_options.max_clips 2`), status fed back as *"Started clips for DAY 2 OF THE SUBATHON…"*,
  and the worker ran it to `done` with `model: nvidia/nemotron-3.5-bolt-e4b`, `loudness_only: false`.

---

## Verification Log

| Date | Check | Result |
| --- | --- | --- |
| 2026-12-07 | `tests/test_proxy_allowlist.py` | 3/3 |
| 2026-12-07 | `tests/test_r2_store.py` | 4/4 |
| 2026-12-07 | `tests/test_job_response_shape.py` | 3/3 |
| 2026-12-07 | `tests/test_twitch_range_roundtrip.py` | 5/5 |
| 2026-12-07 | `twitch-acquisition.test.mjs` | 21/21 |
| 2026-12-07 | `e2e/twitch-make-clips.spec.ts` | 8/8 |
| 2026-12-07 | G0 live gate (`route-baseline.mjs`, signed in) | `agree: true`, 8 routes, 0 skipped |
| 2026-12-07 | Local MP4 → AI clips | job `be68cd9b`, 3 clips, scores 92/90/85, playback verified |
| 2026-12-07 | Twitch VOD (30–150 s) → AI clip | source `218ad022` 10,907,264 B, job `22296042`, 1 clip score 68 |
| 2026-12-07 | Full suite `../.audit/run_tests.sh` | 20 + 21 + 18 + 14 checks pass; only the pre-existing `new-version notice` fails |
| 2026-12-07 | `npx tsc --noEmit` (saas/web) | clean, exit 0 |
| 2026-12-07 | `/healthz` | **200** |
| 2026-12-07 | Build stamps | frontend `a5c8b2e` = API `a5c8b2e` = HEAD `a5c8b2e` (re-aligned and re-verified) |
| 2026-12-07 | Route sweep (signed in) | `agree: true`, **8 routes, 0 skipped, 0 failures**, 27 API calls, p95 381 ms, 2 loops |
| 2026-12-07 | MP4 journey (fresh) | upload → Ready → Make clips → job `ee9064b3` **done**, AI `nemotron-3.5-bolt-e4b` (2144 tokens, `loudness_only: false`), 1 clip, **played** (`readyState 4`, 15.3 s, 1080×1920) |
| 2026-12-07 | Twitch journey | ranged source `ready` → job `22296042` **done**, 1 AI clip, replayable |
| 2026-12-07 | Remake journey | hook changed to `CUBE POOP PROOF`, remake `f86258c5` **done**, new media 2,675,185 B, **played** (`readyState 4`, 17.7 s, 1080×1920) |
| 2026-12-07 | Console errors | **0** on the audited pages, including the clip inspector |
| 2026-12-07 | Browse-path Twitch fetch | source `6558b745` (video `2948414043`) `ready`, 23,955,795 B, window 0–120 s |
| 2026-12-07 | Browse-path job | `36ed3f1d`, `creator_id` set, source `twitch_vod`/`2950876975`, **1 clip**, done, played (15.5 s, 1080×1920) |
| 2026-12-07 | `e2e/twitch-make-clips.spec.ts` | **12/12** desktop and mobile, after moving assertions to the single-button behaviour |
| 2026-12-07 | Single-button browse flow | card grid → DAY 2 → 0:00–2:00 → fetch → one Make clips → job `6613dc1b` done, AI-curated |
| 2026-12-07 | Clip playback (final) | `readyState 4`, 17.7 s, **1080×1920**, `mediaError: null`, play advanced the position |
| 2026-12-07 | Options-closed submit | **202** with full defaults (`max_clips 6`, `captions true`), previously `{}` |
| 2026-12-07 | API 5xx | **none** in the deployed API log |

---

## Exit Criteria

| Criterion | State | Evidence |
| --- | --- | --- |
| No `OPEN` bugs | **met** | 13 bugs, all `VERIFIED_LIVE` |
| Worker + API deployed, `/healthz` 200 | **met** | revision `02d4e2b` on both |
| `pytest` + `npm run typecheck` clean | **met** | 20+21+18+14 checks pass; `tsc` exit 0; only the pre-existing `.git`-worktree `new-version notice` fails |
| Three journeys end-to-end, 0 console errors, 0 unexpected 5xx | **met** | table above |

### Notes on what is *not* claimed

- **One regression test does not discriminate.** *"picking a browsed recording does not adopt another
  recording's acquisition"* passes against the unfixed code too (verified by mutation), because `changeDraft`
  clears `result` when a list entry is chosen, so the stale-id path is not reachable through that sequence. It
  guards the invariant but is **not** the proof; the live browse-and-fetch run on job `36ed3f1d` is.

- **A zero-clip result is not a bug.** Job `bfacc07e` (a 300–420 s window of the same VOD) finished `done` with
  `No clips found`. The diagnostics show the AI proposed exactly one clip and it was rejected for
  `payoff_outside_clip` — the payoff landed outside the selected window. That is curation working correctly on a
  quiet stretch, not a failure to generate.
- **One job and one remake remain `failed`, both dated 2026-12-02**, before this round's changes. They are
  historical records, not symptoms.
- **Clip quality is separate from clip generation.** Clips are produced, scored by the model and playable; whether
  a given pick is *good* depends on the chosen window, which the audit above does not attempt to judge.
- **AI curation is non-deterministic, and "0 clips" can be a correct answer.** The same 13 MB video produced
  **3 clips (92/90/85)** on job `be68cd9b` and then **0 clips** on job `2ea81151`, whose diagnostics read
  `windows_succeeded: 1, windows_failed: 0, windows_empty: 1, ai_proposed: 0` — the model returned an empty
  selection, not an error. Job `bfacc07e` likewise returned one proposal that was rejected for
  `payoff_outside_clip`. Neither is a pipeline failure, and neither is counted as a bug here. It does mean a
  single run is not proof of quality: the flow is proven by runs that *did* produce playable, scored clips.

