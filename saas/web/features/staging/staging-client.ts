export type Upload = { id: string; part_size: number; status: string; uploaded_parts: number[]; source_seconds?: number | null };
export type ProcessingUsage = {
  used_seconds: number;
  limit_seconds: number | null;
  remaining_seconds: number | null;
  resets_at: string;
};
export type Job = { id: string; status: "queued" | "running" | "done" | "failed" | "cancelled"; stage: string; progress: number };
export type RecentJob = Job & { filename: string };
export type Clip = { id: string; title: string };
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
      const part = await request<{ url: string; length: number }>(`${path}/parts/${number}`, token, { method: "POST" });
      if (part.length !== end - start) throw new Error("The server returned an unexpected upload part size.");
      const result = await fetch(part.url, { method: "PUT", body: file.slice(start, end), credentials: "omit" });
      if (!result.ok) throw new Error(`Upload part ${number} failed (${result.status}).`);
    }
    onProgress(end);
  }
}
