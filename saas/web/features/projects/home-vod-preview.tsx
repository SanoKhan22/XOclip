"use client";

import { Link2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatTime } from "./local-project";
import { VideoSourceDetails } from "./video-source-details";

/**
 * Signed-out Twitch recording lookup for the Home composer (roadmap 03a).
 *
 * A visitor with no account pastes a public recording link and sees its card. This calls the session-free
 * `/v1/public/twitch-vod` route, which reads public metadata directly from Twitch and needs no credentials, no Helix and
 * no bearer token.
 *
 * Deliberately narrower than `TwitchVODPreview`: no channel browsing (that needs a linked creator and a token), and no
 * server-side range check (that needs a session and a workspace). The range is validated locally against the known
 * duration, and 03b gives the range its server-side admission check when signed-out jobs exist.
 */

type PublicVod = {
  video_id: string;
  title: string;
  duration_seconds: number;
  broadcaster_login: string;
  broadcaster_name: string;
  thumbnail_url?: string | null;
};

const LINK = /^https:\/\/(?:www\.)?twitch\.tv\/videos\/([0-9]{1,24})\/?(?:\?[^\s#]*)?(?:#[^\s]*)?$/i;

export type HomeVod = { video: PublicVod; start: number; end: number };

export function HomeVodPreview({ onChange }: { onChange: (value: HomeVod | null) => void }) {
  const [url, setUrl] = useState("");
  const [video, setVideo] = useState<PublicVod>();
  const [error, setError] = useState("");
  const [finding, setFinding] = useState(false);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [rangeError, setRangeError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(onChange);
  latest.current = onChange;

  useEffect(() => () => pending.current?.abort(), []);

  // Keep the parent's notion of the selection in step with what is on screen.
  useEffect(() => {
    latest.current(video && end > start ? { video, start, end } : null);
  }, [video, start, end]);

  function clear() {
    pending.current?.abort();
    setUrl("");
    setVideo(undefined);
    setError("");
    setFinding(false);
    setRangeError("");
    input.current?.focus();
  }

  async function look() {
    const text = url.trim();
    pending.current?.abort();
    if (!LINK.test(text)) {
      setError("Paste a Twitch recording link, like https://www.twitch.tv/videos/1234567890");
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setFinding(true);
    setError("");
    setVideo(undefined);
    try {
      const response = await fetch("/v1/public/twitch-vod", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: text }), signal: controller.signal,
      });
      const body = await response.json().catch(() => ({})) as Partial<PublicVod> & { detail?: string };
      if (controller.signal.aborted) return;
      if (!response.ok) {
        // The route answers 404 for missing, expired and private recordings alike, so say the useful thing once.
        setError(response.status === 404
          ? "That recording is unavailable, expired or private. You can upload an MP4 instead."
          : body.detail || "Couldn't read that recording. Try again, or upload an MP4.");
        return;
      }
      if (!body.video_id || !body.title || !body.duration_seconds) {
        setError("That recording is missing some details. Upload an MP4 instead.");
        return;
      }
      setVideo(body as PublicVod);
      setStart(0);
      setEnd(Math.min(body.duration_seconds, 1200));
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error && failure.name === "AbortError"
          ? "" : "Couldn't reach the server. Check the connection and try again.");
      }
    } finally {
      if (!controller.signal.aborted) setFinding(false);
    }
  }

  const total = video?.duration_seconds ?? 0;
  const minutes = (value: number) => {
    const h = Math.floor(value / 3600);
    return h ? `${h}:${formatTime(value % 3600)}` : formatTime(value);
  };
  const parse = (text: string) => {
    const clean = text.trim();
    if (!/^\d{1,9}(?::[0-5]?\d){0,2}$/.test(clean)) return null;
    return clean.split(":").reduce((t, part) => t * 60 + Number(part), 0);
  };

  function editStart(text: string) {
    const value = parse(text);
    if (value === null || value < 0 || value >= total) return;
    setStart(value);
    if (end <= value) { setRangeError("Choose an end time after the start."); return; }
    setRangeError("");
  }

  function editEnd(text: string) {
    const value = parse(text);
    if (value === null || value > total || value <= start) { setRangeError("Choose an end time after the start and within the recording."); return; }
    setEnd(value);
    setRangeError("");
  }

  return <div className="space-y-2">
    <div className="library-link flex-wrap">
      <Link2 size={17} aria-hidden="true" />
      <label className="sr-only" htmlFor="home-twitch-vod">Twitch recorded video link</label>
      <input ref={input} id="home-twitch-vod" type="text" inputMode="url" maxLength={500}
        placeholder="Paste a Twitch recorded video link"
        value={url}
        onChange={(event) => { pending.current?.abort(); setUrl(event.target.value); setVideo(undefined); setError(""); setFinding(false); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void look(); } }} />
      <Button type="button" variant="secondary" disabled={finding || !url.trim()} onClick={() => void look()}>
        {finding ? "Finding video…" : "Preview link"}
      </Button>
    </div>
    {finding && <p role="status">Finding Twitch recording…</p>}
    {error && <p role="alert">{error} <a href="#upload">Upload an MP4 instead</a></p>}
    {video && <section aria-label="Twitch recording preview">
      <div className="library-attachment">
        <VideoSourceDetails title={video.title} details={`@${video.broadcaster_login}`}
          thumbnail={video.thumbnail_url} duration={video.duration_seconds} placeholder />
        <Button type="button" className="px-2" variant="quiet" aria-label="Remove Twitch recording" onClick={clear}>
          <X size={16} aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-sm">Start
          <input aria-label="Start time" defaultValue={minutes(start)} key={`s${start}`} onBlur={(event) => editStart(event.target.value)} />
        </label>
        <label className="text-sm">End
          <input aria-label="End time" defaultValue={minutes(end)} key={`e${end}`} onBlur={(event) => editEnd(event.target.value)} />
        </label>
        <span className="settings-note">of {minutes(total)}</span>
      </div>
      {rangeError && <p role="alert">{rangeError}</p>}
      <p className="settings-note">Sign in to make clips from a recording.</p>
    </section>}
  </div>;
}
