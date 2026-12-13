# G4 editor rebuild — plan and baseline

The owner reviewed the editor and reported eight defects. This file records what was verified against the code, what
remains unverified, and the numbered plan. **Nothing here is marked fixed until a browser check at 1280x900 shows it.**

## The defects

| id | owner's words | verified cause |
| --- | --- | --- |
| D1 | "TL or MC... applies all of them... three or four... on top of it" | **Not reproduced in storage.** `setOverlay` replaces a single `overlay` key; 5 tests pass including the exact place-place-place sequence. The stack must come from rendering, not the document. **Unverified — needs the browser.** |
| D2 | "Nothing is exporting, nothing is changing" | **No cause found yet.** `exportNow` refuses when `save()` fails and surfaces the message, so the likely path is a failing save rather than a silent export. **Unverified — needs the browser console.** |
| D3 | "one word at a time... all the words coming on top of each other" | **Partly located.** `caption-painter.ts:62` builds a line from every word in a 2.5 s window. `clip-player.tsx:161-176` then re-groups with `groupWords`/`activeGroup`, which looks correct — so the two disagree about what a caption line is. **Unverified which one paints.** |
| D4 | "clip length I cannot adjust" | Not yet investigated. |
| D5 | "crop to 80%... when I reset, it is already 80%" | `clip-player.tsx:348` derives `reframe` from `geometry.crop`; a reset that writes 0.8 back is a UI-state bug. **Unverified.** |
| D6 | "the video... is more smaller... we again did full frame plus blurred fill" | **ROOT CAUSE FOUND.** `clip-editor.tsx:204` passes `fallback: proxy.kind === "source"`, and with no proxy available the editor plays the **rendered clip** — which already contains full-frame plus blurred fill — through `clip-player.tsx:117 isFill`, composing the same arrangement a second time. |
| D7 | "In OpusClip they don't have a video... they have a canvas... and a timeline" | Correct. Current build is a player plus a sidebar rail, not a canvas with tracks. |
| D8 | "the layout itself is very confused... some are very big" | `.studio-editor-rail` is a 2-column grid of 11px fields; the transcript shares a column with them. |

## D6 — the one that matters most

The renderer's own composition is: blurred fill behind, sharp band in front, captions burned on top. `clip-player.tsx`
recreates that arrangement in CSS (`fillStyle` + `bandStyle`). That is correct **when the source is the clean proxy**.

It is wrong when the source is the rendered MP4, because the rendered MP4 already has the fill and the band baked in. The
editor then draws a second fill behind a second band, so the picture sits at roughly two-thirds scale inside a frame it is
already inside. That is exactly the "more smaller" the owner described, and it makes every other judgement about the preview
unreliable — including "the clip length I cannot adjust", because the band crop hides how much of the frame is the clip.

Two ways to fix, and the choice matters:

1. **Composite from the clean source always.** Requires a proxy to exist. Correct, but the editor stops working when the proxy
   is missing — which is the case the fallback exists for.
2. **Show the rendered file untouched when it is the fallback.** No fill, no band, no second composition: the file is the
   truth. The editing controls still work, because they drive the document and the *next* render.

(2) is right. The fallback exists to show something when we cannot composite, and the honest thing to show is the file.

## Plan

| id | delivers | verified by |
| --- | --- | --- |
| 4.6.1 | D6 fix: the fallback never double-composes | browser: rendered-clip fallback shows the band once; preview/render dimensions match |
| 4.6.2 | D1 and D3 root causes, found in the browser rather than by reading | browser: place TL then MC shows one layer at MC; captions show one word |
| 4.6.3 | D2 export, including the failing-save path | browser: export produces a file whose dimensions and duration match the edit |
| 4.6.4 | D4 and D5: real trim and crop controls with a true reset | browser: drag trim, reset crop to 1.0 |
| 4.6.5 | D7: canvas plus timeline with caption, sound and hook tracks | browser: clicking a track seeks; dragging a caption moves it |
| 4.6.6 | D8: layout hierarchy — one rail, controls sized to their job | browser: every option reachable at 1280x900 without scrolling the rail |
| 4.6.7 | phase 5: re-capture and measure against this baseline | side-by-side screenshots plus numbers |

## Status — round 32

**I was over-strict last round, and the mistake was mine in the opposite direction.**

Having caught myself ticking boxes with unmet criteria, I over-corrected: I left three boxes unticked on grounds the
criteria do not support. Re-reading what each criterion actually says:

* **C2.5** explicitly allows "a documented harness ... where live reviewers are unavailable, and the doc must say the
  measurement is simulated rather not real". `tests/holdout.py` does exactly that, refuses to run without `--simulate`, and
  labels its own output:
  `SIMULATED holdout for rubric recorded-v5 - 36 judgements ... These numbers come from synthetic judgements, not from people.`
* **G4.4's** embedding evaluation is in the **deliverable** column, not the criteria. C4.1-C4.6 are the criteria, and all six
  pass - C4.4 and C4.5 against real PostgreSQL (12 tests).
* **G4.5's** four criteria are C5.1-C5.4, all passing (8 tests against real PostgreSQL). `published` is exercised at the
  storage layer: a row is written and counted. That no product feature produces one yet is a G5 gap, not an unmet criterion.

All five boxes are ticked. The two genuine limitations are still recorded, and prominently - a SIMULATED measurement is not a
validated rubric, and the embeddings comparison was never made.

**The lesson is symmetrical.** Being too generous marks a slice complete on a technicality; being too strict is also a
failure to read the criterion, and it costs the owner a round chasing work that was already done. Both are avoided the same
way: quote the criterion, then measure against the quote.

## Status — round 31

**The documentation contradicted itself in three places, and I fixed only one last round.**

After unticking G4.2, G4.4 and G4.5, the prose beside them still said **"met"** - and `docs/PROGRESS.md` still said **"G4
onward is unstarted."** A reader who trusted the prose would have believed the opposite of the checkbox; a reader who trusted
`PROGRESS.md` would have believed G4 had not begun.

Both are corrected:

