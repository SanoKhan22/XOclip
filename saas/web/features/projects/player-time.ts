/**
 * Mapping the edit window onto the proxy's timeline (Goals.md G3.2.2).
 *
 * The proxy is encoded from the CLIP's source window, so its t=0 is the clip start, not the source start. The edit
 * document can trim narrower than the clip, but never wider: the proxy does not contain those frames.
 *
 * Off by one clip-start is invisible in the code and obvious on screen - the caption for the first second of the clip
 * would show words from the whole video - so the conversion lives here, alone, with tests.
 *
 * Units: the document is microseconds; the video element is seconds.
 */
import type { EditDocument } from "./edit-document.ts";

const US = 1_000_000;

export type Window = { fromSeconds: number; toSeconds: number };

/** The clip artifact's own source window, which is what the proxy was encoded from. */
export type ProxyCoverage = { startUs: number; endUs: number };

export function sourceToProxy(sourceUs: number, coverage: ProxyCoverage): number {
  return (sourceUs - coverage.startUs) / US;
}

export function proxyToSource(proxySeconds: number, coverage: ProxyCoverage): number {
  return Math.round(coverage.startUs + proxySeconds * US);
}

/**
 * The document as a list of PLAYED ranges, in output order (G3.2.2, corrected).
 *
 * The bug this replaces: `documentRange` took the first segment's start and the LAST segment's end and treated everything
 * between as continuous. So a clip with a removed gap played the gap. The export correctly cut it (`_join` in
 * `studio/render.py` builds one trim per segment), so the preview showed footage the file would not contain, and captions
 * appeared over words the creator had deliberately removed.
 *
 * Segments are already in output order and carry their own `output_start_us`, so the mapping is a lookup rather than an
 * assumption: output time is what a creator sees, source time is what the video element seeks to.
 */
export type Piece = { startUs: number; endUs: number; outputStartUs: number; outputEndUs: number };

export function piecesOf(document: EditDocument): Piece[] {
  return [...document.segments]
    .sort((a, b) => a.output_start_us - b.output_start_us)
    .map((segment) => ({
      startUs: segment.source_start_us,
      endUs: segment.source_end_us,
      outputStartUs: segment.output_start_us,
      outputEndUs: segment.output_start_us + (segment.source_end_us - segment.source_start_us),
    }));
}

/** Total length of the finished clip, summed from the segments rather than taken as a span. */
export function outputDurationUs(document: EditDocument): number {
  return piecesOf(document).reduce((total, piece) => total + (piece.endUs - piece.startUs), 0);
}

/**
 * Source microseconds for an OUTPUT instant, or null when the instant is not inside any segment.
 *
 * This is the function that makes a cut real in the preview: an instant that used to fall in the removed gap now returns
 * null, so the player skips instead of showing footage the export drops.
 */
export function outputToSource(document: EditDocument, outputUs: number): number | null {
  for (const piece of piecesOf(document)) {
    if (outputUs >= piece.outputStartUs && outputUs < piece.outputEndUs) {
      return piece.startUs + (outputUs - piece.outputStartUs);
    }
  }
  return null;
}

/** The reverse, for the playhead: a source instant as an output instant, or null when it was cut away. */
export function sourceToOutput(document: EditDocument, sourceUs: number): number | null {
  for (const piece of piecesOf(document)) {
    if (sourceUs >= piece.startUs && sourceUs < piece.endUs) {
      return piece.outputStartUs + (sourceUs - piece.startUs);
    }
  }
  return null;
}

function documentRange(document: EditDocument): { startUs: number; endUs: number } {
  const pieces = piecesOf(document);
  if (pieces.length === 0) return { startUs: 0, endUs: 0 };
  return { startUs: pieces[0].startUs, endUs: pieces[pieces.length - 1].endUs };
}

/**
 * Where to start and stop inside the proxy for the current edit.
 *
 * Both bounds are clamped to the proxy: a stale revision naming a wider range would otherwise play past the end and stall
 * on a buffering spinner, which is worse than simply stopping.
 */
