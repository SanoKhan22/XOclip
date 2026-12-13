/**
 * Which text layers are on the frame, where they are, and what a press on them means (DG4.1).
 *
 * The bug this exists to fix: the canvas was only interactive when a CUSTOM text overlay existed. A clip with a heading and
 * captions - the ordinary case - had no overlay, so the canvas stayed `pointer-events: none` and every press on the visible
 * text fell through to the <video> and played it. Two layers were on screen and neither could be touched.
 *
 * So placement is modelled for all three, in the renderer's 1080x1920 frame space:
 *
 *   caption  the spoken line      - `geometry.caption{x,y,size?}`; absent means the layout's own centre
 *   hook     the heading box      - `geometry.hook{x,y,scale?}`; absent means the layout's own y and scale 1
 *   overlay  the custom text layer - stored on the layer itself as fractions
 *
 * Every default here mirrors `studio/render.py`, because a preview that draws the text somewhere the export does not is a
 * worse bug than one that cannot draw it at all. The parity tests pin the two against each other.
 */
import type { EditDocument } from "./edit-document.ts";
import { emOf, HOOK, type Geometry } from "./caption-style.ts";
import { overlayOf, type TextOverlay } from "./overlay.ts";

export type LayerKind = "caption" | "hook" | "overlay";

/** Where a layer sits, in the renderer's 1080x1920 frame pixels. */
export type LayerPlacement = {
  kind: LayerKind;
  /** Centre of the layer horizontally. */
  cx: number;
  /** Centre of the layer vertically (for the caption line, the middle of its text). */
  cy: number;
  /** Half-width and half-height of the tappable footprint. */
  halfW: number;
  halfH: number;
  /** Stored fractions, which is what an edit writes. */
  x: number;
  y: number;
};

export const FRAME = { w: 1080, h: 1920 } as const;

/** The caption size range the schema accepts (`CAPTION_MIN_SIZE` / `CAPTION_MAX_SIZE` in `saas/api/edl.py`). */
export const CAPTION_MIN_SIZE = 0.02;
export const CAPTION_MAX_SIZE = 0.3;
/** The hook's multiplier range (`HOOK_MIN_SCALE` / `HOOK_MAX_SCALE`). */
export const HOOK_MIN_SCALE = 0.5;
export const HOOK_MAX_SCALE = 2.5;

/** `geometry.caption` from a document, or null when the creator has not moved it. */
export function captionPlacementOf(document: EditDocument): { x: number; y: number; size?: number } | null {
  const raw = (document.geometry as Record<string, unknown> | undefined)?.caption as
    { x?: unknown; y?: unknown; size?: unknown } | undefined | null;
  if (!raw) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const size = Number(raw.size);
  return { x, y, ...(Number.isFinite(size) && size > 0 ? { size } : {}) };
}

/** `geometry.hook` from a document, or null when the creator has not moved it. */
export function hookPlacementOf(document: EditDocument): { x: number; y: number; scale?: number } | null {
  const raw = (document.geometry as Record<string, unknown> | undefined)?.hook as
    { x?: unknown; y?: unknown; scale?: unknown } | undefined | null;
  if (!raw) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const scale = Number(raw.scale);
  return { x, y, ...(Number.isFinite(scale) && scale > 0 ? { scale } : {}) };
}

/**
 * The caption line's centre, in frame pixels.
 *
 * Default is the frame width's centre and the layout's `capY`. A stored placement wins on both axes: the creator dragged it
 * there, and the export reads the same numbers.
 */
export function captionCentre(document: EditDocument, geometry: Geometry | null): { x: number; y: number; size: number | null } {
  const stored = captionPlacementOf(document);
  return {
    x: stored ? stored.x * FRAME.w : FRAME.w / 2,
    y: stored ? stored.y * FRAME.h : (geometry?.capY ?? 1380),
    size: stored?.size ?? null,
  };
}

/** The hook's centre and its multiplier, in frame pixels. */
export function hookCentre(document: EditDocument, geometry: Geometry | null): { x: number; y: number; scale: number } {
  const stored = hookPlacementOf(document);
  return {
    x: stored ? stored.x * FRAME.w : FRAME.w / 2,
    y: stored ? stored.y * FRAME.h : (geometry?.hookY ?? 300),
    scale: stored?.scale ?? 1,
  };
}

/**
 * The heading's drawn size, matching `render.py::_hook_events`.
 *
 * The heading auto-fits to `HOOK.maxW` with a 40 px floor, and the stored multiplier is applied AFTER that fit and then
 * re-clamped. Reproduced here rather than approximated, because the preview and the export have to agree on the size the
 * user is dragging.
 */
