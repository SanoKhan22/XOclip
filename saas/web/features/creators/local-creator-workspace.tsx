"use client";

import { ArrowDownWideNarrow, Film, Filter, LayoutGrid, List } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { creatorScope } from "@/features/projects/local-composer-draft";
import { LinkComposer } from "@/features/projects/local-library";
import type { UploadLimits } from "@/features/projects/local-upload";
import type { LocalJob } from "@/features/projects/local-project";
import { isMaking, VideoCard } from "@/features/projects/local-videos";
import { dashboardJob, useHostedLibrary } from "@/features/staging/hosted-library";
import { useHostedSession } from "@/features/staging/hosted-session";
import { HostedComposer, useHostedDashboard } from "@/features/staging/hosted-dashboard";
import { TwitchChannelSetup } from "./twitch-channel";
import { CreatorLive } from "./local-creator-live";
import { CreatorActivity, CreatorSetup } from "./local-creator-setup";
import { CreatorAvatar, creatorStatus, useLocalCreators } from "./local-creators";

const tabs = [["clips", "Clips"], ["setup", "Setup"], ["activity", "Activity"], ["live", "Live"]] as const;
const sorts = [["new", "Newest first"], ["old", "Oldest first"], ["clips", "Most clips"], ["longest", "Longest"], ["title", "Title A–Z"]] as const;
type Sort = typeof sorts[number][0];
const defaultFilters = { age: "", clips: "", state: "" };
const defaults = { layout: "grid" as "grid" | "list", filters: defaultFilters, sort: "new" as Sort };
type Preferences = typeof defaults;

// On a creator's page the list is already that creator's, so the creator filter is not offered here.
function visibleJobs(jobs: LocalJob[], { filters, sort }: Preferences, now: number) {
  const compare: Record<Sort, (a: LocalJob, b: LocalJob) => number> = {
    new: (a, b) => (b.created ?? 0) - (a.created ?? 0),
    old: (a, b) => (a.created ?? 0) - (b.created ?? 0),
    clips: (a, b) => (b.clipCount ?? b.clips.length) - (a.clipCount ?? a.clips.length),
    longest: (a, b) => (b.duration ?? 0) - (a.duration ?? 0),
    title: (a, b) => (a.title || a.source?.name || "").localeCompare(b.title || b.source?.name || "", undefined, { numeric: true }),
  };
  return jobs.filter((job) => {
    if (filters.age && now - (job.created ?? 0) > Number(filters.age) * 86400) return false;
    const count = job.clipCount ?? job.clips.length;
    if (filters.clips === "has" && !count) return false;
    if (filters.clips === "none" && count) return false;
    if (filters.state === "made" && job.status !== "done") return false;
    if (filters.state === "making" && !isMaking(job)) return false;
    if (filters.state === "stopped" && job.status !== "error") return false;
    return true;
  }).sort(compare[sort]);
}

// undefined = still loading, null = the request failed, array = the saved videos
type Loaded<T> = T | null | undefined;

