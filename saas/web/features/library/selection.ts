import type { LocalJob } from "@/features/projects/local-project";

// A video is `j:<id>`; one clip is `c:<video>.<clip>`. Same keys the built-in page stores in `S.sel`.
export type SelKey = `j:${string}` | `c:${string}.${string}`;
export type Selection = ReadonlySet<SelKey>;

// The built-in `selectableKeys()` rule: nothing still being made can be picked, because there is nothing to
// download or delete yet. Everything else on the page may be.
const stillBeingMade = ["queued", "running", "live"];

export function jobKey(id: string): SelKey {
  return `j:${id}`;
}

export function clipKey(jobId: string, clipId: string): SelKey {
  return `c:${jobId}.${clipId}`;
}

// Only finished clips are worth selecting: a clip being rendered can be neither downloaded nor deleted.
export function eligibleClipKeys(job: LocalJob): SelKey[] {
  return job.clips.filter((clip) => clip.status === "done").map((clip) => clipKey(job.id, clip.id));
}

export function eligibleJobKeys(jobs: LocalJob[]): SelKey[] {
  return jobs.filter((job) => !stillBeingMade.includes(job.status)).map((job) => jobKey(job.id));
}

// "Select all" on a video page picks the video and its finished clips; on a list page it picks the eligible videos.
export function selectableKeys(jobs: LocalJob[], singleJob?: LocalJob): SelKey[] {
  if (singleJob) return [jobKey(singleJob.id), ...eligibleClipKeys(singleJob)];
  return eligibleJobKeys(jobs);
}

// Selecting a video implies its clips: the built-in handler deletes the clip keys when the video is picked,
// so a video is a whole thing rather than a set of pieces.
export function withJob(selection: Selection, job: LocalJob, picked: boolean): Set<SelKey> {
  const next = new Set(selection);
  if (picked) {
    next.add(jobKey(job.id));
    for (const key of eligibleClipKeys(job)) next.delete(key);
  } else {
    next.delete(jobKey(job.id));
  }
  return next;
}

export function withClip(selection: Selection, key: SelKey, picked: boolean): Set<SelKey> {
  const next = new Set(selection);
  if (picked) next.add(key);
  else next.delete(key);
  return next;
}

export function isAllPicked(selection: Selection, keys: SelKey[]) {
  return keys.length > 0 && keys.every((key) => selection.has(key));
}

// How many things the selection covers: a picked video counts once, and its clips are already inside it.
export function selectedCount(selection: Selection) {
  return selection.size;
}

// The finished clips a selection covers, for downloading. Mirrors `selClips()`.
export function selectedClips(selection: Selection, jobs: LocalJob[]): string[] {
  const pairs = new Set<string>();
  for (const key of selection) {
    if (key.startsWith("j:")) {
      const job = jobs.find((item) => item.id === key.slice(2));
      for (const clip of job?.clips ?? []) if (clip.status === "done") pairs.add(`${job!.id}.${clip.id}`);
      continue;
    }
    const [jobId, clipId] = key.slice(2).split(".");
    const job = jobs.find((item) => item.id === jobId);
    if (job?.clips.find((clip) => clip.id === clipId)?.status === "done") pairs.add(`${jobId}.${clipId}`);
  }
  return [...pairs];
}

// The delete payload: whole videos, plus clips picked on their own.
export function selectedForDelete(selection: Selection, jobs: LocalJob[]) {
  const videos: string[] = [];
  const clips: [string, string][] = [];
  for (const key of selection) {
    if (key.startsWith("j:")) { videos.push(key.slice(2)); continue; }
    const [jobId, clipId] = key.slice(2).split(".");
    // A clip inside a picked video is already covered by that video.
    if (videos.includes(jobId)) continue;
    if (jobs.find((job) => job.id === jobId)?.clips.find((clip) => clip.id === clipId)) clips.push([jobId, clipId]);
  }
  return { videos, clips };
}
