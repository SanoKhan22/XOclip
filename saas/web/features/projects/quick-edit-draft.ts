/**
 * Quick edit: what the preview shows, and when a change is saved.
 *
 * The owner: "in the edit view when i change the caption style or layout i immediately see the preview ... but in the
 * quick edit i select a caption style or change a layout i have to click the apply button. is it really necessary to
 * click?"
 *
 * It is not, and the reason the editor feels better is narrower than it looks: the EDITOR DOES NOT AUTO-SAVE. Its
 * `autosave` defaults to off (`clip-editor.tsx`) and its preview draws from an in-memory draft. So the instant feel comes
 * from previewing a DRAFT, not from saving eagerly. The quick dialog previewed the last SAVED revision, which is why
 * nothing moved until Apply.
 *
 * This module holds the decisions as pure functions so they can be tested without a browser, a network or a clock:
 *
 *   - `draftDocument`  what the preview should draw, built by the SAME expression the save uses, so the two cannot
 *                      diverge. A "preview only" construction is where a preview starts lying.
 *   - `isDirty`        whether there is anything to save at all.
 *   - `describeOutcome` how a save result becomes a message, and whether the creator's selection survives it.
 *
 * The owner chose the failure policy explicitly: show the error, keep the selection. Reverting a control to the saved
 * value reads as the app losing the choice.
 */
import type { EditDocument } from "./edit-document.ts";
import { setCaptionStyle, setHook, setLayout } from "./edit-operations.ts";

/** The settings this dialog owns on the document. */
export type QuickSelection = { layout: string; style: string; hook: string };

/** The saved values, read off the head revision. */
export type SavedQuick = { layout: string; style: string; hook: string };

export const DEFAULT_LAYOUT = "blur";
export const DEFAULT_STYLE = "bounce";

/** The saved values, with the renderer's own defaults for a document that states neither. */
export function savedFrom(document: EditDocument | undefined): SavedQuick {
  return {
    layout: String(document?.geometry?.layout ?? DEFAULT_LAYOUT),
    style: String(document?.geometry?.caption_style ?? DEFAULT_STYLE),
    // The heading is optional and was added after documents already existed, so its absence is normal rather than an error.
    hook: String(document?.hook?.text ?? ""),
  };
}

/**
 * The document the preview draws.
 *
 * Deliberately the same two calls the save makes, in the same order. If these ever differ, the preview shows something
 * that is not what gets stored - which is precisely the defect the owner reported twice before.
 */
export function draftDocument(document: EditDocument, selection: QuickSelection): EditDocument {
  // `setHook` last so the heading is applied to the same cloned document the style and layout produced - every writer goes
  // through the same clone, which is what keeps the three settings from fighting over the document.
  return setHook(setCaptionStyle(setLayout(document, selection.layout), selection.style), selection.hook);
}

export function isDirty(selection: QuickSelection, saved: SavedQuick): boolean {
  return selection.layout !== saved.layout || selection.style !== saved.style || selection.hook !== saved.hook;
}

export type SaveOutcomeKind = "saved" | "conflict" | "refused" | "network";

/**
 * How a save result is presented.
 *
 * `retainSelection` is the whole point: on anything other than success the creator keeps what they chose on screen. The
 * autosaver suspends itself on a failure or a conflict, so this message is also what resumes it - the creator acts, not a
 * retry loop.
 */
export type SaveNotice = {
  kind: "saved" | "error" | "conflict";
  message: string;
  retainSelection: boolean;
  /** Whether to offer a control that re-arms the save. */
  actionable: boolean;
};

export function describeOutcome(kind: SaveOutcomeKind, detail?: string, what?: "Caption style" | "Layout" | "Hook"): SaveNotice {
  const name = what ?? "Change";
  switch (kind) {
    case "saved":
      return { kind: "saved", message: `${name} saved.`, retainSelection: false, actionable: false };
    case "conflict":
      return {
        kind: "conflict",
        message: "Another tab saved this clip first. Your choice is still shown - load the latest version to compare.",
        retainSelection: true,
        actionable: true,
      };
    case "refused":
      return {
        kind: "error",
        message: detail?.trim() ? `Couldn't save the ${name.toLowerCase()}: ${detail.trim()}` : `Couldn't save the ${name.toLowerCase()}.`,
        retainSelection: true,
        actionable: true,
      };
    default:
      return {
        kind: "error",
        message: `Couldn't reach the server to save the ${name.toLowerCase()}. Your choice is still shown.`,
        retainSelection: true,
        actionable: true,
      };
  }
}

/** What changed, for the message: style and layout share one save, so name the one the creator just touched. */
export function whatChanged(selection: QuickSelection, saved: SavedQuick): "Caption style" | "Layout" | "Hook" | undefined {
  const changed = ([
    ["Caption style", selection.style !== saved.style],
    ["Layout", selection.layout !== saved.layout],
    ["Hook", selection.hook !== saved.hook],
  ] as const).filter(([, moved]) => moved);
  // Exactly one setting moving is the only case with an honest single name; two at once share one save, and naming one of
  // them would be a lie about what was stored.
  return changed.length === 1 ? changed[0][0] : undefined;
}

/**
 * Whether the preview should draw the DOCUMENT rather than the finished file (bug 1).
 *
 * The quick dialog used to open on the rendered MP4 and switch to the source-based player only after a save. The rendered file
 * has the heading and captions BAKED IN at whatever coordinates the last export used, so typing a new hook or moving a layer
 * changed nothing on screen until the creator pressed Apply - and then the screen refreshed to a file that was itself out of
 * date. The editor never behaved that way: it always draws the document.
 *
 * The rule here is that the live preview wins whenever it CAN be built. The finished clip is a FALLBACK for when the source
 * proxy is unavailable, not a starting state - that is the only reading of "matches Editor view identically".
 */
export function prefersLivePreview(state: {
  /** A revision has loaded, so there is a document to draw. */
  ready: boolean;
  /** The source proxy and its words are available. */
  sourceAvailable: boolean;
  /** The live preview failed to load for this source, so drawing it again would fail again. */
  sourceFailed: boolean;
}): boolean {
  return state.ready && state.sourceAvailable && !state.sourceFailed;
}
