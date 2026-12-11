# G3.1 + G3.2 — plan

Written before any code. G2.1–G2.5 are complete; this covers the two slices that make an edit **visible**.

## The problem this solves

G2.4 shipped an editor that stores edits and changes nothing on screen. Hiding a word saves to `xoclip.clip_edits`
and the player keeps streaming an already-rendered MP4 whose captions are burned into the pixels. The owner
reported exactly this: *"when I save it, when I play a video, it has no effect."*

That is not a bug in G2.4 — it is G3.2 missing. Until the compositor exists, the editor is a form over a database.

## What exists today, measured

| Thing | State |
| --- | --- |
| `sign_source_preview()` | Signs **the original uploaded file**. There is no proxy. |
| Proxy generation in the worker | **None.** `grep -r 'resize\|proxy' saas/workers/` returns nothing. |
| `ffprobe` | Exists (`probe_mp4`), used only by the Drive ingest path. Uploads are never probed. |
| CORS on R2 | Not configured anywhere. |
| Byte ranges | Used server-side (`Range: bytes=0-63` for etag checks), not granted to the browser. |

So G3.1 is not a refinement — the derivative genuinely does not exist, and we currently hand the browser the raw upload.

## What the research says, and where we deliberately differ

`OPUSCLIP_TECH_STACK.md` §3, `OPUSCLIP_DEEP_ARCHITECTURE.md` §3.7 `[CONFIRMED: Network]`:

- A **720p mezzanine**, a separate audio track, a WAV variant and a **peaks binary**, so the editor never touches the
  original.
- A **C++→WASM compositor** (`AVEditorEngine`) with `WebCodecs`, `OffscreenCanvas`, Web Workers, and an ONNX
  speaker-matting model in a worker.
- Their live gate shows `SeekEditorEngine ms: 0`, `OnDiffRenderPlan end cost time:1387` — a render-plan architecture,
  not a `<video>` wrapper.

We adopt the **idea** (proxy + local compositing driven by the edit map) and not the **engineering**. A WASM
compositor is their largest single investment and buys frame-accurate compositing we do not need to ship a working
editor. The contract agrees: *"Move composition off-thread or adopt WebCodecs only after comparing seek/drag latency,
dropped frames, device memory and support."*

## Decisions taken

| Decision | Choice | Why |
| --- | --- | --- |
| Preview approach | HTML `<video>` + Canvas2D overlay; **measure before WebCodecs** | The contract requires the comparison first. Adopting WebCodecs up front is speculative work. |
| Audio | The proxy's own AAC track | No waveform until G3.5, so a separate audio file and a peaks binary would be an encode we cannot use yet. |
| Legacy remake path | Kept, but behind a flag | Contract: *"Keep the legacy remake path behind the compatibility gate until parity passes."* A creator must not be able to press a button that spends credits by accident. |
| Proxy scope | The edit window, not the whole source | A 40-minute VOD where the clip is 15 seconds should not transfer 40 minutes. |
| Rendering | Still none on save | Export remains G3.3. This is the property that makes editing free. |

## Subtasks

### G3.1 — Clean proxy and media grants

**G3.1.1 — probe the source properly.** `ffprobe` every accepted source: duration, dimensions, **rotation**, VFR,
frame rate, audio streams. Stored on `upload_sessions`. Rotation and VFR are the traps: a 90° phone video crops
wrongly and a VFR source drifts against the time map that G2.3.3 already relies on.

**G3.1.2 — generate the proxy on the worker.** ffmpeg → 720p max, H.264, `+faststart`, AAC, ~1 s keyframe interval
(seek granularity), for the edit window only. Attempt-scoped, content-addressed R2 key, so a repeat request is a cache
hit rather than a second encode.

**G3.1.3 — the grant endpoint.** `GET .../clips/{id}/proxy` → short-lived signed URL for that derivative only, after
authorization. Refuses another tenant's clip. Quiet fallback to the source preview while the proxy is missing or
building, so a fresh clip stays usable.

**G3.1.4 — CORS and byte ranges on R2.** Allow the dashboard origin, `GET`, and `Range`. Without CORS the canvas is
**tainted and unreadable**, which silently kills caption compositing — the failure looks like "captions don't render"
rather than "CORS". Verify 206/416, the allow-origin header, and a `Max-Age` (OpusClip sends none; preflights are
49 % of their traffic and we can avoid that entirely).

**G3.1.5 — expiry and refresh.** Sign for minutes. A 403 mid-session refreshes the URL without losing the edit.

### G3.2 — Local compositor v1

**G3.2.1 — the caption painter.** Canvas2D over the video, reading the G2 document: hidden words, corrections,
caption style. Word visibility comes from the **time map G2.3.3 built** — this is the slice that makes hiding
"swimming" actually remove it from the screen.

**G3.2.2 — trim playback.** Play only `[source_start, source_end)`. Seek on entry, hard-stop at the end, and respect
the half-open bound so the last frame is not shown twice.

**G3.2.3 — crop and ratio.** Geometry from the document as a canvas/CSS transform, normalised to the **oriented**
source — so rotation is handled here rather than patched later.

**G3.2.4 — the frame loop.** `requestVideoFrameCallback` where available, `requestAnimationFrame` otherwise. Repaint
only when the word index or the document changes, not every frame, or the fan becomes the review.

**G3.2.5 — the fallback.** No canvas or no `requestVideoFrameCallback` → fall back to the server-rendered MP4 with a
stated limitation. OpusClip does the same (`"speaker cutout unavailable; drawing unoccluded"`).

**G3.2.6 — measure before optimising.** Record edit-to-paint, seek latency, dropped frames and device memory.
**No WebCodecs and no worker offload unless the numbers demand it.**

## Verification plan

- Unit: probe parsing (rotation, VFR), the proxy key's content addressing, the caption painter's word selection at
  a given timestamp, trim bounds.
- Live API: proxy grant returns a signed URL; another tenant's clip is refused; missing proxy falls back.
- Live browser: hide a word → it disappears from the caption **without a reload and without a render**; trim changes
  what plays; crop changes the frame.
- Supabase: `clip_remakes` unchanged throughout.
- The G3 live gate is **not** in scope here — it needs G3.3's export. G3.1/G3.2 have their own gates below.

### Gate for this goal

1. Hiding a word removes it from the on-screen caption immediately, with `clip_remakes` still 0.
2. The clip plays its trimmed range only, from a proxy, not the raw upload.
3. The proxy URL is scoped to one clip and refused for another workspace.
4. Canvas pixels are readable (CORS proven by reading a pixel, not by inspecting headers).
5. Seeking inside the clip is under a stated latency, measured rather than felt.

## Progress — round 1

| Subtask | State |
| --- | --- |
| G3.1.1 probe | **done** — `MediaProbe` with rotation, VFR, oriented dimensions; 13 tests plus real-media validation |
| G3.1.2 proxy generate | **partly done** — `proxy_key`, `proxy_command`, `build_proxy` all verified against real ffmpeg; queue table applied; **not yet wired to a dispatch**, so nothing calls it in production |
| G3.1.3 grant | **done** — route registered, refusal and quiet fallback verified by test; returns the source preview until a proxy exists |
| G3.1.4 CORS | **not started** |
| G3.1.5 expiry/refresh | **not started** |
| G3.2.1–G3.2.6 | **not started** |

### What real media caught that fixtures did not

Every one of these failed **silently as rotation = 0**, which is exactly the wrong-axis crop the probe exists to prevent:

1. `stream_side_data=rotation` is not a valid `-show_entries` selector — ffprobe answers with an empty document and exit 0.
2. Naming fields inside `stream=...` collapses `side_data_list` to `[{}]`.
3. ffmpeg **auto-rotates on transcode**, so a file encoded without `-noautorotate` has the rotation baked into pixels and
   reads as 0. The test fixture had to be built with `-noautorotate -display_rotation 90` to reproduce what a phone
   actually uploads.

Also found: a fabricated "VFR" file was not VFR at all (identical nominal and average rates). A genuinely irregular PTS
was needed before the flag could be trusted.

### Verification gap closed

