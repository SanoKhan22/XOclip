"use client";

import { isVisible, pollInterval } from "./poll-policy.mjs";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useState } from "react";
import { useHostedUndoDelete } from "@/features/library/hosted-undo-delete";
import { request, StagingError, type Clip, type ClipDetails, type Job, type RecentJob } from "./staging-client";
import type { LocalJob } from "@/features/projects/local-project";

type Workspace = { id: string; job_quota_exempt?: boolean };
type Detail = { job: Job; clips: Clip[] };
type Page = { jobs: RecentJob[]; next_cursor: string | null };
/** The limits the server actually enforces, so the shell never gates on a stale copy of them. */
type ServedLimits = {
  min_source_seconds: number;
  max_active_jobs: number;
  upload_part_mb: number;
  max_daily_jobs?: number | null;
  max_daily_source_seconds?: number | null;
};
type Bootstrap = Page & {
  workspace: Workspace | null; favourites: string[]; detail: Detail | null;
  needsJobs?: boolean; limits?: ServedLimits | null;
};
type Cursor = { workspace: Workspace; before: string };
const pageSize = 10;
const detailKey = (endpoint: string, id: string | null) => ["hosted-detail", endpoint, id] as const;
const isActive = (job: Job) => job.status === "queued" || job.status === "running";

export function dashboardJob(job: Job, filename?: string): LocalJob {
  return {
    id: job.id, creator: job.creator_id ?? undefined, title: filename, status: job.status === "failed" || job.status === "cancelled" ? "error" : job.status,
    hostedStatus: job.status, cancelRequested: job.cancel_requested,
    coverUrl: job.thumbnail_url ?? undefined, clipCount: job.clip_count, duration: job.source_seconds ?? undefined,
    stage: job.cancel_requested && job.status === "running" ? "Stopping generation…" : job.stage, created: job.created_at ? Date.parse(job.created_at) / 1000 : undefined, clips: [],
  };
}

async function listPage(endpoint: string, token: string, signal: AbortSignal, before?: string, creatorId?: string): Promise<Page> {
  const params = new URLSearchParams();
  if (creatorId) params.set("creator_id", creatorId);
  if (before) params.set("before", before);
  // The server answers with `{ jobs, next_cursor }` and decides whether more rows follow. Inferring it here from
  // `rows.length === pageSize` would advertise a page whenever the last page happens to be full.
  const page = await request<Page>(endpoint + "/jobs" + (params.size ? "?" + params : ""), token, { signal });
  return { jobs: page.jobs ?? [], next_cursor: page.next_cursor ?? null };
}

async function readBootstrap(token: string, signal: AbortSignal, initialJobs: boolean, selectedJob?: string | null): Promise<Bootstrap> {
  const query = selectedJob && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(selectedJob)
    ? "?job_id=" + encodeURIComponent(selectedJob) : "";
  const path = "/v1/me/bootstrap" + query;
  const personal = () => request<Workspace>("/v1/workspaces/personal", token, { signal, method: "POST" });
  let first: Bootstrap;
  try {
    first = await request<Bootstrap>(path, token, { signal });
  } catch (error) {
    // Older API deployments can serve the same frontend during the rollout.
    if (!(error instanceof StagingError) || error.status !== 404) throw error;
    const workspace = await personal();
    const page = initialJobs ? await listPage(`/v1/workspaces/${workspace.id}`, token, signal)
      : { jobs: [], next_cursor: null, needsJobs: true };
    return { workspace, ...page, favourites: [], detail: null };
  }
  if (first.workspace) return first;
  await personal();
  const provisioned = await request<Bootstrap>(path, token, { signal });
  if (!provisioned.workspace) throw new Error("Couldn’t open your workspace. Try again.");
  return provisioned;
}

