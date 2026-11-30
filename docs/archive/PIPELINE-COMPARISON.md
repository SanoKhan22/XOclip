# How a 20-minute podcast becomes clips — XOclip, OpenShorts and SupoClip

> Archived reference. Current requirements and architecture are in the [XOclip PRD](../PRD.md).

A code-level trace of all three engines: what each one decodes, what each one asks a model,
which files and functions run, and how long each stage takes on the same machine.

Everything here was read from source, not from READMEs. Line numbers are anchors into the
three trees at the time of writing:

| Engine | Path | Version read |
|---|---|---|
| **XOclip** | `studio/` (this repository) | working tree |
| **OpenShorts** | `Alternatives/openshort_here/` | `be28b3b`, MIT |
| **SupoClip** | `Alternatives/supoclip_here/` | `29ca74f9`, SupoClip Noncommercial Source License |

`Alternatives/` is git-ignored (`.gitignore:35`) and read-only. Nothing was copied out of it.

---

## 1. The headline: no engine monitors every frame for clipping

All three choose clips from **text** — the word-timed transcript. Pixels are touched, but at
four very different granularities, and mostly *after* the clip has already been chosen.

| Engine | Pass over pixels | Decode resolution | When it runs | On by default? |
|---|---|---|---|---|
| **XOclip** | `quality.motion_map` → `static_ranges` (`studio/quality.py:32`, `:69`) | **every frame decoded**, reduced to 1 luma-delta number per **2 s** bucket → 600 numbers for 20 min | **before** clip selection | ❌ off (`XOCLIP_SKIP_STATIC=0`, `studio/config.py:135`) |
| **XOclip** | `facecam.detect` (`studio/facecam.py:329`) | **24 stills** spread through the video, 320×180 grey (`:34-35`) | once, only for `layout="gameplay"` | gameplay layout only |
| **XOclip** | `render._render_in` (`studio/render.py:322`) | real per-frame decode of the **clip range only** | render | always |
| **SupoClip** | `media/visual_suitability.py` — `STATIC_SAMPLE_FPS = 2.0`, 32×18 grey (`:26-28`) | **2 frames/s** of already-selected segments | **after** selection, before render | ✅ on |
| **SupoClip** | `media/reframing.py:223` — `sample_interval = min(0.5, duration / 10)` | 2 frames/s of the clip, to place the crop | render | always |
| **SupoClip** | `media/source_captions.py` — `SCAN_FPS` reader (`:572`), `STRIP_FPS` reader (`:630`) | own raw-video frame readers, grey / cropped strip | caption-band detection | when captions are in play |
| **OpenShorts** | `hook_grounding.py` `reground` (`:144`) | **3 stills** at 1024 px per clip | after render, before burning the hook | Gemini active + screencast layout |
| **OpenShorts** | `scene_detection` / `reframe_v2` MediaPipe at `DETECT_STRIDE = 4` (`main.py:432`) | every **4th** frame | reframe (GPU path for `prepare_scenes`) | render |
| **all three** | ASR | 16 kHz audio — no pixels at all | first | always |

### The asymmetry that matters

**SupoClip's pixel pass can only veto, never nominate.** Its own docstring says selection reads
the transcript, and the 2 fps check exists to reject a clip sitting on a broadcaster's
interruption card:

> "Leave out segments whose picture is one still frame (slate, card, black). Selection only
> reads the transcript, so a strong passage spoken over a 'footage unavailable' card would
> otherwise lead the results. When every segment is static (an audio podcast with cover art),
> all are kept."
> — `backend/src/services/video_service.py:858` (`_drop_static_segments`)

**XOclip is the only one whose pixel pass is shaped to run *before* selection** — but it ships
switched off, and all it produces is a flat luma number. From `studio/quality.py:1-15`:

> "Metric: mean absolute luma difference between consecutive frames (tblend=difference +
> signalstats). Measured on real captures: ad slate ~0.19, gameplay clip ~1.6 - 2.5. A flat
> 0-255 luma difference separates them with a wide margin, so no OCR, no reference image and no
> model is needed. The frames are read once for the whole video, and clips are then checked
> against that map."

**OpenShorts never scans the source for selection at all** — transcript only. Its pixel work is
(a) three frames per finished clip so a vision model can ground the hook text in what is
actually on screen, and (b) optional per-frame scene probabilities from TransNetV2, which is
GPU-only (`main.py:2475` returns `False` immediately without CUDA).

**There is no OCR, no object detection and no semantic vision anywhere in any of the three
selection paths.** Text in, text out.

---

## 2. The test case

A 20:00 YouTube link, 1920×1080, one or two speakers, one static camera. 1200 seconds.

