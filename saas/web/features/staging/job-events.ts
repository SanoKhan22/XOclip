"use client";

/**
 * Watch a job's progress over one held connection instead of polling.
 *
 * A waiting creator polls the status endpoint every few seconds. Each poll costs a TLS handshake, an auth check
 * and a proxy round trip, which is where the measured capacity ceiling sits. One event stream per active job
 * pays those costs once and carries the same body the polled endpoint returns.
 *
 * The fallback is not optional: `EventSource` cannot send an Authorization header, and these routes need one.
 * So the stream is opened with `fetch` and read by hand, and if streaming is unavailable for any reason the
 * caller keeps polling — a slow dashboard is better than a dashboard that stops.
 */

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Job } from "./staging-client";

/** EventSource cannot carry a bearer token; read the stream with fetch instead. */
export const canStream = (): boolean =>
  typeof window !== "undefined" && typeof window.fetch === "function" && typeof TextDecoder !== "undefined";

type Frame = { event: string; data: string };

/** Split a growing buffer into complete event-stream frames, returning the rest for the next read. */
export function takeFrames(buffer: string): { frames: Frame[]; rest: string } {
  const frames: Frame[] = [];
  let rest = buffer;
  let split = rest.indexOf("\n\n");
  while (split !== -1) {
    const block = rest.slice(0, split);
    rest = rest.slice(split + 2);
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trim());
    }
    if (data.length) frames.push({ event, data: data.join("\n") });
    split = rest.indexOf("\n\n");
  }
  return { frames, rest };
}

type Options = {
  /** Base route for the workspace, e.g. `/v1/workspaces/<id>`. Empty disables streaming. */
  endpoint: string;
  token: string;
  /** Jobs worth watching right now. The stream is re-opened when this set changes. */
  jobIds: string[] | undefined;
  /** Called with each status as it arrives so the caller can merge it into its own cache. */
  onStatus: (job: Job) => void;
};

/**
 * Hold one stream per active job. Returns whether streaming is in use, so the caller can decide to poll instead.
 */
export function useJobEvents({ endpoint, token, jobIds, onStatus }: Options): boolean {
  const client = useQueryClient();
  const latest = useRef(onStatus);
  latest.current = onStatus;
  // Streaming is only an optimisation. Once a stream fails, stop claiming it works so the caller resumes
  // polling: a screen that stops updating because an optimisation failed is worse than a slower one.
  const [broken, setBroken] = useState(false);

  const wanted = jobIds?.length ? [...jobIds].sort().join(",") : "";

  useEffect(() => {
    if (!endpoint || !token || !wanted || !canStream() || broken) return;
    const controller = new AbortController();
    const ids = wanted.split(",");

    for (const id of ids) {
      void (async () => {
        try {
          const response = await fetch(`${endpoint}/jobs/${encodeURIComponent(id)}/events`, {
            headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
            signal: controller.signal,
            cache: "no-store",
          });
          if (!response.ok || !response.body) {
            setBroken(true);
            return;
          }
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const parsed = takeFrames(buffer);
            buffer = parsed.rest;
            for (const frame of parsed.frames) {
              if (frame.event === "status") {
                try {
                  latest.current(JSON.parse(frame.data) as Job);
                } catch {
                  // A frame we cannot read is not worth tearing the stream down for.
                }
              }
              if (frame.event === "end") {
                void client.invalidateQueries({ queryKey: ["hosted-bootstrap"] });
                void client.invalidateQueries({ queryKey: ["hosted-workspace-jobs"] });
                return;
              }
            }
          }
        } catch {
          // An abort is our own cleanup; anything else means this stream is not viable here.
          if (!controller.signal.aborted) setBroken(true);
        }
      })();
    }

    return () => controller.abort();
  }, [endpoint, token, wanted, client, broken]);

  return Boolean(endpoint && token && wanted && canStream() && !broken);
}
