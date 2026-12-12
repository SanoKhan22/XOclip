# The hook is part of the edit document

2026-12-12

## The report

> "Big text, which is hook, has a very serious problem. Even when you change the layout or the caption, big text disappears
> from the screen in the editor view as well as in the quick edit. ... And it should be visible when exported as well."

## Root cause

The heading lived only in `clip_artifacts.hook`. It was never part of the edit document. That one fact produced all three
symptoms, each measured rather than inferred:

1. **It vanished from the preview.** The clip dialog opens on the RENDERED mp4, where the heading is already pixels. Any
   change switches the preview to the live canvas, which draws from the edit document - and the document had no `hook` key.
   Confirmed live: before a change the player element is the rendered file; after, it is the proxy plus a canvas.
2. **It was dropped from exports.** `exportNow()` sends only `{start, end, style, layout}` and the worker did
   `hook=edit.hook or ""`. Every stored remake row recorded `edit_hook: null`, including successful exports - so exported
   clips had been shipping without their heading for as long as the editor existed.
3. **It had no control in the editor.** The document had no concept of a hook, so no rail field was ever built.

## What it is NOT

Not a text overlay. My first plan was to store the hook as `overlay`, which was wrong and was corrected before writing code:

| | hook | overlay |
|---|---|---|
| appearance | dark ink in a white rounded box, auto-fitted | plain outlined text, fixed size |
| lines | balances onto two when it does not fit | one string |
| position | per layout; dodges the webcam in gameplay | fixed stored fraction |
| lifetime | the whole clip | `from_us` to `to_us` |

Folding one into the other would have silently restyled every existing clip's heading on its next export.

## Design

`hook` is its own top-level document key: `{"kind": "text", "text": "..."} | null`.

- **Schema** (`saas/api/edl.py::_normalise_hook`): object or null; <= 60 characters (matching the old `varchar(60)`); no
  null bytes; unknown fields refused; blank means `null`, so a cleared field cannot draw an empty white box. Accepts and
  checks `kind` because the normaliser writes it - without that, validating an already-validated document failed, which is
  what made the first live save answer 422.
- **Revision 0** (`from_clip`): carries the artifact's heading, so an unedited clip previews and exports it without any
  stored document being rewritten.
- **Export** (`plan_export`): reads `document.hook.text`, falling back to the flat field - the precedence caption style and
  layout already use.
- **Preview** (`hook-layer.ts`): reproduces `_hook_events` - same font, padding, 1.16 line height, balanced two-line split,
  shrink-to-fit with a floor of 40. The y comes from the existing `geometryOf`, NOT a second implementation; that caught a
  first draft which had guessed 230 for blur and 310 for zoom before measuring the real values (466 and 270).
- **Both editors** get a "Hook" field, replacing "Big text". Free text commits on blur/Enter rather than per keystroke, so
  typing does not create a revision per letter.
- **The card** prefers the document's hook, because the grid's first line is the heading and the artifact only changes when
  an export finishes.

## The migration

Clips with no stored document are covered by `from_clip`. The gap was clips that HAVE one - their documents predate the
field. `saas/maintenance/hook_backfill.py` **appends** one revision per clip, labelled `hook migration`.

It does not rewrite stored revisions: a revision is an immutable record of what a creator saved, and editing one in place
would make the history lie and leave `content_hash` disagreeing with its own document. Appending keeps undo honest and
gives the export dedupe a new revision exactly as any other edit would.

It lives under `saas/` rather than `scripts/` because the Modal images ship `saas` and not `scripts`, so a repair that only
existed in `scripts` could not reach the database from the environment holding the credential.

## Verification

Live Chromium against the real backend and database:

| check | result |
|---|---|
| quick dialog | one Hook field, no "Big text" anywhere |
| set hook | "STAY CONSISTENT" saved to document revision 18 |
| layout change | preview flips RENDERED -> PROXY + canvas |
| heading on canvas | 16,189 white px, 5,641 dark-ink px |
| editor rail | shows "STAY CONSISTENT" read from the document |
| editor canvas | 10,420 white px, 3,668 ink px - drawn there too |
| export | 1 render, 25.37 s, 1080x1920 |
| **exported frame** | cropped from the MP4 at 2 s and read: "STAY CONSISTENT" |
| grid | card heading follows an edited hook |
| regression | style + layout + hook changed together -> ONE revision, all three stored, editor in sync |

126 Python tests, 595 frontend, tsc clean.