Everything below assumes that input unless stated otherwise.

---

## 3. XOclip — `studio/jobs.py`

Entry point: `_run_job(job)` at `studio/jobs.py:535`. Queue: `_FairQueue` in `studio/job_queue.py`
(`:9-93`), worker `jobs._worker` (`:789`), started by `jobs.start()` (`:839`) with `config.JOB_WORKERS`
threads (`:843`), where `JOB_WORKERS = int(env("XOCLIP_JOB_WORKERS") or max(2, os.cpu_count() or 4))`
(`studio/config.py:184`).

| # | Stage | File:line | What happens |
|---|---|---|---|
| 1 | Accept | `jobs.py:561` | `stage="Getting the audio"`, `progress=0.03` |
| 2 | Probe | `jobs.py:570` | `media.info(url)` (`media.py:118`) → rejects channel/playlist (`:571`), `> MAX_VIDEO_HOURS` (`:573`, setting at `config.py:188`), live streams (`:575`) |
| 3 | **Audio first** | `jobs.py:586` | `media.download_audio` (`media.py:245`) — `format: "ba[ext=m4a]/ba/worst"`, ~15–25 MB. The full video downloads on a background `ThreadPoolExecutor(1)` created at `jobs.py:567` |
| 4 | Block plan | `jobs.py:583`, `:654-655` | `1200 > LONG_VIDEO (2400)`? no → `pieces = False`. `1200 > PROGRESSIVE_FROM (1200)`? **also no** — 20:00 sits exactly on the boundary, so **one block** |
| 5 | WAV | `media.extract_audio` (`media.py:310`) | `ffmpeg … -vn -ac 1 -ar 16000 -af aresample=async=1:first_pts=0 -c:a pcm_s16le` |
| 6 | Loudness | `media.loudness_per_second` (`media.py:323`) | numpy RMS per second — 0.2 s, feeds the `(LOUD)` flags in the prompt |
| 7 | **ASR** | `transcribe.transcribe` (`transcribe.py:276`) | Parakeet 0.6b int8 via sherpa-onnx. `_chunks` (`:194`) cuts speech at the quietest point in each 12–24 s slot; silent chunks skipped at RMS < 0.003 |
| 8 | Word clean-up | `transcribe.py:339-345` | each word ends at the next word's start, capped 0.08–0.6 s |
| 9 | Static pre-pass | `jobs.py:701` | `quality.static_ranges` — **only if `XOCLIP_SKIP_STATIC=1`**; here it is skipped |
| 10 | Prompt lines | `brain.make_lines` (`brain.py:153`) | flush on gap > 0.7 s, span > 10 s, or punctuation with ≥4 words |
| 11 | **Selection** | `brain.find_clips` (`brain.py:273`) called at `jobs.py:727` | `WINDOW_SEC, OVERLAP_SEC = 15*60, 60` (`brain.py:12`) → **2 windows** (0–900, 840–1200). `per_window = max(2, min(8, ceil(6*1.5/2)+1)) = 6`. **One `ask_ai` per window, no schema, no rerank** (`brain.py:294`) |
| 12 | Pick | `brain.py:303-312` | sort by `-score` → `_snap` to sentence edges (`:218`) → drop `< min_len` → skip if `> 0.3 * (e-s)` overlaps a better one (`_overlaps`, `:149`) → `_tidy` (`:121`) → truncate to `max_clips` |
| 13 | Clip records | `jobs.py:745-748`, submitted to the render pool at `:758` | `clip01…`, `status="queued"`, then `job["done_blocks"] = bi + 1` (`:760`) |
| 14 | Re-transcribe window | `jobs.py:640-646` | YouTube English only: re-runs ASR on `[start-1.5, end+1.5]` for exact words |
| 15 | Caption words | `jobs._caption_words` (`jobs.py:391`) | `brain.english_captions` → `roman.words`, cached under `fixed_for` |
| 16 | **Render** | `render.render_clip` (`render.py:293`) → `_render_in` (`:322`) | see §3.2 |
| 17 | Finish | `jobs.py:762-786` | `_wait_for_clips` (`:415`), merge exact words into `words.json` (`:765-769`), `status="done"` (`:778`) |

### 3.1 Concurrency and limits inside XOclip

