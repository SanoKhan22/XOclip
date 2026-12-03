"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { formatTime } from "./local-project";

type Preview = { title: string; broadcaster_login: string; duration_seconds: number };

export function TwitchVODPreview({ endpoint, token, creatorId }: { endpoint: string; token: string; creatorId: string }) {
  const [url, setUrl] = useState("");
  const [result, setResult] = useState<Preview>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  async function preview() {
    if (pending || !url.trim()) return;
    const controller = new AbortController();
    current.current = controller;
    setPending(true);
    setError("");
    setResult(undefined);
    try {
      const response = await request<Preview>(`${endpoint}/creators/${encodeURIComponent(creatorId)}/twitch-vod/preview`,
        token, { method: "POST", body: JSON.stringify({ url: url.trim() }), signal: controller.signal });
      if (!controller.signal.aborted) setResult(response);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Couldn’t preview this video.");
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <div className="space-y-2">
    <div className="library-link flex-wrap">
      <label className="sr-only" htmlFor="twitch-vod-url">Twitch recorded video link</label>
      <input id="twitch-vod-url" type="text" inputMode="url" maxLength={500} placeholder="Paste a Twitch recorded video link"
        value={url} disabled={pending} onChange={(event) => { setUrl(event.target.value); setResult(undefined); setError(""); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void preview(); } }} />
      <Button type="button" variant="secondary" disabled={pending || !url.trim()} onClick={() => void preview()}>
        {pending ? "Finding video…" : "Preview link"}
      </Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {result && <p role="status"><strong>{result.title}</strong> · @{result.broadcaster_login} · {formatTime(result.duration_seconds)}. Upload the MP4 to make clips.</p>}
  </div>;
}