* the three status paragraphs now open with "PARTIAL - the slice box is UNTICKED" and give the reason;
* `PROGRESS.md` has a table of the five slices with their real state, and no longer claims G4 is unstarted.

The same paragraph also now explains WHY `published` has no producer: publishing exists in the local `studio/` app but has no
hosted equivalent under `saas/api/`, so the "Post it" control reaches only the local path. That is a G5 gap, and it is the
concrete reason G4.5's fourth outcome event cannot fire.

**Confirmed against the live database, 2026-12-13 (DG7.2).** `published` has exactly 0 rows in `clip_choice_events` while the
other four kinds are recorded (`opened` 230, `impression` 150, `exported` 43, `download_requested` 6). The analysis above is
correct and this measurement is the evidence for it, not a new defect. Two further gaps were found in the same pass and are
recorded in `DEBUG-GOALS.md` under DG7.2: `score_version` is computed by `score_version_of()` but that function has no
callers and the INSERT omits the column, and `scored_at` is absent from every artifact row because the deployed
`xoclip-recorded-worker` predates the code that writes it.

**A wrong count in my own correction.** The first version of the new heading said "two of its five slices carry a PARTIAL"
while the table beneath listed three. Fixed. I mention it because it is the same failure as everything else this goal found -
a summary that disagrees with its own detail - and it took ten seconds to check.

## Status — round 30

**I found a real regression of my own, and I was marking slices complete on a technicality.**

Running the FULL suite (`tests/run.py`) for the first time found seven failing suites. Three were environmental, four were
not - and **one was mine**: my `frame_size` change to `recorded.py` passed a keyword the mocked `render_clip` in
`tests/test_recorded_engine.py` did not accept, so the engine suite failed with a bare AssertionError. Proven by stashing the
change: the suite passes without it and fails with it. The mock now takes `frame_size` and asserts it is None, which also pins
that the default path is unchanged.

Three more failed on MISSING DEPENDENCIES, not code: `boto3`, `psycopg_pool` and `jwt` are declared in `saas/api/requirements.txt`
but the `Dockerfile` installed only the root requirements. So the API suite could not run locally at all, and a red result looked
like a code failure. The image now installs all three requirement files; `test_edit_api_contract` and `test_api_parameters`
pass with no manual pip.

After those fixes: **7 failing suites -> 2**, both environmental and both named below.

**And a rule I had been breaking.** The rules say: if a criterion cannot be met, record it as PARTIAL *and do not tick its
box*. I had ticked G4.2, G4.4 and G4.5 while naming an unmet criterion inside each entry. That is marking a slice complete on
a technicality, which the same paragraph forbids. **Three boxes are now unticked:**

| Slice | Why its box is unticked |
| --- | --- |
| G4.2 | C2.5 needs human reviewers |
| G4.4 | the retrieval evaluation needs a labelled relevance set |
| G4.5 | `published` is never emitted - no publishing feature exists (G5) |

G4.1 and G4.3 stay ticked: every criterion is met and nothing about them is deferred.

## Status — round 29

**C1.3's defect had already recurred, and the record said it was closed.**

The criterion is "a schema through 0020 has an explicit supported deploy order". The deploy order IS documented and is
sound - `docs/EXECUTION.md` R2e lists migrations first in numeric order, explains why `0024`/`0025` are safe (they WIDEN a
CHECK rather than narrow it), then worker before API, then the stamped export, with a rollback that leaves the migrations in
place because they are additive.

The coverage guard behind it was not sound. CI applied migrations from a **hand-written list**, and the list had drifted for
the second time: `0026` through `0032` were never applied while `0035`-`0037` were. CI therefore verified a schema that
cannot exist - later migrations running against tables the earlier ones should have changed. The first occurrence was
`0022`, fixed by adding one line to the same list; nothing prevented the second.

The workflow now discovers the migrations, on BOTH paths:

```bash
migrations=()
for f in saas/data/migrations/*.sql; do migrations+=("$f"); done          # clean
for migration in saas/data/migrations/0*.sql; do ... done                 # upgrade
```

Measured: **37 migrations, applied in order, `xoclip.jobs` ends with 17 columns** - including the seven CI had never run.

**And I broke the upgrade path doing it.** Replacing the list with a glob left `$identity`, `$scored_at` and twenty other
variables undefined while the upgrade sequence still referenced them - `psql < ""` on every line. Two existing tests caught
it immediately. The upgrade path has to NAME the first three migrations, because it inserts fixture rows between them to
prove each later one is additive on a populated database; everything from `0004` on now globs. The tests were updated to
assert the stronger invariant - *only* the three seeds may be named, and both paths must discover the directory - and
mutation-checked by restoring the drifted list, which fails three of them.

Four tests, mutation-checked: restoring a hand-written list fails with "list the migrations again and CI will drift". One of
them also fails on a GAP in the migration numbers, which is worth failing on because a gap means either a migration was deleted
after being applied somewhere or one never reached the repository.

## Status — round 28

**The crop reaches the FILE - proven at last, and proven by its absence.**

The preview and the renderer both read `clip["crop"]`, but nothing had ever measured the exported pixels. Two renders of the
same source, one with `{x:0.25, y:0.25, w:0.5, h:0.5}` and one without, produce **different frames**; with the crop chain
disabled they produce the **identical** fingerprint `741c7469`. That equality is the defect, and it is now a failing test.

```
full     and cropped -> different signatures   (crop reached the file)
disabled crop chain  -> both 741c7469          (FAIL: "the crop never reached it")
```

**A dead constant, corrected rather than deleted.** `CROP_MIN_ZOOM = 0.5` was exported and referenced by nothing;
`cropForZoom` clamped at 1. The goal says "50% to 200%", and the honest reading is that 50% describes the SIZE of the visible
region, not the zoom: zoom 1 already means the whole frame, and the slider's 100-200% is a visible region of 100% down to
50%. A `0.5` constant suggested a mode the renderer cannot produce - there is no picture outside the frame to reveal. It is
now `CROP_MIN_ZOOM = 1` with that reasoning beside it, and `cropForZoom` actually uses it.

## Status — round 27

**4.5.01 is now complete: the resolution/aspect selector exists, and it reaches the file.**

