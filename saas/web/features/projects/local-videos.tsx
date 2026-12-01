"use client";

import { ArrowDownWideNarrow, Film, Filter, LayoutGrid, List } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { formatTime, localVideoCover, localVideoTitle, type LocalJob } from "./local-project";

const studio = "http://127.0.0.1:8768/app";
const preferenceKey = "xoclip.videoLibrary";
const sorts = [
  ["new", "Newest first"], ["old", "Oldest first"], ["clips", "Most clips"],
  ["longest", "Longest"], ["title", "Title A–Z"],
] as const;
type Sort = typeof sorts[number][0];
const defaultFilters = { creator: "", age: "", clips: "", state: "" };
const defaults = { layout: "grid" as "grid" | "list", filters: defaultFilters, sort: "new" as Sort };

type Creator = { id: string; name: string };
type Preferences = typeof defaults;

function isMaking(job: LocalJob) {
  return ["queued", "running", "live"].includes(job.status);
}

function visibleVideos(jobs: LocalJob[], { filters, sort }: Preferences, now: number) {
  const compare: Record<Sort, (a: LocalJob, b: LocalJob) => number> = {
    new: (a, b) => (b.created ?? 0) - (a.created ?? 0),
    old: (a, b) => (a.created ?? 0) - (b.created ?? 0),
    clips: (a, b) => b.clips.length - a.clips.length,
    longest: (a, b) => (b.duration ?? 0) - (a.duration ?? 0),
    title: (a, b) => localVideoTitle(a).localeCompare(localVideoTitle(b), undefined, { numeric: true }),
  };
  return jobs.filter((job) => {
    if (filters.creator && job.creator !== filters.creator) return false;
    if (filters.age && now - (job.created ?? 0) > Number(filters.age) * 86400) return false;
    if (filters.clips === "has" && !job.clips.length) return false;
    if (filters.clips === "none" && job.clips.length) return false;
    if (filters.state === "made" && job.status !== "done") return false;
    if (filters.state === "making" && !isMaking(job)) return false;
    if (filters.state === "stopped" && job.status !== "error") return false;
    return true;
  }).sort(compare[sort]);
}

