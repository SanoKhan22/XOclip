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
 * On clicking a pause: it is **informational only** here. Removing a silence from the middle of a clip means the export has
 * to join two pieces of the source, and `saas/workers/export.py` refuses exactly that (a document with two segments raises
 * "This edit removes a gap..."), because the renderer draws one continuous range. A chip that looked clickable and did
 * nothing would be worse than a chip that reports the gap, so it reports the gap.
 */
import type { Word } from "./caption-painter.ts";

/** A gap shorter than this is ordinary speech rhythm, not a pause worth showing. */
export const PAUSE_THRESHOLD = 0.35;

export type FlowItem =
  | { kind: "word"; word: Word }
  | { kind: "pause"; seconds: number; at: number };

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
    if (gap >= threshold) out.push({ kind: "pause", seconds: gap, at: word.e });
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
