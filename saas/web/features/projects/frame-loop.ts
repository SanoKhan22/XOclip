/**
 * When to repaint the caption (Goals.md G3.2.4).
 *
 * Repainting every frame is the obvious implementation and the wrong one: a caption changes a few times a second, so nearly
 * every paint in a 60fps loop redraws identical text. The rule here is that a repaint happens when what would be DRAWN
 * changes - the word set, the text, the style, the geometry - and not when the clock ticks.
 *
 * The decision is separated from the drawing so it can be tested without a video element, and so the frame callback stays a
 * three-line loop.
 */
import type { EditDocument } from "./edit-document.ts";
import { captionLines, type Word } from "./caption-painter.ts";

/**
 * A string that is equal exactly when the painted result would be equal.
 *
 * Deliberately built from the *render inputs*, not the time: two different timestamps that produce the same caption must
 * produce the same key, or the optimisation does nothing.
 */
export function paintKey(document: EditDocument, words: Word[], atSeconds: number): string {
  const lines = captionLines(document, words, atSeconds);
  const geometry = (document.geometry ?? {}) as Record<string, unknown>;
  const style = geometry.caption_style ?? "";
  const crop = geometry.crop ?? "";
  // The caption's and the heading's stored PLACEMENT belong here too (DG4.1). They were missing, so dragging either layer
  // produced an identical key, `FrameScheduler.due` answered "nothing changed", and the canvas kept the caption drawn at its
  // old position while the video played on - the owner's "captions freeze on a single word" report. The picture genuinely
  // changes, so the key has to.
  const caption = geometry.caption ?? null;
  const hook = geometry.hook ?? null;
  // The overlay is part of what gets painted: without it here, editing a text layer while its time range is on screen
  // would not repaint, and the change would appear only after a seek.
  return JSON.stringify({ lines, style, crop, caption, hook, overlay: document.overlay ?? null });
}

/** Whether the key differs from the last one painted. `null` last means nothing has been painted yet. */
export function needsPaint(last: string | null, next: string): boolean {
  return last !== next;
}

/** Small stateful helper, so the frame callback does not have to carry the comparison itself. */
export class FrameScheduler {
  private last: string | null = null;

  /** True when this frame should draw. `force` covers a canvas resize or a style change with identical text. */
  due(key: string, force = false): boolean {
    if (!force && !needsPaint(this.last, key)) return false;
    this.last = key;
    return true;
  }

  reset(): void {
    this.last = null;
  }
}
