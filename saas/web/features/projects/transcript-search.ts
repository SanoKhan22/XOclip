/**
 * Finding words in the transcript (Goals.md G3.5.6).
 *
 * The reference has "Search in script" above the transcript. Ours searches the words we already hold, so it needs no
 * request, no index and no new storage - which is why it is one of the few editor-parity features that is cheap.
 *
 * Deliberately separate from the component that draws the results. The rules worth testing are about MATCHING: what counts,
 * how a multi-word phrase is found, and what happens when the same word appears many times. Those are answerable without a
 * browser, and the answers are what a creator would notice getting wrong.
 *
 * Matching is case- and punctuation-insensitive on purpose. A transcript is ASR output, so "Octopus," carries a comma that
 * nobody types into a search box, and "don't" carries an apostrophe that a phone keyboard may send as a right quote.
 */
import type { EditDocument } from "./edit-document.ts";
import type { Word } from "./caption-painter.ts";

/** One hit. `start`/`end` are SOURCE seconds, matching the transcript words. */
export type Hit = { id: string; text: string; start: number; end: number; index: number };

/**
 * Fold a word to its searchable form.
 *
 * Lower case, curly quotes and dashes normalised, and everything that is not a letter, digit or apostrophe dropped. The
 * apostrophe is kept because "don't" and "dont" are the same search but "dont" as a word should still match "don't" - so it
 * is stripped from BOTH sides at comparison time rather than kept here.
 */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[^a-z0-9']/g, "");
}

/** Comparison form: `normalise` without the apostrophe, so "dont" finds "don't". */
function fold(text: string): string {
  return normalise(text).replace(/'/g, "");
}

/**
 * Matching word indices for a query.
 *
 * A single word matches any word that STARTS with it, so "octo" finds "octopus" - a prefix is what someone typing into a
 * search box expects, and requiring exact equality makes the feature feel broken on the first keystroke.
 *
 * A multi-word query is matched as a PHRASE across consecutive words, because "can only" must not match a "can" on line
 * one and an "only" on line two. Leading and trailing punctuation on the query is ignored; only the words matter.
 */
export function matchingIndices(words: Word[], query: string): number[] {
  const terms = query.trim().split(/\s+/).map(fold).filter(Boolean);
  if (terms.length === 0) return [];
  const haystack = words.map((word) => fold(word.w));
  const hits: number[] = [];
  if (terms.length === 1) {
    for (let i = 0; i < haystack.length; i += 1) if (haystack[i].startsWith(terms[0])) hits.push(i);
    return hits;
  }
  for (let i = 0; i <= haystack.length - terms.length; i += 1) {
    let ok = true;
    for (let j = 0; j < terms.length; j += 1) {
      if (!haystack[i + j].startsWith(terms[j])) { ok = false; break; }
    }
    // Every word of the phrase is reported, so the caller can highlight the whole run rather than its first word.
    if (ok) for (let j = 0; j < terms.length; j += 1) hits.push(i + j);
  }
  return hits;
}

/** The hits for a query, in transcript order. Words the document hides are still searchable - a creator searching for a
 * word they removed needs to find it to put it back.
 *
 * Matching runs against the DISPLAYED words, not the raw transcript. If "octopuss" was corrected to "octopus", a creator
 * searching "octopus" is looking at a transcript that says octopus, and matching the raw ASR text would report no results
 * for a word that is plainly on screen. The indices still line up because the display list is the same length.
 */
export function searchTranscript(document: EditDocument, words: Word[], query: string): Hit[] {
  const shown = words.map((word) => {
    const corrected = document.captions.text[word.id];
    return corrected && corrected.trim() !== "" ? { ...word, w: corrected } : word;
  });
  const indices = matchingIndices(shown, query);
  return indices.map((index) => {
    const word = shown[index];
    return { id: word.id, text: word.w, start: word.s, end: word.e, index };
  });
}
