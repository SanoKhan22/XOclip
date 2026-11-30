# How seven local projects handle a 15-minute video

Scope: recorded video, snapshots in this workspace, 29 November 2026. “OpenShorts” means the project in openshort_here. For a speech-led source, selection, transcription and rendering are three different jobs. A tool can return timestamps quickly while doing none of the work needed to produce a downloadable, captioned MP4.

## Inventory and storage

Tracked MB below is the sum of uncompressed Git blob lengths at HEAD, in decimal MB, including tracked assets. Working-directory sizes include history and local files. Image sizes are local Docker listings for the indicated component, not whole-stack requirements; shared layers must not be added blindly. Model weights and working media are additional.

| Project | Revision | Tracked files / MB | Checkout on disk | Product / license file |
|---|---|---:|---:|---|
| XOclip | 6292e83 + local changes | 123 / 2.25 | studio 2.4 MiB + web 1.0 MiB, excluding data | Live and recorded clipping; MIT |
| OpenShorts | be28b3b | 561 / 94.87 | 194 MiB | Full clip application; MIT |
| SupoClip | 29ca74f9 | 2,425 / 168.75 | 698 MiB | Full clipping/creator platform; custom noncommercial source license |
| ClipsAI | 8e73c8a | 93 / 11.99 | 22 MiB | Python clipping and reframing library; MIT |
| AutoClipper | 6d02eb9 | 19 / 0.015 | 344 KiB | Prototype for channel/chat-triggered clipping; no top-level license found |
| Postiz | ad57f595 | 1,062 / 19.26 | 91 MiB | Publishing platform with a managed clipping workflow; AGPL-3.0 |
| TryPost | 6a9ea8d | 4,266 / 42.94 | 78 MiB | Publishing/scheduling platform; AGPL-3.0 |

The local XOclip image lists 1.78 GB, plus 631 MiB in its model directory. One local OpenShorts backend image lists 5.89 GB and its frontend 391 MB. The downloaded faster-whisper small directory for the timing experiment occupied 464 MiB. SupoClip's .git directory alone occupies about 530 MiB. None of these source-tree sizes measures peak RAM, and cloud speech/model weights are outside the local footprint.

## XOclip

* **Ingest and ASR.** On a local file the job probes and extracts mono 16 kHz audio. On a supported URL it can start fetching video alongside audio; usable YouTube words can bypass whole-source ASR. Track choice and language validation matter on multilingual sources. Local ASR uses Parakeet 0.6B v2 int8 with sherpa-onnx, breaks audio near quiet points, skips silence, and produces timed words. English YouTube-based picks can get an additional clip-local ASR pass for the burned captions. A remote speech worker is optional.
* **Selection.** At 900 seconds the default job fits one transcription block, but the modern selector still examines many shorter transcript sections. With a 60-second clip maximum, it assigns possible starts to roughly 90-second sections and reads surrounding lines for setup and endings. Several sections can share a prompt. Up to two discovery/review calls can overlap; six candidates fit a review batch. Reviews use transcript line IDs, four scores (opener, standalone clarity, payoff, energy), duration bounds and a final boundary snap. Strong picks start at 70; 55–69 can fill a shortfall after recovery. Same-payoff alternatives are deduplicated, finalists can be reranked, and Auto tops out at 20. Fifteen minutes does not guarantee a particular yield.
* **Loudness and vision.** Per-second audio level flags supply context and an explicitly degraded fallback when AI is unavailable. The recorded speech selector does not need a face scan to nominate a moment. Optional static detection checks motion; Smart Frame samples selected landscape clips at 2 fps and 320 px width, follows a likely face or motion, and smooths the crop. Gameplay webcam placement is a separate layout. The default blur layout avoids that tracking cost.
* **Output and scheduling.** Timed words become ASS caption events; FFmpeg burns the captions and heading, normalizes audio, and exports an MP4 and cover. QSV is attempted where usable, with software x264 fallback. Per-user round robin allocates job/render starts. ASR copies, render workers, and encoder/filter threads are different concurrency levels. The checked code places the FFmpeg thread option on the input side; that alone does not bound the output encoder. Deployment includes app, PostgreSQL and optional Caddy, or a local single-app install. The in-process fair queue is per app instance.
* **Inspect:** studio/jobs.py (_run_job, _caption_words), studio/selection/recorded.py (windows, select, shortlist), studio/transcribe.py, studio/reframe.py, studio/quality.py, studio/render.py, studio/job_queue.py, docker-compose.yml. The old comparison's 15-minute prompt and quota arithmetic describe the legacy path.