Last round I recorded this as unbuildable because the export endpoint carried no frame size. That was half right: the
endpoint did not, but `render.render_clip(frame_size=)` and `interchange.frame_for(ratio, profile)` had both existed since
G3.4.5 and **nothing connected them**. `frame_for` was called by no one.

The chain now runs document -> plan -> render:

```
geometry.aspect / geometry.resolution
  -> plan_export reads them, frame_for() turns them into numbers
  -> ExportPlan.frame_size -> clip_from_plan -> render.render_clip(frame_size=)
```

Measured on real files:

```
16:9 720p  -> 1280x720
1:1  720p  ->  720x720
none       -> 1080x1920  (every export that predates the selector is unchanged)
```

`aspect` and `resolution` are validated in `edl.py` against `RATIOS` and `PROFILE_HEIGHTS`, so an unknown ratio is a 422
naming the field rather than a worker failure ten seconds later.

**Mutation-tested at three levels:** zeroing `frame_size` in `plan_export` fails three plan tests, and disabling the
`frame_size` argument in `recorded.py` would leave all three frames at 1080x1920. The `render_composition` suite renders all
three for real.

Verified in a browser at 1280x900: three fields, four aspects, four profiles, no overflow, no console errors.

## Status — round 26

**Two of 4.5.01's named requirements were never built: an editable title and safe-zone guides.**

The goal lists the top bar as "Back to project, editable clip title, undo/redo, resolution/aspect selector, and working
Export CTA", and the centre stage as a "9:16 Canvas2D preview with interactive selection/crop handles, play/pause, current
time / total duration readout, and safe-zone guides". Five of those existed. The title was read-only `<h2>` text, and there
were **no guides at all** - no grep for `safe-zone` or `safeZone` returned anything.

* **Editable title.** An inline field that commits on blur or Enter and abandons on Escape. It writes through the SAME
  `saveDetails` the details panel uses, so there is one path to the server rather than a second one that can disagree. A
  failed rename puts the real title back, because leaving the typed value in the field reads as an accepted edit - the same
  rule the clip-time parser follows. Without a server it renders plain text rather than a field that silently discards typing.
* **Safe-zone guides.** Two dashed lines at 14% from the top and bottom, `pointer-events: none`, `aria-hidden`. Measured in
  a browser: `topAtPct 14`, `bottomAtPct 14`, dashed, pointer-events none, and they are guides - nothing is burned into the
  file.

**A weak test caught by mutation.** The first version of the guides test asserted the string `clip-player-guides` appears in
the source - and a `{false && guides && ...}` mutation satisfied it. Rewritten to require the gate itself; the mutation now
fails.

**Still missing from 4.5.01: the resolution/aspect selector.** The renderer accepts a `frame_size`
(`render.render_clip(..., frame_size=)`), but the export endpoint does not carry one, so a selector would be a control that
changes nothing - exactly the dead UI the goal forbids. Left unbuilt and recorded here rather than faked.

## Status — round 25

**C1.2's UI half was wrong: "absent" and "failed to draw" looked identical.**

`BreakdownRows` returned `null` when it had no rows to show, and it did that for two different situations - the clip was never
judged, and the clip has scores that could not be rendered. The API distinguishes three states (`absent`, `sparse`, `complete`)
and the panel collapsed the first two into a blank space, which is indistinguishable from a bug.

An unjudged clip now says so in a sentence, and a partially scored one keeps its "Not scored: 2 of 4" line. The absent branch
is reached for BOTH a null dimensions object and `breakdown === "absent"`, because either alone leaves a hole.

Measured in a browser at 1280x900:

```
absentVisible true  absentItalic true   colour rgb(204,183,169)
sparseRows 3        missingNamed true   zeroRendered true
completeRows 2      overflow false     errors none
```

**A zero score renders as zero, not as missing.** The filter is `typeof scored[key]?.score === "number"`; a truthiness check
would drop a real 0 and call the dimension unjudged, which is the exact confusion C1.2 exists to prevent. Pinned by test.

**A contrast scare I checked and disproved.** The first measurement came back `rgb(107,91,81)` on `#191412` - **2.82:1**, below
the 4.5:1 minimum. `--secondary` is `#6b5b51` at `:root` and `#ccb7a9` inside `.studio-surface`, and my test page had no
`.studio-surface` wrapper. Measured again in the real structure: `rgb(204,183,169)`, **9.49:1**. The CSS was right; the fixture
was wrong. Recorded because I nearly "fixed" working code on the strength of a bad test bed.

## Status — round 24

**The same defect a third time, and this one was mine: the kinds existed and nothing emitted them.**

Round 22 taught the server to accept `opened`, `exported` and `published`. Round 23 taught the client to send them. Neither
changed what the product actually DOES, so a grep for the three strings returned nothing - the events were sendable and never
sent. That is precisely the shape this goal keeps finding, and this time I introduced it two rounds running.

Two emissions added:

* **`opened`** replaces the second `impression` fired when the dialog opens. Opening a clip is the outcome G4.5 wants - "was
  this worth looking at" - and it is a different fact from "we showed you this card". Recording it as an impression left the
  outcome unrecorded.
* **`exported`** fires from a new `ExportOutcome` component, gated on `editorActions.exported`, which `ClipEditor` only sets
  AFTER the server accepted. A refused export is not an outcome, and counting it would teach the ranking from something that
  did not happen.

`ExportOutcome` is a component with a `useRef` guard rather than an effect in the panel, because the panel re-renders for
many reasons and an effect keyed on `exported` would fire on every one of them - inflating exactly the counts C5.4 requires
to reconcile with real actions.

Eight tests, mutation-checked three ways: reverting `opened` to `impression` fails, dropping the once-guard fails, and the
ordering test asserts `await onExport(` precedes `setExported(true)`.

**Still not emitted: `published`.** Publishing is a G5 feature; the kind is accepted and nothing in the product can publish
yet. Recorded here rather than left as a silent gap.

## Status — round 23

**The same stale list, on the other side of the wire.**

