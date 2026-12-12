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
import { sourceToOutput } from "./player-time.ts";

/** Mirrors `saas/workers/remake.py` and the edit API. Kept equal by a test. */
export const MIN_SECONDS = 3;
export const MAX_SECONDS = 180;

const US = 1_000_000;

function clone(document: EditDocument): EditDocument {
  return JSON.parse(JSON.stringify(document)) as EditDocument;
}

/** Trim to a source range, keeping the segments and re-deriving contiguous output positions. */
export function trim(document: EditDocument, startUs: number, endUs: number,
                     bounds?: { boundsStartUs?: number; boundsEndUs?: number }): EditDocument {
  if (!Number.isInteger(startUs) || !Number.isInteger(endUs)) {
    throw new Error("Trim times must be whole microseconds.");
  }
  if (endUs <= startUs) throw new Error("The end must come after the start.");
  const seconds = (endUs - startUs) / US;
  if (seconds < MIN_SECONDS) throw new Error(`A clip must be at least ${MIN_SECONDS} seconds long.`);
  if (seconds > MAX_SECONDS) throw new Error(`A clip can be at most ${MAX_SECONDS} seconds long.`);

  const next = clone(document);
  // WIDENING has to rebuild from the clip's untrimmed window, not from the current trim (DG2.2). Intersecting a
  // narrowed document with a wider range returns the narrow one, so the handle would not move back - the clip could
  // only ever shrink. `bounds` is the artifact's own start/end, which is the only range with real footage in it.
  const boundsStartUs = bounds?.boundsStartUs;
  const boundsEndUs = bounds?.boundsEndUs;
  const outerStart = Math.min(...document.segments.map((segment) => segment.source_start_us));
  const outerEnd = Math.max(...document.segments.map((segment) => segment.source_end_us));
  const widening = startUs < outerStart || endUs > outerEnd;

  if (widening && boundsStartUs !== undefined && boundsEndUs !== undefined) {
    // Clamp to footage that exists: a drag past the artifact's edges has nothing to show.
    const from = Math.max(boundsStartUs, Math.min(startUs, outerStart));
    const to = Math.min(boundsEndUs, Math.max(endUs, outerEnd));
    // Segments are kept whole and only their OUTER edges move, so a gap removed inside the clip survives. Re-joining
    // them would silently undo a deliberate cut.
    const grown = next.segments.map((segment, index) => ({
      ...segment,
      source_start_us: index === 0 ? from : segment.source_start_us,
      source_end_us: index === next.segments.length - 1 ? to : segment.source_end_us,
    })).filter((segment) => segment.source_end_us > segment.source_start_us);
    if (grown.length > 0) {
      let placed = 0;
      next.segments = grown.map((segment) => {
        const result = { ...segment, output_start_us: placed };
        placed += segment.source_end_us - segment.source_start_us;
        return result;
      });
      return next;
    }
  }

  const kept = next.segments
    .map((segment) => ({
      source_start_us: Math.max(segment.source_start_us, startUs),
      source_end_us: Math.min(segment.source_end_us, endUs),
    }))
    .filter((segment) => segment.source_end_us > segment.source_start_us);

  if (kept.length === 0) {
    // A single segment covering the requested range, which is the ordinary case for a one-piece clip.
    next.segments = [{ source_start_us: startUs, source_end_us: endUs, output_start_us: 0 }];
    next.marks = remapMarks(document.marks, trimMapper(document.segments, startUs, endUs), endUs - startUs);
    return next;
  }

  // Re-derive output positions so they stay contiguous after whole segments were dropped.
  const before = document.segments;
  let cursor = 0;
  next.segments = kept.map((segment) => {
    const placed = { ...segment, output_start_us: cursor };
    cursor += segment.source_end_us - segment.source_start_us;
    return placed;
  });
  // A trim removes part of the clip, so it removes the divisions in that part and moves the rest (DG3.3).
  next.marks = remapMarks(document.marks, trimMapper(before, startUs, endUs), cursor);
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
/** The heading's maximum length, matching `saas/api/edl.py::MAX_HOOK` and the `clip_artifacts.hook` column. */
export const HOOK_MAX_TEXT = 60;

/**
 * Set or clear the clip's heading.
 *
 * `""` clears it rather than storing an empty string, because the server reads a blank hook as "no hook" and a stored empty
 * box would draw a white rectangle with nothing in it.
 *
 * Bounded to 60 characters, the same bound the server enforces. Trimming here rather than trusting the caller means the
 * preview and the stored document agree on what the heading is - a trailing space that the renderer strips would otherwise
 * make the box measure slightly wider than the text it holds.
 */
export function setHook(document: EditDocument, text: string): EditDocument {
  const next = clone(document);
  const trimmed = text.replace(/\s+/g, " ").trim().slice(0, HOOK_MAX_TEXT);
  next.hook = trimmed ? { kind: "text", text: trimmed } : null;
  return next;
}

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
  // A cut shortens the output, and a mark stores an OUTPUT instant - so a division after the removed gap must move down by
  // its length, or the rule drifts to a later moment than the one it was placed at (DG3.3). A division inside the removed gap
  // marked part of the clip that no longer plays, so it goes.
  // THE GAP IS IN SOURCE MICROSECONDS AND A MARK IS AN OUTPUT INSTANT, so the bounds have to be converted before they can be
  // compared. The first version compared them directly and moved nothing: a mark at output 8 s was tested against a source
  // gap at 14-16 s and always looked "before" it.
  const gapStartOutput = sourceToOutput(document, gapStartUs);
  const gapEndOutput = sourceToOutput(document, Math.max(gapStartUs, gapEndUs - 1));
  const removedUs = gapEndOutput !== null && gapStartOutput !== null
    ? gapEndOutput + 1 - gapStartOutput
    : gapEndUs - gapStartUs;
  next.marks = remapMarks(document.marks, (outputUs) => {
    if (gapStartOutput === null || gapEndOutput === null) return outputUs;
    if (outputUs <= gapStartOutput) return outputUs;
    if (outputUs >= gapEndOutput + 1) return outputUs - removedUs;
    return null;
  }, cursor);
  return next;
}


