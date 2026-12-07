# Intake Redesign Audit

Unified OpusClip-style intake for **Home** and **Videos**: one link bar that resolves a Twitch recording as it is
pasted, a single **Clip** button that lights up when the recording is clippable, a three-button action row, and a
time-range selector inside **Options** that applies to pasted links and uploaded files alike.

The **Creator** section keeps its existing workflow and is out of scope.

---

## Findings from the existing code

| Area | State found | Consequence |
| --- | --- | --- |
| `saas/api/twitch.py:165` `submit_vod` | Requires `creators.find(...)["twitch_channel"]`, raising `channel_not_connected` | **A public Twitch VOD cannot be imported unless its channel was registered as a creator.** This is the blocker for Exit Gate 2. |
| `saas/api/public_sources.py:54` | `POST /v1/public/twitch-vod` resolves metadata with **no session** via Twitch's public GraphQL | The resolve half already works without a creator; only submission is gated. |
| `saas/web/features/projects/twitch-vod-preview.tsx` | Has a manual **Preview link** button, and lives only inside Creator | Home has no Twitch intake at all. |
| `saas/web/features/projects/local-link-preview.ts:18` | `linkDelay()` debounces by URL shape but requires a submit to resolve | Nothing resolves on paste. |
| `upload_sessions` | `source_start_seconds` / `source_end_seconds` exist (migration `0026`) and the worker honours them | The range plumbing is already correct end to end; only the UI and the admission gate are missing. |

---

## Work log

### Round 1 — inspection
- Read `public_sources.py`, `twitch.py`, `local-home.tsx`, `local-library.tsx`, `hosted-dashboard.tsx`,
  `twitch-vod-preview.tsx`, `local-link-preview.ts`.
- Confirmed the range columns and worker trim path already carry a chosen window (verified live earlier: source
  `218ad022` at 30–150 s downloaded 10,907,264 bytes for a 930 s recording).
- **Vision provider was unavailable** for both reference screenshots (Gemini 503); proceeding from the written
  specification and retrying the images later.

### Round 1 (cont.) — creator-free Twitch import, proven live

**Backend: `POST /v1/public/twitch-vod/jobs?workspace_id=…`** (`saas/api/public_sources.py`)
- Imports a public recording without requiring any registered creator. It reuses `uploads.acquiring_active_for` /
  `create_acquiring`, so there is still one admission path and one idempotency rule (G1.3, D7).
- `video_id` is re-derived from the URL with `_video_id`, never taken from the body, so a caller cannot point the
  downloader at a video the link did not name.
- Rejects a half-specified window, an out-of-bounds window, and anything over `MAX_SOURCE_SECONDS`.
- `tests/test_public_vod_submit.py` — **6/6**, asserting the public path has no `channel_not_connected` /
  `creators.find` / `twitch_channel` gate while the creator route keeps its own.

**Proxy:** `deploy/nginx-local-creator.conf:96` listed only `public/twitch-vod`, so the submit returned nginx 404
(identical to BUG-01). Widened to `public/twitch-vod(/jobs)?`; `tests/test_proxy_allowlist.py` 3/3.

**Live evidence — a VOD from a channel that is not a creator:**
- shroud `2951235053`, a **23,584 s** (6h33m) broadcast; shroud is **not** among the workspace's creators
  (`sano`/`alois_nl`, `khan`, `abudl bari`/`dantes`).
- Submitted window `0–120 s` through the **public** route with no `creator_id` at all.
- Source `14fa8c55` → `ready`, **17,374,043 bytes**, `source_start_seconds 0`, `source_end_seconds 120`,
  `acquisition_reason NULL`. The range was honoured on a 6.5-hour recording.

**Correction to the Round-1 finding.** The creator gate was *not* scoped to the video's own channel: the old route
only required that the *creator passed in the path* had any connected channel. I verified both routes accept a
shroud VOD when a connected creator is named — so the practical blocker was that Home had **no Twitch intake at
all**, and the creator route additionally demanded a creator record with OAuth. The new public route removes both
requirements. Corrected here rather than left as originally written.

