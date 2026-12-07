"use client";

import { useEffect, useRef, useState } from "react";
import { Link2, Scissors, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatTime } from "./local-project";
import { issueForLink, type LinkPreview } from "./local-link-preview";
import { request } from "@/features/staging/staging-client";

/**
 * One link bar that resolves a Twitch recording as it is pasted.
 *
 * There is no "Preview" button: typing settles for a moment, the link is checked, and the card appears by itself.
 * The clip button stays disabled until there is a recording that can actually be clipped, so pressing it never
 * produces an error the card could have shown instead.
 *
 * Only Twitch recordings are resolved here. YouTube, Kick and Dailymotion need an adapter each; `providerFor`
 * is the one place that decides which links this bar can handle today.
 */

const TWITCH_VOD = /^https?:\/\/(?:www\.)?twitch\.tv\/videos\/(\d{1,24})\/?(?:[?#].*)?$/i;
const TWITCH_CHANNEL = /^https?:\/\/(?:www\.)?twitch\.tv\/([A-Za-z0-9_]{1,25})\/?(?:[?#].*)?$/i;
const YOUTUBE = [
  /^https?:\/\/(?:www\.|m\.)?youtube\.com\/watch\?[^#]*\bv=([A-Za-z0-9_-]{11})\b/i,
  /^https?:\/\/(?:www\.)?youtu\.be\/([A-Za-z0-9_-]{11})\b/i,
  /^https?:\/\/(?:www\.|m\.)?youtube\.com\/shorts\/([A-Za-z0-9_-]{11})\b/i,
];
const DRIVE = [
  /^https?:\/\/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]{10,64})\//i,
  /^https?:\/\/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([A-Za-z0-9_-]{10,64})\b/i,
];

export type IntakeTarget = {
  videoId: string;
  duration: number;
  title: string;
  /** Which service the reference belongs to, and the page to send to the lookup. Defaults to Twitch. */
  provider?: "twitch" | "youtube" | "drive";
  kind?: "twitch_vod" | "youtube" | "google_drive";
  pageUrl?: string;
};

/** Which link this bar can resolve. `null` means it cannot handle it, with the sentence to show instead. */
export type LinkShape =
  | { kind: "vod"; videoId: string }
  | { kind: "source"; videoId: string; provider: "youtube" | "drive" }
  | { kind: "live"; login: string }
  | { kind: "unsupported"; reason: string }
  | null;

export function classifyLink(raw: string): LinkShape {
  const url = raw.trim();
  if (!url) return null;
  const vod = TWITCH_VOD.exec(url);
  if (vod) return { kind: "vod", videoId: vod[1] };
  // A bare channel link is a live page. Saying so is kinder than "couldn't open that video".
  const channel = TWITCH_CHANNEL.exec(url);
  if (channel) return { kind: "live", login: channel[1] };
  if (/twitch\.tv/i.test(url)) {
    return { kind: "unsupported", reason: "That Twitch link is not a recording. Paste a link that starts with twitch.tv/videos/." };
  }
  for (const pattern of YOUTUBE) {
    const match = pattern.exec(url);
    if (match) return { kind: "source", videoId: match[1], provider: "youtube" };
  }
  if (/youtube\.com|youtu\.be/i.test(url)) {
    // A channel page or a playlist is not a recording.
    return { kind: "unsupported", reason: "Paste a YouTube video link, not a channel or playlist." };
  }
  for (const pattern of DRIVE) {
    const match = pattern.exec(url);
    if (match) return { kind: "source", videoId: match[1], provider: "drive" };
  }
  if (/drive\.google\.com/i.test(url)) {
    return { kind: "unsupported", reason: "Paste a Drive file link, not a folder." };
  }
  if (/kick\.com|dailymotion\.com/i.test(url)) {
    return { kind: "unsupported", reason: "Kick and Dailymotion links are not supported yet." };
  }
  return { kind: "unsupported", reason: issueForLink(url) ?? "Paste a link to a Twitch recording." };
}

/** Which page a reference names, for the one public lookup route. */
function pageUrl(videoId: string, provider: "twitch" | "youtube" | "drive"): string {
  if (provider === "youtube") return `https://www.youtube.com/watch?v=${videoId}`;
  if (provider === "drive") return `https://drive.google.com/file/d/${videoId}/view`;
  return `https://www.twitch.tv/videos/${videoId}`;
}

/** Ask the public lookup for a recording's card fields. No session: Home works for anyone. */
async function resolveRecording(videoId: string, provider: "twitch" | "youtube" | "drive" = "twitch"):
  Promise<LinkPreview & { video_id?: string; recorded_at?: string }> {
  const card = await request<{
    video_id: string; title: string; duration_seconds: number; broadcaster_login: string;
    broadcaster_name: string; thumbnail_url?: string | null; recorded_at?: string | null;
  }>("/v1/public/source", "", { method: "POST", body: JSON.stringify({ url: pageUrl(videoId, provider) }) });
  return {
    video_id: card.video_id,
    title: card.title,
    uploader: card.broadcaster_name || card.broadcaster_login,
    thumb: card.thumbnail_url ?? undefined,
    duration: card.duration_seconds,
    recorded_at: card.recorded_at ?? undefined,
  };
}

export function IntakeLinkBar({ onResolved, autoFocus = false, clipLabel, clipDisabled = false }: {
  /** Called whenever the resolved recording changes; `null` clears any selection the composer was holding. */
  onResolved?: (target: IntakeTarget | null) => void;
  autoFocus?: boolean;
  /** When set, a primary submit sits inside the bar - the one action, where the reference puts it. */
  clipLabel?: string;
  clipDisabled?: boolean;
}) {
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<LinkPreview & { video_id?: string } | null>(null);
  const [state, setState] = useState<"idle" | "checking" | "ready" | "blocked">("idle");
  const [problem, setProblem] = useState("");
  const controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const text = url.trim();
    controller.current?.abort();
    if (!text) {
      setPreview(null); setState("idle"); setProblem(""); onResolved?.(null);
      return;
    }
    const shape = classifyLink(text);
    if (shape === null) return;
    if (shape.kind === "live") {
      setPreview(null);
      setState("blocked");
      setProblem(`That is a live channel page. Live streams are recorded from a creator’s Live tab; paste a recording link (twitch.tv/videos/…) to clip one now.`);
      onResolved?.(null);
      return;
    }
    if (shape.kind === "unsupported") {
      setPreview(null);
      setState("blocked");
      setProblem(shape.reason);
      onResolved?.(null);
      return;
    }
    // A recording: wait for typing to settle, then check it in the background.
    setState("checking");
    setProblem("");
    const timer = window.setTimeout(() => {
      const next = new AbortController();
      controller.current = next;
      const provider = shape.kind === "source" ? shape.provider : "twitch";
      resolveRecording(shape.videoId, provider)
        .then((found) => {
          if (next.signal.aborted) return;
          setPreview(found);
          setState("ready");
          onResolved?.({
            videoId: (found as { video_id?: string }).video_id ?? shape.videoId,
            duration: found.duration ?? 0,
            title: found.title,
            provider,
            kind: provider === "drive" ? "google_drive" : provider === "youtube" ? "youtube" : "twitch_vod",
            pageUrl: pageUrl((found as { video_id?: string }).video_id ?? shape.videoId, provider),
          });
        })
        .catch((failure: unknown) => {
          if (next.signal.aborted) return;
          setPreview(null);
          setState("blocked");
          setProblem(failure instanceof Error ? failure.message : "Couldn’t open that recording.");
          onResolved?.(null);
        });
    }, 350);
    return () => { window.clearTimeout(timer); controller.current?.abort(); };
    // `onResolved` is a stable callback from the composer; re-running on every parent render would re-fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  const ready = state === "ready" && preview;
  // The date is what tells two recordings of the same stream apart, so it is shown when Twitch provides it.
  const recorded = (() => {
    const raw = (preview as { recorded_at?: string } | null)?.recorded_at;
    if (!raw) return "";
    const when = new Date(raw);
    return Number.isNaN(when.getTime()) ? ""
      : when.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  })();

  return <div className="intake-bar">
    <div className="intake-field">
      <Link2 size={18} aria-hidden="true" />
      <label className="sr-only" htmlFor="intake-url">Paste a Twitch recording link</label>
      <input ref={input} id="intake-url" type="url" inputMode="url" maxLength={500} autoFocus={autoFocus}
        placeholder="Paste a Twitch video link…" value={url}
        aria-describedby={problem ? "intake-problem" : undefined}
        onChange={(event) => setUrl(event.target.value)} />
      {url && <button type="button" className="intake-clear" aria-label="Clear the link"
        onClick={() => { setUrl(""); input.current?.focus(); }}><X size={15} aria-hidden="true" /></button>}
      {clipLabel && ready && <button type="submit" className="intake-clip" disabled={clipDisabled}>
        <Scissors size={15} aria-hidden="true" />{clipLabel}
      </button>}
    </div>

    {state === "checking" && <p className="intake-status" role="status">
      <span className="intake-skeleton" aria-hidden="true" />Checking that recording…
    </p>}
    {problem && <p className="intake-problem" id="intake-problem" role="alert">{problem}</p>}

    {ready && <div className="intake-preview">
      {preview.thumb
        ? <img src={preview.thumb} alt="" className="intake-preview-thumb" loading="lazy" />
        : <span className="intake-preview-thumb intake-preview-thumb-empty" aria-hidden="true" />}
      <div className="intake-preview-copy">
        <strong>{preview.title}</strong>
        <span className="intake-preview-meta">
          {preview.uploader && <>{preview.uploader} · </>}
          {preview.duration ? <>{formatTime(preview.duration)} · </> : null}
          {recorded ? <>{recorded}</> : "Recorded video"}
        </span>
      </div>
    </div>}
  </div>;
}
