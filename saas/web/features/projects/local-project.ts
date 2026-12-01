import type { Project } from "./fixtures";

type LocalClip = {
  id: string;
  status: string;
  file: string;
  cover: string;
  version: number;
  start: number;
  end: number;
  title?: string;
  hook?: string;
  description?: string;
  hashtags?: string[];
  score?: number;
};

export type LocalJob = {
  id: string;
  status: string;
  creator?: string;
  stage?: string;
  title?: string;
  source?: { name?: string };
  thumb?: boolean;
  duration?: number;
  created?: number;
  uploader?: string;
  took?: number;
  clips: LocalClip[];
};

export function formatTime(seconds: number) {
  const rounded = Math.round(Math.max(0, seconds));
  return [Math.floor(rounded / 60), rounded % 60].map((part) => String(part).padStart(2, "0")).join(":");
}

export function localVideoTitle(job: LocalJob) {
  return job.title || job.source?.name || "Video";
}

export function localVideoCover(job: LocalJob) {
  const name = job.thumb ? "thumb.jpg" : job.clips.find((clip) => clip.status === "done" && clip.cover)?.cover;
  return name ? `/media/${encodeURIComponent(job.id)}/${encodeURIComponent(name)}` : undefined;
}

export async function loadLocalProject(id: string, signal: AbortSignal): Promise<Project | null> {
  const response = await fetch(`/api/jobs/${encodeURIComponent(id)}`, { signal, cache: "no-store" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Couldn’t load the video.");
  const job: LocalJob = await response.json();
  if (job.status !== "done") return null;

  const media = `/media/${encodeURIComponent(job.id)}/`;
  const clips = job.clips
    .filter((clip) => clip.status === "done" && clip.file && clip.cover)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .map((clip) => {
      const file = media + encodeURIComponent(clip.file);
      return {
        id: clip.id,
        title: clip.title || clip.hook || "Untitled clip",
        hook: clip.hook,
        description: clip.description,
        hashtags: clip.hashtags,
        score: clip.score || undefined,
        duration: formatTime(clip.end - clip.start),
        assets: {
          cover: `${media}${encodeURIComponent(clip.cover)}?v=${encodeURIComponent(clip.version)}`,
          video: `${file}?v=${encodeURIComponent(clip.version)}`,
          download: `${file}?download=1`,
        },
      };
    });
  const title = localVideoTitle(job);
  const created = job.created ? new Date(job.created * 1000) : undefined;
  const date = created?.toLocaleDateString("sv-SE") ?? "";
  const sourceDuration = job.duration ? formatTime(job.duration) : undefined;

  return {
    id, title, filename: job.source?.name || title, date, dateTime: date,
    status: "ready", clips, sourceDuration,
    sourceCover: job.thumb ? media + "thumb.jpg" : clips[0]?.assets.cover,
    sourceDetails: [
      job.uploader, sourceDuration && `${sourceDuration} long`,
      `${clips.length} ${clips.length === 1 ? "clip" : "clips"}`,
      job.took ? `made in ${formatTime(job.took).replace(/^0/, "")}` : "",
      date.replaceAll("-", "."),
    ].filter(Boolean).join(" · "),
  };
}