/**
 * Re-point stored divisions after the output timeline moved (DG3.3).
 *
 * A mark is an OUTPUT instant, so anything that renumbers the output has to move the marks with it. Before this, `trim` and
 * `cutGap` left them alone, with two consequences that were both reproduced:
 *   - a trim shorter than a mark left a mark past the end of the clip, and the server refuses that document with 422
 *     "A split has to be inside the clip." - so a creator who had split and then trimmed could not save at all;
 *   - a cut before a mark left the mark pointing at a later moment, so the rule drifted away from where it was put.
 *
 * `map` turns an old output instant into its new one, or null when the part it marked is gone. The result is sorted because
 * the operations promise ordered marks, and marks closer than the split epsilon are collapsed: two divisions a frame apart
 * are indistinguishable on screen and only one could be dragged.
 */
function remapMarks(marks: number[] | undefined, map: (outputUs: number) => number | null, totalUs: number): number[] {
  if (!Array.isArray(marks) || marks.length === 0) return [];
  const moved: number[] = [];
  for (const mark of marks) {
    const at = map(mark);
    if (at === null || at <= 0 || at >= totalUs) continue;
    if (moved.some((existing) => Math.abs(existing - at) < SPLIT_EPSILON_US)) continue;
    moved.push(at);
  }
  return moved.sort((a, b) => a - b);
}

/** The output->output mapping produced by a plain trim: a piece of the old output was kept, and the rest was removed. */
function trimMapper(oldSegments: EditDocument["segments"], startUs: number, endUs: number) {
  // Where an old output instant sat: which old segment, and how far into it.
  return (outputUs: number): number | null => {
    let cursor = 0;
    for (const segment of oldSegments) {
      const length = segment.source_end_us - segment.source_start_us;
      if (outputUs < cursor + length || (outputUs === cursor + length && length === 0)) {
        const sourceUs = segment.source_start_us + (outputUs - cursor);
        if (sourceUs < startUs || sourceUs > endUs) return null;
        return sourceUs - startUs;
      }
      cursor += length;
    }
    return null;
  };
}

/**
 * Split the clip at a point in the OUTPUT timeline (Goals.md G3.5.4).
 *
 * Splitting does not change what plays; it is how a creator marks a place. `marks` is the output instant, in microseconds,
 * and it is kept in the document so the timeline can draw the division and a later delete can act on either side without
 * re-deriving it.
 *
 * Refused at either edge, and refused when a mark already sits within 100 ms of the request, because two marks a frame
 * apart are indistinguishable on screen and only one of them can be dragged.
 */
