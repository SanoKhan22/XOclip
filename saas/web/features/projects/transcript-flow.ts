/**
 * The transcript as a flow of words with the pauses between them, for the editor's left column.
 *
 * The reference draws the transcript as running text rather than a list of rows, and it shows each noticeable gap as a small
 * grey chip reading its length (`0.59s`). That shape is much easier to read: you see the sentence, and you see where the
 * speaker stopped.
 *
 * This module only decides the shape - which items are words and which are pauses - so it can be tested without a DOM.
 * The component that renders it stays a thin map.
 *
 * Clicking a pause splits the clip there, so the silence is cut out. That is a real edit: the export joins the two pieces
 * of source (`studio/render.py::_join`, measured at 4.00 s for two 2-second pieces with 2 seconds removed), so the chip no
 * longer has to be passive.
 */
import type { Word } from "./caption-painter.ts";

/** A gap shorter than this is ordinary speech rhythm, not a pause worth showing. */
export const PAUSE_THRESHOLD = 0.35;

export type FlowItem =
  | { kind: "word"; word: Word }
  // `at` is where the silence starts, `until` where it ends: both are needed to cut it out.
  | { kind: "pause"; seconds: number; at: number; until: number };

/** Shape a run of words into words-with-pauses, in time order. */
export function transcriptFlow(words: Word[], threshold = PAUSE_THRESHOLD): FlowItem[] {
  const ordered = [...words].sort((a, b) => a.s - b.s);
  const out: FlowItem[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const word = ordered[i];
    out.push({ kind: "word", word });
    const next = ordered[i + 1];
    if (!next) continue;
    const gap = next.s - word.e;
    if (gap >= threshold) out.push({ kind: "pause", seconds: gap, at: word.e, until: next.s });
  }
  return out;
}

/**
 * A word is "behind" the playhead once its end is at or before it.
 *
 * The reference greys what has been said and leaves what has not. It is a reading aid, not a state: nothing is stored, so a
 * seek backwards simply re-highlights.
 */
export function isSpoken(word: Word, playhead: number | null): boolean {
  if (playhead === null) return false;
  return word.e <= playhead;
}

/** A timestamp as the transcript shows it: 0.59 -> "0.59s". One decimal for short pauses keeps the chips narrow. */
export function pauseLabel(seconds: number): string {
  return `${seconds.toFixed(2)}s`;
}
