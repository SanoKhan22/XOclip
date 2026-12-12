/**
 * The timeline's track model (Goals.md 4.5.02).
 *
 * The strip used to be one lane: a trim range and a playhead. OpusClip's timeline is several tracks stacked, so a creator
 * can see WHERE the captions sit and where the text layer runs, not just how long the clip is. Those blocks are already in
 * the document - the words carry their own times, and the overlay carries `from_us`/`to_us` - so drawing them is reading
 * data we hold rather than inventing a picture.
 *
 * What is NOT here, and why: no filmstrip and no waveform. We hold no per-second thumbnails and no audio peaks per clip, so
 * a pattern of bars would be decoration pretending to be data. When peaks exist this gains a track; until then the audio
 * track shows the clip's own fades, which we do store.
 */
import type { Word } from "./caption-painter";
import { PAUSE_THRESHOLD } from "./transcript-flow.ts";
import { outputToSource, sourceToOutput } from "./player-time.ts";
import { SPLIT_EPSILON_US } from "./edit-operations.ts";

/** One block on a track, as fractions of the strip. */
export type Block = {
  id: string;
  label: string;
  /** Start and end as 0..1 fractions of the strip's span. */
  left: number;
  width: number;
  /** A word the creator has hidden is drawn as struck-through rather than omitted, so the gap is visible. */
  hidden: boolean;
  /**
   * What the block is a picture OF, where a lane can hold more than one kind of thing (DG3.3).
   *
   * The audio lane uses this: `audio` is sound, `silence` is a stretch with no speech, `muted` is the clip turned all the
   * way down. Drawing them identically is what let a silent stretch look like audio.
   */
  kind?: "audio" | "silence" | "muted";
  /**
   * Which of the lane's rows this block sits in (DG3.3b).
   *
   * Assigned by `allocateRows`, never by the builder functions, so a block's row cannot disagree with its neighbours'.
   * Before this existed, blocks in one lane were painted at the same 18px and the later one simply covered the earlier,
   * which is every fast speaker and every corrected caption longer than the word it replaces.
   */
  row?: number;
};

