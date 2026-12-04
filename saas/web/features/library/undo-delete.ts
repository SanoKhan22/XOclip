import { useCallback, useEffect, useRef, useState } from "react";

// The built-in page hides a deleted item at once and only tells the server eight seconds later, so a mistake
// can be taken back. `deleteWithUndo` in web/dashboard.js is the source for the timing and the wording.
export const UNDO_MS = 8000;

export type PendingDelete<L = string> = {
  id: number;
  label: L;
  commit: () => Promise<void> | void;
  restore: () => void;
};

// One pending group at a time, as in the built-in page: a second delete commits the first immediately rather
// than stacking two timers.
export function useUndoDelete(commitOnUnmount = true) {
  const pending = useRef<PendingDelete | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [shown, setShown] = useState<{ id: number; label: unknown } | null>(null);
  const sequence = useRef(0);

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    setShown(null);
  }, []);

  const commit = useCallback(async () => {
    const entry = pending.current;
    if (!entry) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    setShown(null);
    await entry.commit();
  }, []);

  // Anything still waiting goes through first: one undo, for the most recent thing.
  const begin = useCallback((label: unknown, commitWork: () => Promise<void> | void, restore: () => void) => {
    if (pending.current) void commit();
    sequence.current += 1;
    const entry: PendingDelete = { id: sequence.current, label: label as string, commit: commitWork, restore };
    pending.current = entry;
    setShown({ id: entry.id, label });
    timer.current = setTimeout(() => { void commit(); }, UNDO_MS);
  }, [commit]);

  const undo = useCallback(() => {
    const entry = pending.current;
    if (!entry) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    setShown(null);
    entry.restore();
  }, []);

  // Leaving the page commits what was still waiting, rather than dropping it.
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    const entry = pending.current;
    pending.current = null;
    if (entry && commitOnUnmount) void entry.commit();
  }, [commitOnUnmount]);

  return { shown, begin, undo, commit, clear };
}

export type DeleteResult = { videos: number; clips: number; skipped: number };

// `POST /api/bulk/delete` takes whole videos and individual clips in one call. It answers with what it removed
// and what it left alone, because a video still being made cannot be deleted.
export async function deleteNow(videos: string[], clips: [string, string][]): Promise<DeleteResult> {
  const response = await fetch("/api/bulk/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ videos, clips }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t delete those.");
  return { videos: Number(result?.videos ?? 0), clips: Number(result?.clips ?? 0), skipped: Number(result?.skipped ?? 0) };
}

// The built-in page says this when the server left something alone.
export function skippedMessage(skipped: number) {
  if (!skipped) return "";
  return `${skipped} still being made ${skipped === 1 ? "was" : "were"} left alone.`;
}

// The label the built-in toast uses: "1 video with 2 clips", "3 clips", and so on.
export function deleteLabel(videos: number, clips: number, clipsInVideos: number) {
  const both = videos + clipsInVideos;
  const parts: string[] = [];
  if (videos) parts.push(`${videos} video${videos === 1 ? "" : "s"}`);
  if (both && clips) parts.push(`${clips} clip${clips === 1 ? "" : "s"}`);
  if (!parts.length) return clips ? `${clips} clip${clips === 1 ? "" : "s"}` : "nothing";
  if (videos && clipsInVideos) return `${videos} video${videos === 1 ? "" : "s"} with ${clipsInVideos} clip${clipsInVideos === 1 ? "" : "s"}`;
  return parts.join(" and ");
}
