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

/**
 * The shortest gap worth offering as a cut (DG3.5).
 *
 * This was 0.35 s, which hid every pause on fast-paced material: across the six clips of one real project the largest
 * inter-word gap measured 0.34 s, so the transcript showed chips for pauses the clip did not contain while the audio lane
 * showed no silence at all. 0.15 s is still comfortably longer than a natural breath between words, and it makes the
 * lane and the transcript agree on real material.
 */
export const PAUSE_FLOOR = 0.15;

/** @deprecated Kept so existing callers keep compiling; `PAUSE_FLOOR` is the threshold now. */
export const PAUSE_THRESHOLD = PAUSE_FLOOR;

export type FlowItem =
  | { kind: "word"; word: Word }
  // `at` is where the silence starts, `until` where it ends: both are needed to cut it out.
  | { kind: "pause"; seconds: number; at: number; until: number };

/** Shape a run of words into words-with-pauses, in time order. */
export function transcriptFlow(words: Word[], threshold = PAUSE_FLOOR): FlowItem[] {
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
 * The pauses a clip can actually cut (DG3.5).
 *
 * The transcript covers the WHOLE source video, but a clip plays one window of it. Offering every pause as a button meant
 * that most of them threw when pressed - `cutGap` refuses a range outside the segments, which the creator saw as a click
 * that silently did nothing. On one real project 55 chips were offered for a 15-second clip.
 *
 * `window` is in SOURCE seconds and is the clip's own range. A pause must sit wholly inside it: one that straddles an edge
 * would remove footage the clip does not contain.
 */
export function cuttablePauses(
  items: FlowItem[], window: { start: number; end: number } | null,
): Extract<FlowItem, { kind: "pause" }>[] {
  if (!window) return [];
  return items.filter((item): item is Extract<FlowItem, { kind: "pause" }> =>
    item.kind === "pause" && item.at >= window.start && item.until <= window.end);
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

/**
 * The words actually spoken inside one clip, in source seconds, as readable text.
 *
 * The owner asked for the clip's own transcript under "Why this clip", so the panel says what is said rather than only what
 * the model thought of it. Two rules make that honest:
 *
 *   - Only words inside `[start, end)` are included, so a 20-second clip shows 20 seconds of speech and not the paragraph
 *     around it. A word that STRADDLES the boundary is kept: a clip that begins mid-sentence would otherwise open with a
 *     fragment missing its first word, which reads as a transcription error rather than a cut.
 *   - Words are joined with spaces and sentences are NOT re-punctuated. The transcript is a record of what was said; adding
 *     full stops the speaker did not say would make the panel a summary wearing a transcript's clothes.
 */
export function clipTranscript(
  words: Word[], window: { start?: number; end?: number } | undefined,
): string {
  if (!words.length) return "";
  const start = window?.start;
  const end = window?.end;
  const inside = words.filter((word) => {
    if (typeof end === "number" && word.s >= end) return false;
    if (typeof start === "number" && word.e <= start) return false;
    return true;
  });
  return inside.map((word) => word.w).join(" ").replace(/\s+/g, " ").trim();
}
