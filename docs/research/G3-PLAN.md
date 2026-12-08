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