## OpenShorts

* **ASR.** Local-file or URL input. For eligible URL jobs, early audio can start ASR while the remaining media downloads. The installed alternative defaults to faster-whisper small, CPU int8 on this host. Parakeet is an alternative. The GPU host-slot gate and CPU backend have different concurrency behavior.
* **Finding moments.** For speech, transcript windows default to 90 seconds or 1.5 times the clip maximum, with roughly 30 seconds overlap and boundaries adjusted to speech. At 90/30, 900 seconds of continuous speech gives about 15 windows before boundary adjustments. It batches quick scores (normally eight per Gemini request or three for the compatible text backend), shortlists globally, and gives groups of up to ten windows a more expensive detail review. It snaps to words, trims overlap, and can recover missed picks. Viewer-created Twitch clips can promote candidates. There is also a vision selection path for footage without usable speech; the older comparison's blanket transcript-only claim misses this.
* **Vision, captions and cost.** Optional GPU scene preparation can use TransNetV2; its whole-source prepass has a duration/device gate. Reframing, face/speaker analysis, crop trajectory, hook placement and word-level captions can consume more work than the text review. One detection path samples every fourth frame. Qualifying screen layouts can use three frames to check whether the proposed hook fits the picture. Some exports have separate cut, reframe, hook and caption work; some paths combine overlays. Loudness is not the main speech-window ranking input.
* **Workers.** Base Compose declares backend, frontend and renderer; other manifests support remote workers. One job's clip pool defaults to six, capped at the number of selected clips; best-first submission improves time to first useful output. This is different from a server-wide six-encode limit. A CPU laptop should not inherit a GPU-host benchmark as a speed promise.
* **Inspect:** Alternatives/openshort_here/{main.py,clip_selection.py,transcribe_backends.py,reframe_v2.py,hook_grounding.py,worker.py,docker-compose.yml}. In main.py inspect get_viral_clips, prepare_scenes and the final ThreadPoolExecutor.

## SupoClip

* **Ingest and ASR.** The video service can use an existing file, fetch sections or fetch a whole source. Transcription depends on configuration: AssemblyAI in an eligible fast path, or alternative backends such as Whisper, Soniox or YouTube captions. The local Whisper config has a base-model default. Cloud ASR makes provider latency, transfer, rate limits and cost part of the result even on identical client hardware.
* **Important 15-minute boundary.** build_analysis_windows keeps a transcript whose last timed line ends at or before **900 seconds** in one analysis window. For longer transcripts, nominal windows are 720 seconds with 120 seconds overlap, short tails can merge, and up to three analysis windows can run concurrently. A 20-minute analysis count cannot be scaled down linearly.
* **Selection.** Model proposals go through duration/word checks, time-overlap suppression (one-third threshold), comparative reranking and opening refinement. An optional edge review can use a separate model to correct cuts. A strong transcript over a slate can be rejected after selection. No primary loudness-ranker requirement in this path.
* **Rendering.** Static-screen sampling uses low-resolution grayscale frames at 2 fps. When every candidate is static the filter can preserve the set (e.g. a podcast cover). Reframing estimates face position from sampled frames, weighted by area and confidence; center crop is a fallback. Source-caption detection and ASS overlays can add passes. The examined standalone export function iterates segments in order. Other concurrent jobs may still render on the machine.
* **Workers/deployment.** Redis-backed ARQ, PostgreSQL, frontend/backend, general worker, AI and cron worker roles; other Compose services include MCP, bgutil and observability. General worker max_jobs=4 and AI worker max_jobs=16 describe separate workloads; neither means 16 simultaneous x264 exports. The host tracking code supports draining workers.
* **Inspect:** Alternatives/supoclip_here/backend/src/{ai.py,video_utils.py,services/video_service.py,media/reframing.py,media/visual_suitability.py,media/sentence_bounds.py,workers/tasks.py,workers/ai_worker.py,workers/host_jobs.py}.

