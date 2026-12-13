import { retryDelay, shouldRetry } from "@/features/projects/upload-retry.mjs";

export type Upload = { id: string; part_size: number; status: string; uploaded_parts: number[]; source_seconds?: number | null };
export type ProcessingUsage = {
  used_seconds: number;
  limit_seconds: number | null;
  remaining_seconds: number | null;
  resets_at: string;
};
export type Job = { cancel_requested?: boolean; creator_id?: string | null; filename?: string | null; thumbnail_url?: string | null; clip_count?: number; source_seconds?: number | null; id: string; status: "queued" | "running" | "done" | "failed" | "cancelled"; stage: string; progress: number; created_at?: string };
export type RecentJob = Job & { filename: string; attempt_count?: number };
export type Clip = { id: string; title: string; start: number; end: number;
  // The server derives this from the SAVED edit document, so after a trim or a removed gap it differs from
  // `end - start`. The grid must show this one or an edited clip keeps its old length.
  duration?: number;
  // `edited` once a document exists; `original` means nobody has opened the editor for this clip.
  edit_status?: "original" | "edited" | null;
  thumbnail_url?: string | null; score?: number | null; reason?: string | null; description?: string | null;
  hashtags?: string[] | null; style?: string | null; layout?: string | null;
  // The heading. Served from the SAVED edit document when there is one, so an edited hook reaches the grid.
  hook?: string | null; captions?: boolean | null;
  recommendation_rank?: number | null; media_revision?: string | null;
  // The four-dimension breakdown and its state (G4.1). `breakdown` is "absent" / "sparse" / "complete", derived by the
  // server so a client does not re-implement the rule. `score: null` and `score: 0` are different: not judged, versus
  // judged worthless.
  dimensions?: Record<string, { score: number; comment?: string }> | null; breakdown?: string | null;
  preview_url?: string; preview_expires_at?: number };
import { OUTCOME_KINDS, type OutcomeKind } from "./outcome-kinds";
export { OUTCOME_KINDS, type OutcomeKind };

export type ClipChoice = {
  clip_id: string;
  media_revision: string;
  kind: OutcomeKind;
  surface: "grid" | "list" | "dialog";
  position: number | null;
  sort: "score" | "new" | "longest" | "title";
  filters: { score?: string; len?: string; caps?: string };
  /**
   * Replay protection (C5.1). The server deduplicates on this, so a retry after a dropped response must reuse the SAME id -
   * a fresh one per attempt would defeat the whole mechanism.
   */
  event_id?: string;
};
export type TrackChoices = (choices: ClipChoice[]) => void;
export type ClipDetails = { title: string; description: string };
export type Links = { preview_url: string; download_url: string };

// An error from the hosted API that remembers the HTTP status, so callers can tell "this build has no
// hosted API" (404) apart from a real failure.
export class StagingError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function request<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...init, headers, cache: "no-store" });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new StagingError(typeof body?.detail === "string" ? body.detail : `Request failed (${response.status}).`, response.status);
  }
  if (response.status === 204) return undefined as T;
  // A 200 that is not JSON is an ERROR PAGE, not an answer (DG5.1). A proxy or gateway in front of the API returns its own
  // HTML with a 200 often enough that this has to be checked: without it, `response.json()` throws a bare SyntaxError, the
  // caller's `catch` turns it into "couldn't download", and the real cause - an HTML error page - is lost. Worse, the
  // download path would hand the browser a URL that serves that HTML under an `.mp4` name.
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("json")) {
    throw new StagingError("The server sent a page instead of an answer. Try again, and reload if it keeps happening.",
                           response.status);
  }
  return response.json();
}

