"use client";

import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { LocalLibrary } from "@/features/projects/local-library";
import type { LocalJob } from "@/features/projects/local-project";
import { dashboardJob } from "./hosted-library";
import { request, StagingError, type Clip, type Job } from "./staging-client";

type LibraryWrite = {
  path: string;
  method: "POST" | "PATCH" | "DELETE" | "PUT";
  payload?: { name: string };
  signal?: AbortSignal;
  favourite?: { item: string; add: boolean };
};

export function useHostedMarks(endpoint: string, token: string, user?: string) {
  const enabled = Boolean(user && endpoint && token);
  const client = useQueryClient();
  const key = ["hosted-marks", user, endpoint] as const;
  const query = useQuery({
    queryKey: key,
    enabled,
    queryFn: ({ signal }) => request<LocalLibrary>(endpoint + "/library", token, { signal }),
  });
  const mutationKey = ["hosted-marks-write", user, endpoint] as const;
  const { mutateAsync } = useMutation({
    mutationKey,
    // These endpoints return the whole library. Apply their snapshots in write order.
    scope: { id: JSON.stringify(mutationKey) },
    mutationFn: ({ path, method, payload, signal }: LibraryWrite) => request<LocalLibrary>(endpoint + path, token, {
      method, body: payload && JSON.stringify(payload), signal,
    }),
    onSuccess: async (updated) => {
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(key, updated);
    },
    onError: () => { void client.invalidateQueries({ queryKey: key, exact: true }); },
  });
  const { mutateAsync: runDelete } = useMutation({
    scope: { id: JSON.stringify(mutationKey) },
    mutationFn: async ({ item, commit }: { item: string; commit: () => Promise<void> }) => {
      await commit();
      await client.cancelQueries({ queryKey: key, exact: true });
      removeDeleted(item);
    },
  });
  const intents = useMutationState({
    filters: { mutationKey, exact: true, status: "pending" },
    select: (mutation) => (mutation.state.variables as LibraryWrite).favourite,
  });
  const [saving, setSaving] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const confirmed = enabled ? query.data : undefined;
  let library = confirmed;
  if (confirmed && intents.some(Boolean)) {
    const favourites = new Set(confirmed.favourites);
    for (const intent of intents) {
      if (!intent) continue;
      if (intent.add) favourites.add(intent.item);
      else favourites.delete(intent.item);
    }
    library = { ...confirmed, favourites: [...favourites] };
  }

  useEffect(() => {
    setSaving(false);
    return () => {
      if (pending.current) {
        pending.current.abort();
        void client.invalidateQueries({ queryKey: ["hosted-marks", user, endpoint], exact: true, refetchType: "none" });
        pending.current = null;
      }
    };
  }, [client, user, endpoint]);

  async function save(path: string, method: LibraryWrite["method"], payload?: { name: string }) {
    if (!confirmed || pending.current) throw new Error("Wait for the library to finish loading or saving.");
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    try {
      return await mutateAsync({ path, method, payload, signal: controller.signal });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setSaving(false);
      }
    }
  }

  async function saveFavourite(path: string, item: string, add: boolean) {
    if (!confirmed) throw new Error("Wait for the library to finish loading.");
    return mutateAsync({ path, method: add ? "PUT" : "DELETE", favourite: { item, add } });
  }

  function removeDeleted(item: string) {
    const matches = (entry: string) => entry === item || (item.startsWith("j:") && entry.startsWith(`c:${item.slice(2)}.`));
    client.setQueryData<LocalLibrary>(key, current => current && ({
      favourites: current.favourites.filter(entry => !matches(entry)),
      collections: current.collections.map(collection => ({ ...collection, clips: collection.clips.filter(entry => !matches(entry)) })),
    }));
    void client.invalidateQueries({ queryKey: key, exact: true });
  }

  return { library, saving, save, saveFavourite, runDelete, error: enabled ? query.error?.message : undefined, retry: () => { void query.refetch(); } };
}

export type HostedMarks = ReturnType<typeof useHostedMarks>;

export function saveHostedItem(marks: HostedMarks, key: string, add: boolean, collection?: string) {
  const prefix = collection ? `/collections/${encodeURIComponent(collection)}/items` : "/favourites";
  const kind = key.startsWith("c:") ? "clip" : "job";
  const path = `${prefix}/${kind}/${encodeURIComponent(key.slice(2))}`;
  return collection ? marks.save(path, add ? "PUT" : "DELETE") : marks.saveFavourite(path, key, add);
}

export function useSavedHostedJobs(endpoint: string, token: string, keys: string[]) {
  const keyList = [...new Set(keys)].sort().join(",");
  const [result, setResult] = useState<{ endpoint: string; token: string; keyList: string; jobs: LocalJob[]; error: boolean }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!endpoint || !token || !keyList) return;
    const controller = new AbortController();
    const init = { signal: controller.signal };
    const ids = [...new Set(keyList.split(",").map(key => key.slice(2).split(".")[0]))];
    async function resolve() {
      const jobs: LocalJob[] = [];
      let error = false;
      for (let offset = 0; offset < ids.length && !controller.signal.aborted; offset += 6) {
        const batch = await Promise.allSettled(ids.slice(offset, offset + 6).map(async (id) => {
          const path = `${endpoint}/jobs/${encodeURIComponent(id)}`;
          const job = await request<Job>(path, token, init);
          const clips = job.status === "done" ? await request<Clip[]>(path + "/clips", token, init) : [];
          return {
            ...dashboardJob(job, job.filename ?? undefined),
            clipCount: clips.length, coverUrl: clips.find(clip => clip.thumbnail_url)?.thumbnail_url ?? undefined,
            clips: clips.map(clip => ({
              id: clip.id, title: clip.title, start: clip.start, end: clip.end, status: "done" as const,
              file: "", cover: clip.thumbnail_url ?? "", version: 1,
            })),
          };
        }));
        for (const entry of batch) {
          if (entry.status === "fulfilled") jobs.push(entry.value);
          else if (!(entry.reason instanceof StagingError && entry.reason.status === 404)) error = true;
        }
      }
      if (!controller.signal.aborted) setResult({ endpoint, token, keyList, jobs, error });
    }
    void resolve();
    return () => controller.abort();
  }, [endpoint, token, keyList, attempt]);

  const current = result?.endpoint === endpoint && result.token === token && result.keyList === keyList ? result : undefined;
  return { jobs: current?.jobs ?? [], loading: Boolean(endpoint && token && keyList && !current),
    error: current?.error, retry: () => setAttempt(value => value + 1) };
}
