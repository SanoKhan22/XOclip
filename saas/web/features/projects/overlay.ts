/**
 * The text layer, as both surfaces draw it (Goals.md G3.5.2).
 *
 * The rule this module exists to satisfy: a text layer must be drawn by the Canvas2D preview AND burned in by the FFmpeg
 * renderer, from the same stored revision. Two independent implementations would drift, and the drift would show up as a
 * preview that does not match the export - the exact failure the caption work already fixed once.
 *
 * So the geometry lives here, in the same units the document stores (fractions of the frame), and both consumers call it.
 * Nothing in this file knows about a canvas or about ffmpeg.
 *
 * Why fractions and not pixels: one document has to render at 1080x1920, at 480x854 for a phone profile and at 2160x3840
 * for 4K. Stored pixels would make the text tiny at one size and enormous at another, and every consumer would need the
 * frame to interpret the number.
 */
import type { EditDocument } from "./edit-document.ts";

export type TextOverlay = {
  kind: "text";
  text: string;
  /** Centre of the text, as a fraction of the frame. 0,0 is the top-left. */
  x: number;
  y: number;
  /** Cap height as a fraction of the frame HEIGHT, so the same document reads the same at every profile. */
  size: number;
  /** `#RRGGBB`. */
  colour: string;
  from_us: number;
  to_us: number;
};

const US = 1_000_000;

/** The overlay for a document, or null. Narrowed rather than cast so a malformed overlay cannot reach a draw call. */
export function overlayOf(document: EditDocument): TextOverlay | null {
  const raw = document.overlay as Partial<TextOverlay> | null | undefined;
  if (!raw || raw.kind !== "text") return null;
  if (typeof raw.text !== "string" || !raw.text.trim()) return null;
  return {
    kind: "text",
    text: raw.text,
    x: typeof raw.x === "number" ? raw.x : 0.5,
    y: typeof raw.y === "number" ? raw.y : 0.15,
    size: typeof raw.size === "number" ? raw.size : 0.08,
    colour: typeof raw.colour === "string" ? raw.colour : "#FFFFFF",
    from_us: typeof raw.from_us === "number" ? raw.from_us : 0,
    to_us: typeof raw.to_us === "number" ? raw.to_us : Number.MAX_SAFE_INTEGER,
  };
}

/** Whether the overlay is on screen at this OUTPUT instant. Half-open, matching the document's own convention. */
export function overlayVisibleAt(overlay: TextOverlay, outputUs: number): boolean {
  return outputUs >= overlay.from_us && outputUs < overlay.to_us;
}

/**
 * Where the text goes in a frame of this size, in PIXELS.
 *
 * Both draw calls need pixels, and both must agree to the pixel or the preview is a lie about the export.
 *   - `centreX`/`centreY`: the anchor, from the stored fractions - the CENTRE of the text, matching ASS `\an5`,
 *     which is what the renderer uses for every caption line. A canvas `fillText` with `textAlign:center` and
 *     `textBaseline:middle` puts the same point in the same place. Top-edge here and centre there would offset
 *     every text layer by half its own height, visible only when the preview and export are compared.
 *   - `fontPx`: the cap height, from `size` x frame height
 *   - `maxWidthPx`: the wrap width, 90% of the frame
 *
*/
export type OverlayBox = { centreX: number; centreY: number; fontPx: number; maxWidthPx: number };

export function overlayBox(overlay: TextOverlay, frameW: number, frameH: number): OverlayBox {
  const fontPx = Math.max(8, Math.round(overlay.size * frameH));
  return {
    centreX: Math.round(overlay.x * frameW),
    centreY: Math.round(overlay.y * frameH),
    fontPx,
    maxWidthPx: Math.round(frameW * 0.9),
  };
}

