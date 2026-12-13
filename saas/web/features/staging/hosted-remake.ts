"use client";

import { useEffect, useRef, useState } from "react";
import { request, StagingError, type ClipDetails } from "./staging-client";

export type HostedRemake = {
  endpoint: string; token: string; refresh: () => Promise<void>;
  deleteClip: (clipId: string) => Promise<void>;
  saveDetails: (clipId: string, details: ClipDetails) => Promise<void>;
};
type Revision = { id: string; status: "queued" | "running" | "done" | "failed" };
type Options = { available: boolean; styles: Record<string, string>; layouts: Record<string, string> };

async function requestRemake<T>(path: string, token: string, init: RequestInit) {
  try {
    return await request<T>(path, token, init);
  } catch (failure) {
    if (!(failure instanceof StagingError) || ![502, 504].includes(failure.status) || init.signal?.aborted) throw failure;
    await new Promise(resolve => setTimeout(resolve, 750));
    if (init.signal?.aborted) throw failure;
    return request<T>(path, token, init);
  }
}

export function useHostedRemake(hosted: HostedRemake | undefined, job: string, clip: string) {
  const { endpoint, token, refresh } = hosted ?? {};
  const path = endpoint && `${endpoint}/jobs/${encodeURIComponent(job)}/clips/${encodeURIComponent(clip)}/remakes`;
  const [options, setOptions] = useState<Options>();
  const [revision, setRevision] = useState<Revision | null>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [published, setPublished] = useState(false);
  const requestKey = useRef<{ body: string; key: string }>(undefined);

  useEffect(() => {
    if (!endpoint || !token || !path) return;
    const controller = new AbortController();
    const init = { signal: controller.signal };
    Promise.all([requestRemake<Options>(endpoint + "/clip-options", token, init),
      requestRemake<Revision | null>(path, token, init)]).then(([options, current]) => {
      if (!init.signal.aborted) {
        setOptions(options);
        setRevision(current);
        setError("");
      }
    }, (failure: Error) => {
      if (!init.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [endpoint, path, token, retry]);

  const active = revision?.status === "queued" || revision?.status === "running";
  const revisionId = revision?.id;
  useEffect(() => {
    if (!active || !revisionId || !path || !token || !refresh) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const updated = await request<Revision>(`${path}/${revisionId}`, token!, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (updated.status === "done") {
          await refresh!();
          if (controller.signal.aborted) return;
          setPublished(true);
        }
        setError("");
        setRevision(updated);
        if (updated.status === "done" || updated.status === "failed") return;
      } catch (failure) {
        if (controller.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : "Couldn’t check remake progress.");
      }
      timer = setTimeout(poll, 2000);
    }
    timer = setTimeout(poll, 1500);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, path, token, revisionId, refresh]);

  async function submit(changes: object) {
    if (!path || !token) throw new Error("Sign in to remake this clip.");
    const body = JSON.stringify(changes);
    const key = requestKey.current?.body === body ? requestKey.current.key : crypto.randomUUID();
    requestKey.current = { body, key };
    try {
      // Which revision this export renders. The API refuses a remake without `If-Match-Revision` (428) and refuses a stale
      // one (409), so it has to be read rather than assumed - and Quick Edit does not load the document, so it has no
      // revision of its own to remember. Reading it here pins the export to the head as it stands at the moment of the
      // press, which is the narrowest window available to a surface that never opened the editor.
      //
      // This is a separate GET from the remake poll on purpose: caching it in state would go stale as the creator edits, and
      // a stale revision is exactly the failure the header exists to catch.
      const editPath = `${endpoint}/jobs/${encodeURIComponent(job)}/clips/${encodeURIComponent(clip)}/edit`;
      const head = await request<{ revision: number }>(editPath, token, {});
      // A gateway timeout can hide a successful admission. Reuse its key.
      const queued = await requestRemake<Revision>(path, token, { method: "POST", body,
        headers: { "Idempotency-Key": key, "If-Match-Revision": String(head.revision) } });
      requestKey.current = undefined;
      setPublished(false);
      if (queued.status === "done" && refresh) {
        await refresh();
        setPublished(true);
      }
      setRevision(queued);
    } catch (failure) {
      if (failure instanceof StagingError && failure.status === 409) {
        const current = await request<Revision | null>(path, token);
        if (current) { setRevision(current); return; }
      }
      throw failure;
    }
  }

  return { options, available: Boolean(options?.available && revision !== undefined), active, error, submit,
    published, status: revision?.status, retry: () => setRetry(value => value + 1) };
}