export async function sendParts(
  path: string, token: string, upload: Upload, file: File, onProgress: (sent: number) => void,
) {
  const count = Math.ceil(file.size / upload.part_size);
  for (let number = 1; number <= count; number++) {
    const start = (number - 1) * upload.part_size;
    const end = Math.min(file.size, start + upload.part_size);
    if (!upload.uploaded_parts.includes(number)) {
      // Retry with the same bounded backoff the local uploader uses (Goals.md G1.2). This path had no
      // retry at all, so one dropped part failed the whole upload on the screen a signed-in creator sees.
      for (let attempt = 0; ; attempt++) {
        try {
          const part = await request<{ url: string; length: number }>(`${path}/parts/${number}`, token, { method: "POST" });
          if (part.length !== end - start) throw new Error("The server returned an unexpected upload part size.");
          const result = await fetch(part.url, { method: "PUT", body: file.slice(start, end), credentials: "omit" });
          if (result.ok) break;
          // A rejected part is a real failure whether or not it is worth retrying: falling through here
          // would mark the part as sent and let the upload continue on top of a missing chunk.
          if (shouldRetry({ status: result.status }, attempt)) {
            await new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)));
            continue;
          }
          throw new Error(`Upload part ${number} failed (${result.status}).`);
        } catch (error) {
          // `fetch` rejected: the request never reached storage, which is what a retry is for.
          if (shouldRetry({ status: 0 }, attempt)) {
            await new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)));
            continue;
          }
          throw error instanceof Error
            ? error
            : new Error(`Couldn’t send part ${number} to storage. Keep this file selected and choose Make clips to retry.`);
        }
      }
    }
    onProgress(end);
  }
}

const uploads = new WeakMap<File, { endpoint: string; id: string; key: string }>();

// A rejected or expired upload must not poison the next attempt for the same File. Without this the cached
// id is reused, the GET on an already-rejected session keeps reporting that status, and every retry fails with
// the same "expired or was rejected" message even after the underlying cause is gone. Clearing the cache also
// gives the retry a fresh idempotency key, so a rejected attempt cannot be replayed into a duplicate job.
function forgetUpload(file: File) { uploads.delete(file); }

/**
 * Start clips from a source the worker already fetched (a Twitch recording that is `ready`).
 *
 * An acquired recording is a ready upload row, so it starts a job through the same `POST /jobs` contract an
 * uploaded file uses - one admission path, one idempotency rule (Goals.md G1.3).
 */
export async function startHostedJob(endpoint: string, token: string, sourceId: string, creator: string, options: object = {}) {
  return request<Job>(`${endpoint}/jobs`, token, {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ source_id: sourceId, ...(creator ? { creator_id: creator } : {}), options }),
  });
}

export async function uploadHostedFile(endpoint: string, token: string, file: File, onProgress: (percent: number) => void, creator = "", options: object = {}) {
  const saved = uploads.get(file);
  const draft = saved?.endpoint === endpoint ? saved : { endpoint, id: "", key: crypto.randomUUID() };
  uploads.set(file, draft);
  const uploadPath = `${endpoint}/uploads`;
  let upload: Upload;
  try {
    upload = draft.id
      ? await request<Upload>(`${uploadPath}/${draft.id}`, token)
      : await request<Upload>(uploadPath, token, {
        method: "POST", body: JSON.stringify({ filename: file.name, size: file.size }),
      });
  } catch (error) {
    // A stale session id that the server no longer knows about is permanent for this draft, so start over.
    if (error instanceof StagingError && (error.status === 404 || error.status === 410)) {
      forgetUpload(file);
      throw new Error("That upload expired or was rejected. Choose a valid MP4 and try again.");
    }
    throw error;
  }
  draft.id = upload.id;
  const path = `${uploadPath}/${upload.id}`;
  if (upload.status === "pending") {
    await sendParts(path, token, upload, file, (sent) => onProgress(Math.min(99, Math.round(sent / file.size * 100))));
  } else if (upload.status !== "ready") {
    forgetUpload(file);
    throw new Error("That upload expired or was rejected. Choose a valid MP4 and try again.");
  }
  if (upload.status === "pending" || upload.source_seconds === null) {
    try {
      await request<Upload>(`${path}/finalize`, token, { method: "POST" });
    } catch (error) {
      // Finalize rejects the media itself (no audio, unreadable length, wrong size). Retrying the same bytes
      // cannot succeed, so drop the cached session and let the composer clear the file.
      if (error instanceof StagingError && error.status >= 400 && error.status < 500) forgetUpload(file);
      throw error;
    }
  }
  const job = await request<Job>(`${endpoint}/jobs`, token, {
    method: "POST", headers: { "Idempotency-Key": draft.key }, body: JSON.stringify({ source_id: upload.id, ...(creator ? { creator_id: creator } : {}), options }),
  });
  uploads.delete(file);
  return job;
}
