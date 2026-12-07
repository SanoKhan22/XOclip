"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A range you can drag, like the reference.
 *
 * Two handles on a bar, with the selected span highlighted and the times shown at either end. The number inputs
 * remain, because a precise second is easier to type than to drag to; both write the same hidden fields the
 * submit reads, so there is one source of truth for the window.
 *
 * No new state for the window itself: this component only ever writes into the inputs that already exist.
 */

function parseField(value: string | undefined): number | null {
  if (!value) return null;
  const clean = value.trim();
  if (!/^\d{1,9}(\.\d+)?$/.test(clean)) return null;
  const minutes = Number(clean);
  return Number.isFinite(minutes) ? minutes : null;
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const rest = whole % 3600;
  const mm = String(Math.floor(rest / 60)).padStart(2, "0");
  const ss = String(rest % 60).padStart(2, "0");
  return hours ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function RangeTimeline({ duration, fromRef, toRef, onCommit }: {
  duration: number;
  fromRef: React.RefObject<HTMLInputElement | null>;
  toRef: React.RefObject<HTMLInputElement | null>;
  /** Called after a drag so the composer can mark the options as edited. */
  onCommit?: () => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(duration);
  const [dragging, setDragging] = useState<"start" | "end" | null>(null);

  // The numbers in the fields are the truth; this mirrors them so the bar and the fields never disagree.
  useEffect(() => {
    const read = () => {
      const from = parseField(fromRef.current?.value) ?? 0;
      const to = parseField(toRef.current?.value) ?? duration / 60;
      setStart(Math.min(Math.max(from * 60, 0), duration));
      setEnd(Math.min(Math.max(to * 60, 0), duration));
    };
    read();
    const from = fromRef.current, to = toRef.current;
    from?.addEventListener("input", read);
    to?.addEventListener("input", read);
    return () => {
      from?.removeEventListener("input", read);
      to?.removeEventListener("input", read);
    };
  }, [duration, fromRef, toRef]);

  function position(event: PointerEvent | React.PointerEvent): number {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return 0;
    const ratio = Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1);
    return ratio * duration;
  }

  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => {
      const seconds = position(event);
      const write = (which: "start" | "end") => {
        const field = which === "start" ? fromRef.current : toRef.current;
        if (!field) return;
        // Keep the handles from crossing: a start past the end would describe no window at all.
        const bounded = which === "start"
          ? Math.min(seconds, end - 1)
          : Math.max(seconds, start + 1);
        field.value = String(Math.round((bounded / 60) * 10) / 10);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      };
      write(dragging);
    };
    const up = () => { setDragging(null); onCommit?.(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [dragging, duration, end, start, fromRef, toRef, onCommit]);

  const left = duration ? (start / duration) * 100 : 0;
  const right = duration ? (end / duration) * 100 : 100;

  return <div className="range-timeline">
    <div className="range-timeline-head">
      <span>Adjust range</span>
      <span className="range-timeline-length">{clock(Math.max(0, end - start))} selected</span>
    </div>
    <div className="range-timeline-track" ref={track} role="group" aria-label="Clip range">
      <span className="range-timeline-track-line" aria-hidden="true" />
      <span className="range-timeline-window" style={{ left: `${left}%`, width: `${Math.max(0, right - left)}%` }}
        aria-hidden="true" />
      <button type="button" className="range-timeline-handle" style={{ left: `${left}%` }}
        aria-label={`Start of clip at ${clock(start)}`} aria-valuetext={clock(start)}
        onPointerDown={(event) => { event.preventDefault(); setDragging("start"); }} />
      <button type="button" className="range-timeline-handle" style={{ left: `${right}%` }}
        aria-label={`End of clip at ${clock(end)}`} aria-valuetext={clock(end)}
        onPointerDown={(event) => { event.preventDefault(); setDragging("end"); }} />
    </div>
    <div className="range-timeline-times">
      <span>{clock(start)}</span>
      <span>{clock(duration)}</span>
      <span>{clock(end)}</span>
    </div>
  </div>;
}