export function playWindow(document: EditDocument, coverage: ProxyCoverage): Window {
  const range = documentRange(document);
  if (range.endUs <= range.startUs) {
    throw new Error("The edit window has no length.");
  }
  const from = Math.max(0, sourceToProxy(range.startUs, coverage));
  const to = Math.min(sourceToProxy(coverage.endUs, coverage), sourceToProxy(range.endUs, coverage));
  return { fromSeconds: from, toSeconds: Math.max(from, to) };
}

/** Where a seek should land when the clip is (re)opened. */
export function seekTarget(document: EditDocument, coverage: ProxyCoverage): number {
  return playWindow(document, coverage).fromSeconds;
}

/** Half-open: at the end bound the clip is over, and the last frame must not be shown twice. */
export function shouldStop(nowSeconds: number, window: Window): boolean {
  return nowSeconds >= window.toSeconds;
}

/**
 * Where the player should jump to when `sourceUs` falls in a removed gap, or null when it is inside a piece.
 *
 * The video element plays the proxy continuously, so it has no idea the creator cut a range out. Without this the preview
 * runs straight through the gap - the export does not, because `_join` builds one trim per segment - and the two disagree
 * about what the clip contains.
 *
 * Returns the START of the next piece, not the end of the previous one: landing on the last frame of the previous piece
 * would show it twice.
 */
export function skipToAfterGap(document: EditDocument, sourceUs: number): number | null {
  const pieces = piecesOf(document);
  if (pieces.length === 0) return null;
  if (sourceUs < pieces[0].startUs) return pieces[0].startUs;
  for (const piece of pieces) {
    if (sourceUs >= piece.startUs && sourceUs < piece.endUs) return null;
  }
  const next = pieces.find((piece) => piece.startUs > sourceUs);
  // Past the last piece: nothing to jump to, and the caller stops instead.
  return next ? next.startUs : null;
}

/**
 * The source second a seek lands on (DG2.1, DG3.3).
 *
 * Exists so the seek path can publish the position it moved to. Before this, `onPosition` was called only from the video's
 * `timeupdate` event, and a paused video emits none - so clicking the timeline moved the picture while the editor's playhead
 * stayed where it was. Anything that then acted on "the playhead" - Split, the word cursor - acted on a stale moment, and
 * Split in particular refused with "move the playhead away from the ends" because the playhead was still at the clip start.
 *
 * Deliberately trivial: it is a named place for the decision "a seek reports source seconds", so the rule has a test and a
 * comment instead of living as an unnamed expression inside a React effect.
 */
export function seekPositionAt(sourceSeconds: number): number {
  return sourceSeconds;
}

/**
 * Where the picture should be after the preview's media reloads (DG3.3).
 *
 * The preview reloads its media whenever the edit's grant is re-read, and `onLoadedMetadata` used to set the position to
 * the clip's start unconditionally. So every edit threw the creator back to the beginning: a split at the midpoint moved
 * the playhead to zero, and the Split/Merge control then read "Merge" only because the playhead had silently drifted away
 * from the mark just made.
 *
 * Takes the window in PROXY seconds (what `playWindow` returns) and the remembered place in SOURCE seconds (what the editor
 * reports), and returns a PROXY second ready for `videoEl.currentTime`. Doing the conversion inside is deliberate: an earlier
 * version took the raw numbers and its caller passed a source value against a proxy window.
 *
 * A trim can move the window past where the creator was, so the answer is clamped rather than trusted - landing outside the
 * clip is not a position the editor can show.
 */
export function reloadTarget(
  window: { fromSeconds: number; toSeconds: number },
  coverage: ProxyCoverage,
  previousSourceSeconds: number | null | undefined,
): number {
  // `window` is PROXY seconds and the remembered place is SOURCE seconds. Converting here rather than at the call site means
  // a caller cannot pass the two clocks to each other - which is exactly the bug the first version of this function had: it
  // clamped a source value against a proxy window and restored the wrong moment (source 20 s on a 10-30 s clip landed on
  // proxy 20 = the last frame, not proxy 10 = where the creator was).
  if (previousSourceSeconds === null || previousSourceSeconds === undefined || !Number.isFinite(previousSourceSeconds)) {
    return window.fromSeconds;
  }
  const previousProxy = sourceToProxy(Math.round(previousSourceSeconds * 1_000_000), coverage);
  return Math.max(window.fromSeconds, Math.min(window.toSeconds, previousProxy));
}