| Knob | Value | Where |
|---|---|---|
| Job workers | `max(2, cpu_count)` | `config.py:184`, `jobs.py:843` |
| Concurrent renders | `2 if cpus < 8 else min(6, cpus // 6)` | `jobs.py:652` |
| ASR threads per model copy | `4` when ≥8 cores, else `max(2, cpus-2)` | `transcribe.py:22` |
| ASR model copies | `cpus // THREADS` when ≥8 cores, else 1 | `transcribe.py:23` |
| ASR pieces decoded together | `1` (env `XOCLIP_ASR_BATCH`) — measured no faster on CPU | `transcribe.py:214` |
| One clip's max render time | `CLIP_MINUTES = 15` (env `XOCLIP_CLIP_MINUTES`) | `jobs.py:412`, enforced `:428` |
| One ffmpeg encode's timeout | `RENDER_SECONDS = 600` | `render.py:290` |
| Block size for long videos | `BLOCK = 10 * 60` | `jobs.py:503` |
| Progressive-output threshold | `PROGRESSIVE_FROM = 20 * 60` | `jobs.py:504` |
| Above this, fetch only clip pieces | `LONG_VIDEO = 40 * 60` | `jobs.py:456` |
| Selector overlap handling | Same payoff lines are deduplicated; distinct overlapping payoffs may remain | `studio/selection/recorded.py:204-205`, `:300-304` |

**On exactly 8 cores the render pool is 1** — `2 if cpus < 8` is false and `min(6, 8 // 6)` is
1. You get 2 concurrent renders at 12 cores and 4 at 24.

**The 20:00 edge.** `step = BLOCK * 16000 if span > PROGRESSIVE_FROM else hi - lo`
(`jobs.py:654`). A 20:00 video is exactly 1200 s and `1200 > 1200` is false, so it produces one
block and never pipelines. At 20:01 it produces two 10-minute blocks and clip 1 renders while
block 2 is still being transcribed — the `ahead` prefetcher (`jobs.py:685`) exists precisely
for that ("the AI is a wait on the network, the transcript is work on this machine").

### 3.2 XOclip's render command, in full

From `_render_in` (`render.py:322-354`):

```
ffmpeg -y -v error -ss {start} -t {end-start} -i {src}
  -filter_complex {layout filters}[v0]ass={name}.ass:fontsdir=f[v]
  -map "[v]" -map 0:a:0
  -af loudnorm=I=-14:TP=-1.5:LRA=11
  -c:a aac -b:a 160k -ar 48000 -movflags +faststart
  {encoder}
  {name}.mp4
```

- Seek is **before** `-i`, so ffmpeg jumps rather than decodes from zero.
- `geometry()` (`render.py:112`) picks where the picture, hook and captions sit in 1080×1920;
  a source already vertical or square is forced to `crop` — "nothing to gain from a blurred
  fill".
- `_filter()` (`render.py:235`) builds the layout chain: `gameplay` + a detected facecam gives
  either a `vstack` split (`facecam_mode="split"`) or a picture-in-picture corner overlay.
- `build_ass()` (`render.py:159`) writes the karaoke captions; `_hook_events()`
  (`render.py:128`) balances a one- or two-line hook by minimising
  `max(f.width(left), f.width(right))` over every split point, then downscales the font so the
  widest line fits.
- Encoder ladder: one `h264_qsv` attempt (`nv12 -global_quality 23 -preset fast`), then
  `libx264 -crf 21 -preset veryfast`. A failed QSV attempt sets the module-level `_qsv_ok =
  False`, so **CPU-only machines pay for exactly one failed attempt across the whole process
  lifetime**, not one per clip.
- Everything happens in a `tempfile.mkdtemp(prefix="pk")` and is moved into place afterwards,
  because Windows cannot open a path over 260 characters for the caption filter (`AGENTS.md`,
  `render.py`).
- Cover frame at `cover_t = min(1.2, (end - start) / 2)`, `-frames:v 1 -q:v 3`.

### 3.3 Current recorded-video selector

New video jobs set `selection_version=1` (`jobs.py:278`) and use
`studio/selection/recorded.py`; the older `brain.find_clips` branch remains for jobs without
that marker. The current selector is transcript-led, with a bounded AI proposal pass followed
by a review pass:

- `windows()` partitions transcript lines into sections sized at `max(90, 1.5 × max_len)`;
  discovery sees nearby context and proposes at most two moments per section
  (`recorded.py:66-73`, `:158-176`). Two discovery requests can run at once (`:178-188`).
- The review pass checks the opening, clarity, and payoff, and returns a 0–100 score. It can
  revise transcript line boundaries and add the clip copy (`:207-226`). This is a model
  judgment, not a score calculated from measured view counts.
- XOclip validates returned line IDs and clip length, snaps to speech boundaries, can reject a
  clip mostly inside a static range, and drops scores below 70 (`:228-257`).