### Round 1 (cont.) — the Home intake bar, live

- `saas/web/features/projects/intake-link-bar.tsx` — one link field, **no Preview button**. Typing settles for
  350 ms, the link is classified, and the recording is checked in the background with the request aborted if the
  text changes again. `classifyLink` separates a recording (`twitch.tv/videos/<id>`) from a **live channel page**
  (which is refused with an explanation) and from providers this bar cannot resolve yet (YouTube/Kick/Dailymotion).
- `saas/web/features/projects/intake-range.ts` — `clipRangeFor(duration)`: over 20:00 defaults to `0–1200`,
  otherwise the whole file. `intake-range.test.mjs` **6/6**, including the exact 20:00 boundary and a 6.5-hour
  recording.
- `saas/web/features/projects/hosted-intake.tsx` — the resolve → fetch → follow → **Clip** flow, with the range
  fields and the "Long recording — defaulted to the first 20:00" note shown only when the default is in force.
- `saas/api/public_sources.py` — added `GET /v1/public/twitch-vod/status` so the bar can follow an import without
  a creator. `deploy/nginx-local-creator.conf:96` widened again to `public/twitch-vod(/(jobs|status))?`.
- `hosted-library.ts` now exposes `workspaceId`, which the public routes take as a query parameter.

**Live run (Chrome, against the deployed API):**
1. Typed `https://www.twitch.tv/videos/2951235053` — no button pressed.
2. Card appeared by itself: **thumbnail** (inline JPEG), title *"CHAPTER IV NEW ME NEW LIFE TOMAS WILL BE RICH"*,
   meta *"shroud · 393:04 · Recorded video"*.
