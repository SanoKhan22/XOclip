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
- [x] Produce the initial pilot summary. In the pilot workspace on December 1–3 UTC, one scored project had one shown clip and one unique download request, at original rank 1 and displayed position 1. No lower-ranked choice met the comparison criteria. This is the known smoke result. Collect more observations through normal pilot use before drawing conclusions about rank.


### Read and release the pilot measurement

- An impression means 25% of a card entered the viewport or the creator opened the clip dialog. Position is the one-based index after sort and filters. A dialog with no matching card has no position. A download request is an explicit action after a download link is available. Link prefetch and playback do not count.
- Postgres records at most one impression per account, clip media revision and view context per UTC day. It records the first download request per account and media revision that day. Original rank is fixed at publication for scored clips with a known AI model and prompt. Legacy and fallback clips have an unknown rank. A remake has a different opaque media revision and gets its own choice records.
- Run the [operator report](../scripts/report_clip_choices.sql) for a workspace and an explicit UTC date range. Review eligible projects, clips with impressions, and unique requests by rank, shown position and surface. The report excludes remakes and unknown provenance. A download request measures creator choice. Export completion and audience outcomes remain outside this report.
- Apply migration `0019_clip_choices.sql` before updating the Modal deployment. The API runtime needs INSERT and a role-specific INSERT policy on the new table. Keep reads with the operator connection and direct authenticated users and the worker outside the table grants. Retain the additive migration during rollback and restore the previous worker, API and dashboard build together.

## 4. Improve the explanation and test additional cues