- Same-payoff cuts are deduplicated. Auto keeps the first `ceil(source_seconds / 120)` accepted
  candidates and requires 85+ for additional candidates; the total is capped at 20
  (`:274-309`). Auto does not guarantee a minimum count. When AI selection is unavailable,
  already approved candidates are preserved; if there are none, selection falls back to
  loudness (`:312-340`).
- Requests have output-token budgets and record their duration, token count, and failures in
  `selection.json` (`:100-139`). This supports explaining low clip counts and locating slow AI
  calls after a job.

The older `brain.find_clips` path still uses 15-minute overlapping windows, scalar scores, and
overlap filtering (`brain.py:334-375`). It is not the path for newly created video jobs.

No face-aware crop is used unless the layout is `gameplay`; that detection uses 24 stills.

---

## 4. OpenShorts — `main.py`

| # | Stage | File:line | What happens |
|---|---|---|---|
| 1 | Download + ASR in parallel | `download_youtube_video` (`:1075`) with an `on_audio` callback | audio is handed to transcription while the 720p video is still downloading (comment at `:1164`; audio handed straight to early transcription via `_early_work`, `:3260-3268`) |
| 2 | Duration | `main.py:1348` — `on_audio(path, info.get('duration'))` | yt-dlp's own `info['duration']` is passed to the early worker, so no separate probe is needed for the URL path; `_duration_of` (`:744`) wraps `ffprobe -show_entries format=duration` for local files |
| 3 | **ASR** | `transcribe_video` (`:2569`) → `transcribe_media` (`:2588`) | `TRANSCRIBE_BACKEND="whisper"` (default) or `"parakeet"` (`PARAKEET_MODEL_ID = "nemo-parakeet-tdt-0.6b-v3"`, `transcribe_backends.py:42`); Parakeet auto-falls back to whisper outside its 25 European languages or when it yields no usable words. On a GPU the call takes a **host-wide flock slot** (`ASR_HOST_SLOTS = 2`, `:63`); the docstring is explicit that "CPU whisper stays ungated (CTranslate2 models are thread-safe and that matches the old behavior)" — so on this CPU-only box the slots do nothing |
| 4 | Windows | `build_transcript_windows` (`clip_selection.py:357`) | 90 s windows (or `max(90, 1.5 × max_secs)`), 30 s overlap, **snapped to speech-segment boundaries** so no sentence is cut in half → ~20 windows for 20 min |
| 5 | **Pass 1 — score** | `get_viral_clips` (`:2699`), loop at `:2779` | `score_batches(windows, 8)` for Gemini (`score_batch_size`, `:2687`: 8 for Gemini, 3 for an OpenAI-compatible server) → **3 calls** |
| 6 | **Shortlist** | `main.py:2786-2787` | `scored.sort(key=score, reverse=True)` then `scored[:target]` — a **global** top-N, not per batch. `target = shortlist_target(1200) = max(3, min(10, 1200//90 + 2))` = **10** (`clip_selection.py:116`). Falls back to `windows[:target]` if scoring returned nothing (`:2789-2790`); `twitch_signals.promote_hot_windows` then injects live-viewer hits (`:2792-2798`) |
| 7 | **Pass 2 — detail** | `:2800+`, `detail_plan` (`clip_selection.py:155`) | 10 ≤ `DETAIL_GROUP` (10, `clip_selection.py:77`) → **1 call** for the whole shortlist |
| 8 | Trim + snap | `trim_to_best` (`clip_selection.py:240`), called `:2856` after `dedupe_overlapping` at `:2868` | word-boundary snap, p90 0.4–0.5 s |
| 9 | Layout choice | `main.py:3344` | one Gemini call per **source video**, not per clip: "Layout choice is per SOURCE video, not per clip: one upload and one call" |
| 10 | Scenes | `prepare_scenes` (`:2475`, called `:3341`) | TransNetV2 per-frame probabilities over the whole source, GPU only. `SCENE_ENGINE` `transnetv2` \| `pyscenedetect`, `PREPARE_SCENES_MAX_MINUTES = 45` |
| 11 | Per clip: cut | `cut_clip` (`ffmpeg_utils.py:495`) | re-encode, and it **raises with ffmpeg's own stderr** on failure — the docstring documents three prod clips lost to a swallowed stderr |
| 12 | Reframe | `render_clip` (`:1990`) → `process_video_to_vertical` (`:2139`) → `reframe_v2.render` | v2 engine: analyse downscaled, decide the crop per scene, then drive a native-resolution encode with `sendcmd` keyframes (`reframe_v2.py:81`). MediaPipe at `DETECT_STRIDE = 4` (`main.py:432`). v1 frame-loop fallback if v2 throws |
| 13 | Hook grounding | `hook_grounding.reground` (`hook_grounding.py:144`), called `:3549` after `wanted()` at `:3548` | 3 × 1024 px frames + clip transcript → Gemini, only if `wanted()` (`:61`) and the layout is in `SCREEN_LAYOUTS = {"screencast","wide","inset"}` (`:27`). Rewrites hook *and* title from what is on screen |
| 14 | Hook burn | `add_hook_to_video` (`hooks.py:485`), `_auto_place` (`:432`) | separate pass; placement scored by `hook_placement.py` (`TOP_MARGIN=0.06`, `BOTTOM_UI=0.80`) and never on a face |
| 15 | Captions | last layer, on top of whichever file is current; `pro_clip` (`:1921`) may replace the base at `:3553` |

