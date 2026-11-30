# XOclip build progress

See the [PRD](PRD.md) for requirements and component boundaries, and the [execution guide](EXECUTION.md) for task
steps, verification, debugging, and agent handoffs.

## Current phase

**Phase 0 — Repository and engine foundation**

## Up next

- [ ] Enforce a timestamp overlap ratio of at most 0.35 and test the cutoff.
- [ ] Detect source caption bands and verify the fallback on uncertain detections.
- [ ] Run one authenticated upload through the hosted worker to a playable clip before expanding the hosted feature set.

## Completed

- [x] Created the foundation branch from the initial release, `39be000d5e616571f91cfdc0b56f79b22abb522d`.
- [x] Documented the repository layout and hosted pilot in the PRD.
- [x] Separated the dashboard HTML, CSS, and JavaScript and moved the local fair queue into its own module.
- [x] Added the GitHub Actions workflow. The full regression suite passed locally in Docker before and after the split.
- [x] Extracted the recorded engine entry point and documented its state and callbacks. Verified the direct engine call and the local upload-to-download workflow with real speech recognition and FFmpeg. The full Docker regression suite passed before and after the change.
- [x] Kept the words of each part of a video so the same part is not listened to twice. The entry is found by the sound itself and the speech model, never by a file name, and each person's entries stay in their own folder. The cache is disposable, bounded by size and age, and removed with the account.
- [x] Fixed the transcript-cache read follow-ups reproduced at `550970f`. Expired entries and JSON in the wrong shape fall back to transcription. Both regressions failed before the fix. In isolated Docker with Python 3.11, `python tests/test_transcript_cache.py` passed all 11 checks and `python tests/run.py` passed before and after the change. [Acceptance checks](EXECUTION.md#02--verify-transcript-cache-failure-paths)

## Decision Log

| Date | Decision | Reason |
|---|---|---|
| 2026-11-30 | Start the foundation branch from the initial release in a separate worktree. | The initial release can be run and tested as each responsibility is separated. Keep the existing SaaS work available for comparison. |
| 2026-11-30 | Keep the engine, hosted API, worker, and web app in separate components in one repository. | Each hosted component can be built, verified, and rolled back independently. |
| 2026-11-30 | Keep Modal, Supabase, R2, and a single Next.js frontend as the hosted pilot stack. | The application can start with a small, measurable deployment and add capacity as creator demand grows. |
| 2026-11-30 | Use `clip/saas-foundation` as the integration branch and pass checkpoint and delivery callbacks into the recorded engine. | The local app and future hosted workers can share clip processing with different job storage and delivery rules. |
| 2026-11-30 | Key stored words by a hash of the audio block and the speech model, not by the source file, and keep them per owner. | A block that is heard once is reused even when the source arrived another way or only part of it is being clipped, and the same sound in two people's work can never share an entry. |
