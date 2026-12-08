# G2.3 / G2.4 / G2.5 — plan

Written before any code. G2.1 and G2.2 are complete and verified live; this covers the three remaining G2 slices.

## The problem this solves

Today `POST /jobs/{job}/clips/{clip}/remakes` takes a flat `ClipEdit` and **immediately renders**. There is no stored
document, so:

- every visual change is a full Modal render (~$0.008 plus minutes),
- nothing can be undone, compared or restored,
- two tabs editing the same clip silently overwrite each other,
- an unsaved edit is lost on reload.

G2.3 stores the edit as a versioned document so **no render happens until an explicit export**.

## What the research actually says — and where it disagrees with our own contract

`OPUSCLIP_SYSTEM_AUDIT_DSH.md` §3.4.3 `[OBSERVED]`:

> There is **no PATCH per caption word and no debounced autosave**. The editor holds the EDL in memory, marks a dirty
> flag (`Save changes` becomes enabled), and on Save fires exactly two writes: `POST /editor-history-records` (diff
> chain + `before` pre-image) and `POST /engine-clips/<id>/save-and-render`.

Two consequences we must decide on, not paper over:

1. **Their save triggers a render.** `save-and-render` is one call. So "save without rendering" is *our* design, not
   a copy of theirs — Goals.md asks for it explicitly ("saved without rendering"), and it is the whole point of the
   change. We keep our contract.
2. **They do not autosave.** Goals.md G2.4 asks for autosave. Autosave is a product improvement over OpusClip, but it
   multiplies writes and conflict windows. **Decision needed** (see Open questions).

## Design decisions taken up front

| Decision | Choice | Why |
| --- | --- | --- |
| Storage unit | **Immutable full snapshot per revision** | Goals.md says so; diff chains only if G2.5 measures a need. A full snapshot is trivially auditable and impossible to corrupt partially. |
| Time base | Integer **microseconds**, half-open `[start, end)` | Contract. Avoids duplicate boundary frames; v1 rejects overlap. |
| Identity | `(workspace, attempt_id, clip_id, revision)` + `parent_revision` | Server-owned; a client cannot name a revision it does not own. |
| Concurrency | Optimistic: `base_revision` on every write, `409` with current head | Contract: "two tabs with the same base yield one save and one 409". |
| Idempotency | `mutation_id` (client UUID) unique per workspace | Contract: replaying a timed-out save returns the same revision; the same id with a different body is rejected. |
| Rendering | **None** on save | The entire point. Export is G3.3. |

## Subtasks

### G2.3 — EDL and save

**G2.3.1 — schema and migration.** `xoclip.clip_edits` (one row per revision): `workspace_id`, `attempt_id`, `clip_id`,
`revision`, `parent_revision`, `document jsonb`, `mutation_id`, `created_by`, `created_at`, `label` (nullable named
checkpoint), `content_hash`. Unique `(workspace, attempt_id, clip_id, revision)` and `(workspace, mutation_id)`.
Grants for `xoclip_stage_api` — **remember a new table inherits none** (this bit us on `clip_shares`).

**G2.3.2 — the document model.** A validated pydantic `EdlDocument`: `schema_version`, `source` (media/transcript
revision refs), `segments[]` (`source_start_us`, `source_end_us`, `output_start_us`), `captions` (word ids, hidden
flags, text overrides), `geometry` (canvas, crop, track order), `audio` (gain, mute), `overlays` (v1: one).
Validation: no negative or zero-length segments, no overlap in v1, half-open intervals, word ids must resolve against
the *same attempt's* transcript. **This is where "validated immutable snapshot" becomes real.**

**G2.3.3 — the time map.** A single function `source_to_output(us)` built from the segments, used by captions and
audio alike. The document's fixture proves it: `[2s,5s)` + `[8s,10s)` → 5 s output; source 8.5 s → output 3.5 s;
source 6 s is cut. Unit-tested against that exact fixture.

**G2.3.4 — GET head.** `GET /jobs/{j}/clips/{c}/edit` → the current head revision, or a synthesised **revision 0**
built from the clip artifact when no edit exists. Revision 0 is not stored; it is derived, so a clip is editable
before anyone has saved.

**G2.3.5 — PUT a revision.** `PUT` with `base_revision` + `mutation_id` + document. Returns the new revision.
Refuses (409) when `base_revision` is not the head, returning the current head so the client can reconcile.

**G2.3.6 — idempotent replay.** Same `mutation_id` + same body → the **same** revision, no new row. Same
`mutation_id` + different body → 422. This is the timed-out-save case.

**G2.3.7 — named checkpoints and restore.** `POST .../edit/checkpoints {revision, label}`, `GET .../edit/revisions`,
`POST .../edit/restore {revision}` → **creates a new revision** whose document equals the restored one. History is
never rewritten.

