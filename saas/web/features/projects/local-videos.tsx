"use client";

import { Film, LayoutGrid, List } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocalCreators } from "@/features/creators/local-creators";
import { Button } from "@/components/ui/button";
import { LinkComposer, postLocal, SavedCollectionList, SavedLibraryItems, type LocalLibrary } from "./local-library";
import { SelectionBar, SelectBox } from "@/features/library/selection-bar";
import { eligibleJobKeys, isAllPicked, jobKey, selectedClips, selectedForDelete, withJob, type Selection } from "@/features/library/selection";
import { useHostedUndoDelete } from "@/features/library/hosted-undo-delete";
import { deleteLabel, deleteNow, skippedMessage, useUndoDelete } from "@/features/library/undo-delete";
import { VideoCardMarks } from "@/features/library/card-actions";
import { finishedPairs, startZip } from "@/features/library/zip";
import { HostedComposer, useHostedDashboard } from "@/features/staging/hosted-dashboard";
import { saveHostedItem, useHostedMarks, useSavedHostedJobs } from "@/features/staging/hosted-marks";
import { dashboardJob } from "@/features/staging/hosted-library";
import { CloudProject, CloudProjectLoading } from "./project-detail";
import { request } from "@/features/staging/staging-client";
import type { UploadLimits } from "./local-upload";
import { formatTime, localVideoCover, localVideoTitle, type LocalJob } from "./local-project";

function VideoLibraryLoading({ layout }: { layout: "grid" | "list" }) {
  return <>
    <p className="card-loading-status" role="status">Loading videos…</p>
    <ul className={layout === "grid" ? "saved-videos-grid" : "saved-videos-list"} aria-hidden="true">
      {Array.from({ length: 4 }, (_, index) => <li key={index}>
        <div className="saved-video-card video-loading-card">
          <span className="saved-video-cover" />
          <span className="saved-video-text"><span className="loading-line" /><span className="loading-line" /></span>
        </div>
      </li>)}
    </ul>
  </>;
}

const studio = "http://127.0.0.1:8768/app";
const preferenceKey = "xoclip.videoLibrary";
// Every order the built-in offers for videos (`SORTS.videos`).
const sorts = [
  ["new", "Newest first"], ["old", "Oldest first"], ["clips", "Most clips"],
  ["longest", "Longest"], ["title", "Title A–Z"],
] as const;
type Sort = typeof sorts[number][0];
// `FILTERS.videos` in the built-in page, in the same order and with the same options.
const defaultFilters = { creator: "", age: "", clips: "", state: "" };
const defaults = { layout: "grid" as "grid" | "list", filters: defaultFilters, sort: "new" as Sort };

type Preferences = typeof defaults;

export function isMaking(job: LocalJob) {
  return ["queued", "running", "live"].includes(job.status);
}

function visibleVideos(jobs: LocalJob[], { filters, sort }: Preferences, now: number) {
  const compare: Record<Sort, (a: LocalJob, b: LocalJob) => number> = {
    new: (a, b) => (b.created ?? 0) - (a.created ?? 0),
    old: (a, b) => (a.created ?? 0) - (b.created ?? 0),
    clips: (a, b) => (b.clipCount ?? b.clips.length) - (a.clipCount ?? a.clips.length),
    longest: (a, b) => (b.duration ?? 0) - (a.duration ?? 0),
    title: (a, b) => localVideoTitle(a).localeCompare(localVideoTitle(b), undefined, { numeric: true }),
  };
  return jobs.filter((job) => {
    if (filters.creator && job.creator !== filters.creator) return false;
    if (filters.age && now - (job.created ?? 0) > Number(filters.age) * 86400) return false;
    if (filters.clips === "has" && !(job.clipCount ?? job.clips.length)) return false;
    if (filters.clips === "none" && (job.clipCount ?? job.clips.length)) return false;
    if (filters.state === "made" && job.status !== "done") return false;
    if (filters.state === "making" && !isMaking(job)) return false;
    if (filters.state === "stopped" && job.status !== "error") return false;
    return true;
  }).sort(compare[sort]);
}