export const SPLIT_EPSILON_US = 100_000;

export function splitAt(document: EditDocument, outputUs: number): EditDocument {
  if (!Number.isInteger(outputUs)) throw new Error("A split must be a whole number of microseconds.");
  const next = clone(document);
  const total = totalUs(next);
  if (outputUs <= SPLIT_EPSILON_US || outputUs >= total - SPLIT_EPSILON_US) {
    throw new Error("Move the playhead away from the ends before splitting.");
  }
  const existing = next.marks ?? [];
  if (existing.some((mark) => Math.abs(mark - outputUs) < SPLIT_EPSILON_US)) {
    throw new Error("There is already a split there.");
  }
  next.marks = [...existing, outputUs].sort((a, b) => a - b);
  return next;
}

/** Remove a split. Refused if there is no mark near the requested instant, so a stale UI cannot silently reassign one. */
export function mergeAt(document: EditDocument, outputUs: number): EditDocument {
  const next = clone(document);
  const existing = next.marks ?? [];
  const index = existing.findIndex((mark) => Math.abs(mark - outputUs) < SPLIT_EPSILON_US);
  if (index < 0) throw new Error("There is no split there to merge.");
  next.marks = existing.filter((_, i) => i !== index);
  return next;
}

/** The clip's output length, summed from the segments rather than taken as an end minus a start. */
export function totalUs(document: EditDocument): number {
  return document.segments.reduce((total, segment) => total + (segment.source_end_us - segment.source_start_us), 0);
}

/**
 * Set or clear the text layer (Goals.md G3.5.2).
 *
 * Passing null removes it. Everything else is clamped to the same bounds `edl.py` enforces, so the editor cannot build a
 * document the server will refuse - a 422 on save after the creator spent a minute positioning text is a bad trade for
 * saving a few lines of validation here.
 */
export type OverlayInput = {
  text: string; x: number; y: number; size: number; colour: string; from_us: number; to_us: number;
};

export const OVERLAY_MAX_TEXT = 280;
export const OVERLAY_MIN_SIZE = 0.02;
export const OVERLAY_MAX_SIZE = 0.4;

export function setOverlay(document: EditDocument, overlay: OverlayInput | null): EditDocument {
  const next = clone(document);
  if (overlay === null) {
    next.overlay = null;
    return next;
  }
  const text = overlay.text.slice(0, OVERLAY_MAX_TEXT);
  if (!text.trim()) throw new Error("A text layer needs some text.");
  const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
  const total = totalUs(next);
  const from = Math.max(0, Math.round(overlay.from_us));
  const to = Math.min(total, Math.round(overlay.to_us));
  if (to <= from) throw new Error("The text has to end after it starts.");
  next.overlay = {
    kind: "text",
    text,
    x: clamp(overlay.x, 0, 1),
    y: clamp(overlay.y, 0, 1),
    size: clamp(overlay.size, OVERLAY_MIN_SIZE, OVERLAY_MAX_SIZE),
    colour: /^#[0-9A-Fa-f]{6}$/.test(overlay.colour) ? overlay.colour.toUpperCase() : "#FFFFFF",
    from_us: from,
    to_us: to,
  };
  return next;
}

/**
 * Fade and gain settings (Goals.md G3.5.3).
 *
 * Mirrors `_normalise_audio` in `edl.py`: the same bounds, so the editor cannot build a document the server refuses.
 * Fades are in milliseconds because that is the unit a creator thinks in; the stored document agrees.
 */
export type AudioInput = { fade_in_ms?: number; fade_out_ms?: number; gain_db?: number };

export const MAX_FADE_MS = 10_000;

