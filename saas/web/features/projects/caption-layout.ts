/**
 * How a run of words becomes the caption you actually see (Goals.md G3.2.1).
 *
 * The engine does not draw a string. It groups words into lines of at most `per` words (and a character budget, and a
 * silence gap), measures each line with the real font, shrinks the whole line if it would run past `CAP_MAX_W`, and draws
 * every word at its own x because the active word grows without moving its neighbours (`_groups` and the measuring loop
 * in `build_ass`).
 *
 * That is why the engine's captions look composed and a naive "join the words and centre them" looks wrong: the words are
 * placed, not laid out by the browser. This module reproduces the placement so the preview matches.
 *
 * It takes a `measure` function instead of touching a canvas, so it can be tested exactly (and cheaply) without a DOM.
 * The player passes a canvas-backed measurer; the tests pass one that stands in for it with known widths.
 */
import { CAP_MAX_W, capShiftOf, emOf, FRAME_W, type CaptionStyle } from "./caption-style.ts";
import type { Word } from "./caption-painter.ts";

export type Measure = (text: string, font: string, size: number) => number;

/** `_groups` in render.py: the same three limits, in the same order. */
export function groupWords(words: Word[], per: number): Word[][] {
  const out: Word[][] = [];
  let current: Word[] = [];
  for (const word of words) {
    if (current.length > 0) {
      const chars = current.reduce((sum, w) => sum + w.w.length, 0) + word.w.length;
      const gap = word.s - current[current.length - 1].e;
      const ended = /[.?!]$/.test(current[current.length - 1].w);
      // The character budget is the renderer's "> 16", counted on the raw words rather than the cleaned ones.
      if (current.length >= per || chars > 16 || gap > 0.45 || ended) {
        out.push(current);
        current = [];
      }
    }
    current.push(word);
  }
  if (current.length > 0) out.push(current);
  return out;
}

export type PlacedWord = {
  id: string;
  /** What is drawn: cleaned, and upper-cased for a style that asks for it. */
  text: string;
  /** Centre x in the 1080-wide frame. */
  x: number;
  /** Baseline anchor y in the 1920-tall frame, already shifted the way the renderer shifts it. */
  y: number;
  /** Real pixel size for this word, after any line shrink. */
  em: number;
  /** Scale this word is drawn at right now, as a fraction. */
  scale: number;
  /** RRGGBB for the fill at this moment. */
  colour: string;
  /** True for the word being said: the renderer draws it at the `active` colour and pops it. */
  active: boolean;
};

export type PaintedLine = {
  words: PlacedWord[];
  /** Font size actually used, after shrinking to fit. */
  size: number;
  /** True when the line had to shrink to stay inside the frame. */
  shrunk: boolean;
};

/** The renderer strips trailing punctuation from each drawn word (`re.sub(r"[.,;:]+$", "", x["w"])`). */
export function drawnText(raw: string, style: CaptionStyle): string {
  const cleaned = String(raw ?? "").replace(/[.,;:]+$/, "");
  return style.upper ? cleaned.toUpperCase() : cleaned;
}

/** A space plus room for both outlines (`gap` in build_ass). */
export function wordGap(measure: Measure, style: CaptionStyle, font: string, size: number): number {
  const space = measure("n n", font, size) - 2 * measure("n", font, size);
  return space + ((2 * style.outline + 6) * size) / style.size;
}

export function lineWidth(measure: Measure, style: CaptionStyle, font: string, size: number, texts: string[]): number {
  if (texts.length === 0) return 0;
  const gap = wordGap(measure, style, font, size);
  return texts.reduce((sum, t) => sum + measure(t, font, size), 0) + gap * (texts.length - 1);
}

/**
 * The font size for a line: the style's own size unless the line would run past `CAP_MAX_W`, in which case the whole
 * line shrinks together (never below 36, as the renderer never goes below 36).
 */
export function fitSize(measure: Measure, style: CaptionStyle, font: string, texts: string[]): { size: number; shrunk: boolean } {
  const size = style.size;
  const total = lineWidth(measure, style, font, size, texts);
  if (total <= CAP_MAX_W) return { size, shrunk: false };
  const fitted = Math.max(36, Math.floor((size * CAP_MAX_W) / total));
  return { size: fitted, shrunk: fitted !== size };
}

/**
 * The pop scale at a moment, reproducing the `\t()` transform in build_ass.
 *
 * The renderer draws a word that has not been said at the resting scale, pops the word being said from 0.94 up to `p`
 * over 90 ms and settles it back to `p - 5 %` by 200 ms, then relaxes said words from `p - 5` back to 1.0 over 90 ms.
 */