## ClipsAI

* A library caller supplies a file, calls Transcriber, passes the transcript into ClipFinder, chooses a span, and invokes media editing. WhisperX defaults to tiny on CPU and large-v2 with CUDA; first it transcribes, then loads a language-specific alignment model to align text to audio. Comparing CPU versus GPU defaults would change accuracy as well as speed.
* SentenceTransformer all-roberta-large-v1 embeds sentences. TextTiler compares adjacent groups of sentences to find topic changes. It uses several scales (k=5/7 for shorter segments, 11/17 and 37/53/73/97 for longer ones). There is no per-window hosted LLM judging virality, hook-writing call, or loudness gate in this selector. A coherent topic can have a weak opening or no payoff. Default candidate limits are 15–900 seconds; when the transcript fits, the entire 15-minute talk can itself be a candidate.
* Optional resize combines scene boundaries, Pyannote speaker diarization, MTCNN face detections and mouth activity to decide who belongs in the crop. Diarization requires authorized model access. Speaker identification and semantic selection serve different purposes. Timed transcripts are available; a full XOclip-style delivery with stylized burned captions, user queue, hook and cover needs integration.
* No equivalent bundled multi-user job scheduler or production container stack identified in this snapshot. Heavy dependencies include Torch, WhisperX/alignment, sentence embeddings, face detection and optional diarization. A benchmark must specify whether it ends at candidate timestamps, a horizontal trim, or a speaker-aware vertical export.
* **Inspect:** Alternatives/clipsai_here/clipsai/{transcribe/transcriber.py,clip/clipfinder.py,clip/texttiler.py,resize/resize.py,resize/resizer.py,diarize/pyannote.py}; setup.py and README installation instructions.

## AutoClipper

* The intended entry point accepts a YouTube or Twitch **channel**, not an ordinary local 15-minute upload. YouTube discovery proposes audience-retention peaks plus frequent comment timestamps. A comment hit becomes a window from five seconds before to ten seconds after. The actual retention function issues a query, discards its result and returns the fixed interval (30,45).
* The Twitch prototype keeps 30 seconds of chat timestamps and triggers above 2.5 times a fixed baseline of ten messages. It tries to capture both sides of the spike using wall-clock times. This is a chat signal, not acoustic loudness, face detection, or an LLM. The function awaits a synchronous clipper, and does not implement a reliable delayed footage buffer.
* Intended export: yt-dlp and FFmpeg x264/AAC, then OpenAI Whisper base on the selected excerpt to write segment SRT, followed by upload. The generated SRT is not passed into the MP4 encoding call. Compose declares Redis, backend, Celery and frontend. The entrypoint also launches a worker, so counting Compose services does not give a reliable concurrency limit.
* As checked in, the FastAPI module imports a missing schedule_youtube_scan; the retry route refers to a missing process_clip_job. The scheduled task has additional missing names and a conflicting task registration. Compose build contexts do not match the nested Dockerfile locations. Timing a hand-picked 15-second FFmpeg cut would not measure this application's promised workflow.
* **Inspect:** Alternatives/autoclipper_here/backend/app/{main.py,celery_app.py,services/youtube.py,services/twitch.py,services/clipper.py,services/subtitle.py}; docker-compose.yml.

## Postiz

