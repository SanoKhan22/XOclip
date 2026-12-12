/**
 * The corner handles of the selected text layer (DG4.1).
 *
 * Kept out of `clip-player.tsx` because a handle is mostly geometry, and geometry in a 600-line component is the kind of
 * thing that is wrong for a month before anyone notices. `handleBoxes` places them, `handleAt` decides whether a press
 * landed on one, and `sizeFromHandleDrag` turns a pointer position into a new size.
 *
 * Two decisions encoded here:
 *
 * 1. **Handles are sized in FRAME pixels**, not CSS pixels. The canvas always draws in the renderer's 1080x1920 space and
 *    is scaled to the box in one transform, so a constant frame size is a constant relative size at any preview width.
 *
 * 2. **A resize is measured from the ANCHOR, doubled.** The layer is stored as its centre, and its footprint is symmetrical
 *    about that centre, so the pointer sitting on a corner is exactly half a box away. `size` is a fraction of the frame
 *    HEIGHT (matching the schema), so the vertical distance is the one that converts directly.
 */
import { OVERLAY_MAX_SIZE, OVERLAY_MIN_SIZE, overlayBounds, type TextOverlay } from "./overlay.ts";

/** Side of a handle's grab square, in the renderer's 1080x1920 frame pixels. */
export const HANDLE_SIZE_PX = 22;

export type HandleBox = { cx: number; cy: number; size: number };

/**
 * The four corner squares of the layer's footprint, in frame pixels.
 *
 * The same box `overlayBounds` reports - the one the selection ring already draws around - so the handles sit on the ring's
 * corners rather than somewhere near them.
 */
export function handleBoxes(overlay: TextOverlay, frameW: number, frameH: number,
                            measure?: (text: string, fontPx: number) => number): HandleBox[] {
  const bounds = overlayBounds(overlay, frameW, frameH, measure);
  const size = HANDLE_SIZE_PX;
  return [
    { cx: bounds.left, cy: bounds.top, size },
    { cx: bounds.right, cy: bounds.top, size },
    { cx: bounds.left, cy: bounds.bottom, size },
    { cx: bounds.right, cy: bounds.bottom, size },
  ];
}

/**
 * Which handle a frame-pixel point is on, or null.
 *
 * The square is tested around the corner rather than only at it, because a corner is a mathematical point and a pointer is
 * not. Asked BEFORE the move hit test: a corner is inside the text box too, so the order decides whether a press on it
 * resizes or moves - and it must resize, or the handles can never be grabbed.
 */
export function handleAt(overlay: TextOverlay, frameW: number, frameH: number, x: number, y: number,
                         measure?: (text: string, fontPx: number) => number): HandleBox | null {
  for (const box of handleBoxes(overlay, frameW, frameH, measure)) {
    const half = box.size / 2;
    if (Math.abs(x - box.cx) <= half && Math.abs(y - box.cy) <= half) return box;
  }
  return null;
}

/**
 * The size implied by dragging a handle to a frame-pixel point.
 *
 * Anniversary of the geometry: the anchor is the layer's stored centre, the footprint is symmetrical about it, and `size` is
 * a fraction of the frame HEIGHT. So the new size is twice the distance from the anchor to the pointer, over the frame
 * height. Doubling is why dragging a corner outwards by a given amount grows the whole box by twice that amount, which is
 * what the hand expects when the box grows in both directions at once.
 *
 * The result is clamped to the schema's range here, not only at save time: the preview must never show a size the server
 * would refuse with a 422.
 */
export function sizeFromHandleDrag(frameW: number, frameH: number, anchorX: number, anchorY: number,
                                   pointerX: number, pointerY: number, previousSize: number): number {
  // A degenerate frame cannot produce a size; keep what the layer already had rather than dividing by zero.
  if (frameW <= 0 || frameH <= 0) return previousSize;
  const halfHeight = Math.abs(pointerY - anchorY);
  const raw = (2 * halfHeight) / frameH;
  // A pointer dragged exactly onto the anchor yields 0, which would collapse the text to nothing - the schema's floor is a
  // better answer than an invisible layer the creator cannot grab again.
  if (!Number.isFinite(raw)) return previousSize;
  return Math.min(OVERLAY_MAX_SIZE, Math.max(OVERLAY_MIN_SIZE, raw));
}