### 4.1 The layer order OpenShorts commits to

`:3527-3531` spells it out, and it is the cleanest of the three:

> "the canonical reframe stays CLEAN, the hook is a derived hooked_ file, captions go last on
> top of whichever is current, and on the free plan the served file is a wm_ copy"

That means the un-hooked, un-captioned reframe is always recoverable, so a re-render only
re-runs the cheap top layers.

### 4.2 The two prompts, verbatim

`SCORE_PROMPT_TEMPLATE` (`gemini_worker.py:254-291`):

> "Score EVERY window in this batch: exactly one entry per input window, with the id you were
> given. Do not drop the weak ones — say they are weak."
> "reserve 70+ for the ones that pass the test below, and put weak filler, housekeeping,
> outros, rambling transitions and low-signal padding under 30 even when the topic is
> interesting."
> "**THE 2-SECOND TEST is the main criterion:** would the first 2 seconds of this moment force
> a cold viewer (no context) to keep watching?"

`DETAIL_PROMPT_TEMPLATE` (`gemini_worker.py:296-381`):

> "THE 2-SECOND RULE", "STANDS ALONE" (`:312-317`), a five-pattern "HOOK PLAYBOOK"
> (`:330-336`), "ABOUT THIS MOMENT, NOT THE VIDEO" (`:337-341`), and the boundary rule: "Fix
> this by moving the START earlier, never by cutting the ending short".

The docstring of `score_batches` (`clip_selection.py:192`) records why pass 1 changed shape: a
per-batch cap of 3 made the shortlist ceiling `3 * n_batches`, so "measured 22-sep-2026 on a
9:10 source, 9 windows batched 8 + 1 returned 3 + 1 = 4 windows against a target of 8", and
"Every source under ~30 minutes was starved the same way".

`length_floor` (`clip_selection.py:100`) is `0` for anything that would give six clips or
fewer (`n > 6` guard), which is why a 20-minute source uses the fixed band rather than the
per-300-seconds floor.

---

## 5. SupoClip — `backend/src/services/video_service.py`