**G2.3.8 — reuse details PATCH.** Title and description already have a PATCH; the edit document must not duplicate
them. Verified by a test that PATCHing the title leaves `content_hash` unchanged.

### G2.4 — Editing interactions

**G2.4.1 — the client document store.** In-memory document + undo/redo stack, scoped to `(account, clip)`, disposed on
switch. No network on edit.

**G2.4.2 — trim.** Move start/end; recompute segments; the time map re-derives. Reject below 3 s / above 180 s at the
same limits the server enforces.

**G2.4.3 — transcript correction and hide.** Short text replacement and hide/unhide through word ids (G2.2 already
models hide as caption-only). A correction is stored in the EDL, never in the transcript.

**G2.4.4 — crop and caption settings.** Simple crop + caption style/colour/size, stored as document fields.

**G2.4.5 — dirty / saving / saved / conflict states.** Four distinct UI states. Conflict shows the head revision and
offers "reload theirs" or "save mine as a new revision".

**G2.4.6 — autosave with debounce.** Only if enabled by the decision below. Must be cancellable and must never
overwrite a newer head.

**G2.4.7 — draft safety.** Draft kept in `sessionStorage` per clip; restored on reload; discarded when the head
matches. Handles tab close without a save.

**G2.4.8 — zero renders.** A live assertion that editing, saving, reloading and restoring produce **no** render job
and no Modal invocation.

### G2.5 — History scaling

**G2.5.1 — measure first.** Collect document size, revisions per clip, save frequency, time-to-load for the head.
Record real numbers before building anything.

**G2.5.2 — decide on evidence.** The contract is explicit that diff chains are **only** introduced "if observed
storage or save latency justifies it". If the measurement does not justify it, G2.5 records that and stops. This is a
deliberate anti-feature: do not build a diff engine on speculation.

## Verification plan

- Unit: document validation, the time-map fixture, idempotent replay, 409 on stale base.
- Live API: save, reload, ten caption changes, one forced stale save, one replayed mutation.
- Live browser: edit a caption, save, reload, confirm the change persisted and **revision count incremented while
  render count did not**.
- Supabase: revision rows and `content_hash` history.
- The live gate from Goals.md, run end to end, including **zero render jobs**.

## Open questions for the owner

1. **Autosave (G2.4.6)?** Goals.md asks for it; OpusClip does not have it. Autosave makes the product better but
   multiplies writes and conflict windows. My recommendation: **explicit Save by default, autosave as a separate
   opt-in after the core works** — so the conflict semantics are proven before they are exercised every few seconds.
2. **Does saving ever render?** OpusClip's save does. Ours must not (that is the whole saving). Confirm we keep
   "save is free, export renders".
3. **Path shape.** Goals.md says "under the current workspace/job/clip namespace" and "GET/PUT C/edit". I intend
   `/v1/workspaces/{w}/jobs/{j}/clips/{c}/edit`. Confirm.

## Addendum: measured from the real editor (2026-12-08)

Signed in at `clip.opus.pro` with credits available and opened
`/editor-ux/P3120719e5IN.LHwybYcV0w?clipId=…&clipRank=1&editType=normal`. The editor is a **separate route** from the
clip page, and it is canvas/WASM: the accessibility tree is almost empty, so everything below was read from rendered
text and `aria-label`s rather than from a DOM structure.

### Confirmed: Save is disabled until the document is dirty

`Save changes` reports `disabled: true` on a freshly loaded clip and only enables after an edit. That matches the
research exactly — there is no background autosave firing while you read.

### The editor's actual chrome (worth copying selectively)

```
Title                        | Undo  Redo  Keyboard  [Save changes]  [Export]   81
─────────────────────────────────────────────────────────────────────────────────
Speech cleanup   Extend a clip                                                │ AI enhance
Search in script  Chapters                                                    │ Captions
Filter deleted words  Subtitle export options                                 │ My library
                                                                              │ Brand template
  transcript words (.transcript-token) with per-line timings (0.39s)          │ B-roll   Hook
                                                                              │ Transitions  Text
  [canvas preview]  9:16   Layout: Fill   Color correction: OFF  Tracker: OFF  │ Graphics  Audio
─────────────────────────────────────────────────────────────────────────────────
Hide timeline  Merge clips  Snap Editing  Volume  ⏮ ▶ ⏭  Zoom  Add intro  Add outro   Exit
```

### What this changes in our plan

- **The transcript is the primary editing surface**, not a side panel. Words are individually addressable
  (`.transcript-token`) and each line shows its own duration. G2.4.3 should follow that: the script pane is where
  correction and hide happen, not a separate modal.
