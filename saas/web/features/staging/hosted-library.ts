"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { request, StagingError, type Clip, type ClipDetails, type Job, type RecentJob } from "./staging-client";
import type { LocalJob } from "@/features/projects/local-project";

type Workspace = { user: string; id: string; exempt: boolean };
type Library = Workspace & { creatorId?: string; rows: RecentJob[]; more: boolean };
const pageSize = 10;

export function dashboardJob(job: Job, filename?: string): LocalJob {
  return {
    id: job.id, creator: job.creator_id ?? undefined, title: filename, status: job.status === "failed" || job.status === "cancelled" ? "error" : job.status,
    coverUrl: job.thumbnail_url ?? undefined, clipCount: job.clip_count, duration: job.source_seconds ?? undefined,
    stage: job.cancel_requested && job.status === "running" ? "Stopping generation…" : job.stage, created: job.created_at ? Date.parse(job.created_at) / 1000 : undefined, clips: [],
  };
}

export function useHostedLibrary(token: string, user?: string, loadRecent = true, creatorId?: string) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [data, setData] = useState<Library>();
  const [failure, setFailure] = useState<{ user: string; message: string }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const olderRequest = useRef<AbortController | null>(null);
  const library = token && loadRecent && data && data.user === user && data.creatorId === creatorId ? data : undefined;
  const endpoint = token && workspace?.user === user && workspace ? `/v1/workspaces/${workspace.id}` : "";

  useEffect(() => {
    if (!token || !user) return;
    const controller = new AbortController();
    const init = { signal: controller.signal };
    const account = user;
    async function load() {
      try {
        const result = await request<{ id: string; job_quota_exempt?: boolean }>("/v1/workspaces/personal", token,
          { ...init, method: "POST" });
        if (!controller.signal.aborted) {
          setWorkspace({ user: account, id: result.id, exempt: result.job_quota_exempt === true });
          setFailure(undefined);
        }
      } catch (error) {
        if (!controller.signal.aborted) setFailure({ user: account, message: (error as Error).message });
      }
    }
    void load();
    return () => controller.abort();
  }, [token, user, attempt]);

  const jobsPath = creatorId ? `${endpoint}/jobs?creator_id=${encodeURIComponent(creatorId)}` : `${endpoint}/jobs`;

  useEffect(() => {
    if (!loadRecent || !endpoint || !token || !workspace) return;
    const controller = new AbortController();
    request<RecentJob[]>(jobsPath, token, { signal: controller.signal }).then((rows) => {
      if (!controller.signal.aborted) {
        setData({ ...workspace, creatorId, rows, more: rows.length === pageSize });
        setFailure(undefined);
        setLoadingMore(false);
      }
    }, (error: Error) => {
      if (!controller.signal.aborted) setFailure({ user: workspace.user, message: error.message });
    });
    return () => { controller.abort(); olderRequest.current?.abort(); olderRequest.current = null; };
  }, [endpoint, token, workspace, loadRecent, jobsPath]);

  useEffect(() => {
    if (!endpoint || !token || !library) return;
    const active = library.rows.filter((row) => row.status === "queued" || row.status === "running");
    if (!active.length) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        if (!document.hidden) {
          const results = await Promise.allSettled(active.map(({ id }) =>
            request<Job>(`${endpoint}/jobs/${encodeURIComponent(id)}`, token, { signal: controller.signal })));
          const updates = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
          const summaries = creatorId && updates.some(({ status }) => status === "done")
            ? await request<RecentJob[]>(jobsPath, token, { signal: controller.signal }).catch(() => [])
            : [];
          if (!controller.signal.aborted && updates.length) setData((current) => current && {
            ...current, rows: current.rows.map((row) => ({
              ...row, ...updates.find(({ id }) => id === row.id), filename: row.filename,
              ...summaries.find(({ id }) => id === row.id),
            })),
          });
        }
      } catch { /* Keep the last known statuses and retry. */ }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 3000);
    }
    timer = setTimeout(refresh, 3000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [endpoint, token, library, creatorId, jobsPath]);

  async function loadMore() {
    const before = library?.rows.at(-1)?.id;
    if (!user || !before || olderRequest.current) return;
    const controller = new AbortController();
    olderRequest.current = controller;
    setLoadingMore(true);
    try {
      const rows = await request<RecentJob[]>(`${jobsPath}${creatorId ? "&" : "?"}before=${encodeURIComponent(before)}`, token,
        { signal: controller.signal });
      if (controller.signal.aborted) return;
      setData((current) => current?.user === user ? {
        ...current, more: rows.length === pageSize,
        rows: [...current.rows, ...rows.filter((row) => !current.rows.some(({ id }) => id === row.id))],
      } : current);
      setFailure(undefined);
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ user, message: (error as Error).message });
    } finally {
      if (olderRequest.current === controller) {
        olderRequest.current = null;
        setLoadingMore(false);
      }
    }
  }

  function add(job: Job, filename: string) {
    setData((current) => current && current.user === user ? {
      ...current, rows: [{ ...job, filename }, ...current.rows.filter(({ id }) => id !== job.id)],
    } : current);
  }

  return { library, endpoint, loadingMore, loadMore, add,
    error: failure?.user === user ? failure?.message : undefined, retry: () => setAttempt((value) => value + 1) };
}