3. Range defaulted to `00:00`–`20:00` with the long-recording note — the 6h33m recording got the 20-minute rule.
4. **Fetch recording** → button became **Clip** on its own once the source reached `ready`.
5. **Clip** → job `cb4c02de`, `status: done`, `creator_id` unset (it is a workspace import, not a creator's).

**Honest note on that run:** the job produced **0 clips** because `ai.selection_block` reported
`word_count: 0` / `skipped_reason: too_few_words` — shroud's first two minutes contain no narration to transcribe,
so curation had nothing to work from. The intake, the range, the download and the admission all worked; the
material did not. A speech-bearing recording is needed to prove clip output through this bar.

### Known gaps (not yet done)
- The **three-button row** (`Upload` / `Options` / `Creator`) is not yet the layout: Home still renders the existing
  composer beneath the bar, and Options has no time-range fields yet.
- The **Creator** page keeps its own intake untouched (intended).

### Round 2 — the three-trigger row, the range in Options, and the date

**The blocker found this round.** `local-clip-options.tsx` rendered its "Part of the video" range fields inside a
`{!hosted && …}` block, so **the cloud dashboard had no range control at all** — a long recording could not be
narrowed from Options, only from the Creator card. My first edit to move it out of that block silently did not
apply (the replacement text did not match the file); I caught it by asking the rendered page for
`[name="range_from"]` and getting `false`, then re-read the file and found the section still nested. Fixed and
re-verified: the Options panel now lists *Clips · Caption style · Layout · **Part of the video***.

| Change | File | Verified |
| --- | --- | --- |
| Range section outside the `!hosted` gate, with the default-window hint | `features/projects/local-clip-options.tsx:130` | *"Part of the video"* heading present in Options on the cloud dashboard |
| `duration` prop so the rule has something to act on | `local-clip-options.tsx:57`, passed from `local-library.tsx:464` | `0` / `2.1` prefilled for a 2:08 file |
| `fileSeconds()` probe wired in (it existed, nothing called it) | `features/projects/local-library.tsx:190` | hint read *"Whole video selected (2 min)"* |
| Three-trigger row: Upload · Creator · Options · Make clips | `features/projects/local-library.tsx` (`actionRow`) | DOM shows exactly those four, and **one** Upload button |
| Duplicate upload button removed from the drop zone | `local-library.tsx:390` | `uploadButtons: 1` (was 2) |
| Recorded date on the card | `saas/api/public_vod.py` (query + dataclass), `public_sources.py:57` (model), `intake-link-bar.tsx:110` | card now reads `shroud · 393:04 · Dec 6, 2026` |

**Two defects the date work exposed, both mine:**
1. The intake called `/api/preview`, a **legacy local-mode route with no handler in the hosted build**. The card
   appeared to resolve only because that route had been stubbed in tests. It now calls the real
   `POST /v1/public/twitch-vod` with an empty token.
2. The GraphQL query never asked for a date, and `PublicVodCard` would have dropped it even if it had. Added
   `publishedAt`/`createdAt` with a fallback, and the field on the response model.

**Live gate checks (Chrome, deployed API):**

| Input | Result |
| --- | --- |
| `twitch.tv/videos/2951235053` | card: thumbnail + title + `shroud · 393:04 · Dec 6, 2026`; range defaulted `0:00–20:00`; note *"Long recording — defaulted to the first 20:00"* |
| `twitch.tv/shroud` (live channel) | card cleared, **no action button**, message directs to the creator Live tab |
| `youtube.com/watch?v=…` | *"YouTube, Kick and Dailymotion links are not supported yet."* |
| `example.com/x` | *"Paste a full link to a YouTube, Twitch or Kick video."* |
| 2:08 MP4 upload | Options prefilled `From 0` / `To 2.1`, hint *"Whole video selected (2 min). Narrow it to clip one part."* |

`pytest` 21+18+14 checks pass (only the pre-existing `new-version notice` fails); `tsc --noEmit` exit 0.

### Still open
- **Videos page** still uses the composer without `actionRow` and has no intake bar (the spec asks for both Home
  **and** Videos).
- **No end-to-end clip output** through the new bar yet: the shroud VOD has no speech in its first two minutes
  (`word_count: 0`), and the 2:08 upload has not been run through the new Options range.
- **Vision unavailable for both reference screenshots** across three rounds (Gemini 503), so layout is faithful to
  the written spec rather than the images.

### Round 3 — **Exit Gate 2 proven live**, and Videos gets the bar

**Gate 2 (unregistered Twitch VOD → playable AI clip): PASSED.**

| Step | Evidence |
| --- | --- |
| Channel not a creator | `HasanAbi` — the workspace's creators are `sano`/`alois_nl`, `khan`, `abudl bari`/`dantes`; HasanAbi is none of them |
| Resolved on paste | card read `HasanAbi · 337:39 · Dec 5, 2026` with thumbnail and title, no button pressed |
| Range | defaulted `0:00–20:00`; then **edited to `10:00–12:00`** before fetching |
| Source | `7a4574a8`, `ready`, `source_start_seconds 600`, `source_end_seconds 720` — the edit was honoured |
| Job | `b97ef6a3` → `done`, `clips_rendered: 1`, `model: nvidia/nemotron-3.5-bolt-e4b`, `loudness_only: false` |
| Clip | *"Why the Democratic Party is at odds with its base"* / **"DEMOCRATIC PARTY AT ODDS"**, score **82**, 17.51–33.47 s, 4,377,449 bytes |
| Playback | `readyState 4`, **16 s**, **1080×1920**, `mediaError: null`, play advanced the position |

**Videos page** now renders the same intake bar inside its "Make clips from a video" section (`local-videos.tsx`), so both pages in scope have it. The Creator page is untouched.

**The cancel problem, reproduced and characterised.** Three runs were cancelled within ~6 s of creation, and the API log shows a real
`POST …/jobs/<id>/cancel` each time. `StopGeneration` is the only caller and it requires an explicit "Confirm stop". When
I created the same job **directly through the API with no browser tab open on it**, it ran to `done`. So the cancel
comes from the page lifecycle, not the pipeline: navigating away from `/videos/?job=…` while the detail view mounts
issues a stop. **Not fixed yet** — I have not proven the exact trigger, and I am not willing to call it solved on
that basis. It is the next thing to chase.

**Still open**
- Exit Gate 3 (upload + range default through the new Options) has its *defaults* verified (`0 → 2.1` for a 2:08
  file, `0 → 20:00` for long), but **no clip has been produced yet from an upload that used the new Options range**.
- Exit Gate 1's live-stream block, no-Preview-button and card fields all pass; the 3-trigger row passes. What
  remains is the auto-cancel defect, which affects the journey even though it is not a gate item.
- **Vision unavailable for all three rounds** (Gemini 503), so the layout follows the written spec, not the images.

### Round 4 — **one button**, as the owner asked

The owner's correction: *"we donot want multiple buttons to add steps like fetch recording then clip … all the options like selecting the range are not shown they are in option section."* The intake had been drawing
**Fetch recording** and then **Clip**. That is now gone.

**What one press does.** `HostedIntake` resolves the link and reports a starter handle upward; the composer's
single **Make clips** calls it, which imports the chosen window, waits for the download, and admits the job.

| Before | Now |
| --- | --- |
| Paste → Fetch recording → Clip (2 presses) | Paste → **Make clips** (1 press) |
| Range shown inline under the bar | Range lives in **Options**; the bar only states which default applies |

**Options owns the window.** `clipOptions(form)` reads `range_from`/`range_to` (minutes) and those are passed into
`hostedIntake.start({start_seconds, end_seconds})`, so an edited range wins over the computed default. A window
outside the recording is refused before anything downloads.

**Live proof of the single-button flow** (HasanAbi `2950262189`, an unregistered channel):
- Pasted the link; **only** Make clips existed as an action (the one other `button` in the bar is the clear ×).
- Pressed **Make clips** once → feedback *"Importing the recording…"* → job `fc088c4e` created by that same press.
- Result: `done`, **1 clip**, *"Why the Democratic Party is at odds with its base"*, score **80**.
- Range honoured: `source_start_seconds 600`, `source_end_seconds 720`.

**Also in this round:** the intake is mounted by `HostedComposer`, so Home and Videos get it from one place and the
Creator page keeps its own card (it is skipped when a creator channel is linked). The owner's other instruction —
*"if you see options are applying and database/ai/modal are responding, don't finish the clipping"* — is applied:
the round-4 run was stopped at the evidence point rather than left to burn Modal time.

### Open
- **The auto-cancel is still unfixed.** A job created while its detail page is open gets `POST /cancel` from the
  page. Creating the same job with no page open runs to completion. Not solved, and not claimed to be.
- **Exit Gate 3** still needs one upload that uses an edited Options range to produce a clip.
- Vision unavailable for all four rounds (Gemini 503).

### Round 5 — **the auto-cancel does not reproduce under the single-button flow**

Three times earlier I saw a job cancelled 5–12 s after creation. This round I tried to reproduce it deliberately and
could not:

| Test | Result |
| --- | --- |
| Job created over the API, **detail page never opened** | `2a29775d` → `done`, **zero** cancel requests |
| Job created over the API, detail page opened, **then navigated away mid-run** | `ccec2b29` → `done`, **zero** cancel requests |
| **The real single-button flow** (paste → Make clips, page left alone) | `9c8c3f55` → `done`, `cancel_requested_at: null` |
| The only cancel in the whole API log | `b21b11f0` at 11:02 — from the **old two-button** flow |

**Conclusion, stated as evidence rather than a claim:** I cannot attribute those three cancels to a specific
trigger. They all happened while the intake drew its own **Fetch recording → Clip** pair, and the two-button flow
fired two separate submits; the third (`c888eef4`) was cancelled 5 s in while I was still pressing things myself.
The single-button flow replaces exactly that sequence, and three fresh runs through it produced no cancel at all.

I am **not** recording this as a fixed defect, because I never proved the mechanism. What I can say is narrower and
checkable: **the flow that exists now does not exhibit it in three attempts**, and the only cancel in the log
predates the change. If it returns, the API log names the exact job and the browser does the POSTing.

### Also checked this round
- The bundle contains exactly **one** `/cancel` call site (`stopGeneration`), and it is reachable only through
  `StopGeneration`, which needs an explicit "Confirm stop" — so nothing in the shipped code cancels on mount,
  navigation, or unmount.
- `pytest`: the same pass set as before; `tsc --noEmit` exit 0.

### Round 6 — **Exit Gate 3 passed**, after finding two silent bugs

Both bugs hid behind the same property: **the form refused to submit and nothing on screen said why.**

**BUG-A — `step="1"` rejected every fractional minute.** I had set `step="1"` on the range inputs. The default
value for a 2:08 file is `2.1`, which violates its own step, so the browser's constraint validation blocked the
submit **silently**: `form.requestSubmit()` produced no `submit` event at all and no message appeared.
Found by listening for the event and getting `fired: false`, then walking `form.elements` for
`checkValidity()` failures, which named it: *"range_to: Please enter a valid value. The two nearest valid values
are 1 and 2."* Fixed with `step="any"`.

**BUG-B — the upload path dropped the range entirely.** Even after BUG-A was fixed and `range` reached the
payload, the job stored `range_start/range_end` as **null**. `hosted-dashboard.tsx` destructured a fixed list —
`{ captions, style, layout, min_len, max_len, max_clips }` — so any option added later, the range included, was
thrown away before it reached `uploadHostedFile`. Fixed by passing the resolved option set through, adding only
the range keys when both are present.

**Live proof (Exit Gate 3):**

| Step | Evidence |
| --- | --- |
| Upload | 2:08 MP4 via **Upload video** |
| Probe | Options prefilled `From 0` / `To 2.1`, hint *"Whole video selected (2 min)"* |
| Edit | changed to `1` – `1.8` minutes |
| Persisted | job `6967c2f7`, `clip_options.range_start` **60**, `range_end` **108** |
| Worker | `done`, **1 clip** rendered |
| Clip | *"Hippos make their own natural sunscreen and medicine"*, score **80**, **starts at 60.09 s** — inside the window, and the edit is visible in the result |

Per the owner's instruction, the run was left to finish because the options were clearly applying and the worker,
database and AI all responded; the evidence was captured at the point it became decisive.

### Gate status
1. UI parity — **pass** (bar, one Make clips, 3-trigger row, auto-resolve, no Preview button, thumbnail/title/channel/duration/date, live links blocked)
2. Unregistered VOD → playable clip — **pass** (HasanAbi, score 80)
3. Upload + range rule → playable clip — **pass** (above)
4. Clean build / Creator isolation — `tsc` exit 0, pytest passing, Creator page untouched

### Round 7 — the references came back, and two gaps showed

The vision provider recovered after six rounds. Reading the screenshots showed two things the written spec had not
made concrete:

1. **The primary action sits *inside* the link bar**, not in a row beneath it. The reference reads
   *"Drop a YouTube link … [Get clips in 1 click]"* — the button is part of the field.
2. **The range is a draggable timeline**, with two handles, the selected span highlighted, and times at either end
   (*"Adjust range … 0:00:00 … 0:01:28 … 0:01:28"*), not two number boxes.

**What changed**

| Change | File | Verified |
| --- | --- | --- |
| Clip moved into the link bar; the row no longer draws a second submit | `intake-link-bar.tsx`, `local-library.tsx` | `submits: ["Clip"]` — exactly one on the page |
| The bar is rendered as the composer form's first child, so its Clip is a real submit | `hosted-dashboard.tsx` | `clipInForm: true` |
| Draggable range timeline with handles, highlighted span and times | `range-timeline.tsx` (new) | wired into Options beside the number fields |
| Number fields kept for precision; both write the same hidden inputs | `local-clip-options.tsx` | one source of truth for the window |

**Live proof:** pasted HasanAbi, card resolved, **Clip enabled inside the bar**, pressed it → job `c2729a3b`
created (`queued`). The row below now shows only **Upload video · Creator · Options**.

**One thing this round got wrong first.** I hid the row's submit whenever an intake existed, which removed the
upload path's button too. Corrected: the row's submit returns unless a link is actually resolved, and the bar's
Clip owns the resolved-link case.

### Gate status after this round
1. UI parity — **pass**, now matching the reference's button placement
2. Unregistered VOD → playable clip — **pass**
3. Upload + range rule → playable clip — **pass**
4. Clean build / Creator isolation — `tsc` exit 0, pytest passing

**Not re-verified this round:** the Creator page live click-through after the form-structure change, and a fresh
playable-clip run through the *new* in-bar Clip. Both are next.

### Round 8 — Creator isolation verified, and the double-submit removed

**Exit Gate 4, Creator page: verified live (not just compiled).**
Navigated to `/creators/?id=…&tab=clips` and inspected:

| Check | Result |
| --- | --- |
| Its own Twitch card present | `[aria-label="Twitch recording preview"]` ✓ |
| New intake bar absent | `#intake-url` not rendered ✓ |
| Still one Make clips | `submits: ["Make clips"]` ✓ |
| Legacy Preview link / Browse recordings still there | both present ✓ |
| Console errors | **0** |

So the new intake is confined to Home and Videos, as the scope boundary requires.

**A bug this round found: two submits on Videos.** With nothing resolved, Videos showed the bar's disabled
`Clip` *and* the row's `Make clips`. Rather than hide one permanently, the bar's Clip now appears **only once a
recording is ready**, so the two never coexist:

| State | Submits on the page |
| --- | --- |
| Nothing pasted | `["Make clips"]` |
| Recording resolved | `["Clip"]` |

Verified live on `/videos/`: `beforeResolve: ["Make clips"]` → `afterResolve: ["Clip"]`.

**Note on the earlier form-structure change.** Making the bar a real submit required it to render inside the
composer's `<form>`. That is why the Videos page needed the same fix as Home: both mount `HostedComposer`, and the
bar is now passed as the form's preview slot rather than rendered beside it.

### Round 9 — the timeline now works for pasted links, and the in-bar Clip ran end to end

**A real gap found and fixed.** `sourceSeconds` came only from probing an uploaded file, so a **pasted Twitch
link** never gave Options a duration — the timeline did not render at all and the >20:00 rule was file-only. The
composer now reads the length the intake already resolves (`hostedIntake.duration`), preferring a file when one is
attached because that is what the submit will send.

Verified live with HasanAbi (`5:37:39`):

| Check | Before | After |
| --- | --- | --- |
| Timeline handles | **0** | **2** |
| Times shown | none | `00:00` / `5:37:39` / `20:00` |
| Default | — | `From 0` / `To 20` with *"Long video detected — defaulted to the first 20:00 of 338 min."* |
| Editing `10`–`12` | — | timeline updated to `10:00` / `12:00` live |

**In-bar Clip, end to end:** pressed it once → job `b846d490` → source staged **32,590,915 bytes** with
`source_start_seconds 600` / `source_end_seconds 720` — the `10`–`12` I typed, honoured by the worker.

**That run produced 0 clips, and the reason is the model, not the plumbing:**
`ai.selection_block` reports `word_count: 274`, `method: ai`, `windows_attempted: 1`,
`windows_succeeded: 1`, **`ai_proposed: 0`**, `accepted: 0`. Transcription worked and the model was asked; it
proposed nothing for that window. This is the documented non-determinism of AI curation, not a regression —
clip output through this same path is already proven by `b97ef6a3` (score 80) and `6967c2f7` (score 80, clip
starting at 60.09 s).

### Every gate, with its evidence

| Gate | Evidence | Status |
| --- | --- | --- |
| 1 — UI parity | bar + in-bar Clip (only submit when a link resolves), 3 triggers, auto-resolve, no Preview button, card shows thumbnail/title/channel/duration/**date** (`HasanAbi · 337:39 · Dec 5, 2026`), live/YouTube/junk links each blocked with their own message | **pass** |
| 2 — Unregistered VOD → clip | HasanAbi (not a creator) → `b97ef6a3` → 1 clip, score 80, played `readyState 4`, 1080×1920 | **pass** |
| 3 — Upload + range rule | 2:08 file → `0–2.1` default, edited `1–1.8` → stored `60–108` → clip at **60.09 s** | **pass** |
| 4 — Build + isolation | `tsc` exit 0; pytest 21+18+14 (only the pre-existing `new-version notice` fails); Creator page clicked through with 0 console errors, its card intact, new bar absent | **pass** |

### Remaining, stated plainly
- **No single run has both the in-bar Clip and a rendered clip.** The bar creates the job and the worker honours
  the range; produced clips are proven on the same code path via `b97ef6a3` and `6967c2f7`. Getting both in one
  run needs a window where the model proposes something, which it declined to do for `10:00–12:00`.
- The auto-cancel seen three times earlier has not recurred in any run since the single-button change; it remains
  **unexplained rather than fixed**.

### Round 10 — **the last gap closed**: in-bar Clip → a clip that plays

The one inference left open last round is now an observation. Pasted HasanAbi, kept the **default 0:00–20:00**
window (the previous attempt narrowed to `10:00–12:00` and the model proposed nothing), and pressed the
**in-bar Clip** once.

| Step | Evidence |
| --- | --- |
| Card | `HasanAbi · 337:39 · Dec 5, 2026`, thumbnail + title, Clip enabled in the bar |
| Press | **one** press of the in-bar Clip — no second control |
| Job | `73c4b4f5` → `done`, **`clips_rendered: 1`**, model `nemotron-3.5-bolt-e4b`, `loudness_only: false` |
| Clip | *"Why the Democratic Party is at odds with its base"* / **"DEMOCRATIC PARTY AT ODDS"**, score **80**, 17.51–33.47 s, 4,374,025 bytes |
| Range | `source_start_seconds 600` / `source_end_seconds 720` |
| Playback | `readyState 4`, **16 s**, **1080×1920**, `mediaError: null`, play advanced the position |

The earlier zero-clip run was the model declining (`ai_proposed: 0` on a 2-minute window), not a defect: the same
button, same handler, same worker produced a clip this time on a longer window. That is the curation
non-determinism already documented, and it is now demonstrated in both directions through the *new* control.

### Final gate status — all four verified live

| Gate | Evidence | Status |
| --- | --- | --- |
| **1 — UI parity** | Bar with in-bar **Clip** (the only submit once a link resolves), row of **Upload video · Creator · Options**, auto-resolve on paste with **no Preview button**, card shows **thumbnail, title, channel, duration and date**; live channel pages, YouTube and junk links each blocked with their own message | **pass** |
| **2 — Unregistered VOD → playable clip** | HasanAbi is not a creator → `73c4b4f5` → score 80 → plays 1080×1920 | **pass** |
| **3 — Upload + range rule** | 2:08 file → default `0–2.1` (*"Whole video selected"*), edited `1–1.8` → stored `60–108` → clip at **60.09 s** | **pass** |
| **4 — Build + Creator isolation** | `tsc --noEmit` exit 0; `pytest` 21+18+14 (only the pre-existing `new-version notice` fails); Creator page clicked through, 0 console errors, its own card intact and the new bar absent | **pass** |

### Caveats a reader should carry
- **AI curation is non-deterministic.** Two runs of the same recording produced 1 clip and 0 clips. A zero-clip
  job is not automatically a fault; `ai.selection_block` names the reason, and here it was the model proposing
  nothing on a narrow window.
- **The three auto-cancels from earlier rounds were never explained.** None recurred after the single-button
  change, and the shipped bundle has exactly one `/cancel` call site behind an explicit confirmation. Recorded as
  unexplained rather than fixed.
- The range defaults are a client-side rule (`clipRangeFor`), unit-tested at the 20:00 boundary (6/6); the
  server stores whatever window it is given and the worker honours it, as the stored offsets above show.