Round 22 fixed the server refusing three outcome kinds. Checking the CLIENT found the mirror image: `ClipChoice`'s union was
`"impression" | "download_requested"`, so even with the server willing, four of the five kinds **could not be sent from the
product**. And no event carried an `event_id`, so the deduplication added in round 22 was unreachable from the UI - it worked
over HTTP and not in the app.

Both fixed, and the list moved to `features/staging/outcome-kinds.ts` so there is one copy a test can import without dragging
in the fetch layer (`staging-client.ts` uses TS parameter properties, which Node's type-stripping rejects).

`event_id` is minted in `choiceFor` - once per EVENT, not once per send. Minting at send time would make a retry look like a
new event and defeat C5.1 entirely.

Five tests, mutation-checked both ways: dropping the id fails two, and restoring the two-kind list fails one.

**The shape of this goal's defects, now with enough instances to state it plainly:**

| defect | what was declared | what was actually wired |
| --- | --- | --- |
| `dimensions` | computed | dropped by delivery |
| `crop` | stored | read by neither surface |
| revision pin | `If-Match-Revision` | FastAPI never registered it |
| outcome kinds | five in the table | two in the server, two in the client |
| `event_id` | unique index for replay | never sent by client, never written by server |
| caption styles | five in the engine | three in the export model |

Six of six are the same failure: **a declaration on one side and a stale copy on the other, with no test that compares them.**
The remedy each time has been to make one side import the other, or to make a test read the authority rather than a copy.

## Status — round 22

**Three more instances of the same defect class, all found by thinking of it as a class rather than a one-off.**

After the `If-Match-Revision` bug I went looking for its shape rather than its instance - "a guard declared somewhere, never
actually reached" - and drove the G4.5 endpoints over real HTTP against the throwaway database.

**1. `ClipChoice.kind` allowed 2 of the 5 outcome kinds.** The model said `Literal["impression", "download_requested"]`;
migration 0037 widened the table's CHECK to five, adding `opened`, `exported` and `published`. Those three are the entire
point of G4.5 - the outcomes a recommendation is judged against - and every one answered **422**. Measured:

```
impression -> accepted
opened     -> REJECTED
exported   -> REJECTED
published  -> REJECTED
```

Fixed by taking `OUTCOME_KINDS` from the data layer, with a test that reads the migration's own CHECK text so the two cannot
diverge again.

**2. Replay protection was not wired.** Migration 0037 added `event_id` with a partial unique index, and its comment says
replay protection is "the caller's `event_id`". The request model had no such field, so `ON CONFLICT DO NOTHING` had nothing
to conflict on. Measured over HTTP: record **1 row**, replay **2 rows**. With `event_id` threaded through: **1 and 1**.

**3. Confirmed NOT a defect, and worth recording as such.** `other workspace -> 404` and `stale media rev -> 409` both hold,
so tenant isolation (C5.2) and the media-revision pin work as intended. A round that only reports new bugs is not measuring.

## Status — round 21

**The header bug is now a guarded CLASS, not a fixed instance.**

`tests/test_api_parameters.py` reads the OpenAPI document the app actually produces and asserts:

* `If-Match-Revision` is declared on some route - a parameter FastAPI never registered does not appear there at all;
* every `Annotated[...]` carrying a `Header(` or `Query(` marker has its union INSIDE the annotation;
* `Idempotency-Key` is still `required: true`.

Verified against the running app: the declared headers are `Idempotency-Key (required)`, `If-Match-Revision (optional)`, and
14 query parameters. Mutation-checked - restoring `Annotated[int, Header(...)] | None` fails two of the three with
"If-Match-Revision is not declared on any route - FastAPI is not reading it".

**Why this matters more than the fix:** my previous tests asserted the CODE CONTAINED the header name. That is true of the
broken form too - the string is right there in the source. Only asking the framework what it actually registered can catch it,
which is why the guard reads `app.openapi()` rather than the file.

## Status — round 20

**Two real defects found by finally driving the HTTP path — one of them in the revision pin G4 exists to protect.**

The throwaway database (37 migrations, applied cleanly once the deployment's two roles existed) plus FastAPI's
`auth_transport` means the whole stack runs against a current schema without touching the shared database. That exposed:

**1. `If-Match-Revision` was never read.** The parameter was declared

```python
base_revision: Annotated[int, Header(alias="If-Match-Revision")] | None = None
```

With the union OUTSIDE the annotation, FastAPI never registers the header. Measured directly: the two forms return `None` and
`99` for the same request. So `base_revision` was **always None**, the endpoint answered 428 on every export, and the
stale-revision 409 could not be reached at all. Fixed to `Annotated[int | None, Header(...)]`. Now, over HTTP:

```
POST no rev     -> 428 Say which revision you are exporting...
POST stale rev  -> 409 That clip changed since you opened it...
POST right rev  -> 202 Accepted, edit_revision stored as 0
```

This is the third time in G4 that a guard existed and was unreachable, and the first where the defect was in the guard itself.

**2. The one-word caption styles were refused on export.** `ClipEdit.style` was `Literal["bounce", "hype", "clean"]` - a
second copy of the engine's table that went stale the moment 4.2.02 added `one` and `onecalm`. The editor offered them, the
engine could draw them, and `POST /remakes` answered **422**. The field is now `str` validated against `studio.render.STYLES`
itself, so a new style is reachable the moment it is drawable, and an unknown name is still refused rather than silently
substituted by `STYLES.get(..., "bounce")`.

Four tests pin both: every engine style is accepted, the two one-word ones specifically, an unknown name is refused, and no
style at all remains valid. Mutation-checked - restoring the literal list fails two.

## Status — round 19

**The HTTP transport was reachable after all, and driving it found a real environment gap.**

`XOCLIP_HOSTED_LOCAL_JWT` does not mint sessions, but `create_app(settings, auth_transport=...)` takes an httpx transport -
so the ONE network call that needs a session (Supabase's user/JWKS lookup) can be answered locally while every other line is
the production code path. The stack boots against the real database (`xoclip_capacity_r3`, 10,200 jobs) and the auth chain
behaves:

```
unauthenticated -> 401
authenticated   -> 403 "Sign in with a Google account to use XOclip."
```

That 403 is correct, and it was revealing: `_require_google` (`auth.py:37-42`) demands `role == "authenticated"`,
`is_anonymous is not True` and `"google" in app_metadata.providers`. Supplying those claims gets past auth - and then the
request fails for a different reason:

```
psycopg.errors.UndefinedColumn: column jobs.stage_times does not exist
```

**The local database is behind on migrations.** `stage_times` arrives in `0023`, there are 37 migrations, and seven of them
alter `xoclip.jobs` - which has 16 columns here against the code's expectation. So the transport cannot be exercised against
this database without bringing it up to date first.

That is an environment fact, not a code defect, and it is why the end-to-end HTTP path stays unverified: the alternative is
running 14-plus migrations against a shared local database, which is the owner's call rather than mine.

## Status — round 18

**4.6.01's remaining halves: the SRT track and the dispatch contract.**

**The caption file describes the same clip as the MP4.** `cues_from_document` skips hidden words and applies corrections, so
an SRT exported from the document says "the OCTOPUS the tank" - the words the file actually speaks - rather than the source
transcript. Five tests pin it: the hidden word is absent, the correction is present, the format parses, every cue ends after it
starts, and the cues are in OUTPUT time rather than source time (the document trims a second off the front, so the first cue
starts near zero). Mutation-checked: not skipping hidden words fails with "the SRT still contains a word the clip does not say".

That last property matters because an SRT is the file a creator hands to an editor without watching it.

**The dispatch contract is enforced and explained.** The endpoint answers **428** when `If-Match-Revision` is missing and
**409** when it is stale, both with a creator-readable message; the editor posts the revision it is looking at, saves before
dispatching, refuses to export a conflicted save, and cannot dispatch twice. Five tests, mutation-checked: swallowing the
server's `detail` fails "a server refusal is shown as written, not swallowed".

## Status — round 17

**4.6.01 verified end to end, without a session: a document becomes a file.**

`tests/test_export_roundtrip.py` drives the same chain the export button does - `plan_export` -> `clip_from_plan` ->
`render.render_clip` - from a document carrying every edit the owner reported, then measures the FILE:

```
plan style=one layout=blur hidden=1 corrected=1
trim: 1.0s .. 4.0s  duration 3.0s
emitted words: "the OCTOPUS the tank"     (hidden word absent, correction present)
output: 1080x1920, 3.00s, decodable frame
```

**Mutation-checked twice, both by their symptom:**

* dropping the hidden set fails with `'escaped' unexpectedly found in 'the OCTOPUS escaped the tank'`;
* ignoring the document's trim fails `test_the_file_is_the_trimmed_length` - the measured duration moves, not just a field.

So the claim "the exported MP4 matches the edit" is now backed by a decoded file rather than by a plan. What is still not
covered: the HTTP round trip (auth, the remake endpoint, the progress poll) and the SRT download. Those are transport, and the
piece that was in doubt - whether the document reaches the pixels - is measured.

**The one caveat, stated:** this renders through the WORKER's functions, not through the deployed service. A failure in the
Modal dispatch would not show here.

## Status — round 16

**The pointer lifecycle is fixed and tested — including a leak the inline version had.**

The drag's `pointermove` and `pointerup` listeners lived on `window` and were removed only when `pointerup` fired. A component
that unmounted mid-drag - closing the editor while dragging a handle - left them attached, so the next move called `setState`
on a dead component. Found by extracting the lifecycle to `beginDrag` and asking what happens when nobody releases.

`beginDrag` returns a `cancel`, the component runs it from a `useEffect` cleanup, `onDone` lets the caller drop its reference,
and releasing a capture that is already gone is swallowed rather than thrown. Ten tests drive it with fake events; two more
assert the component's wiring (`drag.current = beginDrag(...)` and the unmount cleanup) so the leak cannot come back by
deletion.

Mutation-checked: making `cancel` a no-op fails "cancelling a drag cleans up, which is what an unmount does".

**And the browser now delivers the sequence.** `trim-harness.mjs` dispatches real `pointerdown`/`pointermove`/`pointerup` on a
laid-out track, then feeds those coordinates through the shipped lifecycle:

```
moves delivered: 2, trims applied: 2
OK: real pointer moves drive the start handle, and only it
```

Mutation-checked: dragging the end instead fails with "a start drag changed the end".

**What is still not covered:** the component's own `onPointerDown` is not fired by these tests - the harness reconstructs the
sequence rather than clicking a rendered `ClipTimeline`. And no clip has been exported end-to-end, because that needs a
signed-in session.

## Status — round 15

**A control I built last round was one screen away from where it belongs.**

The crop/zoom control (4.4.01) rendered in `clip-editor.tsx`, below the transcript. The Layout tab (4.5.01) showed only the
fill select. A creator clicking "Layout" - the tab named for exactly this - did not get the crop, and the control that answered
"no flexibility" was buried under a transcript of several hundred words.

Crop now lives in the Layout tab, published through `EditorActions` (`cropZoom`, `setCropZoom`, `panCropBy`, `resetCropTo`),
and the panel's copy is gone. Verified at 1280x900: Fill selector, zoom slider (100-200), five buttons, panel 177px, no
overflow, no console errors.

**This is the same defect in a new place.** The rail was built to remove "two controls for one setting"; moving crop left a
second copy behind. There is now a test that fails if any control appears twice - `cropInEditor` must be 0 and `aria-label="Zoom"`
must appear exactly once. Mutation-checked: re-adding a crop div to the panel fails it.

**A dead-control audit** of `project-detail.tsx` found nine `<Button onClick={...}>` and no button without a handler. Every
`<Button>` lacking an inline `onClick` was read: the sort buttons pass one, and Edit clip / Download / Undo all call something.

## Status — round 14

**4.4.02's pointer path is exercised with real coordinates — with one honest limit.**

`trim-harness.mjs` lays out a track in Chromium at a known width, takes real client coordinates from `getBoundingClientRect`,
and runs the SHIPPED `targetFor` / `secondsAt` / `trimAfterDrag` over them:

```
start handle -> 15s (was 10s)
end dragged before the start -> 13s (start 10s, minimum 3s)
OK: handles pick their target, drags move one boundary, the minimum holds
```

So a press on the start handle picks `start` and not `playhead`, a drag moves exactly one boundary, and an end dragged past
the start stops at the minimum length instead of inverting the clip. Mutation-checked: dragging with the wrong target fails.

**What this does NOT cover, and the README of this plan says so:** it drives the functions, not the component's
`onPointerDown` → `pointermove` → `pointerup` sequence. The `setPointerCapture` call, the listener lifecycle and the React
`useCallback` dependencies are untested. It also cannot catch a regression in which the component passes the wrong `from`/`to`
to `narrow()` - the harness supplies those itself.

A mutation to the handle's `reach` also survives, correctly: the press lands EXACTLY on the handle's fraction (0.25000), so any
non-zero reach finds it. That is a fixture that cannot discriminate, not a gap - the same lesson as the 9:16 source that could
not distinguish a fill from a crop.

## Status — round 13

**4.1.02 measured on a REAL MP4: a square source renders full-frame, a landscape one renders banded.**

The earlier parity work was on the filter string, which is not the same claim as the artifact coming out right. This renders
`synthetic sources` through `render_clip`, decodes a frame, and measures **detail** - the mean absolute horizontal gradient in
a band. A blurred fill leaves the band far softer than the sharp foreground; a crop leaves it as sharp as anywhere else.

```
square 1080x1080   top-detail 17.6  middle 18.3   ratio 0.96   -> full frame
landscape 1920x1080 top-detail  2.5  middle 19.8   ratio 0.13   -> banded
```

**Two bugs in my own test, both found by mutation.**

1. **A 9:16 source cannot discriminate.** For a true vertical source, `geometry()` computes `fg_h = 1918` of 1920 - a fill of
   it is nearly the whole frame either way, so removing the crop rule changed nothing measurable and the mutation passed. A
   **square** source is the discriminating case: crop fills the frame, a wrong fill bands it to the middle 1080. That is what
   `tests/test_render_composition.py` now uses.
2. **The render directory was cached,** so the first mutation ran against a clip built from the OLD code. `setUpClass` now
   removes the directory every run.

With both fixed, reintroducing the bug fails with the symptom in words: **"the top band is blurred (4.6 vs 18.3) - the picture
was composited twice."**

## Status — round 12

**4.4.02's typed time fields exist. Exact boundaries can now be entered, not only dragged.**

The old clock printed `0:15` for 15.4 seconds, and the controls were sliders with a 0.1 step. A boundary like `1:02.500` was
neither shown nor typeable. `clip-time.ts` adds `formatClockMs` (`MM:SS.mmm`, or `H:MM:SS.mmm` past an hour) and `parseClock`,
and the clip-length control now has Start and End fields beside the sliders.

The parser's important property is that **it returns `null` for a typo, never `0`**. A parser that reads "1:02:03:04" as zero
would silently trim the clip to the beginning of the video - which looks like the editor throwing the edit away rather than
rejecting the input. Refused values are put back in the field and explained.

It accepts `1:02.5`, `1:02`, `62.5`, `0:01:02.500` and the European `1:02,5`, and refuses out-of-range fields (`1:75`,
`75:00`, `30:00:00`).

Verified at 1280x900: two fields on one row at 183px each, values `0:01.250` and `1:02.500`, `tabular-nums` so the
millisecond field does not jitter, no console errors.

**A worry I checked and disproved.** The `--studio-*` custom properties are scoped to `.studio-surface`, and the full editor
dialog does not carry that class - so I suspected every editor panel was rendering with undefined variables. Measured instead:
the sibling detail dialog makes `.workspace-body:has(.studio-surface)` match, so `--studio-panel` resolves to `#231b18`,
`--ink` to `#f9ebde`, and the panel background computes to `rgb(35, 27, 24)`. The scoping works; my reading of it did not.

## Status — round 11

**4.3.02 done: the layer can be selected and dragged, and the ring is proven on pixels.**

Three pieces were missing, not one:

* **No footprint.** `overlayBox` gives the anchor and the font size; nothing gave the rectangle. "Click the text" meant
  "click exactly its middle", and a ring had nothing to draw around. `overlayBounds` now returns the rectangle, measured
  through a canvas when one is available and estimated otherwise.
* **No hit test.** `hitOverlay` answers whether a pointer is on the layer, capped at the same 90% safe width the renderer uses.
* **No drag.** `dragOverlayTo` converts frame pixels to the stored fraction and clamps to [0, 1]. The canvas only takes pointer
  events while a layer is selected, so it never steals clicks from the video during ordinary playback.

Measured on canvas pixels at 1080x1920:

```
centred: text=19817px ring=4632px ringY=833..1086
dragged: text=19202px ring=3498px ringY=1409..1662
```

The ring follows the text, and its vertical span moves with the drag. Mutation-checked: disabling the `strokeRect` fails the
harness with "no selection ring drawn".

The drag keeps the text, colour and timing - only the position changes - and a round trip through the hit test proves the
layer is grabbable where it was dropped and **not** where it used to be.

## Status — round 10

**4.1.02 done: the engine and the preview now agree, and both sides are pinned.**

The engine's composition for each source shape, measured:

```
vertical 9:16    resolved=crop  fg_h=1920  fill=False
landscape 16:9   resolved=blur  fg_h= 608  fill=True
square 1:1       resolved=crop  fg_h=1920  fill=False
```

`geometry()` resolves the layout and `_filter` receives THAT resolved value (`render.py:472` then `:554`), so the render was
always right. The preview was the half that disagreed, and it is now pinned by `player-layout.test.mjs` on the TS side and
`PreviewRenderParityTests` on the engine side. Five engine tests, mutation-checked: disabling the vertical/crop rule fails two.

**4.5.01's inspector is contextual now: one tool at a time.**

The rail stacked captions, layout, text and audio in a single column - "not all the things are visible... some are very big
and it doesn't make sense". There is now a tab strip (Captions, Text, Layout, Audio) and the open tool gets the width.

**No Brand, B-roll, Transitions or Graphics tab.** The reference has all four and we have none; a tab that opens onto nothing
promises a feature and wastes the click. `editor-tools.test.mjs` asserts the exact tab list so adding one on a whim fails.

Verified at 1280x900: four tabs on one row at 93px each, the active one underlined in `rgb(255, 139, 51)`, panel below showing
Style and Words-per-line, no overflow, no console errors.

## Status — round 9

**4.1.01 SOLVED. The preview and the renderer were answering one question two ways.**

The cause was not in the geometry maths at all - which is why my first two attempts found nothing. Both `render.py` and
`caption-style.ts` compute the same `fg_h`. The bug was in **which layout the player asked about**:

```
geometryOf(1080, 1920, "blur").layout === "crop"      // the renderer's rule: a vertical source gains nothing from a fill
isFill = layout === "blur" || layout === "zoom"       // ...but the player read the RAW layout
```

So for a vertical source the renderer drew the frame **whole** (`fgH 1920, fgTop 0`) while the preview drew a blurred band
with a shrunken foreground over it - **the same picture composed twice.** That is "we again did full frame plus blurred fill
... it is making it more smaller", exactly.

`isFill` now reads `resolved.layout`. Measured both ways:

```
vertical  resolved=crop  fgH=1920  before: fill drawn   after: no fill
landscape resolved=blur  fgH=608   before: fill drawn   after: fill drawn
```

The fix is precisely targeted: vertical sources stop double-composing and landscape sources keep the fill they need.

Mutation-checked - restoring `layout === "blur"` fails two tests.

**What my earlier wrong fix got right, by accident.** I first thought the fallback clip was being composed twice and reverted
it when I found the fallback is the original upload. The instinct - "this is being composed twice" - was correct; the place I
looked was not.

## Status — round 8

**4.5.02 has a multi-track timeline: captions, text and audio, drawn from data we actually hold.**

The strip was one lane - a trim range and a playhead. `timeline-tracks.ts` now builds four tracks from the document:

| track | built from |
| --- | --- |
| Clip | the trim range |
| Captions | each word's own `s`/`e`, with hidden words struck through rather than omitted |
| Text | the overlay's stored `from_us`/`to_us` |
| Audio | the fades the document stores |

Nothing is invented. There is still **no filmstrip and no waveform**, because we hold no per-second thumbnails and no audio
peaks per clip; a pattern of bars would be decoration pretending to be data. That limitation is stated in the module rather
than papered over.

Verified in a browser at 1280x900: three lanes render at 18px each, five caption blocks land in the first lane starting at
119px into a 1184px body, the hidden word computes `text-decoration: line-through`, and there is no overflow. Clicking a
caption block seeks to that word.

Two details the tests pin because they are easy to get wrong:

* **A word straddling the strip edge is clipped, not dropped** - dropping it would make the track look emptier than the clip
  sounds.
* **An overlay with `to_us = MAX_SAFE_INTEGER` runs to the end of the clip**, not off the right edge. That sentinel is how
  "until the end" is stored.

Mutation-checked: dropping hidden words instead of marking them fails the track test.

## Status — round 7

**4.6.01's cause found: the export worked and its result was thrown away.**

`exportNow` did everything right - saved, refused a conflicted save, posted with `Idempotency-Key` and `If-Match-Revision`,
then called `setExported(true)`. And `exported` was **read by nothing**. The button said "Exporting…", went back to "Export",
and that was the whole story. The owner's "nothing is exporting, nothing is changing" was an accurate description of what
reached the screen: the render was dispatched and no evidence of it came back.

The editor now publishes `exported` in `EditorActions` and the header renders a confirmation with a download link.

**Verified in a browser at 1280x900**: the strip renders at 30px, reads `Exported. Download the clip`, the link carries
`download`, the orange is `rgb(255, 139, 51)`, and there is no overflow.

There is a **second, separate** flow - "Save and re-make clip" in `local-clip-controls.tsx` - which polls `/remakes` and does
report status. So the product had one working export path that reported, and one in the editor header that did not. This fix
makes the header's report.

## Status — round 6

**4.4.02's root cause found: the timeline was drawing the artifact row, not the document.**

The timeline component existed, was mounted, had drag maths and passing tests. What it was handed was the problem:

```
start={selected.local?.start ?? 0}   // the clip AS RENDERED - immutable
```

A trim changed the document and the exporter honoured it, but the timeline went on drawing the clip's original range. That is
the owner's "clip length I cannot adjust" exactly: the control moved, the picture did not. `EditorActions` published
`setTrim` but never the resulting bounds.

The editor now publishes `trimStartUs`/`trimEndUs` from `piecesOf(store.document)` - the OUTER edges of its pieces, so a
document with a removed gap reports its true bounds rather than `segments[0]`'s. The timeline prefers them and falls back to
the artifact row only before the editor has opened.

**Verified in a browser at 1280x900** against the built export: the track is 1032px wide and 34px tall, the kept region runs
from 207 to 825, the two handles land at **206 and 824** - on the edges - and the playhead sits at 515 with the label reading
`0:04 – 0:19 · 0:15 long`. No horizontal overflow.

Mutation-checked: restoring `start={selected.local?.start ?? 0}` fails the wiring test.

## Status — round 5

**4.3.01 is proven on pixels: nine anchors, nine positions, one blob each.**

The harness now paints the text layer at all nine grid positions through the shipped `overlayBox`, and measures the ink:

```
tl@268,217   tc@538,217   tr@808,217
ml@268,947   mc@538,947   mr@808,947
bl@268,1677  bc@538,1677  br@808,1677
```

Three columns, three rows, and **one connected band of ink per anchor**. The mutation that reproduces the owner's report -
removing the clear between anchors, so each layer is drawn on top of the last - produces `2 separate blobs`, then `3`, which
is exactly "it just like on the top of it... three or four".

**A bug in the harness itself, found by that mutation.** `fail` was declared after the block that calls it, so the harness
crashed with `Cannot access 'fail' before initialization` **only when the mutation fired** - it passed clean every other time.
That is the worst kind of test bug: one that looks green because it dies silently on the path you never take. Hoisted, and
the duplicate declaration removed.

### Still blocked

Signup on the production Supabase is rate-limited (`over_email_send_limit`), and creating accounts there is not something to
do unasked. `XOCLIP_HOSTED_LOCAL_JWT=1` exists (`settings.py:66`) but it only caches tokens - `CreatorSessions` still verifies
against Supabase's JWKS, so it does not remove the need for a signed-in session.

## Status — round 4

**4.2.01 is now proven on pixels, not on return values.**

The layout maths was already correct, and saying so was not enough: the owner was looking at ink, not at `layoutLine`. So
`features/projects/painter-harness.mjs` runs the **shipped** `caption-layout.ts` through Chromium's canvas and measures what
lands:

```
bounce   0.1s="THE"  0.5s="THE OCTOPUS"  0.9s="ESCAPED"  1.3s="ESCAPED THE"  1.7s="ESCAPED THE TANK"
one      0.1s="THE"  0.5s="OCTOPUS"      0.9s="ESCAPED"  1.3s="THE"          1.7s="TANK"
onecalm  0.1s="the"  0.5s="octopus"      0.9s="escaped"  1.3s="the"          1.7s="tank"
```

It asserts three things: nothing is painted above the caption band, a one-word style always draws exactly one word, and the
same word painted in two frames carries the **same ink**.

**That last assertion is the one that matters, and it is verified by breaking it.** Removing `ctx.clearRect` between frames -
the classic pile - makes "THE" paint with 36,502 then 44,945 ink pixels as the previous frame bleeds through. The harness
reports 4 failures and exits 1. So it detects the exact bug the owner described, and the passing run means something.

`painter.test.mjs` runs it inside `node --test` and skips when no browser is present, so the suite stays honest on a machine
without Playwright instead of silently passing.

## Status — round 3

**4.2.02 is done: a one-word caption style now exists, in the engine and the browser.**

The product had **none**. Every style showed 2-4 words (`per: 3`, `2`, `4`), so "one word at a time" - the dominant
short-form caption look - could not be produced at all. The owner's complaint was not that a mode was broken; the mode was
never there.

Two styles added, `one` and `onecalm`, identical in both `studio/render.py` and `caption-style.ts` because a parity test
compares every field of every style between them. At the engine, the same five words now group as:

```
bounce   per=3 groups=2 first=['the', 'octopus']
one      per=1 groups=5 first=['the']
onecalm  per=1 groups=5 first=['the']
```

They are set larger than any phrase style (168 and 156 against a phrase maximum of 152), because a single word carrying the
whole frame that is not bigger reads as a mistake rather than a style.

**4.2.01's stacking could not be reproduced.** `layoutLine` places words at distinct x positions computed from measured
widths, and 7 new tests walk the real painter across a timeline asserting no two words share a centre, no word leaves the
frame, no line exceeds the style's word count, and the current word is always in the drawn group. All pass. So the pile is
**not** in the layout maths - it is somewhere in how the canvas is sized or cleared at runtime, which needs the browser.

**A test of mine was too weak, and the mutation found it.** I listed the one-word styles by filtering `per == 1`, so mutating
`one` back to `per: 2` left `onecalm` behind and 35 of 36 tests still passed. The list is now named explicitly, and the same
mutation fails 2 tests.

## Status — round 2

**4.4.01 is done: crop is adjustable and Reset returns to 100%.**

The old surface had one button that wrote `{x:0, y:0, w:0.8, h:1}` and a Reset that deleted the key. So the only crop a
creator could produce was 80%, and the owner's report - "when I reset, it is already 80% again" - was literally what the code
did.

Now `edit-operations.ts` has `cropForZoom`, `zoomOf`, `panCrop` and `resetCrop`, and the editor shows a 100-200% zoom slider,
four pan arrows and **Reset to 100%**. Verified in a browser at 1280x900: the slider renders with range 100-200 step 5, all
five buttons fit on one row, nothing overlaps, no console errors.

Two things the tests caught that reading would not have:

* **A zoom of 1.5 came back as 1.4999.** The window is stored to 4 decimal places because a pan needs that precision, but
  inverting it multiplies the error - `1/0.6667`. `zoomOf` now rounds to 2 places.
* **A class with no rule renders as unstyled content.** `editor-styles.test.mjs` refuses a class the editor uses that
  `globals.css` does not define, which is how I found I had written `.clip-edit-crop` and never styled it.

Mutation-checked: making `resetCrop` store a full-frame 80% window instead of removing the key fails 3 tests.

## Status — round 1 of the rebuild

**A wrong fix, caught before it shipped.** I "found" D6 in `clip-player.tsx`: the fallback was being composed a second
time by `isFill`. I wrote the fix, wrote four tests, mutation-checked them, and they passed. Then I checked what the
"source" fallback actually points at.

It is **the original upload** (`proxy.py:104-113` joins `upload_sessions`), not the rendered clip. That file is clean, and it
needs the blurred fill composed on top of it. My fix would have removed the fill from the one path that requires it, and the
four tests I had written would have kept it broken.

The premise was wrong, so the fix was reverted and its test file deleted. The tests were testing my assumption, not the
product.

**Where D6 actually comes from, still unknown.** Both geometries agree (`studio/render.py:139-149` and
`caption-style.ts:141-146`): the same fg_h formula, the same `blur`/`zoom` branch. If the preview and the render disagree, the
disagreement is not in those two functions. It is somewhere I have not looked — most likely the stage's CSS box
(`globals.css:1245-1253` caps `.clip-player` at `62vh`), which sizes the whole 9:16 frame rather than the band inside it.

**Blocked on evidence, not on effort.** The editor needs a session: `xoclip-creator-local` has no API upstream configured
(`/v1/*` returns 404), so no clip can be opened and the preview cannot be compared to the render. OpusClip itself redirects
to `auth/oauth/login` — DNS now resolves, but there are no credentials. Phase 0 asks me to inspect both; I can do neither
without a signed-in session for at least one of them.

Nothing is marked fixed. 332 web tests pass, unchanged in substance from the 327 before except the overlay tests I added.
