"use client";

import { PostQueue, type Post } from "@/features/queue/post-queue";
import { ArrowRight, Clock, Radio, Scissors, Send } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { creatorHref, useLocalCreators } from "@/features/creators/local-creators";
import { LinkComposer } from "@/features/projects/local-library";
import { HostedIntake } from "@/features/projects/hosted-intake";
import { HostedComposer, useHostedDashboard } from "@/features/staging/hosted-dashboard";
import { dashboardJob } from "@/features/staging/hosted-library";
import { PrefetchCompleted, VideoCard } from "@/features/projects/local-videos";
import type { UploadLimits } from "@/features/projects/local-upload";

const studio = "http://127.0.0.1:8768/app";

type Overview = {
  recording: number;
  creators: {
    id: string;
    name: string;
    state: string;
    clips_today: number;
    posted_today: number;
    queued: number;
    failed: number;
    views: number;
    earnings: number;
  }[];
  daily: { day: string; clips: number; posted: number }[];
  paused?: boolean;
  posts?: Post[];
};

type StudioStatus = UploadLimits & {
  ai: { ready: boolean; provider?: string; model?: string; today_calls: number; today_tokens: number };
  user?: { is_admin: boolean };
};

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Unable to load Home");
  return response.json();
}

export function DashboardHome({ hosted = false }: { hosted?: boolean }) {
  const cloud = useHostedDashboard(hosted, "/");
  const router = useRouter();
  const [composer, setComposer] = useState<UploadLimits | null>();
  const [composerAttempt, setComposerAttempt] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<{ activity: Overview; status: StudioStatus } | null>();
  const [queueBusy, setQueueBusy] = useState(false);

  async function queueAction(path: string, payload?: object, method: "PUT" | "POST" = "POST") {
    setQueueBusy(true);
    try {
      const response = await fetch(path, {
        method,
        headers: payload ? { "Content-Type": "application/json" } : undefined,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t change the queue.");
      }
      // Reload the whole picture, so the tile counts move with the table.
      const [activity, status] = await Promise.all([read<Overview>("/api/overview", new AbortController().signal),
        read<StudioStatus>("/api/status", new AbortController().signal)]);
      setData({ activity, status });
    } catch {
      setAttempt(attempt + 1);
    } finally {
      setQueueBusy(false);
    }
  }

  useEffect(() => {
    if (hosted) return;
    const controller = new AbortController();
    Promise.all([read<Overview>("/api/overview", controller.signal), read<StudioStatus>("/api/status", controller.signal)])
      .then(([activity, status]) => {
        if (!controller.signal.aborted) setData({ activity, status });
      }, () => {
        if (!controller.signal.aborted) setData(null);
      });
    return () => controller.abort();
  }, [attempt, hosted]);

  useEffect(() => {
    if (hosted) return;
    const controller = new AbortController();
    const signal = controller.signal;
    read<UploadLimits>("/api/status", signal)
      .then((limits) => {
        if (!signal.aborted) setComposer(limits);
      }, () => {
        if (!signal.aborted) setComposer(null);
      });
    return () => controller.abort();
  }, [composerAttempt, hosted]);

  return (
    <div className={hosted ? "creator-home studio-surface studio-home" : "creator-home"}>
      <section className="home-composer">
        <h1>What do you want to clip today?</h1>
        <p>{hosted ? "Turn a recording into captioned shorts." : "Paste a link or drop in videos. You get captioned shorts back."}</p>
        {hosted && cloud.user && <HostedIntake endpoint={cloud.endpoint} token={cloud.token}
          workspaceId={cloud.workspaceId ?? ""}
          onQueued={(jobId) => router.push(`/videos/?job=${encodeURIComponent(jobId)}`)} />}
        {hosted ? <HostedComposer data={cloud} scope="home" onQueued={(job) => {
          router.push(`/videos/?job=${encodeURIComponent(job.id)}`);
        }} /> : composer ? <LinkComposer scope="home" limits={composer} onBatchQueued={(creator) => {
          // A submission filed under a creator opens that creator's Clips, which is now a Next.js page.
          if (creator) router.push(creatorHref(creator));
          else router.push("/videos/");
        }} /> : composer === null ? (
          <div className="home-composer-actions">
            <p role="alert">Couldn’t load the clip composer.</p>
            <Button type="button" onClick={() => { setComposer(undefined); setComposerAttempt(composerAttempt + 1); }}>Reload composer</Button>
          </div>
        ) : <p role="status">Loading clip composer…</p>}
      </section>
      {hosted && (
        <section className="home-card space-y-3" aria-labelledby="recent-clip-jobs">
          <div className="card-head"><h2 id="recent-clip-jobs">Recent jobs</h2><Link className="back-link" href="/videos/">View all videos</Link></div>
          {cloud.library?.rows.length ? <ul className="saved-videos-grid">{cloud.library.rows.slice(0, 3).map((row) => (
            <li key={row.id}><VideoCard job={dashboardJob(row, row.filename)} hosted onIntent={() => { void cloud.prefetchDetail(row.id); }} /></li>
          ))}{hosted && <PrefetchCompleted jobs={cloud.library.rows.slice(0, 3).map((row) => dashboardJob(row, row.filename))} prefetch={cloud.prefetchDetail} />}</ul> : cloud.library ? <p>Your videos will appear here after you make clips.</p>
            : !cloud.user ? <p>Sign in to see your videos.</p>
            : !cloud.libraryError && <p role="status">Loading recent jobs…</p>}
        </section>
      )}
      {!hosted && data === undefined && <p role="status">Loading Home…</p>}
      {!hosted && data === null && (
        <section className="home-card">
          <p role="alert">Couldn’t load your activity and AI usage.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" onClick={() => { setData(undefined); setAttempt(attempt + 1); }}>Try again</Button>
            <a className={buttonClass("secondary")} href={studio}>Open full dashboard</a>
          </div>
        </section>
      )}
      {data && <HomeActivity {...data} queueBusy={queueBusy} queueAction={queueAction} />}
    </div>
  );
}

function HomeActivity({ activity, status, queueBusy, queueAction }: {
  activity: Overview;
  status: StudioStatus;
  queueBusy: boolean;
  queueAction: (path: string, payload?: object, method?: "PUT" | "POST") => Promise<void>;
}) {
  const { openNew } = useLocalCreators();
  const sum = (key: "clips_today" | "posted_today" | "queued" | "failed" | "views" | "earnings") =>
    activity.creators.reduce((total, creator) => total + creator[key], 0);
  const clips = activity.daily.reduce((total, day) => total + day.clips, 0);
  const posted = activity.daily.reduce((total, day) => total + day.posted, 0);
  const peak = Math.max(1, ...activity.daily.map((day) => Math.max(day.clips, day.posted)));
  const failed = sum("failed");
  const tiles = [
    { icon: Radio, label: "Recording now", count: activity.recording },
    { icon: Scissors, label: "Clips today", count: sum("clips_today") },
    { icon: Send, label: "Posted today", count: sum("posted_today") },
    { icon: Clock, label: "Waiting to post", count: sum("queued") },
  ];
  const ai = status.ai;
  return (
    <>
      <dl className="home-tiles">
        {tiles.map(({ icon: Icon, label, count }) => (
          <div className="home-card home-tile" key={label}>
            <Icon size={16} aria-hidden="true" />
            <dt>{label}{label === "Waiting to post" && failed > 0 && ` · ${failed} failed`}</dt>
            <dd>{count}</dd>
          </div>
        ))}
      </dl>
      <div className="home-panels">
        <section className="home-card">
          <div className="activity-header">
            <div><h2>Activity</h2><p>Last 14 days</p></div>
            <dl className="activity-totals">
              <div><dt>Clips made</dt><dd>{clips}</dd></div>
              <div><dt>Posted</dt><dd>{posted}</dd></div>
              <div><dt>Views</dt><dd>{sum("views").toLocaleString()}</dd></div>
              <div><dt>Est. earnings</dt><dd>${sum("earnings").toFixed(2)}</dd></div>
            </dl>
          </div>
          <div className="activity-legend"><span>Clips made</span><span>Posted</span></div>
          <div className="activity-chart" role="img" aria-label="Daily clips made and posts in the last 14 days">
            {activity.daily.map((day) => (
              <div key={day.day} title={`${day.day}: ${day.clips} clips made, ${day.posted} posted`}>
                <i style={{ height: `${day.clips / peak * 100}%` }} />
                <i style={{ height: `${day.posted / peak * 100}%` }} />
              </div>
            ))}
          </div>
          <ol className="sr-only" aria-label="Activity by day">
            {activity.daily.map((day) => <li key={day.day}>{day.day}, {day.clips} clips made, {day.posted} posted</li>)}
          </ol>
          <div className="activity-dates"><span>{activity.daily[0]?.day}</span><span>Today</span></div>
        </section>
        <section className="home-card home-ai">
          <h2>AI</h2>
          <strong>{ai.ready ? ai.provider || "Ready" : "Not set up"}</strong>
          <p>{ai.ready ? ai.model : "Clips are picked by loudness until an AI key is added."}</p>
          <dl>
            <div><dt>AI calls today</dt><dd>{ai.today_calls.toLocaleString()}</dd></div>
            <div><dt>Tokens today</dt><dd>{ai.today_tokens.toLocaleString()}</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2">
            {!ai.ready && status.user?.is_admin && <Link className={buttonClass()} href="/settings/ai/">Add AI key</Link>}
            <Link className={buttonClass("quiet", "px-0")} href="/usage/">View usage <ArrowRight size={16} aria-hidden="true" /></Link>
          </div>
        </section>
      </div>
      <div className="home-panels">
        <section className="home-card">
          <h2>Creators</h2>
          {activity.creators.length ? <ul className="my-2 space-y-2">
            {activity.creators.map((creator) => (
              <li key={creator.id}><Link className="underline" href={creatorHref(creator.id)}>{creator.name}</Link> · {creator.state}</li>
            ))}
          </ul> : <p>No creators yet</p>}
          <Button type="button" variant="quiet" className="px-0" onClick={openNew}>New creator <ArrowRight size={16} aria-hidden="true" /></Button>
        </section>
        <PostQueue posts={activity.posts ?? []} paused={Boolean(activity.paused)} busy={queueBusy}
          onPause={(next) => void queueAction("/api/settings", { paused: next }, "PUT")}
          onCancel={(id) => void queueAction(`/api/posts/${encodeURIComponent(id)}/cancel`)}
          onRetry={(id) => void queueAction(`/api/posts/${encodeURIComponent(id)}/retry`)} />
      </div>
    </>
  );
}