export function useHostedJob(endpoint: string, token: string, id: string | null) {
  const [record, setRecord] = useState<{ path: string; token: string; job: Job; clips: Clip[] }>();
  const [failure, setFailure] = useState<{ path: string; token: string; message: string }>();
  const [attempt, setAttempt] = useState(0);
  const polling = useRef<AbortController | null>(null);
  const path = endpoint && id && /^[a-zA-Z0-9-]{1,64}$/.test(id) ? `${endpoint}/jobs/${encodeURIComponent(id)}` : "";
  useEffect(() => {
    if (!path || !token) return;
    const controller = new AbortController();
    polling.current = controller;
    const init = { signal: controller.signal };
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const detail = await request<{ job: Job; clips: Clip[] }>(`${path}/detail`, token, init);
        if (controller.signal.aborted) return;
        setRecord({ path, token, ...detail });
        setFailure(undefined);
        if (detail.job.status === "queued" || detail.job.status === "running") {
          timer = setTimeout(poll, 2500);
        }
      } catch (error) {
        if (!controller.signal.aborted) setFailure({ path, token, message: (error as Error).message });
      }
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (polling.current === controller) polling.current = null;
    };
  }, [path, token, attempt]);
  const [clipRevision, setClipRevision] = useState(0);
  const refreshClips = useCallback(async () => {
    if (!path || !token) return;
    const clips = await request<Clip[]>(`${path}/clips`, token);
    setRecord(record => record?.path === path && record.token === token ? { ...record, clips } : record);
    setClipRevision(value => value + 1);
  }, [path, token]);
  async function saveClipDetails(clipId: string, details: ClipDetails) {
    const saved = await request<ClipDetails>(`${path}/clips/${encodeURIComponent(clipId)}/details`, token,
      { method: "PATCH", body: JSON.stringify(details) });
    setRecord(record => record?.path === path && record.token === token ? {
      ...record, clips: record.clips.map(clip => clip.id === clipId ? { ...clip, ...saved } : clip),
    } : record);
  }
  async function deleteClip(clipId: string) {
    await request(`${path}/clips/${encodeURIComponent(clipId)}`, token, { method: "DELETE" });
    setRecord(record => record?.path === path && record.token === token ? {
      ...record, clips: record.clips.filter(clip => clip.id !== clipId),
    } : record);
  }
  function retry() {
    setFailure(undefined);
    setAttempt(value => value + 1);
  }

  async function stopGeneration() {
    if (!path || !token) return;
    const activePoll = polling.current;
    try {
      const job = await request<Job>(`${path}/cancel`, token, { method: "POST" });
      activePoll?.abort();
      setRecord(record => record?.path === path && record.token === token ? { ...record, job } : record);
    } catch (error) {
      if (!(error instanceof StagingError && error.status === 409)) throw error;
      // The worker completed before the stop reached FastAPI. Reload the result.
    }
    retry();
  }

  return { stopGeneration, path, refreshClips, clipRevision, saveClipDetails, deleteClip, current: record?.path === path && record.token === token ? record : undefined, error: failure?.path === path && failure.token === token ? failure.message : undefined,
    retry };
}
