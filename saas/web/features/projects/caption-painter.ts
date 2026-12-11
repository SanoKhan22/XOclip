/**
 * Which words are on screen, and what they say (Goals.md G3.2.1).
 *
 * This is the function that makes hiding a word actually remove it from the picture. It reads the G2 edit document -
 * hidden words and corrections - and answers "what should the caption say at this moment".
 *
 * It is deliberately free of canvas and DOM. Keeping the decision separate from the drawing is what lets the painter be a
 * thin loop, and it means the rule "hidden words never appear" is testable without a browser.
 *
 * Times are SECONDS in the source, matching the transcript words. Mapping to output time is the time map's job
 * (G2.3.3) and must not be duplicated here.
 */
import type { EditDocument } from "./edit-document.ts";

export type Word = { id: string; w: string; s: number; e: number };

/**
 * How far back a caption line reaches. Without a bound, the line accumulates every word already spoken and the caption
 * becomes a transcript of the whole clip.
 */
export const CAPTION_WINDOW_US = 2_500_000;

const US = 1_000_000;

function insideDocument(document: EditDocument, atUs: number): boolean {
  // Inside ANY segment, not between the first start and the last end. A clip with a removed gap has two segments and the
  // range between them is not in the clip: words there were cut away, so a caption showing over them would describe
  // speech the file does not contain.
  return document.segments.some(
    (segment) => atUs >= segment.source_start_us && atUs < segment.source_end_us,
  );
}

function displayText(document: EditDocument, word: Word): string {
  const override = document.captions.text[word.id];
  // A blank override means "no correction", not "show an empty word".
  return override && override.trim() !== "" ? override : word.w;
}

/** The words visible at `atSeconds` in source time, with hidden words excluded and corrections applied. */
export function wordsAt(document: EditDocument, words: Word[], atSeconds: number): Word[] {
  const atUs = Math.round(atSeconds * US);
  if (!insideDocument(document, atUs)) return [];
  const hidden = new Set(document.captions.hidden);
  return words
    .filter((word) => !hidden.has(word.id))
    .filter((word) => atUs >= Math.round(word.s * US) && atUs < Math.round(word.e * US))
    .map((word) => ({ ...word, w: displayText(document, word) }));
}

export type Line = { start: number; text: string };

/**
 * The caption line(s) for this moment: the visible words in the trailing window, grouped into one line.
 *
 * Hiding is a caption operation, so the remaining words keep their own times and the line simply closes the gap. The audio
 * does not move, which is why nothing here touches segments.
 */
export function captionLines(document: EditDocument, words: Word[], atSeconds: number): Line[] {
  const atUs = Math.round(atSeconds * US);
  if (!insideDocument(document, atUs)) return [];
  const from = Math.max(0, atUs - CAPTION_WINDOW_US);
  const hidden = new Set(document.captions.hidden);

  const visible = words
    .filter((word) => !hidden.has(word.id))
    .filter((word) => {
      const end = Math.round(word.e * US);
      const start = Math.round(word.s * US);
      // Inside the window AND already begun (a word that has not been spoken is not on screen yet).
      return end > from && start <= atUs;
    })
    .sort((a, b) => a.s - b.s)
    .map((word) => ({ ...word, w: displayText(document, word) }));

  if (visible.length === 0) return [];
  return [{ start: visible[0].s, text: visible.map((word) => word.w).join(" ") }];
}