export function setAudio(document: EditDocument, audio: AudioInput): EditDocument {
  const next = clone(document);
  const totalMs = totalUs(next) / 1000;
  const clean: AudioInput = {};
  for (const key of ["fade_in_ms", "fade_out_ms"] as const) {
    const value = audio[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < 0) throw new Error("A fade cannot be negative.");
    if (value > MAX_FADE_MS) throw new Error("A fade can be at most 10 seconds.");
    clean[key] = Math.round(value);
  }
  if ((clean.fade_in_ms ?? 0) + (clean.fade_out_ms ?? 0) > totalMs) {
    throw new Error("The fades are longer than the clip.");
  }
  if (audio.gain_db !== undefined) {
    if (!Number.isFinite(audio.gain_db) || audio.gain_db < -30 || audio.gain_db > 12) {
      throw new Error("The gain must be between -30 and +12 decibels.");
    }
    clean.gain_db = audio.gain_db;
  }
  next.audio = clean as Record<string, unknown>;
  return next;
}

/**
 * Crop and zoom, as a creator actually adjusts them (Goals.md 4.4.01).
 *
 * The old surface offered one button, "Crop to 80%", and a Reset that deleted the crop - both of which changed the document
 * without letting anyone choose a value. The owner's report was exactly that: "crop to 80%... when I reset, it is already
 * 80% again. So there is no flexibility."
 *
 * A zoom is expressed as a crop window, not as a separate scale, because the renderer already knows how to draw one: `w` and
 * `h` are the fraction of the source that fills the frame, and `x`/`y` is which part. Zoom 1.0 is the whole frame.
 */
// NOT 0.5. The goal's "50% to 200%" describes the SIZE of the visible region, but a crop window larger than the source shows
// nothing: there is no picture outside the frame to reveal. Zoom 1 (100%) already means "the whole frame", and the slider
// runs 100-200%, so the visible region is 100% down to 50% - which is the goal's range, expressed as zoom rather than as a
// fraction of the frame. Keeping a 0.5 constant here suggested a mode the code cannot produce.
export const CROP_MIN_ZOOM = 1;      // the whole frame; the smaller end of the slider is 50% of the picture
export const CROP_MAX_ZOOM = 2.0;    // a 2x zoom is a half-size window

/** The crop window for a zoom factor, centred on a point. Keeps the window inside the source. */
export function cropForZoom(zoom: number, centreX = 0.5, centreY = 0.5): { x: number; y: number; w: number; h: number } {
  const clamped = Math.min(CROP_MAX_ZOOM, Math.max(CROP_MIN_ZOOM, zoom));
  const w = 1 / clamped;
  const h = 1 / clamped;
  // A centre near an edge would push the window outside the source, so the window is slid back in rather than clipped.
  const x = Math.min(1 - w, Math.max(0, centreX - w / 2));
  const y = Math.min(1 - h, Math.max(0, centreY - h / 2));
  return { x: round4(x), y: round4(y), w: round4(w), h: round4(h) };
}

/** The zoom a crop window represents, so a slider can show the current value. A 1.0 window is 1x. */
export function zoomOf(crop: { w?: number; h?: number } | undefined | null): number {
  const w = Number(crop?.w ?? 1);
  if (!Number.isFinite(w) || w <= 0) return 1;
  // Rounded to 2 places, not 4. The window is stored at 4 because a pan needs that precision, but INVERTING it multiplies
  // the error: a 1.5x zoom stores w=0.6667 and 1/0.6667 is 1.4999, which is not a zoom anyone asked for and does not match
  // the slider that produced it. Two places is finer than the control's step and always returns the value the user chose.
  return Math.round((1 / w) * 100) / 100;
}

/** Pan the window by a fraction of the SOURCE, clamped so it cannot leave the source. */
export function panCrop(document: EditDocument, dx: number, dy: number): EditDocument {
  const crop = document.geometry.crop as { x: number; y: number; w: number; h: number } | undefined;
  if (!crop) return document;
  return setCrop(document, {
    ...crop,
    x: Math.min(1 - crop.w, Math.max(0, crop.x + dx)),
    y: Math.min(1 - crop.h, Math.max(0, crop.y + dy)),
  });
}

/**
 * A true reset: back to the whole source, centred.
 *
 * It must REMOVE the crop rather than store `{0,0,1,1}`, because "no crop" and "a crop covering everything" are the same
 * picture but only the first is absent from the document - and the difference decides whether a future change to the default
 * framing silently applies to a clip the creator never cropped.
 */
export function resetCrop(document: EditDocument): EditDocument {
  const next = clone(document);
  const geometry = { ...next.geometry };
  delete geometry.crop;
  next.geometry = geometry;
  return next;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
