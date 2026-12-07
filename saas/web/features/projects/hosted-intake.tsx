"use client";

import { useEffect, useRef, useState } from "react";
import { IntakeLinkBar, type IntakeTarget } from "./intake-link-bar";
import { clipRangeFor } from "./intake-range";
import { formatTime } from "./local-project";
import { request } from "@/features/staging/staging-client";

/**
 * Home's Twitch intake: paste a recording, adjust the window in Options if you want, press Make clips.
 *
 * There is no second action. The bar resolves the link as it is typed, the composer's single Make clips starts
 * both the import and the job, and this component waits for the download to finish before admitting it. The
 * person never presses "fetch" and then "clip".
 *
 * The channel does not need to be a registered creator: the recording is imported into this workspace.
 */

type Source = { id: string; status: string; source_seconds: number; reason: string | null };

/** What the composer needs to start a run, and a handle for it to call when Make clips is pressed. */
export type IntakeHandle = {
  ready: boolean;
  /** Import the window the composer chose (Options owns it) and admit the job. Resolves with the job id. */
  start: (window?: { start_seconds?: number; end_seconds?: number },
          recipe?: Record<string, unknown>) => Promise<string | null>;
  /** The recording's length, so Options can default its range. */
  duration?: number;
};

export function HostedIntake({ endpoint, token, workspaceId, onTarget, onState, clipLabel, clipDisabled }: {
  endpoint: string; token: string; workspaceId: string;
  /** Called when a recording resolves (or clears), so Options can default its range from the length. */
  onTarget?: (target: IntakeTarget | null) => void;
  /** Called with a starter the composer's Make clips invokes. */
  onState?: (handle: IntakeHandle) => void;
  clipLabel?: string;
  clipDisabled?: boolean;
}) {
  const [target, setTarget] = useState<IntakeTarget | null>(null);
  const [problem, setProblem] = useState("");
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const poll = useRef<number | undefined>(undefined);

  // The default window follows the recording's length: the first 20 minutes when it is longer than that,
  // otherwise the whole file. `clipRangeFor` is the one place that rule lives.
  useEffect(() => {
    setProblem("");
    if (!target?.duration) { setRange(null); onTarget?.(null); return; }
    const window = clipRangeFor(target.duration);
    setRange({ start: window.start_seconds, end: window.end_seconds });
    onTarget?.(target);
  }, [target?.videoId, target?.duration]);

  useEffect(() => () => { if (poll.current) window.clearInterval(poll.current); }, []);

  const message = (failure: unknown) =>
    failure instanceof Error ? failure.message : "Couldn’t start that recording.";

  /** Wait until the worker has finished downloading, then hand back a ready source. */
  async function settle(target: IntakeTarget, first: Source): Promise<Source | null> {
    const videoId = target.videoId;
    if (first.status !== "pending") return first;
    const kind = target.kind ?? "twitch_vod";
    for (let attempt = 0; attempt < 90; attempt += 1) {
      await new Promise((resolve) => { window.setTimeout(resolve, 2000); });
      const next = await request<Source | null>(
        `/v1/public/twitch-vod/status?workspace_id=${encodeURIComponent(workspaceId)}&video_id=${encodeURIComponent(videoId)}&kind=${encodeURIComponent(kind)}`,
        token);
      if (next && next.status !== "pending") return next;
    }
    return null;
  }

  async function start(chosen?: { start_seconds?: number; end_seconds?: number }, recipe?: Record<string, unknown>): Promise<string | null> {
    if (!target || !range) return null;
    // A window edited in Options wins; the computed default is only a fallback.
    const startAt = chosen?.start_seconds ?? range.start;
    const endAt = chosen?.end_seconds ?? range.end;
    if (!(startAt >= 0) || !(endAt > startAt) || (target.duration && endAt > target.duration)) {
      setProblem("Choose an end time after the start and within the recording.");
      return null;
    }
    setProblem("");
    try {
      // Reuse a recording this workspace already imported: re-submitting the same window is idempotent and
      // answers with the existing source instead of downloading it again.
      const created = await request<Source>(
        `/v1/public/twitch-vod/jobs?workspace_id=${encodeURIComponent(workspaceId)}`, token,
        { method: "POST", body: JSON.stringify({
          url: target.pageUrl ?? `https://www.twitch.tv/videos/${target.videoId}`,
          title: target.title, duration_seconds: target.duration,
          start_seconds: startAt, end_seconds: endAt,
        }) },
      );
      const settled = await settle(target, created);
      if (!settled) { setProblem("The recording is still downloading. Try again in a moment."); return null; }
      if (settled.status !== "ready") {
        setProblem(settled.reason ?? "That recording could not be fetched.");
        return null;
      }
      // The window the creator chose has to be in the job's options, not only in the import request. It is sent
      // here as both `range_start`/`range_end` (the recipe's own field names) and as a window the worker honours.
      const job = await request<{ id: string }>(`${endpoint}/jobs`, token, {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          source_id: settled.id,
          options: {
            ...(recipe ?? {}),
            range_start: startAt,
            range_end: endAt,
          },
        }),
      });
      return job.id;
    } catch (failure) {
      setProblem(message(failure));
      return null;
    }
  }

  useEffect(() => {
    onState?.({ ready: Boolean(target && range), start, duration: target?.duration });
    // `start` closes over the current target and range, so the handle is rebuilt whenever either changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, range]);

  return <div className="intake">
    <IntakeLinkBar onResolved={setTarget} autoFocus clipLabel={clipLabel} clipDisabled={clipDisabled} />
    {problem && <p role="alert" className="intake-problem">{problem}</p>}
    {range && target && <p className="intake-hint">
      {target.duration > 1200
        ? `Long video detected — defaulted to the first 20:00 of ${formatTime(target.duration)}. Open Options to clip another part.`
        : `Whole video selected (${formatTime(target.duration)}). Open Options to clip one part.`}
    </p>}
  </div>;
}
