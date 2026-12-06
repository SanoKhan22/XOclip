"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { formatTime } from "./local-project";

function parseTime(value: string) {
  const clean = value.trim();
  if (!/^\d{1,9}(?::[0-5]?\d){0,2}$/.test(clean)) return null;
  const seconds = clean.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

function sourceTime(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  return hours ? `${hours}:${formatTime(seconds % 3600)}` : formatTime(seconds);
}

export type SelectedRange = { start_seconds: number; end_seconds: number } | null;

export function TwitchSourceRange({ path, token, url, duration, onSelected }: {
  path: string; token: string; url: string; duration: number;
  /** Report the checked range upward, so the confirm action submits the part the creator chose. A `null` means
   *  no range is in force and the whole recording will be fetched. */
  onSelected?: (range: SelectedRange) => void;
}) {
  const [start, setStart] = useState("0:00");
  const [end, setEnd] = useState(sourceTime(Math.min(duration, 1200)));
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<number>();
  const [pending, setPending] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  useEffect(() => { onSelected?.(null); }, [url, onSelected]);

  function edit(update: (value: string) => void, value: string) {
    current.current?.abort();
    setPending(false);
    setError("");
    setChecked(undefined);
    // Editing invalidates the check: keeping the old range would submit times the creator no longer sees.
    onSelected?.(null);
    update(value);
  }

  async function check() {
    current.current?.abort();
    setChecked(undefined);
    const startSeconds = parseTime(start);
    const endSeconds = parseTime(end);
    if (startSeconds === null || endSeconds === null) {
      setError("Enter times as seconds, MM:SS or HH:MM:SS.");
      return;
    }
    if (endSeconds > duration || startSeconds >= duration) {
      setError("End time must be within the recording.");
      return;
    }
    if (endSeconds <= startSeconds) {
      setError("End time must be after start time.");
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    setError("");
    setPending(true);
    try {
      const result = await request<{ source_range?: { source_seconds: number } }>(path, token, {
        method: "POST", signal: controller.signal,
        body: JSON.stringify({ url, source_range: { start_seconds: startSeconds, end_seconds: endSeconds } }),
      });
      if (!controller.signal.aborted) {
        if (!result.source_range) {
          setError("Range checking is unavailable. Try again later.");
          onSelected?.(null);
        } else {
          setChecked(result.source_range.source_seconds);
          onSelected?.({ start_seconds: startSeconds, end_seconds: endSeconds });
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : "Couldn’t check the range.");
        onSelected?.(null);
      }
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  function onEnter(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      if (!pending) void check();
    }
  }

  return <fieldset className="space-y-2 rounded-lg border border-[var(--line)] px-3 pb-3">
    <legend className="px-1 text-sm font-semibold">Recording range</legend>
    <p className="text-sm text-[var(--secondary)]">Enter seconds or a timestamp like 1:45:00. Checking uses no processing time.</p>
    <div className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-sm">Start time
        <input className="min-h-11 w-28 rounded-lg border border-[var(--line-strong)] px-2"
          maxLength={15} value={start} onChange={(event) => edit(setStart, event.target.value)} onKeyDown={onEnter} />
      </label>
      <label className="grid gap-1 text-sm">End time
        <input className="min-h-11 w-28 rounded-lg border border-[var(--line-strong)] px-2"
          maxLength={15} value={end} onChange={(event) => edit(setEnd, event.target.value)} onKeyDown={onEnter} />
      </label>
      <Button type="button" variant="secondary" disabled={pending} onClick={() => void check()}>
        {pending ? "Checking…" : "Check range"}
      </Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {checked !== undefined && <p role="status">Range checked. {sourceTime(checked).replace(/^0(?=\d:)/, "")} selected.</p>}
  </fieldset>;
}
