# XOclip documentation — read this first

Five documents, each answering a different question. Older drafts live in `archive/`: they overlap the canonical
ones and are kept because their research is still useful.

| Question you have | Read | Size |
|---|---|---|
| **"What do I ship in the next eight weeks?"** | [`PILOT-PLAN.md`](PILOT-PLAN.md) | ~390 lines |
| **"What is the full product, engine and stack?"** | [`PRODUCT-PLAN.md`](PRODUCT-PLAN.md) | ~1.5k lines |
| **"How does each competitor actually work?"** | [`REPO-FORENSICS.md`](REPO-FORENSICS.md) | ~2.1k lines |
| **"I do not know video pipelines — teach me from zero."** | [`LEARN-CLIP-PIPELINES.md`](LEARN-CLIP-PIPELINES.md) | ~2.1k lines |
| **"Trace one video through three engines."** | [`PIPELINE-COMPARISON.md`](PIPELINE-COMPARISON.md) | ~450 lines |

## The short version of each

**`PILOT-PLAN.md`** — the launch-first plan: invite-only pilot, Google sign-in, private uploads, one recorded job path,
a 720p captioned export, a founder-operated admin view, and a build order of five steps with a "verify" column for each.
It is deliberately smaller than the full plan and is the one to follow while the first ten creators test the product.

**`PRODUCT-PLAN.md`** — the complete spec: personas and feature tiers, the five-lane service architecture, the full
stack with alternatives and the trigger that would change each choice, the engine spec (ingest, clip-count coverage,
viral score with measured features, layouts, caption styles as themes, brand kits, assets, dictionary, editor, live
engine, creator bulk jobs, quality gates), the data model, credits and unit economics, scaling from 5/day to 10,000
users, security rules, observability, mobile/MCP/API, the open-source split, and a phased execution plan.

**`REPO-FORENSICS.md`** — forensics of the eight repositories in `Alternatives/`: what happens from a pasted link to a
finished clip in each, CPU and memory per stage, transcription engines and caches, selection prompts, render
architectures, captions (SRT vs ASS, karaoke, source-caption band detection), vision (Haar, MediaPipe, MTCNN, YOLO,
pyannote, active speaker), loudness/LUFS, queues and databases, security, storage and retention, containers and
serverless compatibility, live architecture, benchmarks, and the OpusClip landscape.

**`LEARN-CLIP-PIPELINES.md`** — the teaching document: video and audio as data, why upscaling costs 2.2×, the CPU and
thread model with the saturation experiment, the twelve stages, ASR from scratch, moment finding and prompt design,
framing maths, ASS anatomy, rendering and encoders, queues and caches, scaling arithmetic, security, and a guided
trace of one video through the code.

**`PIPELINE-COMPARISON.md`** — a short, concrete trace of a 20-minute podcast through XOclip, OpenShorts and SupoClip.

## The two plans disagree on two stack choices — decide once

| Layer | `PILOT-PLAN.md` | `PRODUCT-PLAN.md` | Note |
|---|---|---|---|
| Auth | Supabase Auth | Better Auth (self-hosted) | Supabase is faster to start, adds a vendor |
| Workers | Modal CPU functions (on demand) | Hetzner boxes with Redis + arq | Modal removes the ops; per-second pricing is higher at steady load |
| Web hosting | Cloudflare Workers static assets | Next.js on a box behind Caddy | Workers is cheaper until the app needs long requests |

Either pair works. What matters is choosing **before** the pilot, because the auth choice leaks into the database and
the worker choice leaks into the queue.

## Measuring instead of asserting

Every number in these documents is either **measured** (marked as such, with the method in
`REPO-FORENSICS.md` Appendix C) or an **estimate** derived from a project's constants. When you change the engine,
re-measure and update the number — a document with stale numbers is worse than no document.