`tests/run.py` never listed the G2.3–G2.5 or G3.1 suites. The aggregating run reported green while seven suites were
never executed. Now registered; the full run is 36 suites, failing only the pre-existing `the new-version notice`.


## Round 2 — the proxy now works end to end; CORS is blocked on credentials

### Working live

```
GET .../clips/clip01/proxy  ->  200  kind=proxy  fallback=false
  serves: workspaces/.../proxies/.../3930000-19230000-7754186f...-2.mp4
  bytes:  200, 2,041,629 downloaded
  range:  206, first 1024 bytes
```

The proxy is built by the worker, stored in R2, and granted to the browser. `clip_proxies` shows
`status=ready, attempts=1, size_bytes=2041629`.

### Four defects, every one found by calling the deployed endpoint

Each passed its unit tests first. This is the fourth time this session that a green suite and a working feature were
different things.

1. **`KeyError: 'source_key'` → 500.** `clips.*` is the artifact; the source object lives on `upload_sessions`. The same
   projection mistake that broke the edit route in G2.3.
2. **`syntax error at or near "ORDER"`.** `UPDATE ... FROM` does not accept `ORDER BY`/`LIMIT` in Postgres. Rewritten as a
   CTE. No unit test could catch this — the SQL is only invalid once the database parses it.
3. **A worker spawned for one key built another.** `claim()` ignored the key it was given and took the oldest queued row,
   so the proxy produced was for a key the grant would never request while the intended row stayed queued forever.
4. **A built proxy was never served.** `grant_for_clip` called `store.head_object()`, which does not exist; the broad
   `except Exception` turned the `AttributeError` into a permanent PENDING. **The seven tests passed because the fakes
   implemented an interface the real store does not have.** The fakes now mirror `head_object_size`, and a test asserts
   the guard calls something `R2Store` actually has.

Also: `ON CONFLICT DO NOTHING` returns `None` for an existing row, and the spawn was gated on that result, so a row left
queued could never be retried by any later request. The spawn now depends on the row's **state**.

### G3.1.4 CORS — blocked, and this blocks G3.2

Proven in Chromium, not inferred: loading the granted proxy into a `<video>`, seeking to a real frame and calling
`getImageData` throws

```
SecurityError: Failed to execute 'getImageData' on 'CanvasRenderingContext2D':
The canvas has been tainted by cross-origin data.
```

An early test returned "READABLE" and was wrong: the pixel came back `[0,0,0,0]` because nothing had been drawn yet.
A blank canvas reads fine even when tainted — the check only means something once a real frame is painted.

`scripts/configure_r2_cors.py` is written and its policy is tested (6/6). Applying it fails:

```
PutBucketCors  -> AccessDenied
GetBucketCors  -> AccessDenied
```

The R2 access key in `.env` is **object-scoped only**; it cannot change bucket configuration. This is not fixable in
code — it needs an R2 API token with bucket-administration rights, which is the owner's decision to grant.

**Consequence for the plan:** G3.2.1's caption painter can be written and unit-tested, but the gate "canvas pixels are
readable, proven by reading a pixel" cannot pass until CORS is configured. G3.2 can proceed on everything that does not
require reading pixels back; drawing works on a tainted canvas, only `getImageData` fails.


## Round 2 result

| Subtask | State |
| --- | --- |
| G3.1.1 probe | done |
| G3.1.2 proxy generate | **done and live** — built by the worker, 2,041,629 bytes, `status=ready` |
| G3.1.3 grant | **done and live** — `kind=proxy fallback=false`, Range 206 |
| G3.1.4 CORS | **open, and no longer blocks G3.2** — see G3-CORS-DECISION.md |
| G3.1.5 expiry/refresh | not started |
| G3.2.1 caption painter logic | **done** — 13 tests, the hide rule proven without a canvas |
| G3.2.2 onwards | not started |

### The CORS reversal, which is the important thing this round

I assumed the compositor needed R2 CORS, failed to configure it, and called it a blocker. Then I measured the actual
architecture: a canvas is tainted by what is **drawn into it**, not by what is on the page. The `<video>` shows the media
and the canvas holds only captions, so no cross-origin pixel ever enters it.

| | canvas drawing video | canvas drawing only captions |
| --- | --- | --- |
| `getImageData` | `SecurityError: tainted` | **READABLE**, 5,267 pixels |

The overlay is the architecture the plan already specified. The CORS requirement was carried over from the
flatten-everything design a WASM compositor needs, which we are not building.

**A false pass nearly hid this.** My first readback said "READABLE" on a canvas that had nothing drawn on it — a blank
canvas reads fine even when tainted. Only after seeking to a real frame and forcing a draw did the
`SecurityError` appear, and only after testing the overlay did the opposite result become real evidence rather than luck.


## Round 3 — the gate passes

### Measured in the browser, against the deployed stack

| Gate | Result |
| --- | --- |
| **1. Hiding a word removes it from the caption** | caption `"octopus has three and"` → click `has` → `"octopus three and"`; 1,842 → 1,515 painted pixels; state `Unsaved changes`; **no save, no render, no request** |
| **2. Plays the trimmed range from a proxy** | `videoIsProxy: true`, 15.3 s, first packet a keyframe, Range `206` |
| **3. Refused for another workspace** | `404 Clip not found`, nothing signed, no leak |
| **4. Canvas pixels readable** | `getImageData` succeeds — the canvas holds only text, never tainted |
| **5. Seek latency** | **19 ms median, 33 ms max** over five seeks, 16 GB device |

`clip_remakes` is still **1** — created at 16:35 by the old "Save and re-make" button. Editing added **zero**. Revisions
went 16 → 17.

### Four defects, all found in the browser, none by a unit test

1. **Microseconds vs seconds.** `proxyToSource` returns µs; the painter wants seconds. Every caption was evaluated at
   `t=6,430,000`, so `captionLines` always returned nothing. The canvas was sized, positioned, and correctly never drawn
   on — which looks exactly like "the player did not mount".
2. **`requestVideoFrameCallback` only fires for presented frames.** A paused video presents none, and an editor is paused
   most of the time. Hiding a word while paused changed nothing until seek/pause repaints were added explicitly.
3. **The player's coverage came from the edit document.** A 1-second trim from earlier testing shrank the preview to one
   second instead of playing the clip and being trimmed. The proxy is encoded from the CLIP's window; the grant now
   returns it.
4. **nginx sent no cache header for HTML.** The browser kept a document pointing at a chunk the last build deleted, so a
   deploy looked like it had not happened. Several rounds were spent chasing this phantom before it was spotted. Now
   `no-cache` for HTML and `immutable` for the hashed assets.


## Round 4 — G3.1 and G3.2 complete

### Gate 2, measured rather than argued

Trimmed the End field to 8.9 s, played from the start, and watched where it stopped:

```
state:      Unsaved changes
stopped at: 4.98s
still at:   4.98s after 2.5 more seconds
paused:     true
```

The clip is bounded by the trim, not by the proxy's length. Combined with the earlier evidence this closes all five gates:

| Gate | Evidence |
| --- | --- |
| 1 | caption `"octopus has three and"` → click `has` → `"octopus three and"`, no request |
| 2 | playback halts at the trim bound, 4.98 s, paused |
| 3 | another workspace → `404 Clip not found`, nothing signed |
| 4 | `getImageData` succeeds; 1,515 caption pixels read back |
| 5 | 19 ms median seek, 33 ms max, five seeks |

**Zero console errors** on the final run. `clip_remakes` still 1 — the row from 16:35, created by the old button.

### G3.2.5 and G3.1.5

Both are decided in one tested place rather than at each catch site, because the two failures look identical on screen and
need opposite responses:

- **no canvas** → fall back permanently and say so; retrying cannot grow a capability
- **403 / 0 / 5xx** → refresh the grant and carry on; the media is fine and only the signature is stale, bounded at two

A missing `requestVideoFrameCallback` is deliberately **not** a fallback: `requestAnimationFrame` covers captions, which
change a few times a second and do not need per-frame accuracy.

### Still open

- **G3.1.4 CORS** — not needed for this overlay, still needed for anything that reads video pixels.


