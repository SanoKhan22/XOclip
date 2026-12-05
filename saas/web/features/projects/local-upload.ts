import type { LocalJob } from "./local-project";
import type { ClipOptions } from "./local-clip-options";

export type UploadLimits = { max_upload_mb: number; upload_part_mb: number; max_batch: number; min_source_seconds: number; styles: Record<string, string>; layouts: Record<string, string> };
export const bytesPerMiB = 1024 * 1024;

class UploadError extends Error {
  constructor(message: string, readonly status = 0) { super(message); }

  get retryable() {
    return this.status === 0 || this.status >= 500 || this.status === 408 || this.status === 429;
  }
}

function uploadRequest<T>(method: string, path: string, body: XMLHttpRequestBodyInit,
  progress: (bytes: number) => void, contentType?: string, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open(method, path);
    if (contentType) xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (event) => progress(event.loaded);
    xhr.onload = () => {
      let result;
      try { result = JSON.parse(xhr.responseText); } catch { /* The proxy may return an HTML error. */ }
      if (xhr.status >= 200 && xhr.status < 300 && result) resolve(result);
      else reject(new UploadError(typeof result?.detail === "string" ? result.detail : "Upload failed.", xhr.status));
    };
    xhr.onerror = xhr.ontimeout = () => reject(new UploadError("Upload failed. Check your connection."));
    xhr.onabort = () => reject(new UploadError("Upload stopped."));
    xhr.onloadend = () => signal?.removeEventListener("abort", abort);
    if (signal?.aborted) {
      reject(new UploadError("Upload stopped."));
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    xhr.send(body);
  });
}

function uploadJson<T>(path: string, data: object) {
  return uploadRequest<T>("POST", path, JSON.stringify(data), () => {}, "application/json");
}

export async function uploadLocalFile(file: File, creator: string, partMiB: number, options: ClipOptions, onProgress: (percent: number) => void) {
  if (!partMiB || file.size <= partMiB * bytesPerMiB) {
    const fields = new FormData();
    fields.append("file", file);
    fields.append("creator", creator);
    fields.append("options", JSON.stringify(options));
    const result = await uploadRequest<LocalJob>("POST", "/api/upload", fields,
      (loaded) => onProgress(Math.min(99, Math.round(100 * loaded / file.size))));
    onProgress(100);
    return result;
  }

  const session = await uploadJson<{ id: string; part: number; parts: number }>("/api/upload/start", { name: file.name, size: file.size, options, creator });
  const path = `/api/upload/${encodeURIComponent(session.id)}`;
  const controller = new AbortController();
  const sent = Array<number>(session.parts).fill(0);
  let next = 0;

  function report(index: number, bytes: number) {
    sent[index] = bytes;
    onProgress(Math.min(99, Math.round(100 * sent.reduce((sum, value) => sum + value, 0) / file.size)));
  }

  async function sendParts() {
    while (!controller.signal.aborted && next < session.parts) {
      const index = next++;
      const part = file.slice(index * session.part, (index + 1) * session.part);
      for (let attempt = 0; ; attempt++) {
        try {
          await uploadRequest("PUT", `${path}/${index}`, part, (bytes) => report(index, bytes),
            "application/octet-stream", controller.signal);
          report(index, part.size);
          break;
        } catch (error) {
          if (controller.signal.aborted || attempt >= 3 || !(error instanceof UploadError && error.retryable)) throw error;
          report(index, 0);
          await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
        }
      }
    }
  }

  const workers = [sendParts(), sendParts()];
  try {
    await Promise.all(workers);
    const result = await uploadJson<LocalJob>(`${path}/finish`, {});
    onProgress(100);
    return result;
  } catch (error) {
    controller.abort();
    await Promise.allSettled(workers);
    try { await fetch(path, { method: "DELETE" }); } catch { /* The server also expires abandoned uploads. */ }
    throw error;
  }
}