* This checkout **does implement clipping**. Temporal orchestrates analyse → optional speech transcription → pick → per-clip fetch/caption/render → optionally create scheduled drafts. Each picked clip can execute as its own child workflow; failed children do not automatically invalidate successful siblings.
* The ingest contract requests transcripts and/or audio. The service checks transcript origin; fallback transcription uses Deepgram. For captioning, segment-only timing can trigger a fresh transcription of just the selected window. OpenAI receives numbered transcript segments and returns start/end indices. The prompt requests self-contained, nonoverlapping 20–90 second clips; the application's final duration validation accepts 10–90 seconds. It constrains invalid boundaries. No local loudness score, scene detector or per-window comparative rerank was found on this selection path.
* The render contract asks the external media processor for 1080×1920, crop or blur, optional timed-word overlay and thumbnail. Blur is the default because this caller does not supply face tracking. Codec internals, GPU model and render threads of the hosted endpoint cannot be inferred from that contract.
* The feature gate requires Cloudflare storage, RunPod ingest and clipper endpoints, Deepgram and OpenAI configuration. PostgreSQL/Redis/Temporal and a running Postiz UI alone are insufficient. Equal laptop specs would compare orchestration and network wait while the heavy compute happens elsewhere.
* **Inspect:** Alternatives/postiz_here/apps/orchestrator/src/workflows/clipping.workflow.ts; libraries/nestjs-libraries/src/{database/prisma/clipping/clipping.service.ts,upload/upload.factory.ts,upload/clipping.processor.interface.ts,openai/openai.service.ts} under the same repository.

## TryPost

* PHP/Laravel scheduling application with accounts, media, draft/approval/publish workflows, API/MCP and queue workers. Its production Compose configuration uses PostgreSQL, Redis and Reverb; Horizon config separates worker pools for different jobs. AI assistance with post copy serves a different purpose from transcription and highlight selection.
* A user with a finished short can upload and schedule it. I found no source-video-to-ranked-moments workflow, installed ASR default, speaker cropper or timed video-caption renderer comparable to XOclip. There is consequently no meaningful time-to-generated-short for an arbitrary 900-second upload. Its relevant comparison is publish scheduling, queue supervision, or time to dispatch an existing asset.
* **Inspect:** Alternatives/trypost_here/{README.md,compose.prod.yaml,config/horizon.php,app/Jobs,routes}.

## What the clock measured

The input was one 900-second, 1280×720 H.264/AAC talk, 64,609,937 bytes, with no supplied transcript. Its SHA-256 starts with `7774e52e20a4abc4`. Both timed commands used a local file so that YouTube access, download speed and pre-existing YouTube captions could not determine the result. The machine was an Intel Core i5-1235U with 12 logical processors and 15 GiB RAM. The media and speech workload ran locally without a dedicated GPU. Text-model calls went to a remote NVIDIA-compatible endpoint. Models were downloaded ahead of the timed commands. Existing applications and dependency preparation shared the host. These are single, observed wall-clock runs, not idle-host medians or a 1,000-user load test.

### XOclip timing

| Step | Wall time | What happened |
|---|---:|---|
| Prepare local audio and start transcription | about 8 s | No URL download |
| Local Parakeet ASR | 10 min 27 s | 2,745 timed words |
| Recorded-video selection | 21.3 s | 10 sections, 19 proposals reviewed, 7 kept before the one-clip limit; 8 calls and 22,996 tokens reported for selection |
| Render and finish | about 90 s | Caption wording pass included; one 15.62-second clip reached Done |
| **Job start to Done** | **12 min 27 s** | **84% of elapsed time was local transcription** |

Ranking hit an output-budget error on its first attempt. A retry returned a response, but the selector still reported the final comparison unavailable and used review scores. That is different from total provider unavailability or switching the entire job to loudness. Removing ranking alone could save only a small fraction of the time on this run.

This measures the installed XOclip Docker image. The hashes of its selector and transcription modules matched the checkout, but its jobs.py differed. The OpenShorts image's main.py and clip_selection.py matched its checkout. An older, separate XOclip job in local records handled about 896 seconds in 365 seconds for six outputs using borrowed captions and the legacy selector. It is historical evidence of a different path, not a paired before-and-after measurement of a code change.