| # | Stage | File:line | What happens |
|---|---|---|---|
| 1 | Queue | `workers/tasks.py:20` `process_video_task`, `max_jobs = 4` (`:463`), `job_timeout = 10800` (`:459`) | arq worker over Redis + Postgres |
| 2 | **Download** | `process_video_complete` (`:2107`) → "Step 1: Get video path (download or use existing)" (`:2182`) → `download_video` (`:1225`) | `ByteBudget(2_000_000_000)` (`:1250`, again `:2191`). Downloads **sections** first and falls back to the whole file (`:1274-1281`). `progress_callback(10, "Downloading video...", "processing")` |
| 3 | **ASR** | `processing_mode == "fast"` + AssemblyAI check (`:1359`) | cloud upload + poll. `whisper` / `soniox` / `youtube_captions` are alternatives (`config.py:595-599`); `whisper_model` defaults to `base` (`config.py:25`) |
| 4 | Analyse | `analyze_transcript` (`:1369`) → `get_most_relevant_parts_by_transcript` (`ai.py:1946`) | `ANALYSIS_WINDOW_SECONDS = 720`, `ANALYSIS_WINDOW_OVERLAP_SECONDS = 120`, step 600 (`ai.py:43-44`, `:1478`) → **2 windows**; `ANALYSIS_WINDOW_CONCURRENCY = 3` (`:46`) so both run in parallel (`ai.py:1987-1989`) |
| 5 | **Rerank** | `rerank_candidates` (`ai.py:1676`), invoked `ai.py:2006` | one comparative call: "Each one was scored in isolation, so those scores are not comparable… produce one calibrated, best-first ranking" (`candidate_rerank_system_prompt`, `:634-650`). On error the first-pass order is kept: "Candidate rerank failed (%s); keeping first-pass order" (`ai.py:1699-1702`, `return candidates` at `:1703`) |
| 6 | Dedupe | `dedupe_overlapping_segments` (`ai.py:1570`), `CANDIDATE_DEDUPE_OVERLAP_RATIO = 1/3` (`:54`) | near-duplicates removed **before** rerank, so the rerank sees distinct candidates |
| 7 | Segment hygiene | `_validate_segments` (`ai.py:1808`) drops <3-word segments; `_refine_segment_openings` (`video_service.py:771`, penalty `OPENING_HOOK_PENALTY = 10` at `backend/src/clip_openings.py:37`) is **−10 hook score** when a clip opens mid-thought | comment: a "grabs attention" hook drops to "decent but weak" |
| 8 | Edge review | `apply_edge_review` (`media/sentence_bounds.py:549`) imported and called in `video_service.py:704`; max 24 candidates (`EDGE_REVIEW_MAX_CLIPS = 24`, `:614`) | a **second, different model**: `clip_edge_llm` defaults to an Anthropic model when a key exists (`config.py:424-426`), gated by `CLIP_EDGE_REVIEW` default True (`:420`) |
| 9 | **Static veto** | `_drop_static_segments` (`video_service.py:858`) → `segment_static_fraction` (`visual_suitability.py:110`) | see §5.1 |
| 10 | **Render** | `create_clips_with_transitions` (`video_service.py:1542`) → `video_utils.py:1717` → `create_clips_from_segments` (`video_utils.py:1455-1468`) | plain `for i, segment in enumerate(segments)` loop, **sequential**. Transitions are explicitly disabled for standalone exports; `max_clip_seconds = 60.0` |
| 11 | Crop | `detect_optimal_crop_region` (`media/reframing.py:71`) | faces sampled every 0.5 s (`:223`), weighted by `area * confidence` (`:96-107`), slight upward bias (`:113`), centre-crop fallback "Using center crop (no faces detected)" (`:150`) |
| 12 | Captions + hook | ASS burn, `burned_hook_title(clip)` (`clip_service.py:1620`, `:1756`) | `clip_service.py` contains **no ffmpeg/crop/reframe code at all** — rendering lives in `media/render_ranges.py` and `video_utils` |

### 5.1 SupoClip's static detector, constants and all

From `media/visual_suitability.py`:

| Constant | Value | Line |
|---|---|---|
| `STATIC_SAMPLE_FPS` | `2.0` | `:26` |
| `STATIC_SAMPLE_WIDTH` | `32` | `:27` |
| `STATIC_SAMPLE_HEIGHT` | `18` | `:28` |
| `STATIC_PIXEL_DELTA` | `12` | `:35` |
| `STATIC_CHANGED_PIXEL_RATIO` | `0.05` | `:36` |
| `STATIC_SEGMENT_MIN_FRACTION` | `0.8` | `:38` |
| `STATIC_MIN_SAMPLED_FRAMES` | `6` | `:39` |
| `STATIC_FACE_FRAME_WIDTH` | `640` | `:46` |
| `STATIC_FACE_MIN_WIDTH_RATIO` | `0.03` | `:47` |
| `STATIC_FACE_MIN_SCORE` | `0.8` | `:48` |
| `STATIC_FACE_SAMPLES` | `3` | `:49` |

Docstring, verbatim: "Frames are sampled at 2 fps and 32x18 grey, so a 60 s segment is about
70 KB of pixels" and "a static segment is only rejected when its held picture shows no face".

The measured separator is the **static run fraction** — the share of sampled frames that hold
one picture — not the pixel delta. From the comment block at `:29-34`: "the rendered
interruption card scores 0.84-1.0 even with the renderer's slow punch-in on top, while
podcasts, news, gameplay, cooking and 3Blue1Brown animation stay at or below 0.6 over any
20 s window". Threshold: `STATIC_SEGMENT_MIN_FRACTION = 0.8`.

And the face check is what stops it eating legitimate footage — from the same docstring
(`:13-17`): "A still picture is not always unusable: a news anchor or presenter standing in
front of a fixed backdrop barely moves at this resolution (the 2026-10 tagesschau 'Endlager'
clip scores 1.0, the same as the interruption card). So a static segment is only rejected
when its held picture shows no face."

### 5.2 SupoClip's ranking model, in numbers

`ViralityAnalysis` (`ai.py:167-204`) carries **four 0–25 subscores** defaulting to 15 each,
total default 60. `IDEAL_CLIP_MIN/MAX_SECONDS = 25/50` (`:34-35`),
`MIN/MAX_ACCEPTED_CLIP_SECONDS = 15/60` (`:36-37`), `MIN_FINAL_CLIPS = 5`,
`MAX_FINAL_CLIPS = 20` (`:63-64`).