export function DashboardVideos({ hosted = false }: { hosted?: boolean }) {
  const params = useSearchParams();
  const selectedJob = hosted ? params.get("job") : null;
  const [listOpened, setListOpened] = useState(!selectedJob);
  const uploadDisclosure = useRef<HTMLDetailsElement>(null);
  const revealUpload = useCallback(() => {
    if (uploadDisclosure.current) uploadDisclosure.current.open = true;
  }, []);
  useEffect(() => {
    if (!selectedJob) setListOpened(true);
  }, [selectedJob]);
  const cloud = useHostedDashboard(hosted, "/videos/", listOpened || !selectedJob, undefined, selectedJob);

  // Scroll is restored by hand because this page returns from the inspector through its own handler rather than a
  // browser back navigation, so the native restoration does not run (Goals.md G2.1: return to the same selection and
  // scroll state).
  const listScroll = useRef(0);
  useEffect(() => {
    if (selectedJob) return;
    // On returning to the list, put the creator back where they were rather than at the top.
    if (listScroll.current > 0) window.scrollTo({ top: listScroll.current });
  }, [selectedJob]);

  function openHostedJob(id: string, clip?: string) {
    if (selectedJob === id && !clip) {
      document.querySelector<HTMLElement>('[aria-label="Clip job"]')?.focus();
      return;
    }
    listScroll.current = window.scrollY;
    const url = new URL(location.href);
    url.searchParams.set("job", id);
    if (clip) url.searchParams.set("clip", clip);
    else url.searchParams.delete("clip");
    history.pushState(null, "", url);
  }
  function backToHostedVideos() {
    history.pushState(null, "", "/videos/");
    setSection("videos");
  }

  const { creators } = useLocalCreators();
  // Filters and sort live in the URL too, so a reload or a shared link shows the list the creator was actually looking
  // at (Goals.md G2.1). Only non-default values are written, so an ordinary URL stays clean.
  const [preferences, setPreferences] = useState<Preferences>(() => {
    const params = new URLSearchParams(location.search);
    const sortParam = params.get("sort");
    const filtersParam = params.get("filters");
    let filters = defaultFilters;
    if (filtersParam) {
      try {
        const parsed = JSON.parse(filtersParam);
        // A hand-edited or stale value must not filter everything out: keep only the keys we know, fall back on junk.
        if (parsed && typeof parsed === "object") {
          filters = { ...defaultFilters, ...Object.fromEntries(
            Object.entries(parsed).filter(([key, value]) => key in defaultFilters && typeof value === "string")) };
        }
      } catch { filters = defaultFilters; }
    }
    return { layout: defaults.layout, filters, sort: sortParam === "old" ? "old" : "new" };
  });
  const [panel, setPanel] = useState<"filter" | "sort" | null>(null);
  // The section is part of the view, so it belongs in the URL: returning from the inspector or reloading used to drop
  // a creator back into Videos (Goals.md G2.1 - preserve filter and selection across deep links).
  const [section, setSection] = useState<"videos" | "favourites" | "collections">(() => {
    const wanted = new URLSearchParams(location.search).get("section");
    return wanted === "favourites" || wanted === "collections" || wanted === "videos" ? wanted : "videos";
  });
  const [selectedCollection, setSelectedCollection] = useState<string>();
  const [saveError, setSaveError] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<Selection>(() => new Set());

  useEffect(() => {
    const url = new URL(location.href);
    const active = Object.entries(preferences.filters).filter(([, value]) => value !== "");
    if (active.length) url.searchParams.set("filters", JSON.stringify(Object.fromEntries(active)));
    else url.searchParams.delete("filters");
    if (preferences.sort === "new") url.searchParams.delete("sort");
    else url.searchParams.set("sort", preferences.sort);
    if (url.href !== location.href) window.history.replaceState(window.history.state, "", url);
  }, [preferences]);

  useEffect(() => {
    const url = new URL(location.href);
    if (section === "videos") url.searchParams.delete("section");
    else url.searchParams.set("section", section);
    if (url.href !== location.href) window.history.replaceState(window.history.state, "", url);
  }, [section]);
  const [notice, setNotice] = useState("");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const undo = useUndoDelete();
  const hostedUndo = useHostedUndoDelete();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<{ jobs: LocalJob[]; now: number; library: LocalLibrary; limits: UploadLimits } | null>();

  const marks = useHostedMarks(cloud.endpoint, cloud.token, cloud.session?.user.id);
  const isVisibleMark = (key: string) => !hostedUndo.hidden.has(key)
    && (!key.startsWith("c:") || !hostedUndo.hidden.has(`j:${key.slice(2).split(".")[0]}`));
  const library = hosted ? marks.library && {
    favourites: marks.library.favourites.filter(isVisibleMark),
    collections: marks.library.collections.map(collection => ({ ...collection, clips: collection.clips.filter(isVisibleMark) })),
  } : data?.library;
  const collection = library?.collections.find(({ id }) => id === selectedCollection);
  const savedKeys = section === "favourites" ? library?.favourites : section === "collections"
    ? collection?.clips ?? library?.collections.flatMap(item => item.clips.slice(0, 3)) : undefined;
  const saved = useSavedHostedJobs(hosted && !selectedJob ? cloud.endpoint : "", cloud.token, savedKeys ?? []);
  const savedJobs = hosted ? saved.jobs.filter(job => !hostedUndo.hidden.has(`j:${job.id}`)) : data?.jobs ?? [];
  const librarySaving = hosted ? marks.saving : saving;

  async function saveHosted(action: () => Promise<LocalLibrary>, message = "") {
    setSaveError("");
    setNotice("");
    try {
      await action();
      setNotice(message);
      return true;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Couldn’t save your library.");
      return false;
    }
  }

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
      if (saved && sorts.some(([value]) => value === saved.sort)) {
        setPreferences({
          layout: saved.layout === "list" ? "list" : "grid",
          sort: saved.sort,
          filters: { ...defaultFilters, ...saved.filters },
        });
      }
    } catch { /* Use the default view if storage is unavailable. */ }
  }, []);

  useEffect(() => {
    if (hosted) return;
    const controller = new AbortController();
    async function read<T>(path: string): Promise<T> {
      const response = await fetch(path, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("Unable to load videos");
      return response.json();
    }
    Promise.all([read<LocalJob[]>("/api/jobs"), read<LocalLibrary>("/api/library"), read<UploadLimits>("/api/status")]).then(
      ([jobs, library, limits]) => {
        if (!controller.signal.aborted) setData({ jobs, library, limits, now: Date.now() / 1000 });
      },
      () => {
        if (!controller.signal.aborted) setData(null);
      },
    );
    return () => controller.abort();
  }, [attempt, hosted]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || !selecting) return;
      setSelecting(false);
      setSelection(new Set());
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selecting]);

  const hasActiveJobs = data?.jobs.some(isMaking) ?? false;
  useEffect(() => {
    if (!hasActiveJobs) return;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      try {
        const response = await fetch("/api/jobs", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) return;
        const jobs: LocalJob[] = await response.json();
        if (!controller.signal.aborted) setData((current) => current && { ...current, jobs, now: Date.now() / 1000 });
      } catch { /* Leave the last successful list visible. */ }
    }
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [hasActiveJobs]);

  // Renaming a collection is a PATCH and deleting one is a DELETE, so the method is part of the call.
  async function save(path: string, payload: object, method: "POST" | "PATCH" | "DELETE" = "POST") {
    if (busy.current) return false;
    busy.current = true;
    setSaving(true);
    setSaveError("");
    try {
      const library = method === "POST"
        ? await postLocal<LocalLibrary>(path, payload)
        : await sendLibrary(path, method, payload);
      setData((current) => current && { ...current, library });
      return true;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Couldn’t save your library.");
      return false;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function sendLibrary(path: string, method: "PATCH" | "DELETE", payload: object) {
    const response = await fetch(path, {
      method,
      headers: payload && Object.keys(payload).length ? { "Content-Type": "application/json" } : undefined,
      body: payload && Object.keys(payload).length ? JSON.stringify(payload) : undefined,
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t save your library.");
    return result as LocalLibrary;
  }

  // Up to three pictures from what is inside a collection, so its card shows what it holds.
  function collectionPictures(keys: string[], jobs: LocalJob[]) {
    const pictures: string[] = [];
    for (const key of keys) {
      if (pictures.length >= 3) break;
      const [jobId, clipId] = key.startsWith("j:") ? [key.slice(2), ""] : key.slice(2).split(".");
      const job = jobs.find((item) => item.id === jobId);
      if (!job) continue;
      const clip = clipId ? job.clips.find((item) => item.id === clipId) : undefined;
      const cover = clip ? undefined : localVideoCover(job);
      if (clip?.cover && hosted) pictures.push(clip.cover);
      else if (clip?.cover) pictures.push(`/media/${encodeURIComponent(job.id)}/${encodeURIComponent(clip.cover)}?v=${encodeURIComponent(clip.version)}`);
      else if (cover) pictures.push(cover);
    }
    return pictures;
  }

  function renderVideo(job: LocalJob, inCollection?: string) {
    if (hosted) return <div className="studio-video-item">
      <VideoCard job={job} hosted onOpen={() => openHostedJob(job.id)} onIntent={() => { void cloud.prefetchDetail(job.id); }} selected={job.id === selectedJob} />
      <div className="library-save-row"><VideoCardMarks videoKey={`j:${job.id}`}
        favourites={library?.favourites ?? cloud.favourites} collections={library?.collections ?? []}
        busy={librarySaving || !library} onOpen={() => openHostedJob(job.id)}
        inCollection={Boolean(inCollection)}
        onDelete={job.status === "queued" || job.status === "running" ? undefined : () => {
          if (!window.confirm("Delete this video and all its clips?")) return;
          const item = `j:${job.id}`;
          hostedUndo.begin(item, "1 video", () => marks.runDelete({ item, commit: async () => {
            await request(`${cloud.endpoint}/jobs/${encodeURIComponent(job.id)}`, cloud.token, { method: "DELETE" });
            await cloud.remove(job.id);
          } }));
        }}
        onFavourite={add => void saveHosted(() => saveHostedItem(marks, `j:${job.id}`, add))}
        onCollect={(id, add) => void saveHosted(() => saveHostedItem(marks, `j:${job.id}`, add, id))}
        onUncollect={inCollection ? () => void saveHosted(
          () => saveHostedItem(marks, `j:${job.id}`, false, inCollection), "Taken out of the collection") : undefined} /></div>
    </div>;
    return (
      <div>
        <VideoCard job={job} creator={creators?.find((item) => item.id === job.creator)?.name} />
        {data && (
          <div className="library-save-row">
            <VideoCardMarks videoKey={`j:${job.id}`} favourites={data.library.favourites} collections={data.library.collections} busy={saving}
              canDownload={job.clips.some((clip) => clip.status === "done")}
              onDownloadAll={() => setNotice(startZip(finishedPairs(job)))}
              inCollection={Boolean(inCollection)}
              onOpen={() => { window.location.assign(`/project/?localJob=${encodeURIComponent(job.id)}`); }}
              onUncollect={inCollection ? () => {
                void save(`/api/collections/${encodeURIComponent(inCollection)}/clips`, { remove: [`j:${job.id}`] });
                setNotice("Taken out of the collection");
              } : undefined}
              onFavourite={(add) => void save("/api/library/favourite", add ? { add: [`j:${job.id}`] } : { remove: [`j:${job.id}`] })}
              onCollect={(collectionId, add) => void save(`/api/collections/${encodeURIComponent(collectionId)}/clips`,
                add ? { add: [`j:${job.id}`] } : { remove: [`j:${job.id}`] })}
              onDelete={() => {
                setHidden(new Set([job.id]));
                setSelecting(false);
                setSelection(new Set());
                undo.begin("1 video", async () => {
                  const result = await deleteNow([job.id], []);
                  setData((current) => current && { ...current, jobs: current.jobs.filter((item) => item.id !== job.id) });
                  setHidden(new Set());
                  const left = skippedMessage(result.skipped);
                  if (left) setSaveError(left);
                }, () => setHidden(new Set()));
              }} />
          </div>
        )}
      </div>
    );
  }

  function update(next: Preferences) {
    setPreferences(next);
    try { localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* Keep this choice in memory. */ }
  }

  const rows = cloud.library?.rows;
  const jobs = hosted ? rows?.map((row) => dashboardJob(row, row.filename)) : data?.jobs;
  const effective = hosted ? {
    ...preferences, filters: { ...preferences.filters, creator: "" },
  } : preferences;
  const videos = jobs ? visibleVideos(jobs, effective, data?.now ?? Date.now() / 1000).filter((job) => !hidden.has(job.id)) : [];
  const activeFilters = Object.values(effective.filters).filter(Boolean).length;
  const filterFields = [
    { key: "creator", label: "Creator", options: [["", "Anyone"], ...(creators ?? []).map(({ id, name }) => [id, name])] },
    { key: "age", label: "Added", options: [["", "Any time"], ["7", "Last 7 days"], ["30", "Last 30 days"]] },
    { key: "clips", label: "Clips", options: [["", "Any"], ["has", "Has clips"], ["none", "No clips yet"]] },
    { key: "state", label: "State", options: [["", "Any"], ["made", "Made"], ["making", "Being made"], ["stopped", "Stopped"]] },
  ] as const;
  const visibleFilters = hosted ? filterFields.filter(({ key }) => key !== "creator") : filterFields;

  if (hosted && selectedJob && !cloud.ready && !cloud.error) return <CloudProjectLoading onBack={backToHostedVideos} />;

  if (hosted && selectedJob && cloud.token) {
    if (cloud.endpoint) return <CloudProject key={`${cloud.endpoint}:${selectedJob}`} id={selectedJob} marks={marks} onBack={backToHostedVideos} onLibraryChanged={cloud.retry}
      endpoint={cloud.endpoint} token={cloud.token} filename={rows?.find(row => row.id === selectedJob)?.filename} />;
    return cloud.libraryError ? <section aria-label="Clip job">
      <p role="alert">{cloud.libraryError}</p><Button onClick={cloud.retry}>Try again</Button>
    </section> : <CloudProjectLoading onBack={backToHostedVideos} />;
  }

  return (
    <section className={hosted ? "video-library studio-surface studio-library" : "video-library"}>
      <div className="video-library-header">
        <div className="min-w-0">
          <h1>{section === "videos" ? "All videos" : section === "favourites" ? "Favourites" : collection?.name || "Collections"}</h1>
          {hosted && cloud.session?.user.email && <p className="sub break-all">Signed in as {cloud.session.user.email}</p>}
        </div>
        {!hosted && <a className="back-link" href={studio + "/videos"}>Open full library</a>}
      </div>
      {hosted && !selectedJob && <details ref={uploadDisclosure} className="studio-library-upload" open={Boolean(rows && !rows.length) || undefined}>
        <summary>Make clips from a video</summary>
        <HostedComposer data={cloud} scope="videos" onFileDrop={revealUpload} onQueued={(job) => openHostedJob(job.id)} />
      </details>}
      {data && <LinkComposer scope="videos" limits={data.limits} onQueued={(job) => {
        setData((current) => current && { ...current, jobs: [job, ...current.jobs.filter(({ id }) => id !== job.id)] });
        setSection("videos");
      }} />}
      <nav className="library-sections" aria-label="Library views">
        {([["videos", "Videos"], ["favourites", "Favourites"], ["collections", "Collections"]] as const)
          .map(([value, name]) => (
            <Button key={value} type="button" variant="quiet" disabled={hosted && !cloud.session && value !== "videos"} aria-pressed={section === value}
              onClick={() => { setSection(value); setSelectedCollection(undefined); setSaveError(""); }}>{name}</Button>
          ))}
      </nav>
      {hosted && marks.error && <p role="alert">{marks.error} <Button onClick={marks.retry}>Retry saved library</Button></p>}
      {hosted && section !== "videos" && (saved.loading || (!library && !marks.error)) && <p role="status">Loading saved items…</p>}
      {hosted && section !== "videos" && saved.error && <p role="alert">Some saved items couldn’t load. <Button onClick={saved.retry}>Try again</Button></p>}
      {saveError && <p role="alert" className="mb-3 text-sm">{saveError}</p>}
      {notice && <p role="status" className="mb-3 text-sm">{notice}</p>}
      {undo.shown && (
        <div className="undo-toast" role="status">
          <span>{String(undo.shown.label)} deleted</span>
          <Button type="button" variant="secondary" className="px-2" onClick={undo.undo}>Undo</Button>
        </div>
      )}
      <div hidden={section !== "videos"}>
      <div className="video-library-tools">
        <div className="clip-switch" role="group" aria-label="Video layout">
          <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={preferences.layout === "grid"}
            onClick={() => update({ ...preferences, layout: "grid" })}><LayoutGrid size={16} aria-hidden="true" /></button>
          <button type="button" aria-label="List view" title="List view" aria-pressed={preferences.layout === "list"}
            onClick={() => update({ ...preferences, layout: "list" })}><List size={16} aria-hidden="true" /></button>
        </div>
        <span className="text-sm">{jobs ? `${videos.length} ${videos.length === 1 ? "video" : "videos"}` : "Videos"}</span>
        {/* The same left-to-right order as the clip section: view toggle, count, then the actions pushed to the far right.
            This row was `justify-content: flex-start`, so Select/Filter/Sort sat against the count instead of the edge. */}
        <div className="toolbar-end">
        <SelectionBar selectable mode={selecting} selection={selection} allPicked={isAllPicked(selection, eligibleJobKeys(videos))}
          canDownload={data ? selectedClips(selection, data.jobs).length > 0 : false}
          canDelete={selection.size > 0}
          onSelect={() => { setSelecting(true); setPanel(null); }}
          onSelectAll={() => setSelection(new Set(eligibleJobKeys(videos)))}
          onUnselectAll={() => setSelection(new Set())}
          onDownload={() => {
            if (!data) return;
            setNotice(startZip(selectedClips(selection, data.jobs)));
          }}
          onDuplicate={() => {
            // Re-runs the same source with the same recipe through the scoped endpoint (Goals.md G2.1).
            const ids = [...selection].filter((key) => key.startsWith("j:")).map((key) => key.slice(2));
            if (!ids.length) return;
            // Each duplicate is a full render, so a batch costs a batch of renders. Measured cause: one press created
            // 9 jobs at the same second. A single duplicate is deliberate and does not prompt; a batch does, and the
            // prompt names the cost rather than asking a bare "are you sure".
            if (ids.length > 1 && !window.confirm(
              `Duplicate ${ids.length} videos? Each one starts a full render and uses credits.`)) return;
            setSelecting(false);
            setSelection(new Set());
            void request<{ created: string[]; failed: number }>(`${cloud.endpoint}/jobs/bulk/duplicate`, cloud.token, {
              method: "POST", body: JSON.stringify({ ids, confirmed: true }),
            }).then((result) => {
              const made = result.created?.length ?? 0;
              setNotice(made === 1 ? "Duplicated 1 video" : `Duplicated ${made} videos`);
              if (result.failed) setSaveError(`${result.failed} could not be duplicated.`);
            }).catch(() => setSaveError("Couldn’t duplicate those videos. Try again."));
          }}
          onDelete={() => {
            if (hosted) {
              // Exact ids, one result each. A video still processing answers with its own reason instead of failing
              // the whole batch (Goals.md G2.1).
              const ids = [...selection].filter((key) => key.startsWith("j:")).map((key) => key.slice(2));
              if (!ids.length) return;
              setSelecting(false);
              setSelection(new Set());
              // Hide optimistically, then roll back exactly the ids that failed. `hidden` is the local optimistic
              // layer; `hostedUndo.hidden` is read-only and belongs to the single-item undo flow.
              const optimistic = new Set([...hidden, ...ids.map((id) => `j:${id}`)]);
              setHidden(optimistic);
              void request<{ failed: number; results: { id: string; ok: boolean }[] }>(
                `${cloud.endpoint}/jobs/bulk/delete`, cloud.token,
                { method: "POST", body: JSON.stringify({ ids }) },
              ).then((result) => {
                const refused = new Set((result.results ?? []).filter((r) => !r.ok).map((r) => `j:${r.id}`));
                if (refused.size) setNotice(`${refused.size} could not be deleted.`);
                setHidden(new Set([...optimistic].filter((key) => !refused.has(key))));
              }).catch(() => {
                setHidden(new Set([...hidden]));
                setSaveError("Couldn’t delete those videos. Try again.");
              });
              return;
            }
            if (!data) return;
            const { videos: pickedVideos, clips: pickedClips } = selectedForDelete(selection, data.jobs);
            const clipsInVideos = data.jobs.filter((job) => pickedVideos.includes(job.id))
              .reduce((total, job) => total + job.clips.length, 0);
            const restore = () => setHidden(new Set());
            const keys = [...pickedVideos.map((id) => id), ...pickedClips.map(([job]) => job)];
            setHidden(new Set(keys));
            setSelecting(false);
            setSelection(new Set());
            undo.begin(deleteLabel(pickedVideos.length, pickedClips.length, clipsInVideos), async () => {
              const result = await deleteNow(pickedVideos, pickedClips);
              setData((current) => current && {
                ...current,
                jobs: current.jobs.filter((job) => !pickedVideos.includes(job.id)).map((job) => ({
                  ...job,
                  clips: job.clips.filter((clip) => !pickedClips.some(([jobId, clipId]) => jobId === job.id && clipId === clip.id)),
                })),
              });
              setHidden(new Set());
              const left = skippedMessage(result.skipped);
              if (left) { setNotice(""); setSaveError(left); }
            }, restore);
          }}
          onCancel={() => { setSelecting(false); setSelection(new Set()); }}
          onFilter={() => setPanel(panel === "filter" ? null : "filter")}
          onSort={() => setPanel(panel === "sort" ? null : "sort")}
          filterCount={activeFilters} filterOpen={panel === "filter"} sortOpen={panel === "sort"} />
        </div>
      </div>
      </div>
      {/* The built-in panels are button groups, not dropdowns: every choice is visible and one tap away. */}
      {panel === "filter" && section === "videos" && (
        <div id="video-filters" className="video-library-panel" role="dialog" aria-label="Filters">
          {visibleFilters.map(({ key, label, options }) => (
            <div className="vgroup" key={key}>
              <span>{label}</span>
              <div className="vopts">
                {options.map(([value, name]) => (
                  <button type="button" key={value} className="vopt" aria-pressed={preferences.filters[key] === value}
                    onClick={() => update({ ...preferences, filters: { ...preferences.filters, [key]: value } })}>{name}</button>
                ))}
              </div>
            </div>
          ))}
          <div className="vpanel-foot">
            <Button type="button" variant="quiet" className="px-2" onClick={() => update({ ...preferences, filters: defaultFilters })}>Clear all</Button>
            <Button type="button" className="px-2" onClick={() => setPanel(null)}>Done</Button>
          </div>
        </div>
      )}
      {panel === "sort" && section === "videos" && (
        <div id="video-sort" className="video-library-panel vmenu-panel" role="menu" aria-label="Order">
          {sorts.map(([value, label]) => (
            <button type="button" key={value} role="menuitem" className="vmenu-item" aria-checked={effective.sort === value}
              onClick={() => { update({ ...preferences, sort: value }); setPanel(null); }}>
              <span className="tick">{effective.sort === value ? "✓" : ""}</span>{label}
            </button>
          ))}
        </div>
      )}
      {activeFilters > 0 && section === "videos" && (
        <div className="vchips">
          {visibleFilters.filter(({ key }) => effective.filters[key]).map(({ key, options }) => (
            <button type="button" key={key} className="vchip" title="Remove this filter"
              onClick={() => update({ ...preferences, filters: { ...preferences.filters, [key]: "" } })}>
              {options.find(([value]) => value === preferences.filters[key])?.[1]} ×
            </button>
          ))}
          <button type="button" className="vchip clear" onClick={() => update({ ...preferences, filters: defaultFilters })}>Clear all</button>
        </div>
      )}
      {section === "videos" && !hosted && data === undefined && <p role="status">Loading videos…</p>}
      {section === "videos" && hosted && (!cloud.ready || (cloud.token && !jobs && !cloud.libraryError)) && !cloud.error &&
        <VideoLibraryLoading layout={preferences.layout} />}
      {!hosted && data === null && <div className="empty">
        <p role="alert">Couldn’t load your videos.</p>
        <Button type="button" onClick={() => { setData(undefined); setAttempt(attempt + 1); }}>Try again</Button>
      </div>}
      {jobs && section === "videos" && (videos.length ? (
        <ul className={preferences.layout === "grid" ? "saved-videos-grid" : "saved-videos-list"}>
          {videos.map((job) => (
            <li key={job.id}>
              {selecting && (
                <SelectBox label="Select this video" checked={selection.has(jobKey(job.id))}
                  onChange={(next) => setSelection((current) => withJob(current, job, next))} />
              )}
              {renderVideo(job)}
            </li>
          ))}
          {hosted && <PrefetchCompleted jobs={videos} prefetch={cloud.prefetchDetail} />}
        </ul>
      ) : (
        <div className="empty">
          <Film size={25} aria-hidden="true" />
          <p>{activeFilters ? "Nothing matches those filters" : "No videos yet"}</p>
          {activeFilters
            ? <Button type="button" onClick={() => update({ ...preferences, filters: defaultFilters })}>Show everything</Button>
            : <p>{hosted ? "Upload a video above to make clips." : "Paste a video link above to make clips."}</p>}
        </div>
      ))}
      {hosted && section === "videos" && cloud.library?.more && <Button variant="secondary" disabled={cloud.loadingMore} onClick={() => void cloud.loadMore()}>
        {cloud.loadingMore ? "Loading…" : "Load more videos"}
      </Button>}
      {hosted && cloud.library && cloud.libraryError && <p role="alert">{cloud.libraryError}</p>}
      {library && !saved.loading && section === "favourites" && <SavedLibraryItems keys={library.favourites} jobs={savedJobs}
        renderVideo={renderVideo} openClip={hosted ? openHostedJob : undefined}
        removeClip={hosted ? key => void saveHosted(() => saveHostedItem(marks, key, false)) : undefined} />}
      {library && section === "collections" && (collection ? (
        <>
          <Button type="button" variant="quiet" onClick={() => setSelectedCollection(undefined)}>All collections</Button>
          {!saved.loading && <SavedLibraryItems keys={collection.clips} jobs={savedJobs} openClip={hosted ? openHostedJob : undefined}
            removeClip={hosted ? key => void saveHosted(() => saveHostedItem(marks, key, false, collection.id)) : undefined}
            renderVideo={(job) => (
            <>
              {renderVideo(job, collection.id)}
              {!hosted && <Button type="button" variant="quiet" className="px-2" aria-label="Take out of this collection"
                onClick={() => {
                  void save(`/api/collections/${encodeURIComponent(collection.id)}/clips`, { remove: [`j:${job.id}`] });
                  setNotice("Taken out of the collection");
                }}>Take out of this collection</Button>}
            </>
          )} />}
        </>
      ) : (
        <SavedCollectionList library={library} select={setSelectedCollection} busy={librarySaving}
          create={(name) => hosted ? saveHosted(() => marks.save("/collections", "POST", { name })) : save("/api/collections", { name })}
          rename={(id, name) => {
            if (hosted) void saveHosted(() => marks.save(`/collections/${encodeURIComponent(id)}`, "PATCH", { name }), "Collection renamed");
            else { void save(`/api/collections/${encodeURIComponent(id)}`, { name }, "PATCH"); setNotice("Collection renamed"); }
          }}
          remove={(id) => {
            if (hosted) void saveHosted(() => marks.save(`/collections/${encodeURIComponent(id)}`, "DELETE"), "Collection deleted");
            else { void save(`/api/collections/${encodeURIComponent(id)}`, {}, "DELETE"); setNotice("Collection deleted"); }
          }}
          pictures={(keys) => collectionPictures(keys, savedJobs)} />
      ))}
    </section>
  );
}

/**
 * Warm the project detail for finished videos while the browser is idle.
 *
 * Hover and focus already prefetch, but a touch screen has neither, and a fast click beats them, so this was added to
 * give a hover-free click a warm cache: measured at 287 ms with a loading state before it existed. The benefit is
 * specific to touch and pointer-free input, so it must stay enabled there.
 *
 * The cost is bounded rather than free: warming raises requested work per page from 3 to 6 API calls on Home and 4 to
 * 7 on All Videos. Two limits keep that honest. Only **one** speculative request is in flight at a time, so the idle
 * work cannot crowd out a foreground request the person actually made; and nothing is prefetched when the browser
 * reports a metered or save-data connection. Everything goes through the same cache key the click uses.
 */
export function PrefetchCompleted({ jobs, prefetch }: { jobs: LocalJob[]; prefetch: (id: string) => Promise<unknown> }) {
  useEffect(() => {
    // A client-side signal, so nothing speculative runs on a connection the person asked to conserve.
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;
    const done = jobs.filter((job) => job.hostedStatus === "done").slice(0, 3);
    if (!done.length) return;
    let cancelled = false;
    // Safari only shipped requestIdleCallback recently, so fall back to a short timer.
    const idle = typeof window.requestIdleCallback === "function";
    // One request at a time. Each prefetch settles before the next starts, so a page issuing 3 warms 3 sequentially
    // instead of firing a burst that competes with whatever the person is doing.
    const run = async () => {
      for (const job of done) {
        if (cancelled) return;
        try { await prefetch(job.id); } catch { /* a failed warm is not an error the person needs to see */ }
      }
    };
    const handle: number = idle
      ? window.requestIdleCallback(() => { void run(); }, { timeout: 2000 })
      : window.setTimeout(() => { void run(); }, 600);
    return () => {
      cancelled = true;
      if (idle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [jobs, prefetch]);
  return null;
}

export function VideoCard({ job, creator, hosted, onOpen, onIntent, selected }: {
  job: LocalJob; creator?: string; hosted?: boolean; onOpen?: () => void; onIntent?: () => void; selected?: boolean;
}) {
  const id = encodeURIComponent(job.id);
  const cover = localVideoCover(job);
  const count = hosted ? job.clipCount : job.clips.length;
  const meta = [creator, count === undefined ? undefined : `${count} ${count === 1 ? "clip" : "clips"}`];
  if (job.created) meta.push(new Date(job.created * 1000).toLocaleDateString("sv-SE").replaceAll("-", "."));
  const hostedStatus = job.hostedStatus;
  const badge = hostedStatus === "done" ? "Ready" : hostedStatus === "failed" ? "Failed"
    : hostedStatus === "cancelled" ? "Cancelled" : job.cancelRequested ? "Stopping"
    : hostedStatus === "queued" ? "Queued" : "Processing";
  const body = (
    <>
      <span className="saved-video-cover">
        {cover ? <img src={cover} alt="" loading="lazy" /> : <Film size={26} aria-hidden="true" />}
        {!!job.duration && <span>{formatTime(job.duration)}</span>}
        {hosted && <span className={`studio-video-status studio-video-status--${hostedStatus}`}>{badge}</span>}
      </span>
      <span className="saved-video-text">
        <strong>{localVideoTitle(job)}</strong>
        {meta.some(Boolean) && <small>{meta.filter(Boolean).join(" · ")}</small>}
        {job.status !== "done" && <small>{job.stage || (isMaking(job) ? "Being made" : "Stopped")}</small>}
      </span>
    </>
  );
  const prefetch = job.status === "done" ? onIntent : undefined;
  if (onOpen) return <button type="button" className={`saved-video-card ${hosted ? "studio-video-card " : ""}w-full text-left aria-pressed:border-[var(--orange)]`}
    aria-pressed={selected} onPointerEnter={prefetch} onFocus={prefetch} onClick={onOpen}>{body}</button>;
  if (hosted) return <Link className="saved-video-card studio-video-card" href={`/videos/?job=${id}`} onPointerEnter={prefetch} onFocus={prefetch}>{body}</Link>;
  return job.status === "done"
    ? <Link className="saved-video-card" href={`/project/?localJob=${id}`}>{body}</Link>
    : <a className="saved-video-card" href={`${studio}/videos/${id}`}>{body}</a>;
}