- **`Undo`/`Redo` are top-bar controls next to Save**, which confirms they are document-level, not per-field.
- **`Filter deleted words`** exists — hidden words stay in the transcript and can be filtered, which is exactly the
  hide semantics G2.2 modelled. Our UI should hide, not remove.
- **`Layout: Fill`, `Color correction`, `Tracker`** are one-click toggles in the canvas chrome, not deep menus.
- **`Exit` is explicit.** Leaving the editor is a deliberate action, which is what makes an unsaved state survivable —
  and matches G2.4.7's draft requirement.
- **Our scope stays smaller on purpose.** We are not building B-roll, Transitions, AI enhance, Text overlays, Graphics,
  Audio beds, Chapters, Brand templates or Merge clips. G2.4 is trim, correction, hide, crop, captions, undo/redo,
  dirty states and drafts.

### Still not captured

The Save payload itself never fired: the transcript token click did not dirty the document, so `Save changes` stayed
disabled and no `editor-history-records` or `save-and-render` request was recorded. **The research document's account of
those two calls therefore remains `[OBSERVED]` from the earlier capture, not re-confirmed by me.** Our own save
contract (G2.3.5–G2.3.7) does not depend on their payload shape, so this does not block the work.

## Progress: G2.3 done, G2.4 delivered

### G2.3 — complete (see Goals.md for the measured table)

Eight subtasks, all verified live. `clip_remakes: 0` throughout.

### G2.4 — delivered

| Subtask | State |
| --- | --- |
| G2.4.1 document store | `edit-document.ts` — undo snapshots documents rather than inverting operations; a no-op change is not recorded, and a new edit discards the redo branch |
| G2.4.2 trim | `trim()` in `edit-operations.ts`, same 3–180 s limits as the server, segments re-placed contiguously |
| G2.4.3 correction and hide | `correctWord()`, `setHidden()`; hiding never moves a segment, and an empty correction clears the override |
| G2.4.4 crop and captions | `setCrop()` refuses an out-of-frame or zero-area crop; `setCaptionStyle()` clears on empty |
| G2.4.5 four states | `clean` / `dirty` / `saving` / `saved` / `conflict`, each rendered distinctly |
| G2.4.6 autosave | `Autosaver` — debounced, off by default, suspends on conflict and on failure |
| G2.4.7 draft safety | keyed by account **and** clip, offered only when made against the loaded revision |
| G2.4.8 zero renders | pinned by reading the editor's source, and measured: `clip_remakes 0`, `new_jobs 0` |

**Measured in the browser at `d62f058`:** 299 words rendered, state `Saved`, Save disabled. Hiding a word → `Unsaved
changes`, Save enabled, undo available. Save → `Saved`, Save disabled. A full page reload → the hidden word is still
hidden and the state is `Saved`. `clip_edits: 6`, `clip_remakes: 0`, `new_jobs: 0`. Zero console errors.

### Two defects found only in the browser

Neither was reachable by a unit test, and both are recorded here because they are the failure mode that ships:

1. **`ProjectView` accepted the `editor` prop and never forwarded it.** TypeScript is satisfied by an unused parameter.
   The inspector rendered perfectly and the editor was simply absent.
2. **The store was React state.** Saving issued a correct `201` and the status stayed `Unsaved changes`, because the
   handler mutated the store in place and passed the identical reference to `setState`, so React bailed out of the
   re-render. The request was right and the screen was wrong.

Both are now pinned structurally (`editor-wiring.test.mjs`, `editor-rerender.test.mjs`).

### G2.4.6 autosave — built, after the explicit path was proven

Built once Save was proven end to end, which was the agreed precondition. It is debounced (a burst of ten edits is one
request), never doubles a save in flight, saves work that arrived mid-save rather than dropping it, suspends during an
unresolved conflict, and suspends after a failure instead of retrying. It is **off by default** behind a checkbox:
background writes are a preference, not something to impose.

## G2.5.1 — measurements

Taken against the deployment, not estimated.

| Quantity | Typical | Worst realistic |
| --- | --- | --- |
| Document size | **214–312 bytes** | **27.7 KiB** |
| Head load | **0.22 s** (5 samples: 0.264, 0.218, 0.208, 0.222, 0.223) | **0.42 s** (0.369, 0.461, 0.458, 0.355, 0.469) |
| Save (PUT) | **0.27 s** | **0.60 s** (0.634, 0.542, 0.618) |
| Revisions list (9) | **0.19 s** | **0.46 s** |

The worst case was constructed deliberately rather than waited for: a 3-minute clip with **60 segments**, all **900
words hidden**, all **900 words corrected**, plus crop, aspect, audio and an overlay. That is 27.7 KiB of document and a
31 KiB request — the largest this editor can produce.