export function LocalVideos() {
  const [preferences, setPreferences] = useState(defaults);
  const [panel, setPanel] = useState<"filter" | "sort" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<{ jobs: LocalJob[]; creators: Creator[]; now: number } | null>();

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
    const controller = new AbortController();
    async function read<T>(path: string): Promise<T> {
      const response = await fetch(path, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("Unable to load videos");
      return response.json();
    }
    Promise.all([read<LocalJob[]>("/api/jobs"), read<Creator[]>("/api/creators")]).then(
      ([jobs, creators]) => {
        if (!controller.signal.aborted) setData({ jobs, creators, now: Date.now() / 1000 });
      },
      () => {
        if (!controller.signal.aborted) setData(null);
      },
    );
    return () => controller.abort();
  }, [attempt]);

  function update(next: Preferences) {
    setPreferences(next);
    try { localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* Keep this choice in memory. */ }
  }

  const videos = data ? visibleVideos(data.jobs, preferences, data.now) : [];
  const activeFilters = Object.values(preferences.filters).filter(Boolean).length;
  const filterFields = [
    { key: "creator", label: "Creator", options: [["", "Anyone"], ...(data?.creators ?? []).map(({ id, name }) => [id, name])] },
    { key: "age", label: "Added", options: [["", "Any time"], ["7", "Last 7 days"], ["30", "Last 30 days"]] },
    { key: "clips", label: "Clips", options: [["", "Any"], ["has", "Has clips"], ["none", "No clips yet"]] },
    { key: "state", label: "State", options: [["", "Any"], ["made", "Made"], ["making", "Being made"], ["stopped", "Stopped"]] },
  ] as const;

  return (
    <section className="video-library">
      <div className="video-library-header">
        <h1>All videos</h1>
        <a className="back-link" href={studio + "/videos"}>Open full library</a>
      </div>
      <div className="video-library-tools">
        <div className="clip-switch" role="group" aria-label="Video layout">
          <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={preferences.layout === "grid"}
            onClick={() => update({ ...preferences, layout: "grid" })}><LayoutGrid size={16} aria-hidden="true" /></button>
          <button type="button" aria-label="List view" title="List view" aria-pressed={preferences.layout === "list"}
            onClick={() => update({ ...preferences, layout: "list" })}><List size={16} aria-hidden="true" /></button>
        </div>
        <span className="mr-auto text-sm">{data ? `${videos.length} ${videos.length === 1 ? "video" : "videos"}` : "Videos"}</span>
        <Button type="button" variant="secondary" aria-expanded={panel === "filter"} aria-controls="video-filters"
          onClick={() => setPanel(panel === "filter" ? null : "filter")}>
          <Filter size={15} aria-hidden="true" /> Filter{activeFilters > 0 && ` (${activeFilters})`}
        </Button>
        <Button type="button" variant="secondary" aria-expanded={panel === "sort"} aria-controls="video-sort"
          onClick={() => setPanel(panel === "sort" ? null : "sort")}>
          <ArrowDownWideNarrow size={15} aria-hidden="true" /> Sort
        </Button>
      </div>
      <div id="video-filters" hidden={panel !== "filter"} className="video-library-panel">
        <div className="video-filter-fields">
          {filterFields.map(({ key, label, options }) => (
            <label key={key}>{label}
              <select value={preferences.filters[key]} onChange={(event) => update({
                ...preferences, filters: { ...preferences.filters, [key]: event.target.value },
              })}>
                {options.map(([value, name]) => <option value={value} key={value}>{name}</option>)}
              </select>
            </label>
          ))}
        </div>
      </div>
      <div id="video-sort" hidden={panel !== "sort"} className="video-library-panel">
        <label>Sort by
          <select value={preferences.sort} onChange={(event) => update({ ...preferences, sort: event.target.value as Sort })}>
            {sorts.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {data === undefined && <p role="status">Loading videos…</p>}
      {data === null && <div className="empty">
        <p role="alert">Couldn’t load your videos.</p>
        <Button type="button" onClick={() => { setData(undefined); setAttempt(attempt + 1); }}>Try again</Button>
      </div>}
      {data && (videos.length ? (
        <ul className={preferences.layout === "grid" ? "saved-videos-grid" : "saved-videos-list"}>
          {videos.map((job) => <li key={job.id}><VideoCard job={job} creator={data.creators.find((item) => item.id === job.creator)?.name} /></li>)}
        </ul>
      ) : (
        <div className="empty">
          <Film size={25} aria-hidden="true" />
          <p>{activeFilters ? "Nothing matches those filters" : "No videos yet"}</p>
          {activeFilters
            ? <Button type="button" onClick={() => update({ ...preferences, filters: defaultFilters })}>Show everything</Button>
            : <a className={buttonClass()} href={studio}>Make clips</a>}
        </div>
      ))}
    </section>
  );
}

function VideoCard({ job, creator }: { job: LocalJob; creator?: string }) {
  const id = encodeURIComponent(job.id);
  const cover = localVideoCover(job);
  const meta = [creator, `${job.clips.length} ${job.clips.length === 1 ? "clip" : "clips"}`];
  if (job.created) meta.push(new Date(job.created * 1000).toLocaleDateString("sv-SE").replaceAll("-", "."));
  const body = (
    <>
      <span className="saved-video-cover">
        {cover ? <img src={cover} alt="" loading="lazy" /> : <Film size={26} aria-hidden="true" />}
        {!!job.duration && <span>{formatTime(job.duration)}</span>}
      </span>
      <span className="saved-video-text">
        <strong>{localVideoTitle(job)}</strong>
        <small>{meta.filter(Boolean).join(" · ")}</small>
        {job.status !== "done" && <small>{job.stage || (isMaking(job) ? "Being made" : "Stopped")}</small>}
      </span>
    </>
  );
  return job.status === "done"
    ? <Link className="saved-video-card" href={`/project/?localJob=${id}`}>{body}</Link>
    : <a className="saved-video-card" href={`${studio}/videos/${id}`}>{body}</a>;
}
