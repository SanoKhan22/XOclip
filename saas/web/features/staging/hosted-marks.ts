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
    const written = await mutateAsync({ path, method: add ? "PUT" : "DELETE", favourite: { item, add } });
    // The saved set changed, so the derived job reads are stale. Dropping them makes a return to Favourites fetch the
    // new item rather than serve a cached list that predates the write.
    void client.invalidateQueries({ queryKey: ["hosted-saved-jobs", endpoint] });
    return written;
  }

  function removeDeleted(item: string) {
    const matches = (entry: string) => entry === item || (item.startsWith("j:") && entry.startsWith(`c:${item.slice(2)}.`));
    client.setQueryData<LocalLibrary>(key, current => current && ({
      favourites: current.favourites.filter(entry => !matches(entry)),
      collections: current.collections.map(collection => ({ ...collection, clips: collection.clips.filter(entry => !matches(entry)) })),
    }));
    void client.invalidateQueries({ queryKey: key, exact: true });
  }

  return { library, saving, save, saveFavourite, runDelete, error: enabled ? query.error?.message : undefined,
    retry: () => { void query.refetch(); },
    // Exposed so a caller that changes the saved set can drop the derived reads for this endpoint.
    invalidateSaved: () => { void client.invalidateQueries({ queryKey: ["hosted-saved-jobs", endpoint] }); } };
}

export type HostedMarks = ReturnType<typeof useHostedMarks>;

export function saveHostedItem(marks: HostedMarks, key: string, add: boolean, collection?: string) {
  const prefix = collection ? `/collections/${encodeURIComponent(collection)}/items` : "/favourites";
  const kind = key.startsWith("c:") ? "clip" : "job";
  const path = `${prefix}/${kind}/${encodeURIComponent(key.slice(2))}`;
  return collection ? marks.save(path, add ? "PUT" : "DELETE") : marks.saveFavourite(path, key, add);
}

export function useSavedHostedJobs(endpoint: string, token: string, keys: string[]) {
  // Sorted, de-duplicated key list. This doubles as the cache identity, so two renders that describe the same saved
  // set share one entry instead of issuing the same reads again.
  const keyList = [...new Set(keys)].sort().join(",");
  const ids = [...new Set(keyList.split(",").filter(Boolean).map(key => key.slice(2).split(".")[0]))];
  const client = useQueryClient();

  const query = useQuery({
    // Scoped by endpoint and the exact key list: a different account or a changed saved set is a different question.
    queryKey: ["hosted-saved-jobs", endpoint, keyList] as const,
    enabled: Boolean(endpoint && token && keyList),
    // Saved items do not change on their own; a write invalidates this key explicitly below. Without a stale time the
    // effect would refetch while the component is still settling, which is how the same job was read twice.
    staleTime: 30_000,
    gcTime: 300_000,
    queryFn: async ({ signal }) => {
      const jobs: LocalJob[] = [];
      let error = false;
      for (let offset = 0; offset < ids.length && !signal.aborted; offset += 6) {
        const batch = await Promise.allSettled(ids.slice(offset, offset + 6).map(async (id) => {
          // One request, not two. `/jobs/{id}/detail` already returns the job together with its clip cards, so the
          // saved view used to spend two round trips per item where one carries the same payload - and a round trip is
          // where nearly all of the time goes. The detail shape is a superset: same `filename` on the job and the same
          // clip fields the `/clips` call returned.
          const path = `${endpoint}/jobs/${encodeURIComponent(id)}/detail`;
          const detail = await request<{ job: Job; clips: Clip[] }>(path, token, { signal });
          const job = detail.job;
          const clips = detail.clips ?? [];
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
          // A saved item that no longer exists is not an error; the library refresh will drop it.
          else if (!(entry.reason instanceof StagingError && entry.reason.status === 404)) error = true;
        }
      }
      return { jobs, error };
    },
  });

  return {
    jobs: query.data?.jobs ?? [],
    // Loading only while there is genuinely nothing to show. Kept rows stay visible during a background refetch, so a
    // revalidation never blanks a list the person is already using.
    loading: Boolean(endpoint && token && keyList) && query.isPending,
    error: query.data?.error ?? (query.isError ? true : undefined),
    retry: () => { void query.refetch(); },
  };
}