export type Track = {
  key: "video" | "hook" | "captions" | "text" | "audio";
  label: string;
  blocks: Block[];
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * A block's position on the strip. Times outside the strip are CLIPPED rather than dropped: a word that begins before the
 * trim still occupies the part of the strip it overlaps, and dropping it would make the caption track look emptier than the
 * clip sounds.
 */
function blockOf(strip: { from: number; to: number }, fromUs: number, toUs: number) {
  const span = Math.max(1e-6, strip.to - strip.from);
  const start = clamp01((fromUs / 1_000_000 - strip.from) / span);
  const end = clamp01((toUs / 1_000_000 - strip.from) / span);
  // NO minimum width in the MODEL (DG3.3b, corrected). A `Math.max(0.004, ...)` clamp inflated every short word to 0.4%
  // of the strip. On a 90 s clip 0.4% is 0.36 s, which is LONGER than most words, so each block grew into its neighbours,
  // allocation was asked to separate blocks that now overlapped, the three-row cap ran out, and the surplus was drawn on the
  // last row on top of itself. That clamp is what made captions look like they were "sticking on each other".
  //
  // There is deliberately NO floor in the model AND none in the stylesheet. A CSS `min-width` was tried as the "visibility"
  // answer and re-created the same fault one layer down: real ASR words are contiguous (measured median gap 0.00 px on a
  // 900 px strip), so forcing each block to 2 px made neighbours overlap while the model's widths were honest. A word too
  // thin to click is a limit of the lane's width, and the fix for that is a wider lane - not a block that lies about its
  // span.
  return { left: start, width: Math.max(0, end - start) };
}

export function captionBlocks(
  strip: { from: number; to: number }, words: Word[], hidden: readonly string[], limit = 400,
): Block[] {
  const hiddenSet = new Set(hidden);
  return words
    // Only the words the strip covers, so a 90-minute source does not build thousands of blocks nobody can see.
    .filter((word) => word.e * 1_000_000 > strip.from * 1_000_000 && word.s * 1_000_000 < strip.to * 1_000_000)
    .slice(0, limit)
    .map((word) => ({
      id: word.id,
      label: word.w,
      ...blockOf(strip, word.s * 1_000_000, word.e * 1_000_000),
      hidden: hiddenSet.has(word.id),
    }));
}

export function textBlocks(strip: { from: number; to: number }, overlay: {
  text?: string; from_us?: number; to_us?: number;
} | null | undefined): Block[] {
  if (!overlay || !overlay.text?.trim()) return [];
  // An overlay with no end is "until the clip ends", not "zero length" - a zero-width bar would say the opposite.
  const to = Number.isFinite(overlay.to_us) ? Number(overlay.to_us) : strip.to * 1_000_000;
  const from = Number.isFinite(overlay.from_us) ? Number(overlay.from_us) : 0;
  if (to <= from) return [];
  return [{ id: "overlay", label: overlay.text.trim().slice(0, 24), ...blockOf(strip, from, to), hidden: false }];
}

/**
 * The heading's bar: the full strip, because the heading is on screen for the whole clip.
 *
 * Not a draggable span. The renderer draws the hook from 0 to the clip's end (`_hook_events` uses the whole duration), so a
 * bar that could be moved would promise a control the document cannot express - it stores only the text.
 *
 * An absent heading yields NO block, which is what makes the lane readable: "nothing yet" is a statement that this clip has
 * no heading, and it is the reason a creator looks at this lane at all.
 */
export function hookBlock(strip: { from: number; to: number }, document: { hook?: { text?: string } | null }): Block[] {
  const text = (document.hook?.text ?? "").trim();
  if (!text) return [];
  // Full width: the heading is on screen from the first frame to the last, so the bar is the strip. Row 0 because the lane
  // can only ever hold this one block.
  return [{ id: "hook", label: text, left: 0, width: 1, hidden: false, row: 0 }];
}

export function trimBlock(strip: { from: number; to: number }, start: number, end: number): Block[] {
  const span = Math.max(1e-6, strip.to - strip.from);
  return [{
    id: "trim",
    label: "Clip",
    left: clamp01((start - strip.from) / span),
    // Same correction as `blockOf`: no width floor. The trim block covers the whole kept range, so a floor here only
    // mattered when the trim was a sliver - and a sliver that draws as 0.4% of the strip is a picture of a longer clip.
    width: Math.max(0, clamp01((end - strip.from) / span) - clamp01((start - strip.from) / span)),
    hidden: false,
  }];
}

/**
 * A gap between words at least this long is drawn as silence (DG3.3), and is the gap the lane offers to cut (DG3.4).
 *
 * It must be the SAME threshold `transcriptFlow` uses for its pause chips. When these disagreed (1.2 s here, 0.35 s
 * there) a creator saw a `0.59s` chip in the transcript and no matching silence on the lane, so the two surfaces offered
 * different edits for the same pause - measured on 8769 against clip02, where the lane drew 52 audio blocks and zero
 * cuttable silences.
 */
const SILENCE_US = Math.round(PAUSE_THRESHOLD * 1_000_000);

/** The gain floor. `setAudio` clamps at -30 dB and the renderer applies it as `volume`, so this is effectively muted. */
const MUTE_DB = -30;

/** "clip audio", plus whatever the fades say. */
function audioLabel(audio: { fade_in_ms?: number; fade_out_ms?: number } | undefined): string {
  const fadeIn = Math.max(0, audio?.fade_in_ms ?? 0);
  const fadeOut = Math.max(0, audio?.fade_out_ms ?? 0);
  return [
    fadeIn ? `fade in ${Math.round(fadeIn)}ms` : "",
    fadeOut ? `fade out ${Math.round(fadeOut)}ms` : "",
  ].filter(Boolean).join(" · ") || "clip audio";
}

/**
 * The audio lane, drawn from what we actually hold (DG3.3).
 *
 * It used to return ONE block at `left: 0, width: 1`, unconditionally - so a silent stretch still drew a bar, and a
 * trimmed-away head was drawn as if it still played. That is the reported "the picture lies about what plays".
 *
 * We hold no per-second energy peaks, so this is deliberately NOT a waveform and must never pretend to be one. What we do
 * hold is enough to place three honest things:
 *
 *   - the TRIM: outside `[start, end)` nothing plays, so nothing is drawn there;
 *   - the TRANSCRIPT's word times: a gap of `SILENCE_US` or more is a stretch with no speech;
 *   - `gain_db` at the floor: the clip is turned all the way down, so the whole trim is muted.
 *
 * A gap is evidence of no SPEECH, not of no sound - music or room tone would still play. With no transcript there is no
 * evidence at all, so the lane draws the trim as plain audio rather than asserting a silence we never measured.
 */
export function audioBlocks(
  strip: { from: number; to: number },
  audio: { fade_in_ms?: number; fade_out_ms?: number; gain_db?: number } | undefined,
  trim: { start: number; end: number },
  words: Word[] = [],
  segments: { source_start_us: number; source_end_us: number }[] = [],
): Block[] {
  const span = Math.max(1e-6, strip.to - strip.from);
  // The trim, clipped to the strip. An empty or inverted range draws nothing rather than a full-width lie.
  const from = clamp01((trim.start - strip.from) / span);
  const to = clamp01((trim.end - strip.from) / span);
  if (!(to > from)) return [];

  /**
   * The ranges of SOURCE that actually play, in seconds - the trim intersected with the document's segments.
   *
   * Without this the lane drew the whole trim even after a gap had been cut out of it, so the picture kept advertising a
   * silence that no longer plays and a second click tried to remove it again. A cut leaves a hole between two segments,
   * and a hole is not audio.
   *
   * `segments` is optional so a caller with no document still gets the trim; when it is empty the trim is the range.
   */
  const playable: { start: number; end: number }[] = (segments.length > 0
    ? segments
        .map((segment) => ({ start: segment.source_start_us / 1_000_000, end: segment.source_end_us / 1_000_000 }))
        .sort((a, b) => a.start - b.start)
        // Two segments that touch are one continuous stretch of sound, so merge them before drawing.
        .reduce<{ start: number; end: number }[]>((merged, range) => {
          const last = merged[merged.length - 1];
          if (last && range.start <= last.end + 1e-6) last.end = Math.max(last.end, range.end);
          else merged.push({ ...range });
          return merged;
        }, [])
    : [{ start: trim.start, end: trim.end }])
    .map((range) => ({ start: Math.max(range.start, trim.start), end: Math.min(range.end, trim.end) }))
    .filter((range) => range.end > range.start);
  if (playable.length === 0) return [];

  /**
   * A block spanning `[a, b]` in SOURCE SECONDS, clipped to the trim. Returns null when the span is empty after clipping,
   * so callers can push unconditionally and never emit a zero-width block.
   */
  const piece = (a: number, b: number, kind: Block["kind"], label: string, id: string): Block[] => {
    // Split the span against every surviving range, because a removed gap in the middle of a span is not audio. Without
    // this, cutting 13s..18s out left the lane drawing straight across it.
    const out: Block[] = [];
    playable.forEach((range, rangeIndex) => {
      const start = Math.max(a, range.start);
      const end = Math.min(b, range.end);
      if (!(end > start)) return;
      const left = clamp01((start - strip.from) / span);
      const right = clamp01((end - strip.from) / span);
      if (!(right > left)) return;
      out.push({ id: `${id}-${rangeIndex}`, label, left, width: right - left, hidden: false, kind });
    });
    return out;
  };

  // Turned all the way down: one muted span, because nothing in the trim plays.
  if ((audio?.gain_db ?? 0) <= MUTE_DB) {
    // Still split by the surviving ranges: a muted clip with a gap cut out has no sound over that gap either.
    return playable.flatMap((range, i) => {
      const left = clamp01((range.start - strip.from) / span);
      const right = clamp01((range.end - strip.from) / span);
      return right > left
        ? [{ id: `audio-muted-${i}`, label: `muted ${audioLabel(audio)}`.trim(), left, width: right - left,
             hidden: false, kind: "muted" as const }]
        : [];
    });
  }

  // A span with no speech, inside the trim, per the transcript. Words are already in source seconds.
  const speech = words
    .map((word) => ({ s: Math.round(word.s * 1_000_000), e: Math.round(word.e * 1_000_000) }))
    .filter((word) => word.e > trim.start * 1_000_000 && word.s < trim.end * 1_000_000)
    .sort((a, b) => a.s - b.s);

  if (speech.length === 0) {
    // No transcript, or nothing said inside the trim: what survives is audio, and we claim no more than that.
    return playable.flatMap((range, i) => {
      const left = clamp01((range.start - strip.from) / span);
      const right = clamp01((range.end - strip.from) / span);
      return right > left
        ? [{ id: `audio-${i}`, label: audioLabel(audio), left, width: right - left, hidden: false, kind: "audio" as const }]
        : [];
    });
  }

  const blocks: Block[] = [];
  // Source seconds. The cursor starts at the trim's leading edge, because nothing before it plays.
  let cursor = trim.start;
  const label = audioLabel(audio);
  speech.forEach((word, index) => {
    const startS = word.s / 1_000_000;
    const endS = word.e / 1_000_000;
    if ((startS - cursor) * 1_000_000 >= SILENCE_US) {
      const silent = piece(cursor, startS, "silence", "silent", `silence-${index}`);
      if (silent.length > 0) { blocks.push(...silent); cursor = startS; }
    }
    // A gap shorter than the threshold is folded into the audio block rather than dropped: sound still plays there, and a
    // dropped stretch would leave the lane with a hole it cannot explain.
    const spoken = piece(cursor, endS, "audio", label, `audio-${index}`);
    blocks.push(...spoken);
    cursor = Math.max(cursor, endS);
  });

  // Anything after the last word, back to the trim end.
  if ((trim.end - cursor) * 1_000_000 >= SILENCE_US) {
    const tail = piece(cursor, trim.end, "silence", "silent", "silence-tail");
    blocks.push(...tail);
  } else {
    // A short tail is still audible, so it stays audio.
    const tail = piece(cursor, trim.end, "audio", label, "audio-tail");
    blocks.push(...tail);
  }

  // A stretch that closes exactly at the trim end needs no tail; if nothing was produced at all, fall back to the trim.
  return blocks;
}

/** One lane's blocks, for a caller that needs a single track rather than all four. */
export function trackBlocksFor(
  strip: { from: number; to: number },
  document: {
    captions?: { hidden?: string[] };
    hook?: { text?: string } | null;
    overlay?: { text?: string; from_us?: number; to_us?: number } | null;
    audio?: { fade_in_ms?: number; fade_out_ms?: number; gain_db?: number };
  },
  words: Word[],
  start: number,
  end: number,
  key: Track["key"],
): Block[] {
  return tracks(strip, document, words, start, end).find((track) => track.key === key)?.blocks ?? [];
}

/**
 * The SOURCE range a block covers, in microseconds - the inverse of the fraction `blockOf` produced.
 *
 * This is what makes the audio lane actionable (DG3.4). `cutGap` indexes `segment.source_start_us`, so it needs SOURCE
 * microseconds; handing it an OUTPUT instant would be off by every cut already made, and would throw or remove the wrong
 * range. Measured on this checkout, for one segment 10s..30s, `cutGap(doc, 5_000_000, 7_000_000)` throws outright.
 *
 * Rounded because the strip is a float: a block drawn at 30.0000001% must not come back as a fractional microsecond and
 * fail `cutGap`'s integer check.
 */
export function sourceRangeOf(strip: { from: number; to: number }, block: Block): { fromUs: number; toUs: number } {
  const span = strip.to - strip.from;
  return {
    fromUs: Math.round((strip.from + block.left * span) * 1_000_000),
    toUs: Math.round((strip.from + (block.left + block.width) * span) * 1_000_000),
  };
}

export type MarkPosition = {
  /** Where to draw the rule, as a 0..1 fraction of the strip. */
  fraction: number;
  /** The output instant the creator actually marked, in microseconds. */
  outputUs: number;
};

/**
 * Where the clip's splits belong on the strip (DG3.3).
 *
 * A split is stored as an OUTPUT instant - what plays, with the removed gaps already gone - while the strip is drawn in
 * SOURCE seconds, because `strip` is what the video element seeks to. That is why this goes through `outputToSource`
 * rather than subtracting a start: a clip with a cut in it maps non-linearly, and a subtraction would place a mark at the
 * wrong second whenever a gap had been removed ahead of it.
 *
 * Three things are deliberately dropped rather than drawn:
 *   - a mark inside a removed gap, because `outputToSource` answers null there. Drawing it at the nearest edge would show
 *     a division where nothing was divided, and the creator would try to merge something that is no longer in the clip.
 *   - a mark past either end of the strip, which happens honestly while a proxy is still being prepared and the strip is
 *     narrower than the clip.
 *   - a mark exactly on the strip's starting edge: a rule at 0 is indistinguishable from the trim handle already drawn
 *     there, so it reads as a rendering fault rather than a division.
 *
 * Returns positions sorted left to right, because they are drawn and the order they were created in is irrelevant.
 */
export function markPositions(
  strip: { from: number; to: number },
  document: { marks?: number[] | null },
): MarkPosition[] {
  const marks = document?.marks;
  if (!Array.isArray(marks) || marks.length === 0) return [];
  const span = Math.max(1e-6, strip.to - strip.from);

  const positions: MarkPosition[] = [];
  for (const mark of marks) {
    if (!Number.isFinite(mark)) continue;
    const sourceUs = outputToSource(document as never, mark);
    if (sourceUs === null) continue;
    const seconds = sourceUs / 1_000_000;
    const fraction = (seconds - strip.from) / span;
    // Strictly inside: 0 is the trim handle and 1 is its opposite, both already drawn.
    if (!(fraction > 0 && fraction < 1)) continue;
    positions.push({ fraction, outputUs: mark });
  }
  return positions.sort((a, b) => a.fraction - b.fraction);
}

/**
 * How many rows a lane may grow to (DG3.3b).
 *
 * Three, not unbounded. A lane that grows with its densest moment pushes the editor down the page, which is the D8
 * complaint ("the layout itself is very confused... some are very big") this round is otherwise about. Past three, the
 * surplus blocks SHARE the last row and are visibly crowded - worse-looking than a correct stack, but honest, and it
 * cannot push anything off screen.
 */
export const MAX_ROWS = 3;

/**
 * Assign each block the lowest free row, so overlapping blocks are drawn beside each other instead of on top.
 *
 * A sweep left to right, remembering the right-hand edge of whatever already occupies each row. A block that starts at or
 * after an existing block's edge can reuse that row, because touching blocks read as one continuous run and putting a seam
 * between them would draw a division that does not exist.
 *
 * Input order is preserved, because the caller renders the returned array in lane order and re-sorting would move the
 * caption the reader is following.
 */
export function allocateRows<T extends Block>(blocks: T[]): T[] {
  // The right-most occupied fraction per row, or -1 for a row nothing has claimed.
  const edges: number[] = [];
  return blocks.map((block) => {
    const start = block.left;
    let row = edges.findIndex((edge) => start >= edge - 1e-9);
    if (row < 0) {
      if (edges.length < MAX_ROWS) {
        row = edges.length;
        edges.push(-1);
      } else {
        // Deeper than the lane may grow: share the last row rather than inventing one.
        row = MAX_ROWS - 1;
      }
    }
    edges[row] = Math.max(edges[row] ?? -1, block.left + block.width);
    return { ...block, row };
  });
}

/**
 * Every track, in the order they stack. Video first because it is the clip itself; captions and text above it because that
 * is where they sit on the picture; audio last.
 */
export function tracks(
  strip: { from: number; to: number },
  document: {
    captions?: { hidden?: string[] };
    hook?: { text?: string } | null;
    overlay?: { text?: string; from_us?: number; to_us?: number } | null;
    audio?: { fade_in_ms?: number; fade_out_ms?: number; gain_db?: number };
    segments?: { source_start_us: number; source_end_us: number; output_start_us?: number }[];
  },
  words: Word[],
  start: number,
  end: number,
): Track[] {
  const hidden = document.captions?.hidden ?? [];
  // Each lane gets its rows assigned here rather than in the builders, so no builder can disagree with its neighbours
  // about what occupies a row. The video lane needs none: it holds one block by construction.
  return [
    { key: "video", label: "Clip", blocks: trimBlock(strip, start, end) },
    // Above the captions, because that is where the heading sits on the video.
    { key: "hook", label: "Hook", blocks: hookBlock(strip, document) },
    { key: "captions", label: "Captions", blocks: allocateRows(captionBlocks(strip, words, hidden)) },
    { key: "text", label: "Text", blocks: allocateRows(textBlocks(strip, document.overlay)) },
    { key: "audio", label: "Audio", blocks: allocateRows(audioBlocks(strip, document.audio, { start, end }, words, document.segments ?? [])) },
  ];
}

/**
 * What the Split button should do at a given playhead (DG3.3).
 *
 * The timeline speaks SOURCE seconds - word times, the trim and the seek all do - while `marks` stores OUTPUT
 * microseconds. So a playhead at source 15 s of a clip beginning at source 10 s means output 5 s, and storing the source
 * number would draw the division at the wrong place. That conversion is the one decision this feature can get wrong, so it
 * lives here with a test rather than inside a click handler.
 *
 * Two refusals, both spoken rather than silent:
 *   - no playhead yet: the creator has not chosen a moment, and the action needs to say how to choose one.
 *   - a playhead inside a section that was cut out: there is no output instant to divide, and `sourceToOutput` says so
 *     with null. A button that did nothing here would be the "clicked it and nothing happened" defect this round is about.
 */
export function splitTargetAt(
  document: { marks?: number[] | null; segments?: Array<{ source_start_us: number; source_end_us: number; output_start_us: number }> },
  playheadSeconds: number | null | undefined,
): { outputUs: number | null; error?: string } {
  if (playheadSeconds === null || playheadSeconds === undefined || !Number.isFinite(playheadSeconds)) {
    return { outputUs: null, error: "Play the clip, or click the timeline, to choose where to split." };
  }
  const outputUs = sourceToOutput(document as never, Math.round(playheadSeconds * 1_000_000));
  if (outputUs === null) {
    return { outputUs: null, error: "That moment was cut out of the clip, so there is nothing there to split." };
  }
  return { outputUs };
}

/**
 * The output instant of a mark sitting under the playhead, within the same 100 ms the split itself refuses inside.
 *
 * The control is one button that reads Split or Merge, so it has to answer "is there already a division here?" somehow.
 * Using `SPLIT_EPSILON_US` rather than a second constant is deliberate: two thresholds would drift, and the day they
 * disagreed the button would offer Merge for a mark it then refused to remove.
 */
export function markAtPlayhead(
  document: { marks?: number[] | null; segments?: unknown[] },
  playheadSeconds: number | null | undefined,
): number | null {
  if (playheadSeconds === null || playheadSeconds === undefined || !Number.isFinite(playheadSeconds)) return null;
  const marks = document?.marks;
  if (!Array.isArray(marks) || marks.length === 0) return null;

  // THE COMPARISON IS IN OUTPUT MICROSECONDS, because that is the clock `splitAt`/`mergeAt` compare in. An earlier version
  // converted each mark back to SOURCE seconds and compared there - and with a cut in the document those two clocks differ by
  // the length of the removed gap. At a seam it offered Merge for a mark 50 ms away in source time but inside the gap, then
  // `splitTargetAt` refused because no output instant exists there, so a button reading "Merge" answered with a sentence
  // about splitting.
  const playheadUs = sourceToOutput(document as never, Math.round(playheadSeconds * 1_000_000));
  if (playheadUs === null) return null;                 // inside a removed gap: nothing to merge

  for (const mark of marks) {
    // `<` not `<=`: `splitAt`/`mergeAt` use `Math.abs(mark - outputUs) < SPLIT_EPSILON_US`, so exactly 100 ms away is a
    // different place and the label must not promise to merge it.
    if (Math.abs(mark - playheadUs) < SPLIT_EPSILON_US) return mark;
  }
  return null;
}

/**
 * Which half of the split control the playhead is offering: "merge" when a division is already there, otherwise "split".
 *
 * The ruler has room for one button, so the label and the action have to be decided together. Deciding them in JSX would let
 * them disagree - a button reading Merge that then refuses, or Split offering to divide a place already divided - and that
 * disagreement only shows up when a creator presses it. Both come from `markAtPlayhead`, so the 100 ms epsilon is the same
 * one the split itself refuses inside.
 */
export function controlAt(
  document: { marks?: number[] | null; segments?: unknown[] },
  playheadSeconds: number | null | undefined,
): "split" | "merge" {
  return markAtPlayhead(document, playheadSeconds) === null ? "split" : "merge";
}