Use the [five-minute story](../tests/fixtures/clip-selection-story.md) and [text-only selector harness](../scripts/check_clip_selection_story.py) as the first repeatable comparison. Run `python scripts/check_clip_selection_story.py MODEL_ID` in a Studio Python environment with the provider configured. The harness limits the test to one selection call and uses estimated word times, with no audio, transcription, or renders. Grade the words **inside the final bounds** as well as the score and reason. The first run exposed two highly rated cuts whose reasons described payoffs beyond the cut. The [payoff checkpoint](#21-preserve-the-payoff-before-creator-tracking) covers the timestamp fix and repeatable story replay. Carry the remaining standalone setup and payoff misses into the review rubric below.

### Account for generation settings

The hosted composer already sends **How many**, **Shortest**, and **Longest**. FastAPI merges the saved creator defaults and the per-job overrides, with the per-job values taking precedence. The shared engine uses **How many** as a maximum. An eligible moment still has to fit the requested length and pass the existing selection checks. A job may return fewer clips, including zero. The [v24 smoke](PROGRESS.md#recorded-scoring-verification) used up to two clips at 15–30 seconds and returned one at 0–19.50 seconds. [Hosted composer](../saas/web/features/staging/hosted-dashboard.tsx) · [Job admission](../saas/api/jobs.py) · [Recorded engine](../studio/recorded.py)

**Part of the video** controls the portion of the source to search. Those start/end controls exist in the legacy composer path but are hidden in hosted mode. The shared engine supports a source window and emits timestamps relative to the original source. Hosted inputs and source-minute accounting need a separate contract before enabling the controls. The clip editor's start/end fields describe the bounds of an individual remake. [Composer options](../saas/web/features/projects/local-clip-options.tsx) · [Job admission](../saas/api/jobs.py)

- [x] Record the effective clip cap, minimum and maximum lengths, and source window for the paired comparisons. Both variants in each pair used the same transcript, model, and settings. The probes used the complete prepared transcript with no source-window override. [Boundary gate](#real-video-release-gate)
- [x] Replay 35, 16, 14, 50 and 22-second fixture proposals with caps of one and three and with 15–30 and 30–60 second windows. Assert that the selected cuts contain their payoffs, report when no clean ending fits the settings, and count proposals left unevaluated after reaching the cap. [Regression](../tests/test_clip_payoff.py)
- [x] Exercise the engine's source-window behavior offline using a nonzero start and a known payoff just outside the end. The recorded engine transcribed only source seconds 10–30, passed the clip to rendering at its original source timestamp, and rejected the outside payoff before rendering. [Engine regression](../tests/test_recorded_engine.py)
- [ ] Before offering source start/end on 8769, validate the hosted request against the verified source duration and decide how source windows count toward quota.

- [x] Review the 11 accepted cuts from the strict Bolt text probes using the rubric below. Keep the existing on-video headline as a separate field.
- [x] Compare the existing one-line `reason` prompt with a concrete-evidence prompt using the same model, settings, and selector for each source. [Paired probe](#paired-text-probe)
- [x] Compare explicit pause cues against a matching baseline using ordinary speech and dialogue in the scripted library story with a deliberate pause. Record candidate yield, token use, model latency, and boundary examples. The probe inserted markers only into the outgoing selector prompt. [Paired probe](#paired-text-probe)
- [x] Defer both prompt variants. Keep `recorded-v3` active. If either experiment resumes, verify the existing project view with new, older, missing, and fallback reasons. Check that pause cues stay out of end-to-end caption output before releasing a pause variant. Test speaker labels after establishing reliable speaker identification. Consider numeric sub-scores once pilot evidence shows creators benefit from them.

### Editorial rubric v1

Read only the words inside the final cut. Score each dimension from 0 to 2. A 2 fully meets the criterion, a 1 partially meets it, and a 0 misses it. This transcript review does not grade delivery, visuals, or audience engagement.

- **Opening** checks whether the first three seconds present a clear question, situation, or surprise.
- **Standalone flow** checks whether someone new can identify the subject and follow the setup through the result without an earlier clip.
- **Payoff** checks whether the cut contains the result it promises and ends cleanly.
- Judge **reason grounding** separately. The reason should name a specific element present in the cut. Treat claims about engagement or unseen visuals as unsupported by this review.

| Fixture cut (source seconds) | Opening | Flow | Payoff | Evidence from the cut |
|---|---:|---:|---:|---|
| Octopus, 12.85–31.95 | 0 | 1 | 1 | Opens with “But when it jets” after the three-heart setup and ends in the wombat chapter. |
| Wombat, 27.65–43.85 | 2 | 2 | 2 | The opening names the cube fact and the last line explains how the corners form. |
| Hippo, 57.45–75.75 | 1 | 2 | 2 | “The red goo” opens without naming the animal. The cut closes with the sunscreen explanation. |
| Woodpecker, 79.05–94.85 | 2 | 2 | 2 | The shock-absorber question has a complete answer. The title's concussion claim exceeds the spoken finding. |
| Shrimp, 102.35–119.44 | 2 | 2 | 2 | The first line states the action, and the cut explains how the bubble collapse stuns prey. The reason's visual claim is unverified. |
| Locked out, 19.38–34.65 | 1 | 2 | 2 | Kettle and biscuits delay the hook. The lockout itself lands as the closing twist. |
| Library card, 44.85–65.30 | 2 | 2 | 0 | The cut asks whether the card can open the door and ends when the card slides through the slot. The reason promises a resolution the cut omits. |
| Toaster, 89.85–111.49 | 2 | 2 | 2 | The toaster setup resolves with a cookbook that had been due since 1987. The generic “highly shareable” reason misses that concrete detail. |
| Thirty years, 111.38–128.19 | 0 | 0 | 1 | “It had been holding” needs the toaster reveal from the previous cut. The repair-fee joke gives a partial payoff. |
| Blackout, 134.85–159.39 | 2 | 2 | 2 | The lights go out at the start. The children finish the story themselves by the end. |
| The visitor, 190.04–209.82 | 0 | 1 | 2 | “He pointed at her” refers to the photograph from before the cut. Asking for a card resolves the visitor's part of the story. |

Use the [recorded boundary fixtures](../tests/fixtures/recorded-scoring-boundaries.md) for future prompt comparisons. They capture the model proposals, observed cuts, and acceptance criteria for crossing a chapter and ending before the promised door opening. The selector has an automated positive check for the door payoff at 70.26 seconds. The original model's earlier payoff proposal remains an editorial failure to reproduce when comparing prompts.

### Paired text probe

Ran one strict NVIDIA Bolt call per source and variant. All three comparisons per source used the same timestamped words, clip settings, schema, and selector. The animal captions used 15–30 seconds and a cap of five. The library used 15–60 seconds and a cap of six. In all three library inputs, timestamps from the cookbook reveal onward included a deliberate 1.8-second delay.

The reason variant asked for one sentence naming a concrete setup, reveal, reaction, or contrast the viewer can hear in the cut and why it helps. The pause variant kept the original reason instruction and added a marker before each line where the gap from the preceding line's end was at least 1.2 seconds. It added three markers to the animal input and one to the library input. The pause text was sent only in the model prompt. The probe made no captions or media. [Run evidence](https://modal.com/apps/sanokhan22/main/ap-TBx8AHOWs2dIZ4b3bnFW6z)

| Input | Prompt | Accepted / proposed | Input / output tokens | Model call |
|---|---|---:|---:|---:|
| Animal facts | Baseline | 5 / 8 | 1,708 / 1,205 | 16.336 s |
| Animal facts | Concrete reason | 5 / 8 | 1,732 / 1,229 | 16.653 s |
| Animal facts | Pause cues | 4 / 8 | 1,767 / 1,210 | 14.255 s |
| Library | Baseline | 6 / 8 | 2,770 / 1,200 | 14.244 s |
| Library | Concrete reason | 6 / 8 | 2,794 / 1,252 | 15.087 s |
| Library | Pause cues | 6 / 8 | 2,813 / 1,220 | 14.474 s |

- **Defer the reason variant.** It mentioned the actual cube contrast and the shrimp's claw-and-bubble mechanism. It also chose two neighboring chapters in the same cut for both the wombat prize and hippo secretion, and the library-card clip still omitted the door opening.
- **Defer pause cues.** The library pause run included the reveal and thirty-year explanation, but the cut opened with “He said no” and skipped the toaster arriving. The reason-only run chose the same cut, so this sample cannot credit the pause marker for that change. The animal run still crossed a chapter boundary and accepted four cuts after overlap filtering. One call per variant cannot establish a dependable quality or latency change.

## 5. Verify the hosted workflow and return to the pilot plan

### Real-video release gate

The existing synthetic MP4 passed on Modal v24. The real-video test remains gated on a text-only comparison using the [boundary fixtures](../tests/fixtures/recorded-scoring-boundaries.md). The animal input used source seconds 0–125, up to five clips, and 15–30 seconds per clip. The library used source seconds 0–300, up to six clips, and 15–60 seconds per clip. Both variants used strict Bolt responses and the existing selector. The experimental prompt asked the model to identify the sentence containing the actual result and keep the cut within one topic.

| Input | Prompt | Accepted / proposed | Input / output tokens | Model call | Gate result |
|---|---|---:|---:|---:|---|
| Animal facts | Current | 5 / 8 | 1,708 / 1,166 | 13.861 s | Octopus passes at 4.05–22.95 s. Later cuts still cross topics. |
| Animal facts | Boundary instruction | 5 / 8 | 1,827 / 1,184 | 13.355 s | Same clean octopus cut. A woodpecker cut extends into the shrimp segment. |
| Library | Current | 6 / 7 | 2,770 / 1,094 | 12.654 s | Library card ends at 65.30 s, before the door opens at 70.26 s. |
| Library | Boundary instruction | 6 / 8 | 2,889 / 1,256 | 14.344 s | Same premature ending. |

Keep the current production prompt. The next comparison needs to validate the proposed payoff against the promise in the title or reason and allow a corrected timestamp, or drop that proposal if the real payoff does not fit. The existing selector replay already verifies that 70.26 seconds fits the library case. [Text probe](https://modal.com/apps/sanokhan22/main/ap-R53T8rvdz5H7ABDETRNuP8)

- [ ] Pass both editorial fixtures in a text-only selection test without giving the model the expected timestamps.
- [x] Prototype a separate payoff evidence check on the saved proposals. Bolt picked numbered transcript lines without receiving their timestamps. The existing selector replayed the octopus at 4.05–22.95 seconds and the library door at 44.85–70.26 seconds. The wombat control stayed eligible at 27.65–43.85 seconds. An unsupported claim about the card touching the latch returned no result. [Probe evidence](https://modal.com/apps/sanokhan22/main/ap-uTWgcC8EXAliHs8erpURvq)
- [x] Run the evidence check behind full selection against the original inputs at three clips and 15–30 seconds. Replay the same proposals with and without the check. The prototype mapped evidence to ordered source lines, rejected unknown line IDs and duplicate decisions, and kept the declared payoff inside every returned cut. It made one selection call and one batched review call per transcript. [Full-pipeline comparison](#full-pipeline-payoff-check)
- [x] Review the owner-run animal-facts MP4 with the stable selector, using a cap of three clips and 15–30 seconds per clip. Verified all three published clips, scores, and the 303-word transcript. The wombat opening and shrimp captions exposed separate issues. [Hosted evidence](PROGRESS.md#recorded-scoring-verification)
- [x] Release the caption-label fix as Modal v25. The Studio suite and local FFmpeg replay passed, and the deployed API returned healthy.
- [ ] Remake the existing shrimp clip once through 8769 and verify the numbered labels are gone in hosted playback. Browser access was unavailable during rollout. Reuse the existing upload.

#### Full-pipeline payoff check

| Transcript | Proposed | Current selector | With evidence check | Selection tokens and latency | Added review tokens and latency |
|---|---:|---:|---:|---|---|
| Animal facts, 0–125 s | 6 | 3 | 1 | 1,708 in / 935 out, 10.789 s | 1,674 in / 27 out, 0.609 s |
| Library, 0–300 s | 4 | 3 | 1 | 2,770 in / 625 out, 7.422 s | 1,257 in / 31 out, 0.626 s |

The octopus audit found the actual payoff at 22.70 seconds but began the setup at 13.00 seconds. The selector extended the resulting 9.70-second span to a 19.10-second cut at 12.85–31.95 seconds to meet the minimum. That crossed into the wombat chapter. The library's initial model response contained no door proposal. The audit could not recover it and selected only the toaster cut at 89.85–111.49 seconds. The existing production prompt and selector stay deployed. A future experiment needs to check setup, payoff, and topical limits on the final snapped cut, and test discovery separately when the first pass omits a known moment. [Probe evidence](https://modal.com/apps/sanokhan22/main/ap-bOa6C1OQMRkKqq120kUVZ4)

#### Topic bounds and discovery

- [x] Replay the late octopus setup offline in network-disabled Docker. With the full source available, the selector returned 12.85–31.95 seconds. With the topic ending at 27.00 seconds, that same late setup was rejected. The complete setup and payoff still fit at 4.05–22.95 seconds.
- [x] Compare discovery and final cuts at a cap of three clips and 15–30 seconds. On the animal transcript, four of six proposals had valid topic and evidence references. All three final cuts kept their payoffs inside their proposed topics. The octopus cut was 4.20–22.70 seconds. The model call used 1,270 input and 309 output tokens in 4.191 seconds. [Animal probe](https://modal.com/apps/sanokhan22/main/ap-obJaeNXkasztzvDsIs4RFJ)
- [x] Diagnose the library response. Integer fields contained source seconds in place of line IDs. Prefixed string IDs fixed the payoff references, but the model copied full sentences into the setup field. That run used 2,710 input and 596 output tokens in 7.455 seconds. An offline replay recovered the setup only when it exactly matched a unique transcript line. The door-opening moment was discovered at 45.00–70.26 seconds, but its score of 80 ranked below the final three at 98, 95, and 92. [Labeled probe](https://modal.com/apps/sanokhan22/main/ap-44dlaUQl8zMtGZV5Mvm8mg)
- [ ] Before release, verify supported evidence references without manual repair. Measure discovery, eligibility, and ranking separately so an eligible fourth-ranked or lower moment does not count as a discovery failure. The experiment remains outside production, and no hosted video has run against it.

- [x] Apply migration `0019_clip_choices.sql`, verify the restricted grants, and release the payoff fix and tracking together. Modal v21 and the matching 8769 export passed route and origin checks. [Release evidence](PROGRESS.md#recorded-scoring-verification)
- [x] Release the centisecond timestamp fix as Modal v22. Confirm API health and the worker revision without rendering. [Release evidence](PROGRESS.md#recorded-scoring-verification)

- [x] Run local scoring regression and a local MP4 through transcription, candidate selection, and rendering. The response fixtures cover missing and invalid payoff, valid payoff, and valid empty results. The synthetic MP4 replay decoded a 19.50-second cut that reached the cookbook reveal. One accepted result satisfied the duration and overlap limits. [Replay evidence](PROGRESS.md#recorded-scoring-verification)
- [x] Verify strict payoff-field output on the real animal-facts captions and library story without video processing. Bolt supplied all 16 proposed payoff timestamps. Review the final cuts independently from the response schema. [Probe evidence](PROGRESS.md#recorded-scoring-verification)
- [x] Verify the configured Bolt model on representative transcripts without video processing. The short smoke transcript, five-minute library story, and animal-facts captions all returned usable candidates with the required payoff field. [Probe evidence](PROGRESS.md#recorded-scoring-verification)
- [x] Release strict Bolt responses as Modal v24 from revision `14927d8`. Verify API health and the worker revision before counting the hosted smoke.
- [x] Run one budgeted, signed-in, short-video check through 8769. The December Modal workspace showed $0.50 metered and $0.00 billed before the probes. The v24 job published one clip, played it in the dashboard, and recorded one download at position 1. Treat workspace metering as aggregate usage. [Hosted evidence](PROGRESS.md#recorded-scoring-verification)
- [x] Verify an explicit hosted download produces one authorized event with the displayed position. The signed-in existing-clip check passed, including zero download events when loading the preview and signed links.
- [x] Verify that the new scored MP4 publishes a clip with its AI score, reason, and rank. On v24 the 42-second source produced a 19.50-second cut with score 85 and rank 1, plus the AI reason in the existing clip dialog. Supabase confirmed the stored metadata and the associated timestamped transcript. [Hosted evidence](PROGRESS.md#recorded-scoring-verification)
- [ ] Record fixture and hosted results, pilot evidence available so far, rollback instructions, and any deferred experiments in [PROGRESS.md](PROGRESS.md). Keep a failed or blocked required check open with its next action.
- [ ] Mark the [scoring checkpoint](EXECUTION.md#recorded-ai-scoring-checkpoint) and its progress item complete once the required checks pass. Resume the next unchecked item in the [pilot delivery plan](EXECUTION.md#pilot-delivery-plan). Continue observing creator choices through normal pilot use.

The stable pilot scorer can continue while automatic topic repair stays in the offline backlog. Recorded-job recovery can proceed independently of the pending dashboard remake check.