Measured on disk after nine revisions of the same clip: **93.4 KiB total**, of which three 31 KiB revisions are the
adversarial ones I created. A real clip is 214–312 bytes per revision.

## G2.5.2 — decision: diff chains are NOT justified

The contract says to introduce periodic snapshots plus validated operation chains **"only if observed storage or save
latency justifies it"**. On this evidence it does not, and the reason is worth stating precisely because it is
counter-intuitive:

1. **Storage is not the constraint.** The absolute worst document this editor can produce is 27.7 KiB. A hundred
   revisions of it — far more than any creator will write — is 2.7 MB. The typical revision is 230 bytes; a thousand of
   those is 230 KB, less than one thumbnail.

2. **A diff chain makes the load slower, not faster.** Loading the head is a single indexed row read: 0.22 s typical,
   and the 0.42 s worst case is dominated by connection and JSON, not by bytes. Reconstructing a head from a chain means
   reading *every* operation since the last snapshot and replaying them in order — strictly more work for the read that
   happens on every editor open.

3. **The saving would be paid for with the failure mode the contract already warns about.** "Reject a missing or corrupt
   operation" is a new way for a clip to become unopenable. A snapshot that cannot be partially corrupt is worth more
   than 2 MB.

4. **Writes are already cheaper than renders.** A 0.60 s worst-case save that renders nothing beats a 40 s render. Save
   latency is not the thing standing between a creator and their work.

**So G2.5.2 records the measurement and stops.** No diff engine, no operation chain, no periodic snapshotter. The
append-only full snapshot stays.

The condition that would change this decision, stated now so it can be checked rather than re-argued: a clip whose
document exceeds roughly **1 MiB**, or a head load above roughly **1 s** at p95. Neither is reachable with the fields
this editor has — it would take on the order of 30,000 corrected words in a single clip.


## Final live gate

Run end to end against the deployment and the browser.

| Gate | Result |
| --- | --- |
| Ten caption changes, then Save | `Unsaved changes` → `Saved`; **zero render requests** captured on `fetch` |
| Stale tab saves | `409` with the head **at the top level** (`head=11`) |
| Retry the same mutation with the new base | `201`, `revision=11` — one row, not two |
| Browser conflict UI | state `Someone else saved this clip`, with `Keep my changes` and `Use theirs` |
| `Keep my changes` | conflict cleared, work preserved, back to `Unsaved changes`, Save enabled |
| Renders throughout | `clip_remakes: 0`; the 12 jobs in the last hour are the earlier duplicate batch, all cancelled, none created by editing |
| Load latency | 0.22 s typical, 0.42 s for a 27.7 KiB document |

### One defect the gate found

The `409` head was **unreachable**: FastAPI wraps an `HTTPException` payload in its own `{"detail": ...}` envelope, so
the head arrived as `detail.head` while the client read `body.head`. The conflict was detected and its remedy was not.
Fixed with a `JSONResponse`, and pinned on both sides — the server must emit a top-level `head`, and the client must read
`payload.head`.


## Reported defects, fixed (2026-12-08, after the owner's screenshots)

Four separate problems, three of them mine and none of them caught by the tests that existed at the time.

| What the owner saw | Cause | Evidence |
| --- | --- | --- |
| The page would not load | React error **#310**: `useRef` sat below `if (!store) return <Loading/>`, so the hook count differed between renders and React unmounted the tree | Console showed `Minified React error #310`; the page had no title and no content |
| "Clip details completely mixed" | `clip-editor.tsx` used `clip-editor-bar`, `clip-editor-words`, `clip-editor-state`, `is-hidden` — **none existed in globals.css** | `getComputedStyle` returned browser defaults before the fix, and `max-height: 210px` / `overflow: auto` after |
| "View script shows the whole script" | The transcript panel was mounted outside `ClipReview`, so it could not know the selected clip and always fetched the whole source | Request before: `/transcript` (299 words). After: `/transcript?start=3.93&end=19.23` (**44 words**) |
| Intermittent 502s | The host's outbound connectivity was failing ~70% of attempts; the container sits in `host` network mode, so it inherited the fault | Gateway ping 0% loss / 2 ms, but `TCP :443` succeeded 3 of 10 times |

The 502s were **not** an application fault. The host lost outbound connectivity intermittently; measured at 3 successes in
10 attempts against 1.1.1.1 and against the Modal IP alike, while the local gateway was clean. It recovered on its own.

Three rules are now pinned so the first three cannot return:

- `editor-hook-order.test.mjs` — no hook may appear after an early return, proven both ways by reintroducing the bug.
- `editor-styles.test.mjs` — every editor class the component uses must have a rule, proven both ways by deleting one.
- `editor-wiring.test.mjs` and `editor-rerender.test.mjs` — the prop must actually be forwarded, and the mutable store must
  not be React state.
