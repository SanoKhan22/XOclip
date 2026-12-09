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
