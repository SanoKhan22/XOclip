"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { request, StagingError } from "@/features/staging/staging-client";
import { formatTime } from "./local-project";

type Word = { w: string; s: number; e: number };
type Transcript = { words: Word[]; source_preview_url: string };

export function RecordedTranscript({ path, token, start, end }: {
  path: string; token: string;
  // The selected clip's source range. Without it the panel shows the entire source video, which is not what a creator
  // means by "view script" while looking at one 15-second clip.
  start?: number; end?: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="my-4" aria-label="Source transcript">
      <Button variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide transcript" : "View transcript"}
      </Button>
      {open && <TranscriptPanel path={path} token={token} start={start} end={end} />}
    </section>
  );
}

function TranscriptPanel({ path, token, start, end }: {
  path: string; token: string; start?: number; end?: number;
}) {
  const [transcript, setTranscript] = useState<Transcript>();
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);
  const [retry, setRetry] = useState(0);
  const player = useRef<HTMLVideoElement>(null);
  const pendingTime = useRef<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const query = start !== undefined && end !== undefined ? `?start=${start}&end=${end}` : "";
    request<Transcript>(`${path}/transcript${query}`, token, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setTranscript(result);
    }, (failure) => {
      if (controller.signal.aborted) return;
      if (failure instanceof StagingError && failure.status === 404) setMissing(true);
      else setError("Couldn’t load the transcript.");
    });
    return () => controller.abort();
  }, [path, token, retry, start, end]);

  const lines = useMemo(() => {
    const groups: { start: number; text: string }[] = [];
    let line: Word[] = [];
    for (const word of transcript?.words ?? []) {
      line.push(word);
      if (line.length >= 12 || /[.!?。！？]$/.test(word.w)) {
        groups.push({ start: line[0].s, text: line.map((item) => item.w).join(" ") });
        line = [];
      }
    }
    if (line.length) groups.push({ start: line[0].s, text: line.map((item) => item.w).join(" ") });
    return groups;
  }, [transcript]);

  function seek(seconds: number) {
    pendingTime.current = seconds;
    const video = player.current;
    if (video && video.readyState >= 1) {
      video.currentTime = seconds;
      pendingTime.current = null;
    }
  }

  return (
    <div className="mt-3 space-y-3">
      {missing && <p role="status">No transcript was saved for this video.</p>}
      {error && <div role="alert">
        <p>{error}</p>
        <Button variant="secondary" onClick={() => { setError(""); setRetry(retry + 1); }}>Try again</Button>
      </div>}
      {!transcript && !error && !missing && <p role="status">Loading transcript…</p>}
      {transcript && <>
        <video ref={player} src={transcript.source_preview_url} controls preload="metadata"
          aria-label="Source video" className="max-h-80 w-full rounded-lg bg-black"
          onLoadedMetadata={() => { if (pendingTime.current !== null) seek(pendingTime.current); }}
          onError={() => setError("Couldn’t load the source video.")} />
        {lines.length ? <ol className="max-h-80 space-y-1 overflow-y-auto" aria-label="Timestamped transcript">
          {lines.map((line, index) => <li key={index}>
            <Button variant="quiet" className="h-auto w-full justify-start whitespace-normal text-left"
              onClick={() => seek(line.start)}>
              <span className="shrink-0 tabular-nums">{formatTime(Math.floor(line.start))}</span>
              <span>{line.text}</span>
            </Button>
          </li>)}
        </ol> : <p>No speech was detected.</p>}
      </>}
    </div>
  );
}