export function hookSizeFor(text: string, scale: number, measure: (text: string, px: number) => number): number {
  const words = text.trim().split(/\s+/).filter(Boolean);
  // Returns REAL PIXELS, not an ASS size. `layerPlacements` uses the result to size the selection box and
  // `hookGeometry` uses it to set the canvas font, so both need pixels; returning the ASS number made the press target
  // and the drawn heading disagree by the same 1.76x as the heading itself. See `hookGeometry` for the conversion.
  if (!words.length) return emOf(HOOK.font, HOOK.size);
  let lines = [words.join(" ")];
  let size: number = HOOK.size;
  const widthOf = (line: string) => measure(line, emOf(HOOK.font, size));
  if (widthOf(lines[0]) > HOOK.maxW && words.length > 1) {
    let best = 1;
    let bestWidth = Infinity;
    for (let cut = 1; cut < words.length; cut += 1) {
      const width = Math.max(widthOf(words.slice(0, cut).join(" ")), widthOf(words.slice(cut).join(" ")));
      if (width < bestWidth) { bestWidth = width; best = cut; }
    }
    lines = [words.slice(0, best).join(" "), words.slice(best).join(" ")];
  }
  let widest = Math.max(...lines.map(widthOf));
  if (widest > HOOK.maxW) {
    size = Math.max(40, Math.floor((size * HOOK.maxW) / widest));
    widest = Math.max(...lines.map(widthOf));
  }
  if (scale && scale !== 1) {
    size = Math.max(40, Math.round(size * scale));
    widest = Math.max(...lines.map(widthOf));
    if (widest > HOOK.maxW) {
      size = Math.max(40, Math.floor((size * HOOK.maxW) / widest));
    }
  }
  return emOf(HOOK.font, size);
}

/**
 * The tappable footprint of each layer that is currently on the frame.
 *
 * `visible` filters by time: the overlay has its own span, and the caption only exists where words are being said. A layer
 * that is not drawn must not be draggable, or a press on empty video would grab something invisible.
 */
export function layerPlacements(options: {
  document: EditDocument;
  geometry: Geometry | null;
  hook: { kind: "text"; text: string } | null;
  hookSize: number;
  caption: { width: number; height: number } | null;
  measure: (text: string, px: number) => number;
}): LayerPlacement[] {
  const { document, geometry, hook, hookSize, caption, measure } = options;
  const out: LayerPlacement[] = [];

  if (hook && hook.text.trim()) {
    const centre = hookCentre(document, geometry);
    const width = measure(hook.text, hookSize);
    out.push({
      kind: "hook",
      cx: centre.x,
      cy: centre.y,
      halfW: Math.min(width + 2 * HOOK.padX, HOOK.maxW + 2 * HOOK.padX) / 2,
      halfH: (hookSize * 1.16 + 2 * HOOK.padY) / 2,
      x: centre.x / FRAME.w,
      y: centre.y / FRAME.h,
    });
  }

  if (caption) {
    const centre = captionCentre(document, geometry);
    out.push({
      kind: "caption",
      cx: centre.x,
      cy: centre.y,
      halfW: Math.max(caption.width, 120) / 2,
      halfH: Math.max(caption.height, 40) / 2,
      x: centre.x / FRAME.w,
      y: centre.y / FRAME.h,
    });
  }

  const overlay: TextOverlay | null = overlayOf(document);
  if (overlay) {
    const width = Math.min(FRAME.w * 0.9, measure(overlay.text, overlay.size * FRAME.h));
    const height = overlay.size * FRAME.h * 1.2;
    out.push({
      kind: "overlay",
      cx: overlay.x * FRAME.w,
      cy: overlay.y * FRAME.h,
      halfW: Math.max(width, 60) / 2,
      halfH: Math.max(height, 30) / 2,
      x: overlay.x,
      y: overlay.y,
    });
  }

  return out;
}

/**
 * Which layer a frame-pixel point lands on, or null.
 *
 * The OVERLAY wins a tie, then the hook, then the caption: later items in painting order are on top, and the thing you see
 * on top is the thing you expect to grab. Iterating in reverse of the draw order is what makes that true without a second
 * z-order list to keep in step.
 */
export function layerAt(placements: LayerPlacement[], x: number, y: number): LayerPlacement | null {
  const order: LayerKind[] = ["caption", "hook", "overlay"];
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const found = placements.find((p) => p.kind === order[i]);
    if (!found) continue;
    if (Math.abs(x - found.cx) <= found.halfW && Math.abs(y - found.cy) <= found.halfH) return found;
  }
  return null;
}

/** Clamp a stored caption size to the schema's range. */
export function clampCaptionSize(size: number): number {
  return Math.min(CAPTION_MAX_SIZE, Math.max(CAPTION_MIN_SIZE, size));
}

/** Clamp a stored hook multiplier to the schema's range. */
export function clampHookScale(scale: number): number {
  return Math.min(HOOK_MAX_SCALE, Math.max(HOOK_MIN_SCALE, scale));
}