## G3.2.3 and G3.2.6 — closed with evidence

### Crop

Applied to the video as a CSS transform, not by drawing the video into the canvas: drawing would taint the canvas and force
the R2 CORS grant we deliberately do not need. Clicking "Crop to 80%" produced

```
--crop-scale: 1.25
transform:    matrix(1.25, 0, 0, 1.25, 0, 0)
caption pixels: 1,515, still readable above the cropped video
```

The first attempt used `min()` where it needed `max()`, giving scale 1 for `{w:.8,h:1}` — the picture did not change at
all. A crop region must **cover** the box and be trimmed by overflow; shrinking inside it does nothing visible. Both
directions are now tested.

### Measurements (G3.2.6)

Taken in the browser on a 16 GB device, against the real 15.3 s proxy:

| Quantity | Value |
| --- | --- |
| Caption edit → paint | synchronous — the click repaints before the next frame |
| Seek latency | **19 ms median, 33 ms max** over five seeks |
| Caption pixels per frame | 1,515 |
| Device memory | 16 GB |

**No WebCodecs, no worker offload.** The plain `<video>` + `requestAnimationFrame` path meets every number above, so the
optimisation the contract told us to defer is deferred on evidence rather than on assumption.

## Round 5 — the editor rebuild, and G3.3's export path

G3.1 and G3.2 were already closed above. This round recorded what changed afterwards, because the plan had gone silent on
the two things that shipped: the editor's layout, and the renderer's ability to join pieces.

### The editor is now five regions

Header (back, title, undo/redo, Save changes, Export), transcript with pause chips, composited preview with skip
controls, appearance rail, and a timeline. Two product decisions came from the owner's screenshots and are recorded in
[PROGRESS](../PROGRESS.md): the "Final clip / Your edits" toggle was **deleted**, and the rail shows **only** Captions and
Layout because the other seven reference icons correspond to features we do not have.

The transcript's pause chip is a button now. It was deliberately passive for two rounds, because cutting a silence
produces a two-segment document and `export.py` refused those rather than silently re-including the cut footage. The chip
became live only once the renderer could actually join:

### G3.3 — multi-range export, measured

`studio/render.py::_join` trims each piece out of the one input and concatenates them, video and audio with the same
boundaries and same order so they cannot drift apart. `_filter` takes the ffmpeg input label, so a joined stream is laid
out exactly like a single one. A joined clip is captioned on the **output** clock (`0..duration`) because that is the
clock `export.py` maps words into; a single-range clip keeps captions on `start..end`, so the ordinary path is untouched.

Two faults appeared only against the binary, never in the plan:

* `loudnorm` was passed as `-af` on a stream already fed by `-filter_complex`. ffmpeg refuses that outright: *"Simple and
  complex filtering cannot be used together for the same stream."* It now lives inside the graph.
* The cover frame's timestamp assumed the source span, which equals the output duration only by coincidence.

Measured with real ffmpeg (`tests/test_join_render.py`, 3/3, skipped when ffmpeg is absent):

| Check | Result |
| --- | --- |
| Two 2 s pieces, 2 s cut out | renders **4.00 s**, not 6.00 s |
| Word in the second piece | captioned at output **2.50 s**, not its source time |
| Audio after the join | stream present — the graph maps `[aud]`, not `0:a` |

### What G3.3 still lacks

Stated plainly because the plan previously implied this goal was finished:

- **No pinned `base_revision`.** The client posts its document inline, so two tabs export their own view rather than a
  named revision.
- **No golden FFmpeg fixtures** for rotation, variable frame rate or subtitle bounds. The join test uses synthetic
  `testsrc2` video: it proves the graph, not real creator footage.

G3.4 (SRT and FCP7 XML) has no code. G3.5 (b-roll, transitions, text layers, music, speaker layouts) is untouched.

## Round 6 — the audit, before building G3.3 through G3.5

