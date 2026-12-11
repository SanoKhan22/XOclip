/**
 * The timeline strip: a trim range with two handles and a playhead (Goals.md G3.2).
 *
 * What this is NOT: it does not draw a filmstrip of thumbnails or an audio waveform. The reference has both, and we have
 * neither - there are no per-second thumbnails for a clip and no audio peaks file, and inventing a plausible-looking
 * pattern would be a picture of data we do not have. Recorded as missing in the goal rather than faked here.
 *
 * What it IS: the clip's own range over the proxy, with handles that change the trim and a playhead that follows playback.
 * That is the part a creator actually drags, and it works today against the edit document.
 *
 * The arithmetic lives here, away from the DOM, so the positions can be checked without a browser.
 */

/** A position on the strip, 0..1. */
export type Fraction = number;

export type Strip = {
  /** The earliest and latest source second the strip covers. */
  from: number;
  to: number;
};

export function narrow(from: number, to: number): Strip {
  return { from, to: to > from ? to : from + 0.001 };
}

/** Where a source second sits on the strip, clamped, as 0..1. */
export function fractionOf(strip: Strip, seconds: number): Fraction {
  const span = strip.to - strip.from;
  if (span <= 0) return 0;
  const raw = (seconds - strip.from) / span;
  return Math.min(1, Math.max(0, raw));
}

/** The source second at a 0..1 position. */
export function secondsAt(strip: Strip, fraction: Fraction): number {
  const span = strip.to - strip.from;
  return strip.from + Math.min(1, Math.max(0, fraction)) * span;
}

/**
 * Which handle a drag should move.
 *
 * A grab within `reach` of the start handle moves the start; within reach of the end moves the end; otherwise the drag
 * scrubs. Expressed over the whole strip so the target does not change size with the clip.
 */
export type DragTarget = "start" | "end" | "playhead";

export function targetFor(strip: Strip, startSeconds: number, endSeconds: number, at: Fraction,
                          reach = 0.02): DragTarget {
  const start = fractionOf(strip, startSeconds);
  const end = fractionOf(strip, endSeconds);
  if (Math.abs(at - start) <= reach) return "start";
  if (Math.abs(at - end) <= reach) return "end";
  return "playhead";
}

/**
 * The new trim for a drag, kept legal.
 *
 * The same floor the edit operations use: a clip must stay at least `minSeconds` long (`MIN_SECONDS` in
 * `edit-operations.ts`), so a handle cannot be dragged past its partner.
 */
export function trimAfterDrag(target: DragTarget, seconds: number, startSeconds: number, endSeconds: number,
                              minSeconds: number): { start?: number; end?: number } {
  const rounded = Math.round(seconds * 100) / 100;
  if (target === "start") {
    const far = Math.min(rounded, endSeconds - minSeconds);
    return { start: Math.max(0, Math.round(far * 100) / 100) };
  }
  if (target === "end") {
    const far = Math.max(rounded, startSeconds + minSeconds);
    return { end: Math.round(far * 100) / 100 };
  }
  return {};
}

/** "0:04" from seconds, for the ruler labels. */
export function clockOf(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * The pointer lifecycle for a drag (Goals.md 4.4.02).
 *
 * Extracted from the component so it can be driven by real events in a test, and because the inline version had a leak: the
 * `pointermove` and `pointerup` listeners went on `window` and were removed only when `pointerup` fired. A component that
 * unmounted mid-drag - closing the editor while dragging a handle - left them attached, so the next move called `setState`
 * on a dead component.
 *
 * Returns a `cancel` the caller runs on unmount. Idempotent, so a `pointerup` followed by an unmount is not an error.
 */
export function beginDrag(options: {
  /** The element that captured the pointer, if any. */
  element?: { releasePointerCapture?: (id: number) => void } | null;
  pointerId?: number;
  /** Where the pointer is now, as the caller's unit (a fraction, a pixel, anything). */
  at: (clientX: number, clientY: number) => number;
  /** What to do at each position. */
  apply: (value: number) => void;
  /** The window to listen on. Injected so a test does not need a browser. */
  target: {
    addEventListener: (type: string, fn: (event: PointerEvent) => void) => void;
    removeEventListener: (type: string, fn: (event: PointerEvent) => void) => void;
  };
  /** Called once when the drag ends, so the caller can drop its reference. */
  onDone?: () => void;
}): { cancel: () => void } {
  const { element, pointerId, at, apply, target, onDone } = options;
  let live = true;

  const onMove = (event: PointerEvent) => {
    if (!live) return;
    apply(at(event.clientX, event.clientY));
  };
  const finish = () => {
    if (!live) return;
    live = false;
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", finish);
    // Releasing a capture the element no longer holds throws; the drag is over either way.
    try {
      if (element?.releasePointerCapture && pointerId !== undefined) element.releasePointerCapture(pointerId);
    } catch { /* the pointer was already released */ }
    onDone?.();
  };

  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", finish);
  return { cancel: finish };
}

/**
 * Where a dragged text bar lands, in document microseconds (DG4.2).
 *
 * The text overlay has a start and an end of its own - `overlay.from_us`/`to_us`, which `edl.py` validates and
 * `render_clip` honours. Dragging the bar moves the whole span, keeping its length, so a title that shoulders a 2-second
 * hold still lasts 2 seconds after it is moved.
 *
 * `grabOffsetUs` is where inside the bar the drag began. Without it the first pointer move snaps the bar's start to the
 * cursor and the title jumps under the hand holding it.
 *
 * The span is kept inside `[0, totalUs]`: a title that starts before the clip or ends after it would render partly
 * nowhere, which looks like a bug in the renderer rather than a mistake in the drag.
 */
export function spanAfterDrag(startUs: number, endUs: number, grabOffsetUs: number, atSeconds: number,
                              totalUs: number): { from_us: number; to_us: number } {
  const length = Math.max(100_000, endUs - startUs);
  // The bar cannot be longer than the clip, or there is nowhere legal to put it.
  const span = Math.min(length, totalUs);
  const wanted = Math.round(atSeconds * 1_000_000 - grabOffsetUs);
  const from = Math.min(Math.max(0, wanted), Math.max(0, totalUs - span));
  return { from_us: from, to_us: from + span };
}
