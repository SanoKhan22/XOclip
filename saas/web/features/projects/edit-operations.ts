/**
 * Pure edit operations over a document (Goals.md G2.4.2-G2.4.4).
 *
 * Every rule the server enforces is enforced here first, with the same numbers. A client that lets a creator build an
 * invalid document and then explains the 422 afterwards is a worse product than one that refuses the keystroke — and it
 * also means most mistakes never reach the network.
 *
 * Nothing here mutates its input; each returns a new document, which is what lets the store keep snapshots for undo.
 */
import type { EditDocument } from "./edit-document.ts";

/** Mirrors `saas/workers/remake.py` and the edit API. Kept equal by a test. */
export const MIN_SECONDS = 3;
export const MAX_SECONDS = 180;

const US = 1_000_000;

function clone(document: EditDocument): EditDocument {
  return JSON.parse(JSON.stringify(document)) as EditDocument;
}

/** Trim to a source range, keeping the segments and re-deriving contiguous output positions. */
export function trim(document: EditDocument, startUs: number, endUs: number): EditDocument {
  if (!Number.isInteger(startUs) || !Number.isInteger(endUs)) {
    throw new Error("Trim times must be whole microseconds.");
  }
  if (endUs <= startUs) throw new Error("The end must come after the start.");
  const seconds = (endUs - startUs) / US;
  if (seconds < MIN_SECONDS) throw new Error(`A clip must be at least ${MIN_SECONDS} seconds long.`);
  if (seconds > MAX_SECONDS) throw new Error(`A clip can be at most ${MAX_SECONDS} seconds long.`);

  const next = clone(document);
  const kept = next.segments
    .map((segment) => ({
      source_start_us: Math.max(segment.source_start_us, startUs),
      source_end_us: Math.min(segment.source_end_us, endUs),
    }))
    .filter((segment) => segment.source_end_us > segment.source_start_us);

  if (kept.length === 0) {
    // A single segment covering the requested range, which is the ordinary case for a one-piece clip.
    next.segments = [{ source_start_us: startUs, source_end_us: endUs, output_start_us: 0 }];
    return next;
  }

  // Re-derive output positions so they stay contiguous after whole segments were dropped.
  let cursor = 0;
  next.segments = kept.map((segment) => {
    const placed = { ...segment, output_start_us: cursor };
    cursor += segment.source_end_us - segment.source_start_us;
    return placed;
  });
  return next;
}

/** Hide or unhide a word. Hide leaves the audio alone, so the segments do not move. */
export function setHidden(document: EditDocument, wordId: string, hidden: boolean): EditDocument {
  const next = clone(document);
  const current = new Set(next.captions.hidden);
  if (hidden) current.add(wordId);
  else current.delete(wordId);
  next.captions.hidden = [...current];
  return next;
}

/** Replace a misheard word. An empty replacement clears the override rather than storing a blank. */
export function correctWord(document: EditDocument, wordId: string, text: string): EditDocument {
  const next = clone(document);
  const trimmed = text.trim();
  if (trimmed === "") delete next.captions.text[wordId];
  else next.captions.text[wordId] = trimmed;
  return next;
}

/** Crop as fractions of the oriented frame. A zero or out-of-frame crop is refused here, not by the server. */
export function setCrop(document: EditDocument, crop: { x: number; y: number; w: number; h: number }): EditDocument {
  for (const [key, value] of Object.entries(crop)) {
    if (!Number.isFinite(value)) throw new Error(`Crop ${key} must be a number.`);
    if (value < 0 || value > 1) throw new Error("Crop values are fractions between 0 and 1.");
  }
  if (crop.w <= 0 || crop.h <= 0) throw new Error("Crop width and height must be greater than zero.");
  if (crop.x + crop.w > 1.0001 || crop.y + crop.h > 1.0001) throw new Error("That crop extends past the frame.");
  const next = clone(document);
  next.geometry = { ...next.geometry, crop: { ...crop } };
  return next;
}

/** Caption style. An empty value clears it rather than storing a meaningless blank. */
export function setCaptionStyle(document: EditDocument, style: string): EditDocument {
  const next = clone(document);
  const geometry = { ...next.geometry };
  if (style.trim() === "") delete geometry.caption_style;
  else geometry.caption_style = style;
  next.geometry = geometry;
  return next;
}

/**
 * The layout. Refused when it is not one the renderer can draw.
 *
 * Found while wiring the editor: the layout dropdown in the hosted dashboard had nothing to write to - there was no
 * operation for it - so choosing "Full frame + blurred fill" changed a control and no document.
 */
export const LAYOUTS = ["blur", "zoom", "crop", "gameplay"] as const;
export type LayoutName = (typeof LAYOUTS)[number];

export function setLayout(document: EditDocument, layout: string): EditDocument {
  if (!(LAYOUTS as readonly string[]).includes(layout)) {
    throw new Error(`"${layout}" is not a layout the renderer can draw.`);
  }
  const next = clone(document);
  next.geometry = { ...next.geometry, layout };
  return next;
}

/**
 * Remove the silence between two words, by splitting the clip there.
 *
 * This is what the transcript's pause chip does. The document becomes two segments - before the gap and after it - and the
 * renderer joins them (`studio/render.py::_join`), so the cut is real in the exported file rather than only on screen.
 *
 * Refused when the gap touches either edge, because "removing" a silence at the start or the end is just a trim and there
 * would be nothing left to join. Refused when neither side survives the minimum length, since a clip whose only content was
 * the gap is not a clip.
 */
export function cutGap(document: EditDocument, gapStartUs: number, gapEndUs: number): EditDocument {
  if (!Number.isInteger(gapStartUs) || !Number.isInteger(gapEndUs)) {
    throw new Error("Pause times must be whole microseconds.");
  }
  if (gapEndUs <= gapStartUs) throw new Error("That pause has no length.");

  const next = clone(document);
  const pieces: { source_start_us: number; source_end_us: number }[] = [];
  for (const segment of next.segments) {
    // Keep the part before the gap...
    const beforeEnd = Math.min(segment.source_end_us, gapStartUs);
    if (beforeEnd > segment.source_start_us) {
      pieces.push({ source_start_us: segment.source_start_us, source_end_us: beforeEnd });
    }
    // ...and the part after it.
    const afterStart = Math.max(segment.source_start_us, gapEndUs);
    if (segment.source_end_us > afterStart) {
      pieces.push({ source_start_us: afterStart, source_end_us: segment.source_end_us });
    }
  }

  if (pieces.length < 2) {
    throw new Error("That pause is at the edge of the clip, so there is nothing to join. Use the trim handles instead.");
  }

  let cursor = 0;
  next.segments = pieces.map((piece) => {
    const placed = { ...piece, output_start_us: cursor };
    cursor += piece.source_end_us - piece.source_start_us;
    return placed;
  });
  if (cursor / US < MIN_SECONDS) {
    throw new Error(`A clip must be at least ${MIN_SECONDS} seconds long.`);
  }
  return next;
}