export function useHostedLibrary(token: string, user?: string, loadRecent = true, creatorId?: string,
  initialJob?: string | null) {
  const client = useQueryClient();
  const { hidden } = useHostedUndoDelete();
  const bootstrapKey = ["hosted-bootstrap", user] as const;
  const bootstrap = useInfiniteQuery({
    queryKey: bootstrapKey,
    enabled: Boolean(token && user),
    initialPageParam: null as Cursor | null,
    queryFn: async ({ signal, pageParam }): Promise<Bootstrap> => {
      if (pageParam) {
        const { workspace, before } = pageParam;
        return { workspace, ...await listPage(`/v1/workspaces/${workspace.id}`, token, signal, before), favourites: [], detail: null };
      }
      const result = await readBootstrap(token, signal, loadRecent && !creatorId && !initialJob, initialJob);
      const { workspace, detail } = result;
      if (workspace && detail && !signal.aborted) {
        client.setQueryData<Detail>(detailKey(`/v1/workspaces/${workspace.id}`, detail.job.id), current => current ?? detail);
      }
      return result;
    },
    getNextPageParam: ({ workspace, next_cursor }) => workspace && next_cursor ? { workspace, before: next_cursor } : undefined,
  });
  const first = bootstrap.data?.pages[0];
  const workspace = first?.workspace;
  const endpoint = token && workspace ? `/v1/workspaces/${workspace.id}` : "";
  const separateList = Boolean(creatorId || first?.needsJobs);
  const listKey = ["hosted-workspace-jobs", user, endpoint, creatorId] as const;
  const creator = useInfiniteQuery({
    queryKey: listKey,
    enabled: Boolean(endpoint && separateList && loadRecent),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => listPage(endpoint, token, signal, pageParam, creatorId),
    getNextPageParam: ({ next_cursor }) => next_cursor ?? undefined,
  });
  const list = separateList ? creator : bootstrap;
  const seen = new Set<string>();
  const rows = list.data?.pages.flatMap(page => page.jobs).filter(row => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
  const active = loadRecent ? rows?.filter(isActive).map(row => row.id) : undefined;
  const progress = useQuery({
    queryKey: ["hosted-progress", endpoint, active],
    enabled: Boolean(endpoint && active?.length),
    queryFn: async ({ signal }) => {
      const updates = await Promise.allSettled(active!.map(id => request<Job>(`${endpoint}/jobs/${encodeURIComponent(id)}`, token, { signal })));
      const jobs = updates.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
      if (signal.aborted) return null;
      const merge = (current: InfiniteData<Page> | undefined) => current && ({
        ...current,
        pages: current.pages.map(page => ({
          ...page,
          jobs: page.jobs.map(row => {
            const update = jobs.find(job => job.id === row.id);
            return update ? { ...row, ...update, filename: row.filename } : row;
          }),
        })),
      });
      // Keep the active states consistent in Home and creator-filtered lists.
      client.setQueryData(bootstrapKey, merge);
      if (separateList) client.setQueryData(listKey, merge);
      if (jobs.some(job => job.status === "done")) {
        void client.invalidateQueries({ queryKey: bootstrapKey });
        void client.invalidateQueries({ queryKey: ["hosted-workspace-jobs", user, endpoint] });
      }
      return null;
    },
    // One rule for every poller (Goals.md G1.5): stops when nothing is active, backs off on a hidden tab,
    // and back off again on a failure. This used to be a bare 3000 with no visibility check, so an open
    // background tab polled all night.
    refetchInterval: ({ state }) => pollInterval({
      active: active?.length ?? 0,
      visible: isVisible(),
      failing: Boolean(state.error),
    }),
    // Required for the hidden-tab rule to run at all (see the list query above).
    refetchIntervalInBackground: true,
    staleTime: 3000,
    refetchOnMount: false,
  });
  const library = loadRecent && workspace && rows
    ? { id: workspace.id, exempt: workspace.job_quota_exempt === true, rows: rows.filter(row => !hidden.has(`j:${row.id}`)), more: list.hasNextPage }
    : undefined;

  const scopedLists = ["hosted-workspace-jobs", user, endpoint] as const;
  async function add(job: Job, filename: string) {
    await Promise.all([
      client.cancelQueries({ queryKey: bootstrapKey, exact: true }),
      client.cancelQueries({ queryKey: scopedLists }),
    ]);
    const prepend = (current: InfiniteData<Page> | undefined) => current && ({
      ...current,
      pages: current.pages.map((page, index) => ({
        ...page,
        jobs: [...(index === 0 ? [{ ...job, filename }] : []), ...page.jobs.filter(row => row.id !== job.id)],
      })),
    });
    client.setQueryData(bootstrapKey, prepend);
    if (first?.needsJobs) client.setQueryData([...scopedLists, undefined], prepend);
    const creator = job.creator_id ?? creatorId;
    if (creator) client.setQueryData([...scopedLists, creator], prepend);
  }

  async function remove(jobId: string) {
    const key = detailKey(endpoint, jobId);
    await Promise.all([
      client.cancelQueries({ queryKey: bootstrapKey, exact: true }),
      client.cancelQueries({ queryKey: scopedLists }),
      client.cancelQueries({ queryKey: key, exact: true }),
    ]);
    client.removeQueries({ queryKey: key, exact: true });
    const prune = (page: Page) => ({ ...page, jobs: page.jobs.filter(job => job.id !== jobId) });
    client.setQueryData<InfiniteData<Bootstrap>>(bootstrapKey, current => current && ({
      ...current,
      pages: current.pages.map(page => ({
        ...page, ...prune(page),
        favourites: page.favourites.filter(key => key !== `j:${jobId}`),
        detail: page.detail?.job.id === jobId ? null : page.detail,
      })),
    }));
    client.setQueriesData<InfiniteData<Page>>({ queryKey: scopedLists }, current => current && ({
      ...current, pages: current.pages.map(prune),
    }));
    // Refresh cursor boundaries after removing a row, including those held by other routes.
    void client.invalidateQueries({ queryKey: bootstrapKey, refetchType: "none" });
    void client.invalidateQueries({ queryKey: scopedLists, refetchType: "none" });
  }

  function prefetchDetail(jobId: string) {
    if (!endpoint || !token || !/^[a-zA-Z0-9-]{1,64}$/.test(jobId) || hidden.has(`j:${jobId}`)) return Promise.resolve();
    return client.prefetchQuery({
      queryKey: detailKey(endpoint, jobId),
      queryFn: ({ signal }) => request<Detail>(`${endpoint}/jobs/${encodeURIComponent(jobId)}/detail`, token, { signal }),
    });
  }

  // Served with the bootstrap snapshot so the shell gates on the rules the server actually enforces.
  const limits = first?.limits ?? null;
  return { library, limits, endpoint, workspaceId: workspace?.id, prefetchDetail, favourites: first?.favourites ?? [], loadingMore: list.isFetchingNextPage,
    loadMore: () => list.fetchNextPage({ cancelRefetch: false }), add, remove,
    error: bootstrap.error?.message ?? list.error?.message ?? progress.error?.message,
    retry: () => {
      if (!workspace || !separateList) void bootstrap.refetch();
      else void creator.refetch();
    } };
}

export function useHostedJob(endpoint: string, token: string, id: string | null) {
  const client = useQueryClient();
  const key = detailKey(endpoint, id);
  const path = endpoint && id && /^[a-zA-Z0-9-]{1,64}$/.test(id) ? `${endpoint}/jobs/${encodeURIComponent(id)}` : "";
  const query = useQuery({
    queryKey: key,
    enabled: Boolean(path && token),
    queryFn: ({ signal }) => request<Detail>(`${path}/detail`, token, { signal }),
    // The same rule as the list, replacing a bare 2500 that disagreed with it for no recorded reason.
    refetchInterval: ({ state }) => pollInterval({
      active: state.data && isActive(state.data.job) ? 1 : 0,
      visible: isVisible(),
      failing: Boolean(state.error),
    }),
    // Required for the hidden-tab rule to run at all (see the list query above).
    refetchIntervalInBackground: true,
    staleTime: 3000,
  });
  const [clipRevision, setClipRevision] = useState(0);

  async function refreshClips() {
    if (!path || !token) return;
    // A delete cancels this shared request before removing the clip or project from the cache.
    await query.refetch({ throwOnError: true });
    setClipRevision(value => value + 1);
  }

  async function saveClipDetails(clipId: string, details: ClipDetails) {
    const saved = await request<ClipDetails>(`${path}/clips/${encodeURIComponent(clipId)}/details`, token,
      { method: "PATCH", body: JSON.stringify(details) });
    await client.cancelQueries({ queryKey: key, exact: true });
    client.setQueryData<Detail>(key, record => record && {
      ...record, clips: record.clips.map(clip => clip.id === clipId ? { ...clip, ...saved } : clip),
    });
  }

  async function deleteClip(clipId: string) {
    await request(`${path}/clips/${encodeURIComponent(clipId)}`, token, { method: "DELETE" });
    await client.cancelQueries({ queryKey: key, exact: true });
    client.setQueryData<Detail>(key, record => record && { ...record, clips: record.clips.filter(clip => clip.id !== clipId) });
    // Card counts and covers are derived from visible clips on the server.
    void client.invalidateQueries({ queryKey: ["hosted-bootstrap"] });
    void client.invalidateQueries({ queryKey: ["hosted-workspace-jobs"] });
  }

  async function stopGeneration() {
    if (!path || !token) return;
    try {
      const job = await request<Job>(`${path}/cancel`, token, { method: "POST" });
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData<Detail>(key, record => record && { ...record, job });
    } catch (error) {
      if (!(error instanceof StagingError && error.status === 409)) throw error;
    }
    void query.refetch();
  }

  return { stopGeneration, path, refreshClips, clipRevision, saveClipDetails, deleteClip,
    current: token ? query.data : undefined, error: query.error?.message, retry: () => { void query.refetch(); } };
}
