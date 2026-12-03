# AI virality scoring implementation plan

**Goal** — Explain why a recorded job produced its results, give creators useful reasons for each recommendation, and measure which clips they choose.

**Architecture** — Keep one recorded selector in Studio for local regression tests and hosted Modal processing. FastAPI and Supabase handle authenticated pilot analytics. The existing Next.js project view shows clip reasons and records review actions.

**Tech stack** — Python, FastAPI, Modal, Supabase Postgres, Cloudflare R2, Next.js, TypeScript, and Playwright.

Read [AGENTS.md](../AGENTS.md), the [scoring requirements](PRD.md#recorded-clip-scoring), [AI selection and usage parity](EXECUTION.md#b1-ai-selection-and-usage-parity), and the [capacity runbook](CAPACITY.md#verification-sequence) before implementing. Execute the tasks below in order. Mark each box only after observing the expected result. Record the command, environment, result, and relevant job and attempt IDs in [PROGRESS.md](PROGRESS.md). Commit each verified slice with checks and any open items.

## Scope and guardrails

- Use the existing pipeline from [recorded selection](../studio/brain.py) through [rendering](../studio/recorded.py), [hosted processing](../saas/workers/runner.py), and [clip delivery](../saas/workers/delivery.py). Use the existing dashboard at port 8769 for UI checks.
- During instrumentation, preserve score ordering, timestamp snapping, the 35% overlap limit measured against the shorter clip, and current fallback behavior. A valid empty model response may give zero clips. A loudness fallback score of 50 identifies a different selection method. Keep the existing recorded score range of 0–100 and leave thresholds and weights outside this milestone.
- Treat score as a model judgment about the clip. Use creator actions to measure what creators choose. Measuring audience performance requires later publishing and platform data. [Quso export benchmark and methodology](https://quso.ai/research/short-form-benchmarks-2026)
- Use synthetic or consented fixtures. Keep transcripts, prompts, raw model responses, media URLs, and credentials out of operational events. Start offline and check remaining Modal and provider spend before hosted verification. Keep Live judging, Twitch intake, trend scoring, and automated prompt tuning on their existing roadmap.

## 1. Capture the current behavior

- [x] Trace `studio.brain.find_clips` through the worker's `ai.selection_finished` event and final delivery. Record the distinction between candidates accepted for rendering and clips delivered.
- [x] Record the operator-selected model, duration settings, and safe event counts from the previous Bolt job references in the progress log. Keep the historical zero-clip cause unresolved unless the available evidence identifies it.
- [x] Run `python tests/test_clip_overlap.py` and `python tests/run.py` before editing Studio. Save candidate ordering, selected timestamps, and fallback outputs from deterministic fixtures for parity checks.

## 2. Make zero-clip results explainable

**Files** — [studio/brain.py](../studio/brain.py), [studio/recorded.py](../studio/recorded.py), [saas/workers/runner.py](../saas/workers/runner.py), and [tests/test_hosted_worker.py](../tests/test_hosted_worker.py). Reuse the existing worker event and register the selector regression fixture with the Studio suite.

- [x] Add failing fixtures for no speech, too few lines to call AI, a valid empty reply, a malformed reply, provider failure with loudness fallback, and a valid candidate. Include candidates rejected for invalid timestamp or window, bounds or duration, overlap, and the clip limit.
- [x] Return aggregate diagnostics alongside the selector's existing model, token count, and note. Capture a prompt version, the effective model or fallback method, attempted and successful windows, AI and fallback candidates separately, accepted count, and rejection counts with stable reason codes. Count remaining candidates after the clip limit separately from rejected candidates. Keep successful empty replies distinct from malformed replies and provider failures.
- [x] Emit a count-only `ai.selection_block` before queuing renders, with job, attempt, and block identifiers. Keep the existing final `ai.selection_finished` event and separate delivery event. Review counts within one attempt when comparing with delivery, and use job, attempt, and block together when reading retries.
- [x] Rerun the overlap and Studio suites and worker fixtures. Assert identical selected timestamps, scores, order, and fallback for baseline cases. Assert that an operator can trace a zero-clip fixture to its first failing stage using counts and event IDs alone.

### 2.1. Preserve the payoff before creator tracking

- [x] Record raw candidate timestamp fields and the proposed and final bounds in the five-minute **synthetic** story harness. Keep hosted logs count-only. Reproduce the earlier toaster cut with a fixed candidate.
- [x] Give recorded candidates a `payoff_end` timestamp grounded in the supplied transcript lines. Add an example of the exact JSON fields. Reject candidates with a missing or invalid payoff, or when a clean end after the declared payoff exceeds the maximum duration. Apply overlap checks to the final bounds.
- [x] Rerun Bolt once with the final prompt on the same story and replay those proposals offline against the final selector. Verify the toaster cut includes the cookbook reveal. Review the other clips for standalone setup and payoff before judging the model ready for VODs.
- [x] Verify that the fixed-duration settings retain the existing minimum tolerance, that padding fits inside the maximum, and that recorded fallback and Live retain their original boundary rules.
- [x] Replay the synthetic MP4 with local transcription and the same selector inputs. Verify that every offered transcript line can end within its selection window and that a model echo of the final offered timestamp can produce a clip including the payoff.
- [x] Verify separate counters for missing, nonnumeric, before-start and after-window payoffs. Keep raw proposals and transcripts out of live logs.

## 3. Measure what pilot creators actually choose

**Files** — [saas/web/features/projects/project-detail.tsx](../saas/web/features/projects/project-detail.tsx), [saas/api/jobs.py](../saas/api/jobs.py), [saas/data/artifacts.py](../saas/data/artifacts.py), and [saas/data/migrations/](../saas/data/migrations/). Check for an existing event store before adding a migration. Keep the OpenAPI contract current.

- [x] Define the persisted measurement contract with stable clip and job IDs, score and model provenance, original recommendation rank for the published result set, and displayed position when a clip comes into view. Capture sort and filter context. Use the existing default score order with a deterministic tie-breaker. Leave provenance absent when unknown for older or manually created clips.
- [x] Add workspace-authorized impression and download-request events. Derive identity from the session and verify clip ownership in FastAPI. Make retries idempotent and distinguish a clone or remake from the original recommendation. Define an observation window and count unique clip choices so repeated clicks cannot inflate the comparison.
- [x] Wire the existing grid, list, and clip dialog to report impressions and explicit download actions. A preview or signed URL issued during prefetch must leave the download count at zero. Verify that an analytics failure still lets the creator play and download clips.
- [x] Test cross-workspace denial, duplicate submissions, changed sort and filter, old clips, and grid, list, and dialog downloads. Run hosted API tests against disposable Postgres, plus web type checking and targeted Playwright project-view checks with Studio blocked.
- [ ] Produce a pilot summary with the number of eligible projects and shown clips, unique download requests by original rank and displayed position, and examples where lower-ranked clips were picked. Treat small samples as qualitative evidence and compare clips within the same project and model where possible.


### Read and release the pilot measurement

- An impression means 25% of a card entered the viewport or the creator opened the clip dialog. Position is the one-based index after sort and filters. A dialog with no matching card has no position. A download request is an explicit action after a download link is available. Link prefetch and playback do not count.
- Postgres records at most one impression per account, clip media revision and view context per UTC day. It records the first download request per account and media revision that day. Original rank is fixed at publication for scored clips with a known AI model and prompt. Legacy and fallback clips have an unknown rank. A remake has a different opaque media revision and gets its own choice records.
- Run the [operator report](../scripts/report_clip_choices.sql) for a workspace and an explicit UTC date range. Review eligible projects, clips with impressions, and unique requests by rank, shown position and surface. The report excludes remakes and unknown provenance. A download request measures creator choice. Export completion and audience outcomes remain outside this report.
- Apply migration `0019_clip_choices.sql` before updating the Modal deployment. The API runtime needs INSERT and a role-specific INSERT policy on the new table. Keep reads with the operator connection and direct authenticated users and the worker outside the table grants. Retain the additive migration during rollback and restore the previous worker, API and dashboard build together.

## 4. Improve the explanation and test additional cues

Use the [five-minute story](../tests/fixtures/clip-selection-story.md) and [text-only selector harness](../scripts/check_clip_selection_story.py) as the first repeatable comparison. Run `python scripts/check_clip_selection_story.py MODEL_ID` in a Studio Python environment with the provider configured. The harness limits the test to one selection call and uses estimated word times, with no audio, transcription, or renders. Grade the words **inside the final bounds** as well as the score and reason. The first run exposed two highly rated cuts whose reasons described payoffs beyond the cut. The [payoff checkpoint](#21-preserve-the-payoff-before-creator-tracking) covers the timestamp fix and repeatable story replay. Carry the remaining standalone setup and payoff misses into the review rubric below.

- [ ] Review fixture clips with a versioned rubric for **Opening** (what happens in the first few seconds), **Standalone Flow** (whether strangers can follow it), and **Payoff** (what makes the clip worth finishing). Keep the existing on-video headline as a separate field.
- [ ] Keep the existing one-line `reason` field. Try a prompt revision that grounds the reason in the clip and identifies a concrete strength or weakness. Verify the existing project view handles new, older, missing, and fallback reasons in grid, list, and dialog. Preserve the baseline ranking algorithm while comparing the revised prompt.
- [ ] Test explicit pause cues derived from the gap between timestamped words. Compare the same sources and settings against the baseline. Use a short set with dialogue, a deliberate pause, and ordinary speech. Record selection quality, candidate yield, token use, latency, and boundary accuracy. Check that the added cues stay in the selector input and never appear in captions.
- [ ] Record a ship or defer decision for each prompt change, based on the paired results. Version accepted changes and document how to restore the previous prompt for new jobs. Document speaker-turn labels and numeric sub-scores as later experiments, with reliable speaker identification and evidence that creators benefit as their respective prerequisites.

## 5. Verify the hosted workflow and return to the pilot plan

- [x] Apply migration `0019_clip_choices.sql`, verify the restricted grants, and release the payoff fix and tracking together. Modal v21 and the matching 8769 export passed route and origin checks. [Release evidence](PROGRESS.md#recorded-scoring-verification)
- [x] Release the centisecond timestamp fix as Modal v22. Confirm API health and the worker revision without rendering. [Release evidence](PROGRESS.md#recorded-scoring-verification)

- [ ] Run local scoring regression and a local MP4 or authorized VOD excerpt through transcription, candidate selection, and rendering. Include a provider-response fixture with missing or null payoff, valid payoff, and a valid empty result. Assert the known clip reaches its payoff and respects length and overlap limits.
- [x] Verify strict payoff-field output on the real animal-facts captions and library story without video processing. Bolt supplied all 16 proposed payoff timestamps. Review the final cuts independently from the response schema. [Probe evidence](PROGRESS.md#recorded-scoring-verification)
- [ ] Verify the actual configured model on representative transcripts without video processing. Confirm it returns usable candidates with the required payoff on known clip-worthy inputs, including the short smoke fixture and the five-minute story. Keep these probes text-only even if the configured provider credentials require a small Modal function.
- [ ] Review remaining Modal and provider usage under the [capacity runbook](CAPACITY.md#verification-sequence). After those checks pass, submit one short known clip-worthy video through 8769 to verify cloud publication, playback, and download tracking. Check logs before deciding whether another hosted run would answer a separate question.
- [x] Verify an explicit hosted download produces one authorized event with the displayed position. The signed-in existing-clip check passed, including zero download events when loading the preview and signed links.
- [ ] Verify that a new scored MP4 publishes a clip with its AI score, reason, and rank. The first signed-in 42-second attempt reached pinned Bolt with `recorded-v2`, but its only proposal was rejected as `invalid_payoff`. The offline replay found and corrected an advertised transcript timestamp outside the audio range. The v3 text-only replay reached the cookbook reveal while omitting `payoff_end`. A strict NVIDIA response schema supplied the field on two further inputs. The short smoke fixture and editorial boundary checks remain part of the gate before another upload. [Attempt evidence](PROGRESS.md#recorded-scoring-verification)
- [ ] Record fixture and hosted results, pilot evidence available so far, rollback instructions, and any deferred experiments in [PROGRESS.md](PROGRESS.md). Keep a failed or blocked required check open with its next action.
- [ ] Mark the [scoring checkpoint](EXECUTION.md#recorded-ai-scoring-checkpoint) and its progress item complete once the required checks pass. Resume the next unchecked item in the [pilot delivery plan](EXECUTION.md#pilot-delivery-plan). Continue observing creator choices through normal pilot use.
