import type { LocalJob } from "@/features/projects/local-project";

// `zipDownload` in web/dashboard.js. The cap and both messages are copied from it word for word.
export const ZIP_LIMIT = 150;

export type ZipPlan = { url: string; message: string } | { message: string; url?: undefined };

export function zipPlan(pairs: string[]): ZipPlan {
  if (!pairs.length) return { message: "None of those clips are ready to download yet." };
  if (pairs.length > ZIP_LIMIT) return { message: `That is a lot at once. Download up to ${ZIP_LIMIT} clips at a time.` };
  return {
    url: `/api/clips.zip?ids=${encodeURIComponent(pairs.join(","))}`,
    message: pairs.length === 1 ? "Preparing your clip…" : `Preparing ${pairs.length} clips as one download…`,
  };
}

// Hand the zip to the browser the way the built-in page does: a hidden link with the download attribute.
export function startZip(pairs: string[]) {
  const plan = zipPlan(pairs);
  if (plan.url) {
    const link = document.createElement("a");
    link.href = plan.url;
    link.download = "";
    document.body.append(link);
    link.click();
    link.remove();
  }
  return plan.message;
}

// "Download clips" on a video card: every finished clip of that one video, in the built-in's order.
export function finishedPairs(job: LocalJob): string[] {
  return job.clips.filter((clip) => clip.status === "done").map((clip) => `${job.id}.${clip.id}`);
}