### How to interpret worker counts

On a 12-logical-CPU host, the checked XOclip defaults evaluate to four video job slots, four shared render slots, a three-thread FFmpeg setting, and up to three CPU recognizer copies configured for four threads each. Environment overrides and available work determine actual parallelism. These numbers are not additive capacity for four full-speed users. A single ASR pass can compete with concurrent video encodes for CPU and memory bandwidth. The fair queue affects admission and waiting time; it cannot remove that contention. To measure it, submit identical sets at concurrency 1, 2 and 4 and record queue wait, start-to-first-clip, start-to-last-clip and aggregate output minutes/hour separately.

The fairest second experiment has two tracks. In the product track allow each app its normal Auto yield and report accepted clips, total exported seconds and wall time. In the controlled track fix the input, caption source/language, output size, one selected clip, CPU limit and render settings. A separate render-only comparison must give each renderer **the same interval**. Run each three times sequentially in alternating order with models warm, source transcripts uncached, unrelated builds stopped, and capture peak memory and CPU-seconds. A local-file run cannot predict a YouTube job that already has a usable transcript.

## Differences that affect what users get back

| Decision for the 15-minute example | XOclip | OpenShorts | SupoClip |
|---|---|---|---|
| How many clips to look for | At 900 s Auto's recovery target is four. Recovery depends on unused sections and available quality. An explicit cap of one lowers the target to one. | Speech detail sets a band from shortlisted window count. For five shortlisted windows the default band is 4–10 before applicable job limits. Its explicit count overrides support controlled runs. | Requests model proposals from the transcript and validates and compares the resulting candidates. A single analysis window can yield multiple clips. |
| What a high score means | Four 0–25 dimensions emphasize the first two seconds, standalone clarity, payoff and energy. | Fast scoring decides which windows earn detailed analysis; detail judges opening and standalone potential. A quick window score and a finished clip score answer different questions. | Four 0–25 fields cover hook, engagement, value and shareability. The reranker compares candidates against each other. |
| Why two clips might look similar | Payoff-line deduplication can keep two different payoffs with substantial common setup. | Overlapping windows aid discovery; later overlap suppression reduces duplicate exports. | A one-third footage-overlap rule suppresses competing cuts. Its decision depends on actual time ranges. |
| Where words on screen come from | Word times from the selected ASR/caption path; optional clip-local correction; ASS export. A generated short heading is separate from spoken captions. | Timed ASR words feed the caption renderer. Visual hook placement and speaker framing are additional jobs. | Timed provider/local transcript; clip processing and optional edge listening can refine boundaries. Source subtitle detection matters when burning a second layer. |
| Why equal CPUs can give unequal times | With usable source captions whole-file ASR can disappear. | A whole-source GPU scene pass, CPU Whisper, or different per-clip layout pipelines change the work. CPU Whisper thread default is min(8, logical cores). | Hosted ASR moves the biggest speech task to another machine. A CPU Whisper deployment is a different benchmark. |

SupoClip's actual static-picture function took **10.26 seconds** to inspect seconds 90–120 of the same file under concurrent host load, including FFmpeg decode. The longest held picture covered 15% of the samples, below its 80% threshold. This was one candidate, one backend function and no ASR, AI, OCR, face check or export. It illustrates why doing this on shortlisted footage saves work; even tiny 32×18 output frames still require decoding the source.

For XOclip, the first speed experiment should be a paired test of verified source captions versus full ASR on the same video, with bilingual/wrong-track and word-timing checks. On an upload that needs ASR, compare recognizers using both real-time factor and transcription errors. For selection quality, blind-review the clips for a complete setup and payoff, duplicate footage, readable headings and caption timing. A 94 from one rubric cannot establish that its clip beats an 88 from another. For worker scaling, test admission and render limits separately before adopting another project's worker counts.
