"use client";

import { Suspense, useCallback, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { ClipReview } from "@/features/projects/project-detail";
import { formatTime } from "@/features/projects/local-project";
import { useHostedJob } from "./hosted-library";
import { request, type Links } from "./staging-client";

export function HostedJobReview({ id, endpoint, token, filename }: {
  id: string; endpoint: string; token: string; filename?: string;
}) {
  const { current, error, path, retry } = useHostedJob(endpoint, token, id);
  const region = useRef<HTMLElement>(null);
  useEffect(() => { region.current?.focus(); }, [id]);

  const hostedMedia = useCallback(async (clip: string, signal: AbortSignal) => {
    const links = await request<Links>(`${path}/clips/${encodeURIComponent(clip)}/links`, token, { signal });
    return { video: links.preview_url, download: links.download_url };
  }, [path, token]);

  if (!path) return null;
  const job = current?.job;
  const active = job?.status === "queued" || job?.status === "running";
  return (
    <section ref={region} tabIndex={-1} className="home-card mt-5" aria-label="Clip job">
      <h2 className="font-semibold break-all">{filename || "Video results"}</h2>
      {error ? <><p role="alert">{error}</p><Button onClick={retry}>Refresh status</Button></>
        : <p role="status">{job ? `${job.stage || job.status}${active ? ` · ${Math.round(job.progress * 100)}%` : ""}` : "Loading video…"}</p>}
      {job && <p className="help break-all">Job ID {job.id}</p>}
      {current?.clips && <Suspense fallback={<p role="status">Loading clips…</p>}>
        <ClipReview key={id} hostedMedia={hostedMedia} clips={current.clips.map((clip) => ({
          id: clip.id, title: clip.title || clip.id,
          duration: Number.isFinite(clip.end - clip.start) ? formatTime(clip.end - clip.start) : "",
        }))} />
      </Suspense>}
    </section>
  );
}