export function popScale(elapsedMs: number, phase: "waiting" | "saying" | "said", pop: number): number {
  const p = pop / 100;
  if (phase === "waiting") return 1;
  if (phase === "saying") {
    if (elapsedMs < 90) return 0.94 + (p - 0.94) * (elapsedMs / 90);
    if (elapsedMs < 200) return p - (p - (p - 0.05)) * ((elapsedMs - 90) / 110);
    return p - 0.05;
  }
  // said
  const from = p - 0.05;
  return elapsedMs >= 90 ? 1 : from + (1 - from) * (elapsedMs / 90);
}

/** Long words grow less, so they never touch their neighbours (`p = max(104, min(st["pop"], 100 + int(2200 / wd)))`). */
export function popFor(measure: Measure, font: string, size: number, text: string, style: CaptionStyle): number {
  const width = Math.max(1, measure(text, font, size));
  return Math.max(104, Math.min(style.pop, 100 + Math.floor(2200 / width)));
}

/**
 * The group that should be on screen at `at`.
 *
 * The renderer does not stack every line of a clip: each group is drawn only during its own window (`g_start`..`g_end` in
 * `build_ass`). Picking the last group instead - which the preview did at first - shows a line before it is spoken and
 * leaves the right line off screen, and it is why Hype (2 words per line) displayed only its final word.
 */
export function activeGroup(groups: Word[][], at: number): Word[] | null {
  if (groups.length === 0) return null;
  let chosen: Word[] | null = null;
  for (const group of groups) {
    const start = group[0].s;
    // A group runs until the next one starts, plus the renderer's 0.25 s hold on the last word.
    if (at >= start) chosen = group;
  }
  // Before the first word is spoken there is nothing to draw, as the renderer draws nothing there either.
  return chosen;
}

export type LayoutLineOptions = {
  style: CaptionStyle;
  measure: Measure;
  /** Caption centre line in the 1920-tall frame. */
  capY: number;
  /**
   * Horizontal centre in frame pixels, when the creator has moved the line.
   *
   * Omitted means the frame centre, which is what every document before `geometry.caption` existed used. This is not cosmetic:
   * the hit test places the caption's tappable box from the STORED value, so a line drawn at the centre while the hit test
   * looked somewhere else could not be pressed at all - the press fell through to play/pause.
   */
  capX?: number;
  /** Words that should be drawn in the emphasised colour. */
  strong: Set<string>;
  /** Source time in seconds, for deciding which word is being said. */
  at: number;
};

/** Place every word of one group exactly as the renderer would. */
export function layoutLine(group: Word[], options: LayoutLineOptions): PaintedLine {
  const { style, measure, capY, capX, strong, at } = options;
  const font = style.font;
  const texts = group.map((w) => drawnText(w.w, style));
  const { size, shrunk } = fitSize(measure, style, font, texts);
  const gap = wordGap(measure, style, font, size);
  const total = lineWidth(measure, style, font, size, texts);

  const em = emOf(font, size);
  // The renderer anchors by the CENTRE of the text and then subtracts the cap shift; as a canvas baseline that is the
  // anchor plus the shift back down.
  const y = capY + capShiftOf(font, size);

  // Centred on the stored x (default: the frame centre), and clamped inside the frame: text running off the picture is not a
  // placement the preview should draw, and the export clamps identically.
  const centreX = capX ?? FRAME_W / 2;
  let x = Math.max(0, Math.min(FRAME_W - total, centreX - total / 2));
  const placed: PlacedWord[] = group.map((word, i) => {
    const text = texts[i];
    const width = measure(text, font, size);
    const centre = x + width / 2;
    x += width + gap;

    const said = at >= word.s;
    const saying = said && at < word.e;
    const phase: "waiting" | "saying" | "said" = saying ? "saying" : said ? "said" : "waiting";
    const since = Math.max(0, (at - (saying ? word.s : word.e)) * 1000);
    const resting = strong.has(normaliseKey(word.w)) ? style.strong : style.base;
    // A word being said is drawn in the active colour; a word already said settles back to its own colour.
    const colour = saying ? style.active : resting;

    return {
      id: word.id,
      text,
      x: centre,
      y,
      em,
      scale: popScale(since, phase, popFor(measure, font, size, text, style)),
      colour,
      active: saying,
    };
  });

  return { words: placed, size, shrunk };
}

/** The same normalisation as `_key` in render.py: letters and digits and apostrophes, lower-cased. */
export function normaliseKey(word: string): string {
  return String(word ?? "").toLowerCase().replace(/[^a-z0-9']/g, "");
}
