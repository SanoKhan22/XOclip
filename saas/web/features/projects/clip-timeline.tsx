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
import { useCallback, useRef } from "react";
import { clockOf, fractionOf, narrow, secondsAt, targetFor, trimAfterDrag, type DragTarget } from "./clip-timeline-math";

export function ClipTimeline({ from, to, start, end, playhead, minSeconds, disabled, onTrim, onSeek }: {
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

  // One pointer handler for press, move and release: a drag that only listened while pressed is what stops a handle
  // "sticking" to the cursor after the button is released outside the strip.
  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const fraction = at(event.clientX);
    const target = targetFor(strip, start, end, fraction);
    event.currentTarget.setPointerCapture(event.pointerId);
    apply(fraction, target);
    const move = (moveEvent: PointerEvent) => apply(at(moveEvent.clientX), target);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }, [at, apply, disabled, strip, start, end]);

  const startPct = fractionOf(strip, start) * 100;
  const endPct = fractionOf(strip, end) * 100;
  const headPct = playhead === null ? null : fractionOf(strip, playhead) * 100;

  return (
    <div className={disabled ? "clip-timeline is-disabled" : "clip-timeline"}>
      <div className="clip-timeline-ruler" aria-hidden="true">
        <span>{clockOf(strip.from)}</span>
        <span>{clockOf((strip.from + strip.to) / 2)}</span>
        <span>{clockOf(strip.to)}</span>
      </div>
      <div ref={track} className="clip-timeline-track" role="presentation" onPointerDown={onPointerDown}>
        {/* The part of the source that survives. Everything outside it is dimmed, which is what makes the trim legible. */}
        <div className="clip-timeline-kept" style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }} />
        <div className="clip-timeline-handle" style={{ left: `${startPct}%` }} aria-hidden="true" />
        <div className="clip-timeline-handle" style={{ left: `${endPct}%` }} aria-hidden="true" />
        {headPct !== null && <div className="clip-timeline-head" style={{ left: `${headPct}%` }} aria-hidden="true" />}
      </div>
      <p className="clip-timeline-label">
        {clockOf(start)} – {clockOf(end)} · {clockOf(end - start)} long
      </p>
    </div>
  );
}
