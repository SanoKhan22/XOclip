import type { Project } from "./fixtures";

export type ClipPost = { status: string; account_name: string; due_at?: number; url?: string; error?: string };

export type LocalClip = {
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
  score?: number | null;
  /** `absent` / `sparse` / `complete`, from the server (G4.1). */
  breakdown?: string | null;
  dimensions?: Record<string, { score: number; comment?: string }> | null;
  reason?: string;
  error?: string;
  style?: string;
  layout?: string;
  captions?: boolean;
  facecam_mode?: string;
  facecam_corner?: string;
  facecam_side?: string;
  facecam_ratio?: number;
  judges?: { words: number; reaction?: number };
  posts?: Record<string, ClipPost>;
};

export type LocalJob = {
  id: string;
  status: string;
  hostedStatus?: "queued" | "running" | "done" | "failed" | "cancelled";
  cancelRequested?: boolean;
  creator?: string;
  stage?: string;
  title?: string;
  source?: { name?: string };
  thumb?: boolean;
  coverUrl?: string;
  clipCount?: number;
  duration?: number;
  created?: number;
  uploader?: string;
  took?: number;
  kind?: string;
  error?: string;
  stage_note?: string;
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
  if (job.coverUrl) return job.coverUrl;
  const name = job.thumb ? "thumb.jpg" : job.clips.find((clip) => clip.status === "done" && clip.cover)?.cover;
  return name ? `/media/${encodeURIComponent(job.id)}/${encodeURIComponent(name)}` : undefined;
}

export async function loadLocalProject(id: string, signal: AbortSignal): Promise<Project | null> {
  const response = await fetch(`/api/jobs/${encodeURIComponent(id)}`, { signal, cache: "no-store" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Couldn’t load the video.");
  return localProject(await response.json());
}

export function localProject(job: LocalJob): Project | null {
  // A failed video still has a reason worth showing, so it becomes a failed project rather than nothing.
  if (job.status === "error") return { status: "failed", error: job.error } as unknown as Project;
  if (job.status !== "done") return null;

  const media = `/media/${encodeURIComponent(job.id)}/`;
  const clips = job.clips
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
        local: clip,
        assets: clip.file && clip.cover ? {
          cover: `${media}${encodeURIComponent(clip.cover)}?v=${encodeURIComponent(clip.version)}`,
          video: `${file}?v=${encodeURIComponent(clip.version)}`,
          download: `${file}?download=1`,
        } : undefined,
      };
    });
  const title = localVideoTitle(job);
  const created = job.created ? new Date(job.created * 1000) : undefined;
  const date = created?.toLocaleDateString("sv-SE") ?? "";
  const sourceDuration = job.duration ? formatTime(job.duration) : undefined;

  return {
    id: job.id, title, filename: job.source?.name || title, date, dateTime: date,
    status: "ready", clips, sourceDuration,
    sourceCover: job.thumb ? media + "thumb.jpg" : localVideoCover(job),
    sourceDetails: [
      job.uploader, sourceDuration && `${sourceDuration} long`,
      `${clips.length} ${clips.length === 1 ? "clip" : "clips"}`,
      job.took ? `made in ${formatTime(job.took).replace(/^0/, "")}` : "",
      date.replaceAll("-", "."),
    ].filter(Boolean).join(" · "),
  };
}