/** `#RRGGBB` to the `&HAABBGGRR` form ASS wants, with full opacity. */
export function assColour(hex: string): string {
  const clean = /^#[0-9A-Fa-f]{6}$/.test(hex) ? hex.slice(1) : "FFFFFF";
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H00${b}${g}${r}`.toUpperCase();
}

/** Output microseconds as an ASS timestamp, `H:MM:SS.cc`. */
export function assTime(outputUs: number): string {
  const seconds = Math.max(0, outputUs) / US;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours}:${String(minutes).padStart(2, "0")}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;
}

/**
 * The text layer's footprint in pixels, for hit testing and for the selection ring (Goals.md 4.3.02).
 *
 * `overlayBox` gives the ANCHOR and the font size but not the extent, because both draw calls only need the anchor. A creator
 * dragging the layer needs the rectangle: without one, "click the text" means "click exactly the middle of it", and a
 * selection ring has nothing to draw around.
 *
 * The width is MEASURED rather than estimated when a measure function is supplied - a canvas can report it exactly - and
 * falls back to an estimate otherwise, so a test or a caller without a canvas still gets a sane box.
 */
export function overlayBounds(overlay: TextOverlay, frameW: number, frameH: number,
                              measure?: (text: string, fontPx: number) => number): {
  left: number; top: number; right: number; bottom: number; width: number; height: number;
} {
  const box = overlayBox(overlay, frameW, frameH);
  // An uppercase line of this font at this size is about 0.62 em per character; the renderer's own font metrics are close to
  // that, and a measured width is used whenever one is available.
  const estimated = overlay.text.length * box.fontPx * 0.62;
  const width = Math.min(box.maxWidthPx, Math.max(box.fontPx * 0.6, measure?.(overlay.text, box.fontPx) ?? estimated));
  // `textBaseline: middle` puts the middle of the glyphs at the anchor, so the box is centred on it vertically too. 1.2 em
  // tall covers the ascender and descender of every font the editor offers.
  const height = box.fontPx * 1.2;
  return {
    left: box.centreX - width / 2,
    top: box.centreY - height / 2,
    right: box.centreX + width / 2,
    bottom: box.centreY + height / 2,
    width,
    height,
  };
}

/** Whether a point in frame pixels is on the text layer. */
export function hitOverlay(overlay: TextOverlay, frameW: number, frameH: number, x: number, y: number,
                           measure?: (text: string, fontPx: number) => number): boolean {
  const box = overlayBounds(overlay, frameW, frameH, measure);
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

/**
 * Move the layer so its centre lands on a point, kept inside the frame.
 *
 * The stored value is a FRACTION of the frame, which is why a drag converts from pixels rather than treating the pointer
 * position as the anchor. Clamping to [0, 1] keeps the anchor inside the frame; the text itself may still overhang, which is
 * what `maxWidthPx` handles at draw time.
 */
export function dragOverlayTo(overlay: TextOverlay, frameW: number, frameH: number, x: number, y: number): TextOverlay {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return { ...overlay, x: clamp(x / frameW), y: clamp(y / frameH) };
}

/**
 * Move the layer by a step, for the arrow keys (DG4.1).
 *
 * Dragging is the obvious way to place text and the wrong way to place it precisely: a hand on a mouse cannot land on an
 * exact pixel, and it cannot place anything at all without a mouse. The keyboard path is the one that works for exact
 * nudges, for small screens, and for anyone not using a pointer.
 *
 * The step is a FRACTION of the frame, like the stored position, so a nudge moves the same distance relative to the picture
 * at every zoom and export size. Clamped to the frame so a layer cannot be nudged off the canvas and lost.
 */
/**
 * The text layer's size range, as a fraction of the frame HEIGHT.
 *
 * These are the SCHEMA's numbers, not a preference: `saas/api/edl.py::_normalise_overlay` raises `EdlError` outside
 * `0.02 .. 0.4`, and a refused document loses the whole edit rather than one value. Both the corner handles and the size
 * slider clamp through `resizeOverlay`, so there is one rule; the slider used to carry its own `0.03 .. 0.25`, which
 * silently refused sizes the document can hold.
 */
export const OVERLAY_MIN_SIZE = 0.02;
export const OVERLAY_MAX_SIZE = 0.4;

/**
 * Resize the layer to `size`, clamped to the range the server accepts.
 *
 * Size ONLY. Position, text, colour and timing are carried through untouched: dragging an edge of the box changes how big
 * the words are, not where the layer sits, and a resize that moved the anchor would slide the text out from under the
 * pointer holding it.
 */
export function resizeOverlay(overlay: TextOverlay, size: number): TextOverlay {
  const clamped = Math.min(OVERLAY_MAX_SIZE, Math.max(OVERLAY_MIN_SIZE, size));
  return { ...overlay, size: clamped };
}

export function nudgeOverlay(x: number, y: number, dx: number, dy: number, step = 0.01): { x: number; y: number } {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return { x: clamp(x + dx * step), y: clamp(y + dy * step) };
}


/**
 * Which layer is painted last, and therefore appears on top (DG3.4).
 *
 * The order used to be implicit - the text layer was written at one point in `clip-player.tsx` and the captions at
 * another - so captions always landed over a title card. That was never chosen. It fell out of a real constraint: a clip
 * with no captions on screen can still have a title, so the text is drawn before the `visible.length === 0` early return.
 * The consequence, that a caption can cover the title being positioned, was nobody's decision.
 *
 * The rule:
 *   - unselected: `overlay` then `captions`, so the captions are on top. This matches the export, and the preview must
 *     match the export or it is showing a composition the file does not contain.
 *   - selected: `captions` then `overlay`, so the layer being dragged stays visible. Selection is an editor affordance and
 *     never reaches the file.
 *
 * Returns a list rather than a number so a caller cannot accidentally rely on an ordering it does not read.
 */
export function drawOrder(selected: boolean): ("overlay" | "captions")[] {
  return selected ? ["captions", "overlay"] : ["overlay", "captions"];
}