The retain-extra trick at `ai.py:2015`: candidates are kept up to
`min(24, limit * 2)` while picture suitability runs, so "No extra model call is needed when a
slate is rejected" — the next-best candidate slides in without asking the model again.

### 5.3 SupoClip's own frame readers

Distinct from the static detector, `media/source_captions.py` decodes the video itself:

- `SCAN_FPS` raw-video scan: `-vf fps={SCAN_FPS},scale={out_w}:{out_h}` `-pix_fmt bgr24 -f
  rawvideo` (`:572`)
- `STRIP_FPS` subtitle-strip reader with `crop=…,format=gray` (`:630`)
- `fps={rate:.9f},scale=540:960,format=gray` (`:169`)
- `_frame_at(capture, seconds)` (`:344`), `probe = cv2.VideoCapture(...)` (`:561`, `:616`,
  `:727`)
- consumers: `presence_intervals` (`:932`), `cropped_intervals` (`:788`), `cut_intervals`
  (`:816`)

So SupoClip's heaviest per-frame work is in **crop placement and caption-band detection**, never
in clip selection.

---

## 6. Time — same hardware, same constraints

**The constraint set: 8 CPU cores, 16 GB RAM, no GPU.** Every number is wall-clock for the
whole job, from first byte to last clip.

| Stage | XOclip | OpenShorts | SupoClip |
|---|---|---|---|
| Download | audio 15–25 s; video overlaps | 60–120 s (720p); audio overlaps | 60–120 s (section download) |
| **ASR** | **~90 s** (1,200 s ÷ ~13× real time, 2 model copies) | **~240–600 s** (faster-whisper int8, 2–5× RT; `ASR_HOST_SLOTS` buys no speed on CPU) | **~120–240 s, network** — 30–60 s upload + server-side ~30× RT + polling. **Zero local CPU** |
| Chunking | instant | instant | instant |
| **LLM** | **2 calls**, ~25 s | **4 calls** (3 score + 1 detail), ~40 s | **2 parallel + 1 rerank + 1 edge**, ~90–120 s; the edge pass is a frontier model |
| Pixel pass | 0 s (off by default); if on, ~60 s single ffmpeg pass | 0 s for selection; 3 frames/clip later | ~20–40 s (2 fps decode of selected segments only) |
| Dedupe/snap | in-memory | in-memory | in-memory |
| **Render** | **6 clips × ~40 s, 1–2 at a time → ~240 s** | 6 × (cut + reframe + hook + captions), ~60–100 s each, parallel ffmpeg → ~300–500 s | 8 clips × ~70–90 s, **sequential** → ~550–700 s |
| **Total** | **≈ 6–7 min** | **≈ 11–14 min** | **≈ 15–18 min** |

Order of finishing: **XOclip → OpenShorts → SupoClip.** Order of hook quality is roughly the
reverse.

### 6.1 Why the same CPU produces that spread

- **XOclip's ASR is the only local one that is genuinely fast on CPU.** Parakeet 0.6b int8
  through sherpa-onnx runs at ~10× real time on 4 cores (`DEPLOY.md:13-14`), and
  `transcribe.py:22-23` splits the machine into 2 copies × 4 threads on 8 cores — with the
  comment "Several copies of the speech model, each on a few cores, instead of one copy on all
  of them… On a small machine (under 8 cores) this is still a single copy". There is **no
  torch anywhere in XOclip** — nothing to load or pin.
- **OpenShorts pays for Torch twice**: faster-whisper for ASR, then MediaPipe inside
  `reframe_v2`. `prepare_scenes` (`main.py:2475`) returns `False` immediately without CUDA, so
  the scene model silently degrades to per-clip inference inside every render — the exact cost
  the pre-pass exists to avoid.
- **SupoClip's ASR is not on your CPU at all.** AssemblyAI bills per minute, so it is the
  cheapest *local* stage and the most expensive *invoice*. Its cost is concentrated in a
  **second LLM vendor** (edge review) and in `create_clips_from_segments`'s sequential ffmpeg
  loop.
- **XOclip is the only one that can start rendering before everything is scored** — but only
  above 20:00, per the `PROGRESSIVE_FROM` edge in §3.1.

### 6.2 How to reproduce these numbers

They are estimates from the code's own constants and documented measurements, not a
benchmark run. To measure for real:

```bash
# XOclip, with a stopwatch on each stage
python -m studio.server            # then read `took` in the job JSON
```

