"use client";

/**
 * The timeline strip (Goals.md G3.2).
 *
 * A trim range with two handles and a playhead, over the clip's own source range. Dragging a handle trims the clip; dragging
 * elsewhere moves the playhead.
 *
 * No filmstrip and no waveform. The reference has both, and both would be invented here: we hold no per-second thumbnails
 * and no audio peaks for a clip, so anything drawn would be decoration pretending to be data. The strip shows the real
 * span, the real trim and the real playhead, and the goal records the two missing parts rather than faking them.
 */
import { useCallback, useEffect, useRef } from "react";
import { beginDrag, clockOf, fractionOf, narrow, secondsAt, spanAfterDrag, targetFor, trimAfterDrag, type DragTarget } from "./clip-timeline-math";
import { controlAt, sourceRangeOf, markPositions, tracks } from "./timeline-tracks";

/** One row of a lane, in pixels. The lane's height is this times its row count (DG3.3b). */
const LANE_ROW_PX = 18;

export function ClipTimeline({ from, to, start, end, playhead, minSeconds, disabled, onTrim, onSeek,
  words, document, onWord, onMoveOverlay, onRemoveSilence, onSplit, onMerge }: {
  /** The strip's own span in source seconds; usually the proxy's coverage. */
  from: number;
  to: number;
  /** The clip's trim, in source seconds. */
  start: number;
  end: number;
  /** The playhead in source seconds, or null before playback has reported one. */
  playhead: number | null;
  minSeconds: number;
  disabled?: boolean;
  onTrim: (next: { start?: number; end?: number }) => void;
  onSeek: (seconds: number) => void;
  /** The clip's words, for the caption track. Absent until the transcript has loaded. */
  words?: Array<{ id: string; w: string; s: number; e: number; }>;
  /** The open document, for the text and audio tracks. */
  // The open document. Typed loosely because the caller passes the whole `EditDocument`, whose captions and audio carry
  // more fields than the tracks read; the tracks only consume the few named here.
  // Typed as `unknown` on purpose: the caller passes the whole `EditDocument`, whose document is validated by `edl.py` and
  // whose overlay is `unknown` until `overlayOf` narrows it. The tracks narrow it themselves, so this stays permissive here
  // rather than casting at the call site.
  document?: {
    captions?: { hidden?: string[] };
    overlay?: unknown;
    audio?: { fade_in_ms?: number; fade_out_ms?: number };
    /** The split points the creator made, as OUTPUT microseconds (DG3.3). Drawn as rules on the strip. */
    marks?: number[];
  };
  /** Clicking a caption block seeks to that word and opens it for editing. */
  onWord?: (id: string) => void;
  /** Dragging the text bar moves when the title is up, in document microseconds (DG4.2). */
  onMoveOverlay?: (fromUs: number, toUs: number) => void;
  /** Cutting a silence out of the clip, in SOURCE microseconds (DG3.4). */
  onRemoveSilence?: (fromUs: number, toUs: number) => void;
  /** Record a division at the playhead (DG3.3). Absent until the editor has published its actions. */
  onSplit?: () => void;
  /** Remove the division under the playhead. Same control, other half. */
  onMerge?: () => void;
}) {
  const track = useRef<HTMLDivElement | null>(null);
  const strip = narrow(from, to);

  const at = useCallback((clientX: number) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - box.left) / box.width));
  }, []);

  const apply = useCallback((fraction: number, target: DragTarget) => {
    const seconds = secondsAt(strip, fraction);
    if (target === "playhead") { onSeek(seconds); return; }
    onTrim(trimAfterDrag(target, seconds, start, end, minSeconds));
  }, [strip, start, end, minSeconds, onTrim, onSeek]);

  // One drag at a time, cancelled on unmount. The inline version put its listeners on `window` and removed them only on
  // `pointerup`, so closing the editor mid-drag left them attached and the next move called setState on a dead component.
  const drag = useRef<{ cancel: () => void } | null>(null);
  useEffect(() => () => { drag.current?.cancel(); drag.current = null; }, []);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const fraction = at(event.clientX);
    const target = targetFor(strip, start, end, fraction);
    event.currentTarget.setPointerCapture(event.pointerId);
    apply(fraction, target);
    drag.current?.cancel();
    drag.current = beginDrag({
      element: event.currentTarget as unknown as { releasePointerCapture?: (id: number) => void },
      pointerId: event.pointerId,
      at: (clientX: number) => at(clientX),
      apply: (value: number) => apply(value, target),
      target: window,
      onDone: () => { drag.current = null; },
    });
  }, [at, apply, disabled, strip, start, end]);

  // The track model, narrowed to the strip. `words` and `document` are optional so a caller that has not loaded a
  // transcript still gets the trim lane rather than nothing.
  const lanes = tracks(strip, (document ?? {}) as Parameters<typeof tracks>[1], (words ?? []).map((word) => ({ ...word })), start, end);

  const startPct = fractionOf(strip, start) * 100;
  const endPct = fractionOf(strip, end) * 100;
  const headPct = playhead === null ? null : fractionOf(strip, playhead) * 100;
  // The divisions the creator made (DG3.3). They were stored and drawn by nothing, so a split changed the document and the
  // timeline stayed identical. `markPositions` does the output->source conversion; see its comment for why that is not a
  // subtraction.
  const marks = markPositions(strip, (document ?? {}) as { marks?: number[] });
  const splitting = controlAt((document ?? {}) as { marks?: number[] }, playhead) === "split";

  return (
    <div className={disabled ? "clip-timeline is-disabled" : "clip-timeline"}>
      <div className="clip-timeline-ruler">
        {/* The clocks are decorative - they duplicate the label below the timeline - but this button is not, so the row no
            longer carries `aria-hidden`. A hidden button is unreachable by keyboard and invisible to a screen reader, which
            is how a control ends up looking present and being impossible to use. */}
        <span aria-hidden="true">{clockOf(strip.from)}</span>
        <span aria-hidden="true">{clockOf((strip.from + strip.to) / 2)}</span>
        <span aria-hidden="true">{clockOf(strip.to)}</span>
        {(() => {
          // ONE control, two labels. `controlAt` compares the playhead against the marks in the SAME clock the operations use,
          // so the label can never offer Merge for a division it would then decline to remove.
          //
          // The action is chosen from the mode, and the button only renders when that ACTION exists. Gating on `onSplit`
          // alone let a caller provide Split without Merge and get a button that re-labelled itself "Merge", disabled, with a
          // tooltip promising a removal it could not perform - a control that explains nothing.
          const action = splitting ? onSplit : onMerge;
          if (!action) return null;
          return (
            <button type="button" className="clip-timeline-split" onClick={action} disabled={disabled}
              title={splitting ? "Split the clip at the playhead" : "Remove the split under the playhead"}>
              {splitting ? "Split" : "Merge"}
            </button>
          );
        })()}
      </div>
      <div ref={track} className="clip-timeline-track" role="presentation" onPointerDown={onPointerDown}>
        {/* The part of the source that survives. Everything outside it is dimmed, which is what makes the trim legible. */}
        <div className="clip-timeline-kept" style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }} />
        <div className="clip-timeline-handle" style={{ left: `${startPct}%` }} aria-hidden="true" />
        <div className="clip-timeline-handle" style={{ left: `${endPct}%` }} aria-hidden="true" />
        {headPct !== null && <div className="clip-timeline-head" style={{ left: `${headPct}%` }} aria-hidden="true" />}
        {/* The split points (DG3.3). A rule, not a block: a division has no width, and drawing it as a block would claim
            a duration the document does not have. `aria-hidden` because it carries no action of its own - the action is
            split/merge on the playhead - so announcing it would add a stop that does nothing. */}
        {marks.map((mark) => (
          <div key={`mark-${mark.outputUs}`} className="clip-timeline-mark"
            style={{ left: `${mark.fraction * 100}%` }} aria-hidden="true" />
        ))}
      </div>
      {/* The other tracks, for Goals.md 4.5.02. Each block is where the thing it represents actually is: a caption block sits
          over its word's own times and a text bar over the overlay's stored span. Clicking a caption block seeks to that
          word, which is what makes the track useful rather than decorative. */}
      {lanes.filter((lane) => lane.key !== "video").map((lane) => (
        <div key={lane.key} className={`clip-timeline-lane clip-timeline-lane--${lane.key}`}>
          <span className="clip-timeline-lane-name">{lane.label}</span>
          <div className="clip-timeline-lane-body"
            // The lane is as tall as it has rows (DG3.3b). A fixed height drew every block on top of the last, which is
            // every fast speaker and every corrected caption longer than the word it replaces.
            style={{ height: `${Math.max(1, ...lane.blocks.map((block) => (block.row ?? 0) + 1)) * LANE_ROW_PX}px` }}>
            {lane.blocks.length === 0 && <span className="clip-timeline-lane-empty">nothing yet</span>}
            {lane.blocks.map((block) => {
              // The TEXT lane is draggable (DG4.2). It used to be `disabled` for every lane except captions, so the title
              // bar could not be moved at all - even though the document stores `overlay.from_us`/`to_us` and the renderer
              // honours both. Moving it changes WHEN the title is up; what it says is edited in the Text tab.
              if (lane.key === "text" && onMoveOverlay && !disabled) {
                const span = overlaySpan(document);
                return (
                  <button key={block.id} type="button" className="clip-timeline-block is-movable"
                    style={{ left: `${block.left * 100}%`, width: `${block.width * 100}%`, top: `${(block.row ?? 0) * LANE_ROW_PX}px` }}
                    onPointerDown={(event) => {
                      if (!span) return;
                      const box = event.currentTarget.getBoundingClientRect();
                      if (box.width <= 0) return;
                      // Where inside the bar the drag started, so the bar does not jump to the cursor on the first move.
                      const grab = (event.clientX - box.left) / box.width;
                      const grabUs = Math.max(0, Math.min(1, grab)) * (span.to_us - span.from_us);
                      const element = event.currentTarget;
                      element.setPointerCapture(event.pointerId);
                      drag.current?.cancel();
                      drag.current = beginDrag({
                        element: element as unknown as { releasePointerCapture?: (id: number) => void },
                        pointerId: event.pointerId,
                        at: (clientX: number) => at(clientX),
                        apply: (fraction: number) => {
                          const next = spanAfterDrag(span.from_us, span.to_us, grabUs,
                            secondsAt(strip, fraction), strip.to * 1_000_000);
                          onMoveOverlay(next.from_us, next.to_us);
                        },
                        target: window,
                        onDone: () => { drag.current = null; },
                      });
                    }}
                    title={`Text: ${block.label} — drag to change when it appears`}
                    aria-label={`Text layer from ${Math.round(block.left * 100)}% to ${Math.round((block.left + block.width) * 100)}%: ${block.label}`}>
                    {block.label}
                  </button>
                );
              }
              // An audio block carries what it is a picture OF (DG3.3): a silent stretch must not look like sound.
              const kind = block.kind ? ` is-${block.kind}` : "";
              // A silence on the audio lane is a CONTROL, not a picture (DG3.4): clicking it removes the gap, the same edit
              // the transcript's pause chip makes. Muted spans and plain audio are not cuttable, so they stay inert.
              const cuttable = lane.key === "audio" && block.kind === "silence" && Boolean(onRemoveSilence) && !disabled;
              if (cuttable) {
                return (
                  <button key={block.id} type="button"
                    className={`clip-timeline-block is-cuttable${kind}`}
                    style={{ left: `${block.left * 100}%`, width: `${block.width * 100}%`, top: `${(block.row ?? 0) * LANE_ROW_PX}px` }}
                    onClick={(event) => {
                      // The strip seeks on pointerdown further up this tree. Cutting must not also move the playhead, or
                      // the picture jumps away from the edit the creator just made.
                      event.stopPropagation();
                      const range = sourceRangeOf(strip, block);
                      onRemoveSilence?.(range.fromUs, range.toUs);
                    }}
                    // Keyboard users get the same action: the block is a real button, so Enter and Space already fire it.
                    title={`${block.label} — click to cut this silence out of the clip`}
                    aria-label={`Silence from ${Math.round(block.left * 100)}% to ${Math.round((block.left + block.width) * 100)}%: cut it out`}>
                    {block.label}
                  </button>
                );
              }
              return (
                <button key={block.id} type="button"
                  className={`clip-timeline-block${block.hidden ? " is-hidden" : ""}${kind}${lane.key === "hook" ? " is-labelled" : ""}`}
                  style={{ left: `${block.left * 100}%`, width: `${block.width * 100}%`, top: `${(block.row ?? 0) * LANE_ROW_PX}px` }}
                  disabled={disabled || !onWord || lane.key !== "captions"}
                  onClick={() => onWord?.(block.id)}
                  // A caption block is anchored to its word: it sits on that word's own timestamps, so moving it would
                  // desync the caption from the speech it transcribes. Saying so beats a block that silently ignores drags.
                  title={lane.key === "captions"
                    ? `Captions: ${block.label} — follows the word, so it cannot be moved`
                    : `${lane.label}: ${block.label}`}
                  aria-label={`${lane.label} at ${Math.round(block.left * 100)}%: ${block.label}`}>
                  {/* NO text inside a caption block. Measured on a real 35.7 s clip: 135 of 152 blocks were narrower than
                      their own label (a 9 px block for the word "got", which needs 14 px), so `overflow: hidden` with centred
                      text showed a clipped FRAGMENT of every word - "got" rendered as "gc". The words were not overlapping
                      (the row allocator is correct) but the lane read as a smear of broken letters, which is what the owner
                      described as captions sticking together.

                      The lane's job is to show WHERE speech is, at a zoom where a word is a few pixels; naming the word is the
                      transcript's job, and the tooltip and aria-label above carry it for the pointed-at block. A truncated
                      glyph is worse than no glyph: one is honest about the scale, the other reads as a rendering fault. */}
                  {/* The HOOK bar is the one block that always fits its label, because it spans the whole strip - and on
                      this lane the label IS the information: "is a heading set, and what does it say". Drawing an empty bar
                      would make the creator open the Text tab to find out. */}
                  {lane.key === "hook" ? block.label : ""}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <p className="clip-timeline-label">
        {clockOf(start)} – {clockOf(end)} · {clockOf(end - start)} long
      </p>
    </div>
  );
}

/** The text layer's stored span, or null when there is no layer. */
function overlaySpan(document: { overlay?: unknown } | undefined): { from_us: number; to_us: number } | null {
  const overlay = document?.overlay as { from_us?: number; to_us?: number } | null | undefined;
  if (!overlay) return null;
  const from = Number.isFinite(overlay.from_us) ? Number(overlay.from_us) : 0;
  const to = Number.isFinite(overlay.to_us) ? Number(overlay.to_us) : from;
  return to > from ? { from_us: from, to_us: to } : null;
}
