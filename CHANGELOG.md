# Changelog

## v0.1.0 — 2026-11

The first version worth calling a version.

**Engine**
- Recorded videos: transcription (Parakeet int8 on CPU), loudness curve, AI selection funnel (discover → review →
  rank), clip rendering with word-by-word captions, hooks, thumbnails.
- Adaptive quality: clips are encoded at the size of the chosen quality (720×1280 or 1080×1920) and never at more
  frames than the source has — 2.2× faster than the previous always-1080 behaviour, measured.
- Five layouts: crop, blurred fill, zoom, smart (face-following via OpenCV Haar), gameplay with webcam detection.
- Captions: ASS karaoke with three styles, hook box, romanisation for Hindi/Urdu, optional translation.

**Live**
- Twitch/Kick/RTMP recording with live clipping, delayed review and audio alignment.

**Reliability**
- Bounded AI answers per call, truncation detection and a parameter ladder; a single network blip no longer switches
  the AI off; provider cooldowns are short for a route that blinked.
- Fair queues with a per-video render window (queue waits fell from ~15 minutes to ~1 minute, measured).
- ffmpeg filters and encoder capped per clip (41 % less CPU for the same output, measured).

**Product surface**
- Accounts, sessions, encrypted platform tokens, four posting targets, job/card UI, per-job trace log.

**Docs**
- `docs/PRODUCT-PLAN.md`, `docs/REPO-FORENSICS.md`, `docs/LEARN-CLIP-PIPELINES.md`, `docs/PIPELINE-COMPARISON.md`.