The job record stores `took=round(time.time() - t0)` at `jobs.py:778`, and `creators.log` writes
"Video finished with N clips in Ns" at `jobs.py:786`. For the other two, `⏱️ Reframe v2 total` is
already printed by `main.py:2151-2159`, and SupoClip logs "AI analysis complete: N segments
found" and per-segment timings in `create_clips_from_segments`.

---

## 7. The honest summary

| | XOclip | OpenShorts | SupoClip |
|---|---|---|---|
| Finds clips from | text | text (+ 3 frames for the hook) | text (+ 2 fps static veto) |
| Monitors every frame? | **decodes all, keeps 1 number / 2 s**, and it is **off** | no | no |
| Hook selection | one call per 15-min window, scalar score, no rerank | 2-pass score → detail, no rerank | 2-pass + **comparative rerank** + **edge review on a second model** |
| Boundary handling | `_snap` to sentence edges | snap to word boundaries, p90 0.4–0.5 s | category-specific boundary-failure taxonomy + `_refine_segment_openings` −10 |
| CPU time, 20-min podcast | **~6 min** | ~12 min | ~16 min (+ API bill) |
| Marginal cost per video | **€0** (fully offline via `ollama`/`custom`) | €0 with a local LLM | AssemblyAI + two LLM vendors |
| Licence | own | **MIT** | Noncommercial Source License |

**The takeaway:** XOclip wins on throughput and cost by *not* doing the work the other two do.
If you want SupoClip-grade hooks inside XOclip, the cheapest honest step is a second pass over
just the top candidates — the same shape as `rerank_candidates` (`supoclip ai.py:1676`), which is
also the piece XOclip currently has no equivalent of anywhere in `studio/brain.py`.

If any of that is ported, take it from **OpenShorts (MIT)**, never from SupoClip
(non-commercial) or Postiz (AGPL).

---

## 8. File index — every file cited above

### XOclip

| File | Lines | Role here |
|---|---|---|
| `studio/jobs.py` | 846 | Orchestrator: ingest, blocks, ASR calls, selection, render fan-out, fair queue |
| `studio/transcribe.py` | 346 | Parakeet int8 via sherpa-onnx; chunking, model pool, remote ASR |
| `studio/brain.py` | 624 | Prompts and the clip-finding loop; windowing and snapping |
| `studio/render.py` | 355 | ffmpeg command, layouts, ASS captions, encoder ladder |
| `studio/quality.py` | 98 | The full-decode luma pass (off by default) |
| `studio/facecam.py` | 367 | 24-frame webcam locator for the `gameplay` layout |
| `studio/media.py` | 330 | yt-dlp, probe, audio extraction, loudness |
| `studio/config.py` | 262 | Every `XOCLIP_*` setting |
| `studio/ai.py` | 443 | The only code that talks to an AI service |
| `studio/live/` | 1,035 | Live clipping, two-judge agreement gating (`session.py` 658, `__init__.py` 211, `review.py` 72, `source.py` 52, `clip_audio.py` 42) |

### OpenShorts

| File | Role here |
|---|---|
| `main.py` | Job spine: download, transcribe, select, cut, reframe, hook, captions |
| `clip_selection.py` | Windows, shortlist target, detail plan, batching, trim |
| `gemini_worker.py` | The score and detail prompts |
| `reframe_v2.py` | Analyse-small / encode-large crop engine, `sendcmd` keyframes |
| `ffmpeg_utils.py` | `cut_clip`, with the stderr-not-swallowed retry rationale |
| `hook_grounding.py` | 3 × 1024 px vision call that rewrites hook and title |
| `hooks.py`, `hook_placement.py` | Drawing the hook; placing it off faces |
| `transcribe_backends.py` | Whisper / Parakeet backends, host-wide ASR slots |

### SupoClip

| File | Role here |
|---|---|
| `backend/src/services/video_service.py` | Job spine, static veto, opening refinement, edge review |
| `backend/src/ai.py` | Windowing, `ViralityAnalysis`, rerank, dedupe, validation |
| `backend/src/video_utils.py` | `create_clips_from_segments` — the sequential render loop |
| `backend/src/media/reframing.py` | Face sampling every 0.5 s, crop choice |
| `backend/src/media/visual_suitability.py` | 2 fps / 32×18 static detector |
| `backend/src/media/source_captions.py` | Its own raw-video frame readers |
| `backend/src/clip_openings.py` | `OPENING_HOOK_PENALTY = 10` |
| `backend/src/config.py` | Providers, models, edge-review defaults |
| `backend/src/workers/tasks.py` | arq worker: 4 jobs, 3-hour timeout |
