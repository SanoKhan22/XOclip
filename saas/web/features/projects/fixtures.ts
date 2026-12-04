import type { LocalClip } from "./local-project";

export type Clip = { preview?: { url: string; expiresAt: number }; mediaRevision?: string; recommendationRank?: number; thumbnail?: string; local?: LocalClip; id: string; title: string; media?: string; assets?: { cover: string; video: string; download: string }; duration: string; hook?: string; score?: number; description?: string; hashtags?: string[] };

type ProjectSummary = { id: string; title: string; filename: string; date: string; dateTime: string; sourceCover?: string; sourceDuration?: string; sourceDetails?: string };

export type Project = ProjectSummary & (
  | { status: "ready"; clips: Clip[] }
  | { status: "processing"; stage: string; progress: number; stopping?: boolean }
  | { status: "cancelled" }
  | { status: "failed"; reason: string; advice: string }
);

export const projects: Project[] = [
  {
    id: "creator-interview",
    title: "Creator interview",
    filename: "creator-interview.mp4",
    date: "Dec 1, 2026",
    dateTime: "2026-12-01",
    status: "ready",
    clips: [
      { id: "the-turning-point", title: "The turning point", media: "clean", duration: "0:04" },
      { id: "the-mistake-i-kept-making", title: "The mistake I kept making", media: "bounce", duration: "0:04", description: "What finally broke the pattern.", hashtags: ["creator", "editing"] },
      { id: "what-changed-my-mind", title: "What changed my mind", media: "hype", duration: "0:04" },
    ],
  },
  {
    id: "editing-room-session",
    title: "Editing room session",
    filename: "editing-room-session.mp4",
    date: "Dec 1, 2026",
    dateTime: "2026-12-01",
    status: "processing",
    stage: "Writing the transcript",
    progress: 42,
  },
  {
    id: "sunday-stream",
    title: "Sunday stream",
    filename: "sunday-stream.mp4",
    date: "Nov 29, 2026",
    dateTime: "2026-11-29",
    status: "failed",
    reason: "This video needs an audio track.",
    advice: "Export the video again with audio, then upload the new MP4.",
  },
];

export const statusLabel = { ready: "Ready", processing: "Processing", cancelled: "Cancelled", failed: "Failed" } as const;

export function clipAsset(clip: Clip, extension: "jpg" | "mp4") {
  if (clip.assets) return extension === "jpg" ? clip.assets.cover : clip.assets.video;
  return `/sample/xoclip-demo-${clip.media}.${extension}`;
}
