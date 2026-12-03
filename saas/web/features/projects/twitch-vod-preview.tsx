"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { formatTime } from "./local-project";

type Preview = { video_id: string; title: string; broadcaster_login: string; duration_seconds: number };

type Recording = Preview & { created_at: string };
type RecordingsPage = { items: Recording[]; next_cursor: string | null };

const recordingDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

export function TwitchVODPreview({ endpoint, token, creatorId }: { endpoint: string; token: string; creatorId: string }) {
  const [url, setUrl] = useState("");
  const [result, setResult] = useState<Preview>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"preview" | "list">();
  const [recordings, setRecordings] = useState<RecordingsPage>();
  const [listError, setListError] = useState("");
  const creatorPath = `${endpoint}/creators/${encodeURIComponent(creatorId)}`;
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  async function preview(link = url) {
    if (pending || !link.trim()) return;
    const controller = new AbortController();
    current.current = controller;
    setPending("preview");
    setError("");
    setResult(undefined);
    try {
      const response = await request<Preview>(`${creatorPath}/twitch-vod/preview`,
        token, { method: "POST", body: JSON.stringify({ url: link.trim() }), signal: controller.signal });
      if (!controller.signal.aborted) setResult(response);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Couldn’t preview this video.");
    } finally {
      if (!controller.signal.aborted) setPending(undefined);
    }
  }

  async function browse(cursor?: string) {
    if (pending) return;
    const controller = new AbortController();
    current.current = controller;
    setPending("list");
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
      if (!controller.signal.aborted) setPending(undefined);
    }
  }

  return <div className="space-y-2">
    <div className="library-link flex-wrap">
      <label className="sr-only" htmlFor="twitch-vod-url">Twitch recorded video link</label>
      <input id="twitch-vod-url" type="text" inputMode="url" maxLength={500} placeholder="Paste a Twitch recorded video link"
        value={url} disabled={Boolean(pending)} onChange={(event) => { setUrl(event.target.value); setResult(undefined); setError(""); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void preview(); } }} />
      <Button type="button" variant="secondary" disabled={Boolean(pending) || !url.trim()} onClick={() => void preview()}>
        {pending === "preview" ? "Finding video…" : "Preview link"}
      </Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {result && <p role="status"><strong>{result.title}</strong> · @{result.broadcaster_login} · {formatTime(result.duration_seconds)}. Upload the MP4 to make clips.</p>}
    {!recordings && <Button type="button" variant="secondary" disabled={Boolean(pending)} onClick={() => void browse()}>
      Browse Twitch recordings
    </Button>}
    {recordings && <>
      {recordings.items.length ? <ul aria-label="Twitch recordings" className="space-y-1">
        {recordings.items.map((item) => <li key={item.video_id}>
          <Button type="button" variant="secondary" className="h-auto w-full flex-wrap justify-start gap-x-2 gap-y-1 text-left whitespace-normal"
            disabled={Boolean(pending)} onClick={() => {
              const link = `https://www.twitch.tv/videos/${item.video_id}`;
              setUrl(link);
              void preview(link);
            }}>
            <strong className="min-w-0 wrap-anywhere">{item.title}</strong>
            <time dateTime={item.created_at}>{recordingDate.format(new Date(item.created_at))}</time>
            <span>{formatTime(item.duration_seconds)}</span>
          </Button>
        </li>)}
      </ul> : <p>No Twitch recordings found.</p>}
      {recordings.next_cursor && <Button type="button" variant="secondary" disabled={Boolean(pending)}
        onClick={() => void browse(recordings.next_cursor ?? undefined)}>
        Load more recordings
      </Button>}
    </>}
    {pending === "list" && <p role="status">Loading Twitch recordings…</p>}
    {listError && <p role="alert">{listError}</p>}
  </div>;
}
