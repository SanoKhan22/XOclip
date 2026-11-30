# XOclip build progress

Product requirements and technical design live in the [PRD](PRD.md).

## Current Phase

**Phase 0 — Core Engine Hardening**

## Up Next

- [ ] Add SHA-256 transcript caching in the engine. Verify that a repeat source with the same transcription settings hits the cache and a changed source or model misses it.
- [ ] Enforce a timestamp-overlap ratio of at most 0.35 in the recorded selector. Define the ratio and test the cutoff, nested ranges, and distinct moments.
- [ ] Detect source videos with burned-in caption bands. Check positive and negative samples and verify that uncertain detections preserve the fallback layout.

## Completed

- [x] Competitor and pipeline analysis. [Pipeline comparison](archive/PIPELINE-COMPARISON.md) · [Repo forensics](archive/REPO-FORENSICS.md)
- [x] Consolidated the product and technical blueprint. [XOclip PRD](PRD.md)

## Decision Log

| Date | Decision | Reason |
|---|---|---|
| 2026-11-30 | Use Modal serverless containers for the hosted pilot and private Cloudflare R2 for media. Keep Cloud Run Jobs as an option to evaluate with real worker measurements. | On-demand workers fit early traffic. R2 has no direct egress fees, and the pilot will measure actual compute, storage, request, and transfer costs. |
| 2026-11-30 | Use Supabase Auth and PostgreSQL. Plan an append-only `credit_ledger` for billing and versioned `clips.features` for future ranking calibration. | Managed sign-in and durable jobs support a small team. A ledger gives paid usage an audit trail, and versioned observations make ranking changes measurable. |
| 2026-11-30 | Use one Next.js frontend for hosted and local workflows after the migration, and Flutter for future mobile work. | Share web feature work and give mobile the same upload, job, and playback contracts. |
| 2026-11-30 | Keep `studio/` MIT and organize new hosted SaaS code in separate modules for the API, web, and workers. Keep AGPL code out of XOclip. | Preserve the reusable engine and keep licensing requirements clear for contributors and hosted features. |
| 2026-11-30 | Use one PRD and keep earlier plans and research in the archive. | Contributors can find the current requirements and the reasons behind changes without following superseded instructions. |
