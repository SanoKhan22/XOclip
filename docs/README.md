# XOclip documentation — read this first

Four documents, each answering a different question. The rest is in `archive/`: earlier drafts that overlap the
canonical ones, kept because they contain research that is still useful.

| Question you have | Read | Size |
|---|---|---|
| **"What am I building, with what stack, in what order?"** | [`PRODUCT-PLAN.md`](PRODUCT-PLAN.md) | ~1.5k lines |
| **"How does each competitor actually work, end to end?"** | [`REPO-FORENSICS.md`](REPO-FORENSICS.md) | ~2.1k lines |
| **"I do not know video pipelines — teach me from zero."** | [`LEARN-CLIP-PIPELINES.md`](LEARN-CLIP-PIPELINES.md) | ~2.1k lines |
| **"Trace one video through three engines in detail."** | [`PIPELINE-COMPARISON.md`](PIPELINE-COMPARISON.md) | ~450 lines |

## The short version of each

**`PRODUCT-PLAN.md`** — the build plan: personas and feature tiers, the five-lane service architecture, the whole tech
stack with alternatives and the trigger that would change each choice, the engine spec (ingest, clip-count coverage,
viral score with measured features, layouts, caption styles as themes, brand kits, assets, dictionary, editor, live
engine, creator bulk jobs, quality gates), the data model, credits and unit economics, scaling from 5/day to 10,000
users, security rules, observability, mobile/MCP/API, the open-source split, and a phased execution plan.

**`REPO-FORENSICS.md`** — forensics of the eight repositories in `Alternatives/`: what happens from a pasted link to a
finished clip in each, memory and CPU per stage, transcription engines and caches, selection prompts, render
architectures, captions (SRT vs ASS, karaoke, source-caption band detection), vision (Haar, MediaPipe, MTCNN, YOLO,
pyannote, active speaker), loudness/LUFS, queues and databases, security (SSRF, uploads, injection, IDOR), storage and
retention, containers and serverless compatibility, live architecture, benchmarks, and the OpusClip landscape.

**`LEARN-CLIP-PIPELINES.md`** — the teaching document: video and audio as data, why upscaling costs 2.2×, the CPU/thread
model and the saturation experiment, the twelve stages, ASR from scratch, moment finding and prompt design, framing
maths, ASS anatomy, rendering and encoders, queues and caches, scaling arithmetic, security, and a guided trace of one
video through the code.

**`PIPELINE-COMPARISON.md`** — a short, concrete trace of a 20-minute podcast through XOclip, OpenShorts and SupoClip
side by side.

## Measuring instead of asserting

Every number in these documents is either **measured** (marked as such, with the method in
`REPO-FORENSICS.md` Appendix C) or an **estimate** derived from a project's constants. If you change the engine,
re-measure and update the number — a document with stale numbers is worse than no document.

