# XOclip build progress

See the [PRD](PRD.md) for current requirements and component boundaries.

## Current phase

**Phase 0 — Repository and engine foundation**

## Up next

- [ ] Add SHA-256 transcript caching keyed by source content, workspace, and transcription settings.
- [ ] Enforce a timestamp overlap ratio of at most 0.35 and test the cutoff.
- [ ] Detect source caption bands and verify the fallback on uncertain detections.
- [ ] Run one authenticated upload through the hosted worker to a playable clip before expanding the hosted feature set.

## Completed

- [x] Created the foundation branch from the initial release, `39be000d5e616571f91cfdc0b56f79b22abb522d`.
- [x] Documented the repository layout and hosted pilot in the PRD.
- [x] Separated the dashboard HTML, CSS, and JavaScript and moved the local fair queue into its own module.
- [x] Added the GitHub Actions workflow. The full regression suite passed locally in Docker before and after the split.
- [x] Extracted the recorded engine entry point and documented its state and callbacks. Verified the direct engine call and the local upload-to-download workflow with real speech recognition and FFmpeg. The full Docker regression suite passed before and after the change.

## Decision Log

| Date | Decision | Reason |
|---|---|---|
| 2026-11-30 | Start the foundation branch from the initial release in a separate worktree. | The initial release can be run and tested as each responsibility is separated. Keep the existing SaaS work available for comparison. |
| 2026-11-30 | Keep the engine, hosted API, worker, and web app in separate components in one repository. | Each hosted component can be built, verified, and rolled back independently. |
| 2026-11-30 | Keep Modal, Supabase, R2, and a single Next.js frontend as the hosted pilot stack. | The application can start with a small, measurable deployment and add capacity as creator demand grows. |
| 2026-11-30 | Use `clip/saas-foundation` as the integration branch and pass checkpoint and delivery callbacks into the recorded engine. | The local app and future hosted workers can share clip processing with different job storage and delivery rules. |
