"use client";

import { useEffect, useRef, useState } from "react";
import { Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { formatTime } from "./local-project";
import { IntakeLinkBar, type IntakeTarget } from "./intake-link-bar";
import { clipRangeFor } from "./intake-range";

/**
 * Home's Twitch intake: paste a recording, watch it resolve, press Clip.
 *
 * The channel does not need to be a registered creator. The recording is imported as a source for this
 * workspace, the bar follows the download, and the same single Clip button starts the job once it is ready.
 *
 * A long recording cannot be clipped whole, so the range defaults to the first 20 minutes and says so. The
 * choice is editable before the import starts; it is not silently applied afterwards.
 */

type Source = { id: string; status: string; source_seconds: number; reason: string | null };

export function HostedIntake({ endpoint, token, workspaceId, onQueued }: {
  endpoint: string; token: string; workspaceId: string;
  onQueued: (jobId: string) => void;
}) {
  const [target, setTarget] = useState<IntakeTarget | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [start, setStart] = useState("0:00");
  const [end, setEnd] = useState("0:00");
  const [edited, setEdited] = useState(false);
  const poll = useRef<number | undefined>(undefined);

  // When a recording resolves, apply the default window: the first 20 minutes if it is longer than that,
  // otherwise the whole thing. This mirrors what Options shows, so the number a person sees is the number sent.
  useEffect(() => {
    setSource(null); setProblem(""); setEdited(false);
    if (!target?.duration) return;
    const range = clipRangeFor(target.duration);
    setStart(formatTime(range.start_seconds));
    setEnd(formatTime(range.end_seconds));
  }, [target?.videoId, target?.duration]);

  useEffect(() => () => { if (poll.current) window.clearInterval(poll.current); }, []);

  const seconds = (value: string) => {
    const clean = value.trim();
    if (!/^\d{1,9}(?::[0-5]?\d){0,2}$/.test(clean)) return null;
    return clean.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  };
  const startSeconds = seconds(start);
  const endSeconds = seconds(end);
  const rangeValid = startSeconds !== null && endSeconds !== null
    && startSeconds >= 0 && endSeconds > startSeconds
    && (!target?.duration || endSeconds <= target.duration);

  async function fetchRecording() {
    if (!target || busy || !rangeValid) return;
    setBusy(true);
    setProblem("");
    try {
      const created = await request<Source>(
        `/v1/public/twitch-vod/jobs?workspace_id=${encodeURIComponent(workspaceId)}`, token,
        { method: "POST", body: JSON.stringify({
          url: `https://www.twitch.tv/videos/${target.videoId}`,
          title: target.title, duration_seconds: target.duration,
          start_seconds: startSeconds, end_seconds: endSeconds,
        }) },
      );
      setSource(created);
      if (created.status === "pending") {
        // Follow the import so the button can enable itself; a fixed 2 s beat is enough for a download that
        // reports its own progress.
        if (poll.current) window.clearInterval(poll.current);
        poll.current = window.setInterval(() => {
          void request<Source | null>(
            `/v1/public/twitch-vod/status?workspace_id=${encodeURIComponent(workspaceId)}&video_id=${encodeURIComponent(target.videoId)}`,
            token)
            .then((next) => {
              if (!next) return;
              setSource(next);
              if (next.status !== "pending" && poll.current) {
                window.clearInterval(poll.current);
                poll.current = undefined;
              }
            })
            .catch(() => undefined);
        }, 2000);
      }
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : "Couldn’t start that recording.");
    } finally {
      setBusy(false);
    }
  }

  async function makeClips() {
    if (!source || busy) return;
    setBusy(true);
    setProblem("");
    try {
      const job = await request<{ id: string }>(`${endpoint}/jobs`, token, {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ source_id: source.id }),
      });
      onQueued(job.id);
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : "Couldn’t start the clips.");
    } finally {
      setBusy(false);
    }
  }

  const ready = source?.status === "ready";
  const failed = source?.status === "rejected" || source?.status === "expired";
  const defaulted = Boolean(target?.duration && target.duration > 1200 && !edited);

  return <div className="intake">
    <IntakeLinkBar onResolved={setTarget} autoFocus />

    {target && rangeValid && <div className="intake-range">
      <div className="intake-range-fields">
        <label>Start<input value={start} onChange={(event) => { setEdited(true); setStart(event.target.value); }} /></label>
        <label>End<input value={end} onChange={(event) => { setEdited(true); setEnd(event.target.value); }} /></label>
        <span className="intake-range-length">
          {endSeconds! - startSeconds! > 0 ? formatTime(endSeconds! - startSeconds!) : "—"}
        </span>
      </div>
      {defaulted && <p className="intake-range-note">
        Long recording — defaulted to the first 20:00. Change the times above to clip another part.
      </p>}
    </div>}

    {problem && <p role="alert" className="intake-problem">{problem}</p>}
    {failed && <p role="alert" className="intake-problem">{source?.reason ?? "That recording could not be fetched."}</p>}
    {source?.status === "pending" && <p role="status" className="intake-status">Fetching the recording…</p>}

    <div className="intake-actions">
      {!target && <p className="intake-hint">Paste a Twitch recording link to begin.</p>}
      {target && !ready && !failed && <Button type="button" variant="secondary" disabled={busy || !rangeValid}
        onClick={() => void fetchRecording()}>{busy ? "Starting…" : source?.status === "pending" ? "Fetching…" : "Fetch recording"}</Button>}
      {ready && <Button type="button" disabled={busy} onClick={() => void makeClips()}>
        <Scissors size={16} aria-hidden="true" /> {busy ? "Starting…" : "Clip"}
      </Button>}
    </div>
  </div>;
}