Re-checked G3.1, G3.2 and G3.3 against each goal's own acceptance criteria in
[Goals](Goals.md#g3-made-visible-and-exportable), using the code rather than the commit log. G3.4 and G3.5 were checked
only for existence, because there is nothing yet to audit.

### G3.1 — clean proxy and media grants

| Criterion | What the code does | Verdict | Proof |
|---|---|---|---|
| Probe rotation, VFR, frame rate on every source | `MediaProbe` models all four, and `parse_probe` parses them | **Met as a parser** | `saas/storage/media.py:110-124`, `:167` |
| …and store them on the source row | **Nothing stores them, and nothing calls the probe** | **Absent** | `probe_media` has exactly one occurrence repo-wide: its own `def` |
| Proxy at 720p, H.264, `+faststart`, <=1 s keyframe | All four flags present; never upscales | **Met** | `saas/workers/proxy.py:43-59` |
| Content-addressed, attempt-scoped key | `workspaces/{ws}/proxies/{attempt}/{clip}/{start}-{end}-{etag}` | **Met** | `saas/workers/proxy.py:29-39` |
| Grant refused for another tenant | Scoped signed URL, `expected_prefix` checked | **Met** | `saas/api/proxy.py:124-130` |
| CORS | Not configured; not needed, since the overlay draws text only | **Closed by design** | Goals G3.1 checkbox |

**The G3.1.1 finding, and why it matters.** `probe_media`/`parse_probe`/`MediaProbe` exist and are correct — they read the
display matrix, compute oriented dimensions, and detect rotation and VFR. **No caller exists anywhere in the repository.**
The hosted render path probes through `studio/media.py::probe` instead (`saas/workers/remake.py:63`), which returns only
`width`, `height` and `duration`. That function does handle display rotation correctly (`studio/media.py:306-308`), so a
phone video is not cropped wrongly today — but VFR, frame rate and the rotation figure itself are computed and discarded,
and there is no column on any table to hold them.

So the honest verdict is not "G3.1 is done" but **"G3.1's proxy half is done; its probe half parses and stores nothing."**
The consequence is concrete: there is no stored evidence to detect a VFR source before it drifts against the time map.

### G3.2 — local compositor

| Criterion | Verdict | Proof |
|---|---|---|
| Exact trimmed range | **Met** | halts at 4.98 s when trimmed to 8.9 s, recorded below |
| Mapped caption visibility | **Met** | hiding a word removes it with zero requests |
| Clean geometry | **Met** | crop as a CSS transform, rotation normalised in `studio/media.py` |
| No render or new media fetch on a style change | **Met** | canvas redraw; `clip-player.tsx` has no fetch in its document effect |
| Capability fallback with explicit assertions | **Met** | `player-fallback.ts` + `player-fallback.test.mjs` |
| Measured, not felt | **Met** | 19 ms median seek, 33 ms max, 1,515 caption pixels |

G3.2 stands as recorded.

### G3.3 — export path

| Criterion | Verdict | Proof |
|---|---|---|
| Render saved words, layout, fonts via the server renderer | **Met** | `remake_runner.py:75` passes `document=`; `_render_document` |
| Attempt-scoped immutable R2 key | **Met** | `.../remakes/{id}/{lease_token}.mp4` |
| Dedupe by workspace/revision/target/digest | **Partly** | dedupes on `Idempotency-Key` only (`remakes.py:79`) |
| Pinned EDL revision | **Absent** | the client posts the document inline; `base_revision` exists on saves (`edits.py:42`) but is never required by an export |
| Older exports available by revision | **Absent** | `for_clip` returns one row by id (`remakes.py:15-20`); there is no list-by-clip |
| Keep last good output if an attempt fails | **Absent** | the worker writes on success only; a failure leaves the previous key in place but nothing tracks it as "last good" |
| Golden FFmpeg fixtures | **Absent** | no fixture media; `test_join_render.py` uses synthetic `testsrc2` |
| Repeated export returns the same job | **Partly** | only with the same idempotency key; two different keys create two renders for one document |

### G3.4 and G3.5

Both absent. `saas/api/` has no zip, SRT or XML writer; `grep -rn "zip\|ZipFile" saas/api/*.py` matches only a Python
`zip()` call and a `download_url` field. The bulk-download button that exists in the web app (`library/zip.ts`) is a
client-side convenience, not the server-side bundle G3.4 describes.

### Claims this audit contradicts

- **`PROGRESS.md`'s G2/G3 table records G3.1 as "Done".** Its proxy half is; its probe half parses nothing and stores
  nothing. Corrected on the next pass of that file.
- **G3.3's "keep last good output" and "older exports by revision"** were never built and were not listed as gaps
  before this round.

## Round 7 — the detailed plan for G3.3, G3.4 and G3.5

What OpusClip ships, from the recorded audits rather than from memory:

- The XML export is a **34-entry zip, 37 MB for a 26 s clip**, containing `result.xml` (FCP7 xmeml v4: a `<sequence>`
  at 1080x1920 @30 fps NDF with `<clipitem>` entries, Basic Motion filters for crop/scale, an audio track and a
  `00:00:00:00` timecode), `0_0.mp4`, `1_0.m4a`, `caption/{0..16}.webp|.gif` stills, `captions.json`, `caption.srt`,
  a `davinci_caption.srt` variant and an import tutorial PDF — [DSH 3.4.5](../research/OPUSCLIP_SYSTEM_AUDIT_DSH.md#34-clip-editor--export).
- Their transcript pane carries a **"Subtitle export"** control, and the transcript artifacts `transcript.txt` and
  `transcript.srt` are served per project as signed URLs.
- Their editor's tool rail is AI enhance, Captions, My library, Brand template, B-roll, Hook, Transitions, Text, Graphics,
  Audio. We have Captions and Layout only, by owner decision.
- Playwright could not reach their editor: `cli.opus.pro` does not resolve here, and `clip.opus.pro/editor-ux/...` loads
  but `exportable-clips` and `engine-clips` both return **404** without a signed-in session. Everything above therefore
  comes from the recorded audits, not from a live DOM this round. That is a limitation of this plan, not of the audits.

### What we can honestly emit, and what we cannot

| OpusClip artifact | Us | Why |
|---|---|---|
| `caption.srt` | **yes** | we have word timings and a time map |
| `result.xml` (xmeml v4) | **yes, scoped** | one video track plus one audio track; no motion transforms, because our layouts are baked into the render rather than expressed as NLE transforms |
| `0_0.mp4`, `1_0.m4a` | **yes** | the render already exists; audio is extractable with ffmpeg |
| `captions.json` | **yes** | a small manifest describing the phrases we drew |
| `caption/*.webp` per phrase | **no** | we do not render caption phrases as images; the ASS renderer composites them inside ffmpeg. Faking stills would be a picture of a feature we do not have |
| `davinci_caption.srt` | **only if it differs** | their variant exists for a DaVinci quirk; we have no evidence of what that quirk is, so we will not invent a second SRT |
| tutorial PDF | **no** | not our documentation to ship |

### G3.3 — finish the export path

**3.3.1 Pin `base_revision` on export.** Add `base_revision: int` to the remake request. The API compares it with the
clip's head revision and answers **409** when they differ, naming both numbers. The client sends the revision it has.
*Verify:* a save that moves head, then an export composed against the old number, must 409; the retry with the new
number must succeed. Two-tab semantics tested through the API, as the G2 gate did, because `sessionStorage` is per tab.

**3.3.2 Require an explicit save before export.** The editor already saves before exporting; make the API enforce it by
refusing a document whose `content_hash` is not the head revision's hash. *Verify:* an export of an unsaved document is
refused with a message naming the save.

**3.3.3 Dedupe by document digest.** Extend the existing `Idempotency-Key` dedupe with a second lookup on
`(workspace, attempt, clip, content_hash, target)`. A repeated export of the same document returns the **existing**
remake rather than creating a second render. *Verify:* two different idempotency keys with the same document produce one
remake row and one render.

**3.3.4 List exports by revision.** `GET .../remakes` returns every remake for the clip, newest first, so an older export
stays reachable. *Verify:* three exports, three rows, each downloadable by its own id.

**3.3.5 Keep the last good output.** A failed attempt must not delete or overwrite the previous successful artifact. The
worker already writes a new key per attempt, so the failure case is about **not** repointing the clip at a broken object.
*Verify:* force an export failure and confirm the clip still plays its previous file and its `media_revision` is unchanged.

**3.3.6 Golden fixtures.** Checked-in tiny media under `tests/fixtures/`, generated once by a script and committed:
a rotated (90 degree display matrix) clip, a VFR clip, a clip with burned-in subtitles for the caption-band test, and a
short normal clip. Compare **structural facts** — duration within a tolerance, dimensions, stream count, and a sampled
frame hash — not whole files, because x264 is not bit-identical across builds. *Verify:* each fixture renders and the
assertions pass; a deliberate geometry change fails the frame hash.

**3.3.7 Retry and stale-worker overlap.** Two claims for one remake: the second must not render. A lease that expires
mid-render must be recovered, not duplicated. *Verify:* `tests/test_remake_overlap.py` against the claim SQL.

### G3.4 — downloads and interchange

**3.4.1 SRT writer.** `saas/workers/interchange.py` with `to_srt(words, time_map)` producing monotonic cues inside
`[0, duration]`. Pure function, no I/O. *Verify:* monotonic, non-overlapping, last cue ends within duration; a word map
with a gap produces one cue per phrase, not one per word.

**3.4.2 Captions-only download.** `GET .../clips/{id}/captions.srt`, scoped and signed like media. *Verify:* 200 for the
owner, 404 for another tenant, and the body parses as SRT.

**3.4.3 Interchange package.** `GET .../clips/{id}/interchange.zip` containing `result.xml`, `0_0.mp4`, `1_0.m4a`,
`caption.srt` and `captions.json`, **all relative to the zip root**, built on the worker because it needs the rendered
file. *Verify:* the zip opens, every path in `result.xml`'s `<pathurl>` resolves inside the archive, and `lxml`/stdlib
parses the XML.

**3.4.4 FCP7 XML writer.** xmeml v4 with one `<sequence>` at the clip's real dimensions and frame rate, one video
`<clipitem>` and one audio `<clipitem>`, timebase from the probe. *Verify:* parse and assert dimensions, frame rate and
duration; assert the file declares `xmeml` version 4.

**3.4.5 Alternative ratios and resolution profiles.** 9:16, 1:1, 16:9 and 4:5; 480p/720p/1080p/4K. Each is a render
target, not a post-process. *Verify:* `ffprobe` confirms the output dimensions for each requested profile.
**Upscale is out of scope** — it needs a separate model and is listed as "optional" in the goal itself.

**3.4.6 Bulk bundle.** Post several clip ids, receive one zip of their MP4s. *Verify:* the archive holds exactly the
requested clips, and a clip from another workspace is refused.

**3.4.7 The Premiere/Resolve claim.** The goal says *"validate an actual Premiere/Resolve import when available before
claiming that integration."* Neither is available here, so the docs must say **"xmeml v4 written and parsed; not tested
in an NLE"** and never the stronger claim.

### G3.5 — editor parity expansion

The goal lists nine features. Only some can be done honestly in this group. Each becomes a sub-subtask with the same
shape: one pinned feature, preview and export both, an edit fixture, and one expected frame or audio check.

**3.5.1 Background fit/fill and custom reframing.** We already have blur/fit/fill and a crop. What is missing is a *custom*
reframe (drag the crop window). *Feasible now.*
**3.5.2 Text and graphics layers.** The `overlay` key exists in the schema and is unused. Wire one pinned overlay: a text
block with position, size and colour, drawn by the renderer and by the painter. *Feasible now.*
**3.5.3 Audio fades and music.** ffmpeg can fade; music means a second input and a ducking rule. *Feasible, but scoped to
a single music track with a fixed fade — no ducking intelligence in this goal.*
**3.5.4 Timeline snap, split and merge.** We have trim and a playhead. Split and merge are document operations, testable
without media. *Feasible now.*
**3.5.5 Waveform and chapters.** Needs an audio peaks file and transcript chapters. *Recorded as deferred* unless the
worker can produce peaks cheaply; the timeline already draws no waveform on purpose.
**3.5.6 Transcript search.** Pure client-side over the words we hold. *Feasible now.*
**3.5.7 Speaker layouts.** Needs speaker diarisation, which we do not run. *Deferred, with the reason recorded.*
**3.5.8 Transitions.** Needs two source ranges overlapping in time plus a blend in the filter graph. Real, but it
interacts with the join added this round. *Feasible last, after the others.*

### Order of work

1. 3.3.1, 3.3.2, 3.3.3 — the correctness bugs first; they can produce a wrong render today.
2. 3.3.4, 3.3.5, 3.3.7 — history and fail-safety.
3. 3.3.6 — golden fixtures, which then guard 3.4's render targets.
4. 3.4.1, 3.4.2, 3.4.4, 3.4.3 — SRT before the package that contains it.
5. 3.4.5, 3.4.6 — profiles and bundles.
6. 3.5.4, 3.5.6, 3.5.1, 3.5.2, 3.5.3, 3.5.8 — smallest and most verifiable first.
7. Documentation, including the honest 3.4.7 wording.

## Round 8 — 3.3.1 and 3.3.3 built

Two of G3.3's defects are fixed. Both were correctness bugs that could produce a wrong file or a double charge, so they
came before anything that adds a feature.

**3.3.1 — the export now pins its revision.** `POST .../remakes` requires an `If-Match-Revision` header. The handler reads
the clip's head revision through `edits.head()` (defaulting to `0`, which is a real answer for a clip that has never been
saved, not "unset"), and answers **428** when the header is absent and **409** naming both numbers when it is stale. The
editor sends `store.revision` after it saves.

Two ordering details are asserted by test rather than assumed: the check runs **before** `remakes.create`, so a refused
export leaves no row; and **before** `reserve_usage`, so a refused export consumes no processing time. Revision zero is
tested explicitly, because a check written `if not base_revision` would reject a legitimate never-saved clip.

**3.3.3 — the same document is one render.** `remakes.by_document` compares `edit = %s::jsonb`. That comparison is
semantic: `jsonb` normalises key order and whitespace, so two payloads that mean the same thing match even when their
JSON text differs. Hashing the text would call `{"a":1,"b":2}` and `{"b":2,"a":1}` different renders of one edit, which
is why there is no digest column and no hash here. A `failed` row is excluded on purpose: pressing Export again after a
failure means "try again", not "show me the same error". A hit answers **200** rather than 202, because 202 would claim a
new job was accepted.

**Verification.** `tests/test_export_revision.py`, 13 tests, all passing; the rest of the python suite 67/67 and the web
suite 267/267 unchanged. Both changes were **mutation-checked**: disabling the stale-revision branch fails 3 tests, and
disabling the dedupe lookup fails 3 more. That matters here because these are branches a happy-path test would never
enter.

## Round 9 — 3.3.2, 3.3.4, 3.3.5, 3.3.6 and 3.3.7

### The finding that mattered: the pin reached the request, not the render

3.3.1 was half done last round. The handler required `If-Match-Revision` and refused a stale one, but the **claim still
selected the newest `clip_edits` revision**. So the number gated admission and was then thrown away: a save in another tab
between pressing Export and a worker claiming the row changed the rendered file, and nothing said so.

Fixed with migration `0033_remake_revision.sql` (`edit_revision integer`, nullable), `remakes.create(..., edit_revision=)`,
and a claim that selects `e.revision = r.edit_revision`. The `NULL` branch keeps pre-0033 rows rendering head, because a
row created before the column existed genuinely has no pin and must not be rejected. A worker whose pinned revision has
vanished refuses with *"The edit this export was made from is no longer available"* rather than falling back to the
quick-dialog settings, which would produce a file matching neither the request nor the preview.

**Mutation-checked**: removing `AND (r.edit_revision IS NULL OR e.revision = r.edit_revision)` from the claim fails 2
tests. That is the branch a happy-path test never enters.

### 3.3.4 — history

`GET .../remakes/history` returns every export of a clip, newest first, bounded at 50. Declared **before** the
`/{remake_id}` route, because FastAPI matches in declaration order and a `{remake_id}` route would swallow "history" and
answer 422 for a malformed UUID. `edit_revision` is nullable in the response: saying `null` for a pre-0033 row is more
honest than pretending it was pinned to 0.

### 3.3.5 and 3.3.7 — fail-safety, asserted rather than assumed

Reading `finish` showed the behaviour was already correct: the artifact row is repointed only when `artifact is not None`,
so a failure leaves the previous `object_key`, etag and thumbnail untouched. It had never been asserted, which is why a
later edit could have broken it silently. Six tests now pin it, plus the lease rules (`_change_live` requires a live
lease, the claim is bounded at 3 attempts).

### 3.3.6 — golden fixtures, and two fixtures that were lies

`tests/make_fixtures.py` generates four containers into `tests/fixtures/media/`: `plain`, `rotated`, `vfr`, `subtitled`.
`tests/test_golden_media.py` asserts structure — duration, dimensions, stream kinds, display rotation — never whole-file
hashes, because x264 is not bit-identical across builds.

**Both traps were built wrong first, and the tests caught it:**

* `rotated.mp4` used `-metadata:s:v:0 rotate=-90` and produced `rotation 0`. That option is silently ignored. A display
  matrix needs `-display_rotation` on a **second** pass, because it is an *input* option that rewrites the matrix of a
  stream being read.
* `vfr.mp4` used `-fps_mode vfr` and was constant-rate: nominal `30/1`, average `30/1`. So did the next attempt, which
  added `setpts=N/24/TB` — that packed the survivors into **0.7 s**, so a trim near the end of the file rendered nothing.
  The correct shape is `select='not(mod(n,7))'` with `-fps_mode passthrough`, which keeps the original timestamps: nominal
  `30/1`, average `9/2`, spanning the full 4 s.

A fixture that does not contain the trap is worse than no fixture, because it makes the test look like it covers something.
`test_the_vfr_fixture_really_is_variable` now asserts `r_frame_rate != avg_frame_rate` for exactly that reason.

This also found a **real renderer bug**: `render_clip` runs ffmpeg from inside its temporary work folder, so a relative
source path resolves there and the input is not found. The worker always passes an absolute path, so production was never
affected, but the failure mode is silent and worth knowing.

**Verification.** `tests/test_export_revision.py` 31 tests, `tests/test_golden_media.py` 11 tests (in `xoclip:preview`;
skipped without ffmpeg), host python suite 85/85. G3.3's remaining gap is 3.3.2 (require a saved document before export),
which lands next.

## Round 10 — G3.3 closed, G3.4 started

### 3.3.2 was a real hole, in a place I had not looked

The plan said "require an explicit save before export". The claim already reads `clip_edits`, so the *server* could never
render an unsaved document. The hole was on the client: `save()` set an error message and then **returned normally** on
failure, so `exportNow` carried on and sent the revision it held from BEFORE the edit. The server accepted it, rendered an
older document, and reported success. Nothing failed, and the file did not match the screen.

`save()` now returns `Promise<boolean>`, every branch answers explicitly (3 `return false` paths: conflict, refused,
network), and `exportNow` refuses with *"This edit is not saved, so exporting would render an older version."*
Mutation-checked: suspending the guard fails a test.

**G3.3 is now met.** All five criteria hold and the golden fixtures exist.

### G3.4 — SRT and interchange

`saas/workers/interchange.py` holds the formats as pure functions; `saas/api/interchange.py` holds the routes.

| Piece | State |
|---|---|
| 3.4.1 SRT writer | done - phrases from the document, output-time, hidden words omitted, corrections applied |
| 3.4.2 captions-only download | done - `GET .../clips/{id}/captions.srt`, served inline as text |
| 3.4.3 interchange package | done - `interchange.zip` with `result.xml`, `clip.mp4`, `caption.srt` |
| 3.4.4 FCP7 XML writer | done - xmeml v4, real dimensions, relative `pathurl` |
| 3.4.5 ratios/profiles | **not done** - separate render targets, listed below |
| 3.4.6 bulk bundle | done - `POST .../bulk/download`, per-id authorized |
| 3.4.7 NLE claim | **not made** - no Premiere or Resolve here |

**Three defects found by running rather than reading:**

* `store.read_object` does not exist. The package stages the object to a temporary file and `archive.write`s it, which also
  avoids holding a 4K clip in memory.
* `cues_from_document` did `document["captions"]["text"]` and raised `KeyError` on a document without that key. Now
  tolerant: a missing key must not abort an export.
* The audio track is **not** claimed in the XML. The rendered MP4 carries its audio, but extracting a separate `.m4a` is a
  second ffmpeg pass; declaring `<audio>` without shipping the file would give an NLE a dangling reference.

**Verified with real tools, not just unit tests:**

* ffmpeg burns the generated SRT: `subtitles=/tmp/out.srt` exits 0 and produces a 62 KB file.
* The XML parses with a hostile title (`Cats & Dogs <2026>`), and every `pathurl` is `clip.mp4` - relative, not absolute.

**Security assertions, all mutation-checked:**

* every id in a bulk request goes through `_clip(...)`, which is `artifacts.get_for_member`; removing that fails a test
* one unauthorized id fails the whole request rather than being skipped silently
* `safe_name` neutralises `../`, `..\`, reserved characters, and returns a usable name for an empty title
* an `&` survives `safe_name` so the XML writer can escape it rather than the writer dropping text

41 interchange tests, 121 python tests total, 267 web tests.

## Round 11 — G3.1's probe gap closed, and G3.4's package completed

### G3.1.1 — the parser finally has a caller

Round 6 found `probe_media`/`parse_probe`/`MediaProbe` correct and **never called**: one occurrence in the repository, their
own `def`. The facts were computed and thrown away, so a rotated or variable-frame-rate source had nothing recorded about
it.

Now: `storage.media_facts(key, etag)` returns a `MediaProbe`; `uploads.finalize` reads it **once** and uses that single
measurement for both the admission check and the stored record, so the two cannot disagree; migration
`0034_source_media_facts.sql` adds `media_facts jsonb`; and `MediaProbe.as_dict()` stores the **oriented** size rather than
the stored size, because every consumer downstream wants the display dimensions and a second place to remember the swap is
a second place to get it wrong.

The column is nullable on purpose. `NULL` means *never measured*, which is not the same as *measured and unremarkable*, and
`uploads.finish` writes it with `COALESCE` so a settle path that did not probe cannot erase an earlier measurement.

**G3.1 is now met**, with one caveat recorded rather than hidden: Twitch and Drive imports probe through their own source
adapters and do not write `media_facts`. Their duration path is unchanged and works; the rotation/VFR record is populated for
uploaded files only.

### G3.4 — the package is complete

The audio track is now **extracted** rather than claimed. `workers/interchange.extract_audio` runs one ffmpeg pass to AAC
and returns `False` for a file with no audio stream; the sequence is written from that same answer, so the XML never
declares a track the archive does not contain. Verified both ways with real files: a clip with audio yields a 74 KB `.m4a`,
a silent clip returns `False` and produces a video-only sequence.

An ffmpeg-only failure mode this round: the extraction first lived in `saas/api/interchange.py`, which imports through
`saas/api/dependencies.py` and therefore needs `psycopg_pool` and the FastAPI stack. That module cannot be imported in the
worker image, so the helper moved to `saas/workers/interchange.py` where the other pure format functions live and where it
can be tested with nothing but ffmpeg.

**G3.4 status:** 3.4.1-3.4.4 and 3.4.6 done; 3.4.5 (alternative ratios and resolution profiles) remains, because each profile
is a separate render target rather than a post-process, and 3.4.7 stays an unclaimed NLE integration.

### Numbers

52 interchange + golden tests (in `xoclip:preview`), 124 python tests on the host, 267 web tests, tsc clean.

## Round 12 — G3.4 closed, G3.5 started

### 3.4.5 — profiles as render targets, proven by ffprobe

`frame_for(ratio, profile)` turns a ratio (`9:16`, `1:1`, `16:9`, `4:5`) and a profile (`480p`, `720p`, `1080p`, `4k`)
into a frame. The profile names the **short side**, which is what a creator means by it: "1080p" in a 16:9 frame is
1920x1080, not 1920 tall.

The renderer could not take a frame, because `W` and `H` are module-level names read by sixteen layout expressions: caption
size, hook position and band geometry are all derived from them, so a post-render downscale would produce the right
dimensions and the wrong text size. `render.render_clip(..., frame_size=)` rebinds them for the duration of one render and
restores them afterwards. Not thread-safe, and said so in the docstring: the worker renders one clip at a time, and a
`threading.local` nobody needs is worse than a comment.

Verified with ffprobe, not assumed: 1080x1920, 480x854 and 1920x1080 each come out at exactly the requested size, and the
module-level frame is restored afterwards - the test for that exists because a failure would render the NEXT clip at the
PREVIOUS profile's size, which is the kind of thing that shows up as one wrong clip a week later.

**G3.4 is now met** except 3.4.7, which is a claim we cannot make: there is no Premiere or Resolve here, so the docs say
"xmeml v4 written and parsed" and never more.

### G3.5.4 — split and merge

`splitAt` and `mergeAt` in `edit-operations.ts`, with `marks` added to the document on both sides (`EditDocument.marks` and
`_normalise_marks` in `edl.py`). A split is a **marking, not a cut**: the segments are untouched, so nothing that plays
changes, and the test asserts exactly that because a split that mutated segments would silently drop footage from the
export.

Refused at either edge (nothing on one side to drag), and two splits within 100 ms are refused because they are
indistinguishable on screen. `totalUs` sums the segments rather than subtracting start from end, which matters for a
document with a gap removed.

7 new web tests, 274 total; 126 python tests; tsc clean.

### What is left in G3

G3.5's other features. Phase 2 scoped them as: 3.5.1 custom reframe, 3.5.2 text layers, 3.5.3 audio fades and music,
3.5.6 transcript search, with **3.5.5 (waveform/chapters) and 3.5.7 (speaker layouts) deferred** because we produce no audio
peaks and run no diarisation. 3.5.8 (transitions) interacts with the multi-piece join and comes last.

The rule for every one of them: wired through the Canvas2D painter AND the ffmpeg renderer from the same revision, never
one alone.

## Round 13 — text layers, drawn by both surfaces

G3.5.2, and the first feature built under the objective's own rule: *wired through the Canvas2D preview AND the FFmpeg
renderer from the same revision, never preview-only or export-only.*

### The schema was the hole

`overlay` was in `ALLOWED_TOP_KEYS` from the first version of the document and was assigned through with
`raw.get("overlay")` - stored, never validated. A malformed overlay was accepted and then silently ignored by the renderer,
which is the worst combination: the creator sees no error and no result. `_normalise_overlay` now validates it, refuses
unknown fields by name, and bounds every number.

Position and size are **fractions of the frame**, not pixels. One document has to render at 1080x1920, at 480x854 for a
phone profile and at 2160x3840 for 4K; stored pixels would make the text tiny at one size and enormous at another.

### One geometry, two draw calls

`saas/web/features/projects/overlay.ts` holds `overlayBox`, and both surfaces use its numbers:

* the canvas: `textAlign:center`, `textBaseline:middle`, at `centreX`/`centreY`
* the renderer: ASS `\\an5\\pos(centreX,centreY)`, which anchors the centre of the drawn text

That anchor is the whole point. Captions already use `\an5`; picking top-edge for the overlay would have put every text
layer half its own height away from where the preview drew it, and the gap would only be visible when the two were compared
side by side.

### Two bugs only a render caught

**The timestamps collapsed to zero.** The caller passes `dur` in seconds for the hook events; `_overlay_events` read the
limit as microseconds. Every line became `0:00:00.00,0:00:00.00`, libass dropped them, and the clip rendered with no overlay
at all. A unit test inspecting the ASS *text* would have passed - it did contain `HELLO OVERLAY`.

**And that is why the proof is a pixel comparison.** Rendering the same clip twice, with and without the overlay, and
comparing decoded frames found it immediately: **0 differing bytes** before the fix, **68,699** after.

### Also fixed

* `paintKey` did not include the overlay, so editing a text layer whose range was on screen would not repaint - the change
  would appear only after a seek.
* The canvas `draw` returned early when no captions were on screen. The overlay is now painted before that return, so it
  does not blink out between caption groups, and it is drawn even with captions switched off.
* Braces in the text are escaped: ASS reads `{...}` as override codes, so a creator's text must not be able to restyle the
  clip.

26 parity tests, mutation-checked (breaking the unit conversion fails 3). 274 web tests, 126 python tests, tsc clean.

### G3.5 status

3.5.2 done. Remaining: 3.5.1 custom reframe, 3.5.3 audio fades and music, 3.5.6 transcript search, 3.5.8 transitions.
Deferred with reasons: 3.5.5 waveform/chapters (no peaks produced), 3.5.7 speaker layouts (no diarisation).

## Round 14 — the text layer gets a way in

Round 13 shipped text layers that render on both surfaces but could only be created through the API. A feature nobody can
reach is not shipped, so this round adds the authoring surface.

`setOverlay` in `edit-operations.ts` clamps everything to the bounds `edl.py` enforces: position inside the frame, size
between 0.02 and 0.4, colour as `#RRGGBB`, times inside the clip. Doing that client-side is not duplication for its own
sake - a 422 after a creator has positioned their text is a bad trade for saving a few lines of validation.

`TextLayerField` in the editor's sidebar: a text input, a **3x3 position grid**, a colour picker, a size slider and Remove.
The grid rather than two sliders because a creator is choosing "top", "middle" or "bottom", not 0.37, and a grid cannot
produce the off-screen values a free slider can.

It edits the **stored document** through `EditorActions.overlay`/`setOverlay`. There is deliberately no preview-only draft,
because a draft is exactly how a preview comes to disagree with its export - the failure this whole phase is written to
avoid.

**One defect found by building it:** the component was first inserted with an `if` guard on an anchor (`SurfaceSwitch`) that
had been deleted in an earlier round, so the guard silently skipped and the component was never written. TypeScript caught
it as "Cannot find name"; the insertion had to be made unconditional with an assertion that the anchor exists.

Six new `setOverlay` tests and two wiring tests. 282 web tests, 126 python tests, tsc clean. Verified in a browser at
1280x900 against the built CSS: 3 columns, 9 cells, the active one highlighted, colour/slider/Remove laid out below, no
overflow, no page errors.

## Round 15 — transcript search

G3.5.6. The reference has "Search in script" above the transcript; ours searches the words we already hold, so it needs no
request, no index and no new storage - which is why it is one of the few editor-parity features that is genuinely cheap.

`transcript-search.ts` holds the matching rules, and they are the part worth testing: a transcript is ASR output, so
"Octopus," carries a comma nobody types, and "don't" carries an apostrophe a phone keyboard may send as a right quote.

* single word matches as a **prefix**, so "octo" narrows as you type rather than requiring the whole word
* a multi-word query matches a **phrase** across consecutive words - "can only" must not match a "can" on one line and an
  "only" on another
* every word of a phrase is reported, so the whole run can be highlighted rather than its first word
* apostrophes are optional on both sides
* an empty query finds **nothing**, not everything

### The bug the tests caught

Matching originally ran against the raw ASR text. If "octopuss" was corrected to "octopus", searching "octopus" returned
nothing - for a word the creator could see on screen. `searchTranscript` now matches the DISPLAYED words, which is also why
the original misspelling stops matching: it is not what the transcript shows.

That test was written with the wrong expectation first (it assumed one hit where a prefix match legitimately gave two), so
the assertion was corrected rather than the code. Worth saying plainly, because "the test failed so the code is wrong" is
the wrong instinct about half the time.

### Also

* a hidden word stays searchable, because a creator who removed a word needs to find it to put it back
* the match count is shown, because a search that silently finds nothing is indistinguishable from one that did not run
* matches are marked with a background rather than only being counted

13 search tests, 295 web tests, 126 python tests, tsc clean. Verified in a browser at 1280x900: the field sizes to its
column, the count reads "2 matches", both matches are highlighted, no overflow, no page errors.

### G3.5 status

Done: 3.5.2 text layers, 3.5.4 split/merge, 3.5.6 transcript search.
Remaining: 3.5.1 custom reframe, 3.5.3 audio fades and music, 3.5.8 transitions.
Deferred with reasons: 3.5.5 waveform/chapters (no peaks produced), 3.5.7 speaker layouts (no diarisation).

## Round 16 — the reframe was never drawn by anything

The audit line I had been putting off, and it was worse than suspected. `geometry.crop` was:

* accepted by `edl.py` and range-checked
* written by the editor's "Crop to 80%" button
* **read by nothing.** Not the preview, not the export.

So a creator could crop, see nothing change, export, and get an uncropped file - with no error at any point. The G3.2 gate
recorded crop as working because the *quick dialog* has its own crop layout mode (`layout: "crop"`, centre crop), which is
a different feature from the editable window this stores.

### Both halves fixed, from one stored value

**Export:** `_crop_chain(crop, src_w, src_h)` turns the fractions into an ffmpeg `crop=w:h:x:y`, applied **before** the
layout chain so the reframed region fills the clip. Doing it afterwards would cut a hole in the finished picture instead.
The geometry is computed from the **cropped** frame, because caption position and band height depend on the aspect that
ends up on screen. Both filter paths are covered: the joined one crops `[vsrc]` after `_join`, because cropping each piece
first would not line up at the boundaries.

**Preview:** a CSS `scale` + `translate` on the video element, which is the exact equivalent of taking a window of the
source and filling the box with it.

**Plan:** `_crop_of` refuses a nonsense crop rather than half-applying it - zero width, a window that runs past the frame, a
string where a number belongs, or a crop covering the whole frame (treated as none). A document stored before the schema
validated `crop` could still hold any of those.

### Proven on pixels

| Check | Result |
| --- | --- |
| right half of a 1000x500 source | `crop=500:500:500:0` |
| a 0.1% window | clamps to 2x2, never zero |
| odd-sized source | both dimensions even (yuv420p) |
| rendered frames, crop vs no crop | **4,055,988 bytes differ** |

Mutation-checked: disabling `_crop_chain` in `render_clip` fails the pixel test.

29 golden tests, 296 web tests, 126 python tests, tsc clean.

### G3.5 status

Done: 3.5.1 custom reframe (render + preview), 3.5.2 text layers, 3.5.4 split/merge, 3.5.6 transcript search.
Remaining: 3.5.3 audio fades and music, 3.5.8 transitions.
Deferred with reasons: 3.5.5 waveform/chapters, 3.5.7 speaker layouts.

**Still not built:** the drag interaction. The crop is honoured end to end but is set by a fixed "Crop to 80%" button; a
creator cannot choose their own window yet. That is UI work on top of a working pipeline, not a missing capability.

## Round 17 — audio fades, and music recorded as not built

G3.5.3, the fades half. The `audio` key was the third field of this shape: accepted from the first schema, assigned through
with `dict(raw.get("audio") or {})` — stored, never validated, never read.

### Validated before it is read

`_normalise_audio` refuses by name: an unknown setting, a negative fade, a fade longer than the clip (two 9 s fades on a 10 s
clip would leave no sound in the middle), and a gain outside -30..+12 dB.

**`music` is refused as an unknown setting**, and that is the honest answer rather than an oversight. A music bed is a
second ffmpeg input plus a ducking rule — materially more than "audio settings", and not something the objective implies.
Recording it as refused-by-name is better than a key nothing reads.

### Applied after loudnorm, not before

`_audio_chain` composes `volume` and `afade`. The order matters and is asserted: `loudnorm` measures the programme and
normalises to a target, so a fade placed ahead of it would be measured as part of the clip and partly undone. After it, the
fade quietens the finished mix — which is what "fade the music out" means.

The fade-out is timed from the **clip's** end, not the source's, so a trimmed clip's fade lands on the exported length.

### Measured, not assumed

`volumedetect` reports at **INFO** level. Passing `-v error` swallows the measurement, which is how a fade test can pass while
measuring nothing — so the helper deliberately does not.

| Measurement | Plain | Faded |
| --- | --- | --- |
| first 0.3 s, 2 s fade-in | -13.2 dB | **-34.6 dB** |
| last 0.3 s, 2 s fade-out | -13.5 dB | **-34.7 dB** |

Mutation-checked: disabling `_audio_chain` in `render_clip` fails 2 tests.

### UI

`AudioField` in the editor's sidebar: Fade in, Fade out, Volume, each a slider with its value. Verified in a browser at
1280x900 — three rows, columns `62px / 198px / 48px`, values `0.8s`, `1.2s`, `-6 dB`, no overflow, no page errors.

### G3.5 status

Done: 3.5.1 custom reframe, 3.5.2 text layers, 3.5.3 audio fades, 3.5.4 split/merge, 3.5.6 transcript search.
Remaining: **3.5.8 transitions** — the last one, and the one that touches the multi-piece join.
Deferred with reasons: 3.5.5 waveform/chapters (no peaks produced), 3.5.7 speaker layouts (no diarisation), music bed
(second input plus ducking, above this objective's scope).

## Round 18 — transitions deferred, and a worse bug found on the way

I went to build 3.5.8 and stopped, because checking feasibility first turned up something that invalidated the premise.

### The preview played footage the export cuts

`player-time.ts::documentRange` took the **first segment's start** and the **last segment's end** and treated everything
between as one continuous range. `caption-painter.ts::insideDocument` did the same. So for a document with a removed gap:

* the export correctly cuts the gap — `_join` builds one `trim` per segment
* the preview played straight through it, captions and all

A creator who removed a gap watched a preview containing the footage they had just deleted, and got a file without it. That
is the exact class of failure the both-surfaces rule exists to prevent, and it had been there since the trim work.

Worse: `playWindow` is used by the player, so this was not a rare state. Any clip with a cut gap previewed wrong.

### Fixed with a real mapping

* `piecesOf` / `outputToSource` / `sourceToOutput` / `outputDurationUs` — segments carry their own `output_start_us`, so the
  mapping is a lookup rather than an assumption
* `skipToAfterGap` — the proxy plays continuously and cannot know about the cut, so the player jumps from a removed range to
  the **start of the next piece**. Landing on the previous piece's last frame would show it twice
* `insideDocument` now tests membership of any segment, so a caption cannot show over removed speech

**Output time is continuous by construction** — the gap exists in the *source*, not in what the creator sees. I wrote that
test wrong first (expecting output 4.0s to map to null) and corrected the test, not the code, once the mapping showed the
truth. Worth recording because the wrong fix is the tempting one.

Nine new tests, mutation-checked: restoring the first-start/last-end behaviour fails 2.

### 3.5.8 transitions: deferred, with the reason

The preview is **two `<video>` elements** (the sharp band and a blurred fill), positioned by CSS, driven from one proxy. A
crossfade between two *segments* needs two decoders simultaneously plus an overlap that shortens total duration, and the
export's `xfade` would have to agree with it frame for frame. Building the export half alone is exactly what the objective
forbids; building both is a larger piece of work than the remaining budget for this group, and doing it badly would put a
half-working effect in front of creators.

Recorded as deferred rather than stubbed. Nothing in the UI offers a transition, so nothing is a dead control.

312 web tests, 126 python tests, tsc clean, built and served.

## Round 19 — the same shape of bug, in the editor

After round 18's discovery I swept every place that reads `segments[0]`. Three more, and two of them were destructive.

### The length control would have undone a cut

`clip-editor.tsx` built the "Clip length" sliders from `segments[0]`, and the trim handler passed `segments[0]`'s far edge
as the other bound of `trim()`. On a document with a removed gap that rebuilt it as **one continuous segment** — the
creator's cut, silently gone, with a valid-looking save afterwards.

The sliders now use the **outer bounds** (`pieces[0].startUs` to `pieces[last].endUs`), and `trim()` keeps its correct
behaviour of clipping each piece and re-deriving the output offsets.

### The displayed length counted the removed gap

`segment.source_end_us - segment.source_start_us` is the **span**, which includes footage the clip does not contain. A 5 s
clip made of a 3 s and a 2 s piece with 5 s cut from the middle displayed as **10 s**. Now summed from the pieces, with
"It plays in N parts" when there is more than one.

### The export payload described only the first piece

`onExport` sent `segments[0].start`/`.end` as the flat `start`/`end`. Those are a summary rather than the instruction — the
server renders from `clip_edits` — but a summary that contradicts its document is a trap for the next reader. Now the outer
bounds.

### Why the tests matter more than the fix

My first attempts at these tests **did not catch the mutations**. They exercised `trim()` directly, which was already
correct, so restoring the `segments[0]` bug in the component still passed 316 tests. The wiring test that finally caught it
had to anchor on the implementation's own signature — `indexOf("setTrim:")` was finding the *type declaration* first.

Three tests now fail if the component goes back to reading `segments[0]`: 318 web tests, mutation-checked.

### G3 status after this

The audit question this round was "does anything else assume one continuous segment", and the answer was yes, in three
places. **G3.2 is now genuinely done** — it was marked done in round 1 with a broken segment mapping underneath it, and
rounds 18 and 19 are the correction.

## Round 20 — G3 closed, record corrected

All five G3 boxes are ticked in `Goals.md`, each with the evidence that proves it and, where relevant, the correction.

### The audit question this round

"Does anything else store a field nothing reads, or assume a single segment?" I checked every top-level document key
against the renderer:

| Key | Read by the renderer |
| --- | --- |
| `segments` | yes — `_join` builds one trim per segment |
| `geometry.crop` | yes, since round 16 (`_crop_chain`) |
| `geometry.caption_style`, `.layout` | yes |
| `overlay` | yes, since round 13 |
| `audio` | yes, since round 17 |
| `marks` | **no, by design** — split points change nothing that plays |
| `source` | **no** — an unused escape hatch, never populated, never read |

Only `source` is a genuine dead field, and it is one key that is always `{}`. I left it rather than removing it, because a
schema change to drop it would need a migration and buys nothing; it is recorded here so the next reader does not wonder.

### G3.5's per-feature criterion

The goal asks for "an edit fixture, one expected frame or audio check on both surfaces, undo/redo and fallback" *per
feature*. Undo was generic, so nothing proved the new operations were undoable. Six fixtures now do — text layer, reframe,
audio fades, split, layout and caption style each assert that undo restores the previous document exactly and redo
reapplies it.

### Test-suite honesty

`python -m unittest discover` in the worker image reports 116 errors. Every one is a missing optional dependency
(`psycopg_pool`, `jwt`, `botocore`) in tests that import the API stack; none is a failure.

**Measured against the base commit, which is the only comparison that means anything:**

| | Base commit | Now |
| --- | --- | --- |
| errors | 146 | **116** |
| failures | 44 | **0** |

So the suite is better than when this goal group started, and no test I added is among the errors.

## Round 21 — two Phase items tightened before closing

Before marking the goal complete I re-read the objective's own Phase 3 and Phase 5 wording, and two items needed more than I
had given them.

### Phase 3 names "subtitle bounds", and I had only made the fixture

`subtitled.mp4` existed but nothing exercised `_clear_source_captions` — the logic that moves OUR captions out of the band
where the SOURCE's burned-in text already sits. Five tests now pin it: a caption inside the band is moved, one far from the
band is left alone, the moved caption stays inside the frame, it never lands on the hook, and a band outside the frame is
ignored rather than causing a jump.

### Phase 5 names b-roll, and it is not this goal's

`b-roll`, `broll` and `b_roll` appear nowhere in `saas/`, `studio/` or the schema. There is no asset library and no table for
one. `Goals.md` puts stock and generative assets under **G9.2**, which is where it belongs: it needs provider routing,
quoting, provenance and caching. Building it inside G3.5 would have meant inventing a subsystem the plan already assigns to
another goal.

Recorded as deferred with that reason rather than left as an unexplained absence.