export function LocalCreatorWorkspace() {
  const params = useSearchParams();
  const id = params.get("id");
  const section = tabs.find(([key]) => params.get("tab") === key)?.[0] ?? "clips";
  const { creators, failed, reload, hosted, signedOut, saveDefaults, openNew } = useLocalCreators();
  const creator = creators?.find((item) => item.id === id);
  const showCloudActivity = Boolean(hosted && creator && section === "activity");
  const account = useHostedSession(showCloudActivity, `/creators/?id=${encodeURIComponent(id ?? "")}&tab=activity`);
  const activityFeed = useHostedLibrary(account.token, account.user, showCloudActivity, creator?.id);
  const [videos, setVideos] = useState<Loaded<LocalJob[]>>();
  const [limits, setLimits] = useState<Loaded<UploadLimits>>();
  const [attempt, setAttempt] = useState(0);
  const [preferences, setPreferences] = useState(defaults);
  const [panel, setPanel] = useState<"filter" | "sort" | null>(null);
  const preferenceKey = id ? `xoclip.creatorClips.${id}` : "";
  const [liveJob, setLiveJob] = useState<LocalJob>();

  useEffect(() => {
    if (!creator || hosted) return;
    const controller = new AbortController();
    async function read<T>(path: string): Promise<T> {
      const response = await fetch(path, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("Unable to load creator clips");
      return response.json();
    }
    Promise.all([read<LocalJob[]>("/api/jobs"), read<UploadLimits>("/api/status")]).then(
      ([jobs, status]) => {
        if (!controller.signal.aborted) { setVideos(jobs); setLimits(status); }
      },
      () => { if (!controller.signal.aborted) { setVideos(null); setLimits(null); } },
    );
    return () => controller.abort();
  }, [creator, section, attempt, hosted]);

  useEffect(() => {
    setPreferences(defaults);
    setPanel(null);
    if (!preferenceKey) return;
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
  }, [preferenceKey]);

  // A running recording is published on the creator as `live_job`. Keeping the job fresh is what makes the
  // meters, AI decisions and transcript move, so it polls only while a recording is actually running.
  const liveId = creator?.live_job ?? undefined;
  useEffect(() => {
    if (!liveId) { setLiveJob(undefined); return; }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (!document.hidden) {
        try {
          const response = await fetch(`/api/jobs/${encodeURIComponent(liveId!)}`, { cache: "no-store", signal: controller.signal });
          if (response.ok && !controller.signal.aborted) setLiveJob(await response.json());
        } catch { /* Keep showing the last state; the recording may just have ended. */ }
      }
      if (!controller.signal.aborted) timer = setTimeout(read, 2500);
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [liveId]);

  const hasActiveJobs = videos?.some(isMaking) ?? false;
  useEffect(() => {
    if (!hasActiveJobs || !creator) return;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      try {
        const response = await fetch("/api/jobs", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) return;
        const jobs: LocalJob[] = await response.json();
        if (!controller.signal.aborted) setVideos(jobs);
      } catch { /* Leave the last successful list visible. */ }
    }
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [hasActiveJobs, creator]);

  if (signedOut) return <p>Sign in to manage your creators.</p>;
  if (!creator) {
    if (!id && hosted && creators) return <section className="settings-panel"><h1>Creators</h1><p>Choose a profile in the sidebar or create one here.</p><Button type="button" className="mt-3" onClick={openNew}>New creator</Button></section>;
    if (failed) return <section className="settings-panel"><h1>Couldn’t load the creator workspace</h1>
      <Button type="button" className="mt-3" onClick={reload}>Try again</Button></section>;
    if (!creators) return <p role="status">Loading creator…</p>;
    return <section className="settings-panel"><h1>Creator not found</h1><p>Choose an existing workspace from the sidebar.</p></section>;
  }

  const mine = videos?.filter((video) => video.creator === creator.id);
  const count = mine?.length;
  const activity = hosted ? activityFeed.library?.rows.length : creator.log?.length;

  function update(next: Preferences) {
    setPreferences(next);
    if (preferenceKey) {
      try { localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* Keep this choice in memory. */ }
    }
  }

  return (
    <section className="creator-workspace">
      <div className="creator-workspace-header">
        <CreatorAvatar creator={creator} />
        <div><h1>{creator.name}</h1><p>{creatorStatus(creator)}</p></div>
      </div>
      <nav className="creator-workspace-tabs" aria-label="Creator sections">
        {tabs.map(([tab, title]) => {
          const total = tab === "clips" ? count : tab === "activity" ? activity : 0;
          const live = tab === "live" && creator.live_job;
          return <Link key={tab} href={`/creators/?id=${encodeURIComponent(creator.id)}&tab=${tab}`}
            aria-current={section === tab ? "page" : undefined}>{title}{total ? ` (${total > 99 ? "99+" : total})` : ""}{live ? " · recording" : ""}</Link>;
        })}
      </nav>
      {hosted && section === "clips" ? <HostedCreatorClips key={creator.id} creatorId={creator.id} preferences={preferences} update={update} panel={panel} setPanel={setPanel} /> : showCloudActivity ? (
        <>
          {activityFeed.error && <div role="alert">
            Couldn’t load creator activity. <Button type="button" onClick={activityFeed.library?.more
              ? () => void activityFeed.loadMore() : activityFeed.retry}>Try again</Button>
          </div>}
          {activityFeed.library ? <CreatorActivity creator={creator} jobs={activityFeed.library.rows} />
            : !activityFeed.error && <p role="status">Loading creator activity…</p>}
          {activityFeed.library?.more && !activityFeed.error && <Button type="button" className="mt-3"
            disabled={activityFeed.loadingMore} onClick={() => void activityFeed.loadMore()}>
            {activityFeed.loadingMore ? "Loading…" : "Load older activity"}
          </Button>}
        </>
      ) : hosted && section === "live" ? (
        <p className="settings-note">Live recording is not connected for cloud creators yet.</p>
      ) : section === "clips" ? (
        <CreatorClips videos={mine} loading={videos === undefined} failures={videos === null} limits={limits}
          creator={creator.id} preferences={preferences} update={update} panel={panel} setPanel={setPanel}
          retry={() => { setVideos(undefined); setLimits(undefined); setAttempt(attempt + 1); }} />
      ) : section === "setup" ? (
        <>
          {hosted && <TwitchChannelSetup key={creator.id} creatorId={creator.id} linked={creator.twitchChannel} />}
          <CreatorSetup creator={creator} styles={hosted ? { bounce: "Bounce", hype: "Hype", clean: "Clean" } : limits?.styles ?? {}}
            layouts={hosted ? { blur: "Blurred fill", zoom: "Zoom", crop: "Centre crop", gameplay: "Gameplay + facecam" } : limits?.layouts ?? {}}
            saveCloud={saveDefaults ? defaults => saveDefaults(creator.id, defaults) : undefined}
            onSaved={() => { reload(); setAttempt(attempt + 1); }}
            onDeleted={() => { reload(); window.location.assign("/"); }} />
        </>
      ) : section === "live" ? (
        <CreatorLive creator={creator} job={liveJob}
          onJob={(next) => { setLiveJob(next); reload(); }} />
      ) : (
        <CreatorActivity creator={creator} />
      )}
    </section>
  );
}

type CreatorLibraryView = {
  preferences: Preferences;
  update: (next: Preferences) => void;
  panel: "filter" | "sort" | null;
  setPanel: (panel: "filter" | "sort" | null) => void;
};

function HostedCreatorClips({ creatorId, ...view }: CreatorLibraryView & { creatorId: string }) {
  const data = useHostedDashboard(true, `/creators/?id=${encodeURIComponent(creatorId)}`, true, creatorId);
  const scope = creatorScope(creatorId);
  return (
    <CreatorClips {...view} creator={creatorId} hosted prefetchDetail={data.prefetchDetail}
      composer={<HostedComposer data={data} scope={scope} lockedCreator={creatorId} />}
      videos={data.library?.rows.map(row => dashboardJob(row, row.filename))}
      loading={!data.library && !data.libraryError} failures={Boolean(data.libraryError)} retry={data.retry}
      older={data.library?.more && <Button type="button" disabled={data.loadingMore}
        onClick={() => void data.loadMore()}>{data.loadingMore ? "Loading…" : "Load older videos"}</Button>} />
  );
}

function CreatorClips({ creator, videos, loading, failures, limits, preferences, update, panel, setPanel, retry, hosted, composer, older, prefetchDetail }: CreatorLibraryView & {
  creator: string;
  videos?: LocalJob[];
  loading: boolean;
  failures: boolean;
  limits?: Loaded<UploadLimits>;
  hosted?: boolean;
  prefetchDetail?: (id: string) => Promise<unknown>;
  composer?: ReactNode;
  older?: ReactNode;
  retry: () => void;
}) {
  const now = Math.floor(Date.now() / 1000);
  const list = videos ? visibleJobs(videos, preferences, now) : [];
  const activeFilters = Object.values(preferences.filters).filter(Boolean).length;
  const filterFields = [
    { key: "age", label: "Added", options: [["", "Any time"], ["7", "Last 7 days"], ["30", "Last 30 days"]] },
    { key: "clips", label: "Clips", options: [["", "Any"], ["has", "Has clips"], ["none", "No clips yet"]] },
    { key: "state", label: "State", options: [["", "Any"], ["made", "Made"], ["making", "Being made"], ["stopped", "Stopped"]] },
  ] as const;

  return (
    <>
      {composer ?? (limits ? <LinkComposer scope={creatorScope(creator)} limits={limits} lockedCreator={creator}
        onBatchQueued={() => { window.scrollTo({ top: 0 }); }} /> :
        limits === null ? <div className="empty">
          <p role="alert">Couldn’t load the clip composer.</p>
          <Button type="button" onClick={retry}>Try again</Button>
        </div> : <p role="status">Loading clip composer…</p>)}
      <div className="video-library-tools">
        <div className="clip-switch" role="group" aria-label="Video layout">
          <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={preferences.layout === "grid"}
            onClick={() => update({ ...preferences, layout: "grid" })}><LayoutGrid size={16} aria-hidden="true" /></button>
          <button type="button" aria-label="List view" title="List view" aria-pressed={preferences.layout === "list"}
            onClick={() => update({ ...preferences, layout: "list" })}><List size={16} aria-hidden="true" /></button>
        </div>
        <span className="mr-auto text-sm">{videos ? `${list.length} ${list.length === 1 ? "video" : "videos"}` : "Videos"}</span>
        <Button type="button" variant="secondary" aria-expanded={panel === "filter"} aria-controls="creator-filters"
          onClick={() => setPanel(panel === "filter" ? null : "filter")}>
          <Filter size={15} aria-hidden="true" /> Filter{activeFilters > 0 && ` (${activeFilters})`}
        </Button>
        <Button type="button" variant="secondary" aria-expanded={panel === "sort"} aria-controls="creator-sort"
          onClick={() => setPanel(panel === "sort" ? null : "sort")}>
          <ArrowDownWideNarrow size={15} aria-hidden="true" /> Sort
        </Button>
      </div>
      <div id="creator-filters" hidden={panel !== "filter"} className="video-library-panel">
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
      <div id="creator-sort" hidden={panel !== "sort"} className="video-library-panel">
        <label>Sort by
          <select value={preferences.sort} onChange={(event) => update({ ...preferences, sort: event.target.value as Sort })}>
            {sorts.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {loading && <p role="status">Loading clips…</p>}
      {failures && <div className="empty">
        <p role="alert">Couldn’t load this creator’s videos.</p>
        <Button type="button" onClick={retry}>Try again</Button>
      </div>}
      {videos && (list.length ? (
        <ul className={preferences.layout === "grid" ? "saved-videos-grid" : "saved-videos-list"}>
          {list.map((job) => <li key={job.id}><VideoCard job={job} hosted={hosted} onIntent={prefetchDetail ? () => { void prefetchDetail(job.id); } : undefined} /></li>)}
        </ul>
      ) : (
        <div className="empty">
          <Film size={25} aria-hidden="true" />
          <p>{activeFilters ? "Nothing matches those filters" : "No clips for this creator yet"}</p>
          {activeFilters
            ? <Button type="button" onClick={() => update({ ...preferences, filters: defaultFilters })}>Show everything</Button>
            : <p>{hosted ? "Upload a video above to start making clips for this creator." : "Paste a link to one of their videos above, or start recording their stream."}</p>}
        </div>
      ))}
      {older}
    </>
  );
}
