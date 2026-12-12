# Quick edit: preview as you change, save when you settle

2026-12-12

## Intent

The owner compared the two editors:

> "in the edit view when i change the caption style or layout i immediately see the preview in the side and looks better
> feature but in the quick edit i select a caption style or change a layout i have to click the apply button. is it
> really necessary to click can we have a better approach just like we have in edit view"

The quick edit dialog asks for a confirmation the editor does not, for the same two settings, on the same document. The
owner wants the dialog to feel like the editor.

## What the editor actually does (measured, not assumed)

The editor does **not** auto-save. `autosave` defaults to `false` (`clip-editor.tsx:171`), and the preview draws from an
in-memory draft. So the "instant" feel comes from **previewing an unsaved draft**, not from saving eagerly. That is the
part worth copying, and it is much smaller than copying auto-save.

The quick dialog previews from `head.document` — the last SAVED revision — which is why nothing moves until Apply.

## Goals

- Selecting a layout or caption style repaints the preview immediately, before any request.
- The change saves itself shortly after the creator stops changing it. No Apply button.
- A save failure is shown, and the creator's selection stays on screen. It does not silently snap back.
- A conflict (another tab saved first) is shown, and nothing is overwritten without the creator choosing.
- Closing the dialog while a save is pending flushes it rather than dropping it.

## Non-goals

- Changing the editor. It keeps its explicit Save; that surface is not what the owner complained about.
- Auto-saving every keystroke. The debounce is the point.
- Changing the export, the API, or the document schema. This is one component.

## Anti-goals

- Losing a selection because a request failed.
- Turning a dropped connection into a retry storm.
- A change reaching the server that the creator never saw previewed.

## Approaches considered

**A. Preview a draft, keep Apply.** Repaint from the selection, still require the button. Cheapest and zero new failure
modes, but leaves the thing the owner asked to remove.

**B. Preview a draft, auto-apply after a pause. (chosen)** Preview repaints from the selection immediately; a debounced
save commits ~1.2 s after the last change. Apply disappears.

**C. Preview a draft, save on close.** No timer; commit when the dialog closes. Fewer requests, but a creator who leaves
the dialog open sees an edited preview while the server disagrees — and a crash or navigation loses the change silently.

**Why B.** It is what the owner described, and the pause is doing real work rather than being cosmetic: every save is a
new revision, and the **export dedupe keys on revision**. Dragging through five styles with per-change saving would
create five export identities and, before the no-op-save fix, five paid re-renders. C's risk of an unsaved edit is worse
than B's extra requests.

## Design

### Preview from the draft

The preview document becomes `setCaptionStyle(setLayout(head.document, layout), style)` — the exact expression the save
uses. Sharing that expression is what stops the preview and the saved document from diverging; a second, "preview only"
construction is where a preview starts lying.

### Saving

Reuse `Autosaver` (`edit-autosave.ts`), the same class the editor uses. It already provides what this needs:

- debounce, so a burst of changes is one request;
- never a doubled save, so two concurrent writes cannot create two revisions at one base;
- **suspend on failure and on conflict**, which is exactly the error policy the owner chose — show it, do not retry
  automatically.

`save()` keeps the existing `prepareRevisionWrite` / `putRevision` path and its idempotency key, so a timed-out write is
retried with the same key rather than becoming a second revision.

### Error and conflict policy (owner's choice)

On any failed outcome the selection is **retained**. The message names the reason, a Retry button re-arms the save, and
auto-save stays suspended until the creator acts. Reverting the control to the saved value would read as the app losing
the choice, which is the behaviour that was explicitly rejected.

### Flush on close

If a save is pending when the dialog deactivates, fire it immediately rather than letting the timer die with the
component. A change the creator saw in the preview should reach the server.

## What is left to the builder

Exact delay (1.2 s, matching the editor's constant), the wording of the messages, and whether the settled state shows a
brief "Saved" confirmation. All are judgement calls a builder can settle without changing what gets built.

## Verification

- Unit tests for the pure decision logic (draft document construction, when a save is armed, failure retains selection).
- Live Chromium: select a style, confirm the preview repaints with no request; wait, confirm exactly one PUT; force a
  failure and confirm the selection survives with an error shown; confirm closing mid-debounce still saves.
- Logs checked on the API side for the number of revisions created per interaction.
