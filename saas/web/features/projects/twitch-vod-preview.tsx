"use client";

import { Link2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { formatTime } from "./local-project";
import { TwitchSourceRange } from "./twitch-source-range";
import { VideoSourceDetails } from "./video-source-details";

type Preview = {
  video_id: string;
  title: string;
  broadcaster_login: string;
  duration_seconds: number;
  thumbnail_url?: string | null;
};
type Recording = Preview & { created_at: string };
type RecordingsPage = { items: Recording[]; next_cursor: string | null };
type Draft = { url: string; recording?: Recording; immediate?: boolean };

const recordingDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const twitchVOD = /^https:\/\/(?:www\.)?twitch\.tv\/videos\/[0-9]{1,24}\/?(?:\?[^\s#]*)?(?:#[^\s]*)?$/i;

export function TwitchVODPreview({ endpoint, token, creatorId }: { endpoint: string; token: string; creatorId: string }) {
  const [draft, setDraft] = useState<Draft>({ url: "" });
  const [result, setResult] = useState<Preview>();
  const [error, setError] = useState("");
  const [finding, setFinding] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [recordings, setRecordings] = useState<RecordingsPage>();
  const [listError, setListError] = useState("");
  const creatorPath = `${endpoint}/creators/${encodeURIComponent(creatorId)}`;
  const browseRequest = useRef<AbortController | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => browseRequest.current?.abort(), []);

  function changeDraft(next: Draft) {
    previewRequest.current?.abort();
    setResult(undefined);
    setFinding(false);
    setError("");
    setDraft(next);
  }

  useEffect(() => {
    const url = draft.url.trim();
    if (!url || draft.recording || (!draft.immediate && !twitchVOD.test(url))) return;

    const controller = new AbortController();
    previewRequest.current = controller;
    const timer = window.setTimeout(async () => {
      setFinding(true);
      try {
        const response = await request<Preview>(`${creatorPath}/twitch-vod/preview`, token,
          { method: "POST", body: JSON.stringify({ url }), signal: controller.signal });
        if (!controller.signal.aborted) setResult(response);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Couldn’t preview this video.");
      } finally {
        if (!controller.signal.aborted) setFinding(false);
      }
    }, draft.immediate ? 0 : 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [creatorPath, token, draft]);

  async function browse(cursor?: string) {
    if (browseRequest.current) return;
    const controller = new AbortController();
    browseRequest.current = controller;
    setBrowsing(true);
    setListError("");
    try {
      const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
      const page = await request<RecordingsPage>(`${creatorPath}/twitch-vods${query}`, token,
        { signal: controller.signal });
      if (!controller.signal.aborted) {
        setRecordings((previous) => ({
          items: [...new Map([...(previous?.items ?? []), ...page.items].map((item) => [item.video_id, item])).values()],
          next_cursor: page.next_cursor === cursor ? null : page.next_cursor,
        }));
      }
    } catch (failure) {
      if (!controller.signal.aborted) setListError(failure instanceof Error ? failure.message : "Couldn’t load Twitch recordings.");
    } finally {
      browseRequest.current = null;
      if (!controller.signal.aborted) setBrowsing(false);
    }
  }

  const preview = draft.recording ?? result;
  function previewNow() {
    if (!draft.url.trim() || finding || preview) return;
    changeDraft({ url: draft.url, immediate: true });
  }

  return <div className="space-y-2">
    <div className="library-link flex-wrap">
      <Link2 size={17} aria-hidden="true" />
      <label className="sr-only" htmlFor="twitch-vod-url">Twitch recorded video link</label>
      <input ref={input} id="twitch-vod-url" type="text" inputMode="url" maxLength={500}
        placeholder="Paste a Twitch recorded video link" value={draft.url}
        onChange={(event) => changeDraft({ url: event.target.value })}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); previewNow(); } }} />
      <Button type="button" variant="secondary" disabled={finding || Boolean(preview) || !draft.url.trim()} onClick={previewNow}>
        {finding ? "Finding video…" : "Preview link"}
      </Button>
    </div>
    {finding && <p role="status">Finding Twitch recording…</p>}
    {error && <p role="alert">{error}</p>}
    {preview && <section aria-label="Twitch recording preview">
      <div className="library-attachment">
        <VideoSourceDetails title={preview.title} details={`@${preview.broadcaster_login}`}
          thumbnail={preview.thumbnail_url} duration={preview.duration_seconds} placeholder />
        <Button type="button" className="px-2" variant="quiet" aria-label="Remove Twitch recording"
          onClick={() => { changeDraft({ url: "" }); input.current?.focus(); }}><X size={16} aria-hidden="true" /></Button>
      </div>
      <TwitchSourceRange key={`${preview.video_id}:${Boolean(draft.recording)}`} path={`${creatorPath}/twitch-vod/preview`}
        token={token} url={draft.url.trim()} duration={preview.duration_seconds} />
      <p className="settings-note">Upload the MP4 to make clips.</p>
    </section>}
    {!recordings && <Button type="button" variant="secondary" disabled={browsing} onClick={() => void browse()}>
      Browse Twitch recordings
    </Button>}
    {recordings && <>
      {recordings.items.length ? <ul aria-label="Twitch recordings" className="space-y-1">
        {recordings.items.map((item) => <li key={item.video_id}>
          <Button type="button" variant="secondary" className="h-auto w-full flex-wrap justify-start gap-x-2 gap-y-1 text-left whitespace-normal"
            onClick={() => changeDraft({ url: `https://www.twitch.tv/videos/${item.video_id}`, recording: item })}>
            <strong className="min-w-0 wrap-anywhere">{item.title}</strong>
            <time dateTime={item.created_at}>{recordingDate.format(new Date(item.created_at))}</time>
            <span>{formatTime(item.duration_seconds)}</span>
          </Button>
        </li>)}
      </ul> : <p>No Twitch recordings found.</p>}
      {recordings.next_cursor && <Button type="button" variant="secondary" disabled={browsing}
        onClick={() => void browse(recordings.next_cursor ?? undefined)}>
        Load more recordings
      </Button>}
    </>}
    {browsing && <p role="status">Loading Twitch recordings…</p>}
    {listError && <p role="alert">{listError}</p>}
  </div>;
}
