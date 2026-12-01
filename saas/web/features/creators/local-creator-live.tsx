"use client";

import { Radio, Scissors, Square, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { localVideoTitle, type LocalJob } from "@/features/projects/local-project";
import type { LocalCreator } from "./local-creators";
import {
  everyOptions, isNumericHost, liveFor, liveStreams, playerSrc, recordedFor, sparkHeights, type LiveProfile,
} from "./live-stream";
import { platforms, type Platform } from "./platforms";

// What `job.live` publishes while a recording runs. See the job.update(...) call in studio/live.py.
type LiveState = {
  elapsed?: number;
  buffer_sec?: number;
  lines?: string[];
  level?: number[];
  chat?: number[] | null;
  checks?: number;
  skipped?: number;
  rejected?: number;
  verdicts?: { t: number; transcript?: number; reaction?: number; result: string }[];
  every_min?: number;
  pending_clips?: number;
};

type LiveJob = LocalJob & { live?: LiveState; kind?: string };

export function CreatorLive({ creator, job, onJob }: {
  creator: LocalCreator;
  // The recording running for this creator, if there is one.
  job?: LiveJob;
  onJob: (job: LiveJob | undefined) => void;
}) {
  const streams = liveStreams(creator);
  const host = typeof window === "undefined" ? "127.0.0.1" : window.location.hostname;
  // Which live platform is being watched. It stays put while that platform is still on air, as in the built-in
  // page, so a refresh never throws the player back to another channel.
  const [picked, setPicked] = useState<string>();
  const chosen = streams.find(([platform]) => platform === picked) ?? streams[0];
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [clipping, setClipping] = useState(false);

  if (!streams.length && !job) {
    return <div className="empty">
      <Radio size={25} aria-hidden="true" />
      <b>Not live right now</b>
      {Object.keys(creator.channels ?? {}).length
        ? <p>{creator.name} isn’t streaming at the moment. This page switches to their stream as soon as they go live{creator.auto_watch ? ", and XOclip records it by itself" : ""}.</p>
        : <p>Connect one of their channels in Setup, then come back when they are live.</p>}
    </div>;
  }

  async function startRecording(url?: string) {
    setStarting(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/creators/${encodeURIComponent(creator.id)}/live`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(url ? { channel: url } : {}),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t start recording.");
      onJob(result as LiveJob);
      setNotice("Recording started. Clips appear below as they’re made.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t start recording.");
    } finally {
      setStarting(false);
    }
  }

  async function stopRecording() {
    if (!job) return;
    // The built-in page says exactly this before stopping: finished clips are kept, the rest of the buffer goes.
    if (!window.confirm("Stop recording?\n\nClips already made are kept. The rest of the buffer is cleared.")) return;
    setStopping(true);
    setError("");
    const stopped = job;
    onJob(undefined);   // the page reacts at once, like the built-in one
    try {
      const response = await fetch(`/api/live/${encodeURIComponent(stopped.id)}/stop`, { method: "POST" });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t stop the recording.");
      }
      setNotice("Recording stopped. Clips already made are kept.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t stop the recording.");
    } finally {
      setStopping(false);
    }
  }

  async function clipNow(seconds: number) {
    if (!job) return;
    setClipping(true);
    setError("");
    try {
      const response = await fetch(`/api/live/${encodeURIComponent(job.id)}/clip`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seconds }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t clip that.");
      setNotice(`Clipping the last ${seconds} seconds…`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t clip that.");
    } finally {
      setClipping(false);
    }
  }

  return (
    <div className="creator-live">
      {error && <p role="alert" className="settings-note"><TriangleAlert size={15} aria-hidden="true" /> {error}</p>}
      {notice && !error && <p role="status" className="settings-note">{notice}</p>}

      {chosen && (
        <StreamPanel
          platform={chosen[0] as Platform}
          profile={chosen[1]}
          creatorName={creator.name}
          host={host}
          others={streams.map(([platform]) => platform)}
          onPick={setPicked}
          recording={Boolean(job)}
          starting={starting}
          stopping={stopping}
          onStart={() => void startRecording(chosen[1].channel)}
          onStop={() => void stopRecording()}
        />
      )}

      {job && (
        <LiveStats job={job} creator={creator} clipping={clipping}
          onClip={(seconds) => void clipNow(seconds)} onStop={() => void stopRecording()} stopping={stopping} />
      )}

      {job && job.clips.length > 0 && (
        <section className="home-card">
          <h2>Clips so far</h2>
          <p className="settings-help">Kept from this recording, newest first.</p>
          <ul className="saved-videos-grid">
            {[...job.clips].reverse().map((clip) => (
              <li key={clip.id}>
                <a className="saved-video-card" href={`/project/?localJob=${encodeURIComponent(job.id)}&clip=${encodeURIComponent(clip.id)}`}>
                  <span className="saved-video-cover">
                    {clip.status === "done" && clip.cover
                      ? <img src={`/media/${encodeURIComponent(job.id)}/${encodeURIComponent(clip.cover)}?v=${encodeURIComponent(clip.version)}`} alt="" loading="lazy" />
                      : <Scissors size={24} aria-hidden="true" />}
                    {clip.start !== undefined && clip.end !== undefined && <span>{recordedFor(clip.end - clip.start)}</span>}
                  </span>
                  <span className="saved-video-text">
                    <strong>{clip.title || clip.hook || "Untitled clip"}</strong>
                    <small>{clip.status === "done" ? "Ready" : clip.status === "error" ? "Could not be made" : "Being made"}</small>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {job === undefined && <p className="sr-only" role="status">No recording is running.</p>}
    </div>
  );
}

function StreamPanel({ platform, profile, creatorName, host, others, onPick, recording, starting, stopping, onStart, onStop }: {
  platform: Platform;
  profile: LiveProfile;
  creatorName: string;
  host: string;
  others: string[];
  onPick: (platform: string) => void;
  recording: boolean;
  starting: boolean;
  stopping: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const info = platforms[platform];
  const src = playerSrc(platform, profile.embed ?? "", host);
  // Twitch will not play inside a page served from a bare address like 127.0.0.1. Say why, and offer the link.
  const blocked = platform === "twitch" && isNumericHost(host);
  const stats: [string, string][] = [];
  if (profile.viewers != null) stats.push([String(profile.viewers), "watching"]);
  if (profile.started) stats.push([liveFor(profile.started), "live for"]);
  if (profile.followers) {
    const [count, ...rest] = profile.followers.split(" ");
    stats.push([count, rest.join(" ")]);
  }

  return (
    <section className="live-stream">
      <div className="live-player">
        {blocked ? (
          <div className="live-noembed">
            <PlatformBadge platform={platform} />
            <b>Twitch only plays inside sites with a web address</b>
            <span>It will play here once XOclip is on its domain, or open XOclip at localhost instead of {host}.</span>
            <a className="back-link" href={profile.channel} target="_blank" rel="noopener">Watch on Twitch</a>
          </div>
        ) : src ? (
          <iframe src={src} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen title={`${info.name} live stream`} />
        ) : null}
      </div>
      <div className="live-info">
        <div className="live-head">
          <PlatformBadge platform={platform} />
          <span className="status-badge live"><i className="live-dot" aria-hidden="true" /> Live on {info.name}</span>
          {others.length > 1 && (
            <div className="live-switch" role="group" aria-label="Which live channel to watch">
              {others.map((other) => (
                <button key={other} type="button" aria-pressed={other === platform} title={`Watch on ${platforms[other as Platform]?.name ?? other}`}
                  onClick={() => onPick(other)}>
                  {platforms[other as Platform]?.name ?? other}
                </button>
              ))}
            </div>
          )}
        </div>
        <h2>{profile.title || "Live now"}</h2>
        <p className="settings-help">{profile.name || creatorName}</p>
        {!!stats.length && (
          <dl className="live-stats">
            {stats.map(([value, label]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
        )}
        <div className="live-cta">
          {recording ? (
            <>
              <Button type="button" className="account-danger" disabled={stopping} onClick={onStop}>
                <Square size={14} aria-hidden="true" /> {stopping ? "Stopping…" : "Stop recording"}
              </Button>
              <small>Recording now. Clips appear below as they’re made.</small>
            </>
          ) : (
            <>
              <Button type="button" disabled={starting} onClick={onStart}>
                <span className="live-dot" aria-hidden="true" /> {starting ? "Starting…" : "Record this stream"}
              </Button>
              <small>XOclip watches it and clips the best moments as they happen.</small>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function LiveStats({ job, creator, clipping, stopping, onClip, onStop }: {
  job: LiveJob;
  creator: LocalCreator;
  clipping: boolean;
  stopping: boolean;
  onClip: (seconds: number) => void;
  onStop: () => void;
}) {
  const live: LiveState = job.live ?? {};
  const [every, setEvery] = useState(live.every_min ?? creator.ai_every_min ?? 3);
  const [savingEvery, setSavingEvery] = useState(false);
  // Fresh numbers arrive with every job poll; keep the picker on the server's value unless it is being changed.
  useEffect(() => { if (!savingEvery && live.every_min) setEvery(live.every_min); }, [live.every_min, savingEvery]);

  async function changeEvery(value: number) {
    setEvery(value);
    setSavingEvery(true);
    try {
      await fetch(`/api/creators/${encodeURIComponent(creator.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ai_every_min: value }),
      });
    } finally { setSavingEvery(false); }
  }

  const level = live.level ?? [];
  const chat = live.chat ?? [];
  const verdicts = (live.verdicts ?? []).slice(0, 4);
  const chatPeak = Math.max(4, ...chat);

  return (
    <section className="home-card live-card" aria-label="Recording status">
      <div className="live-card-head">
        <div>
          <span className="status-badge live"><i className="live-dot" aria-hidden="true" /> Live</span>
          <h2>{localVideoTitle(job)}</h2>
          <p className="settings-help">{job.stage || "Recording"}{job.uploader ? ` · ${job.uploader}` : ""}</p>
        </div>
        <div className="live-actions">
          <Button type="button" disabled={clipping} onClick={() => onClip(30)}>
            <Scissors size={14} aria-hidden="true" /> Clip last 30s
          </Button>
          <Button type="button" variant="secondary" disabled={clipping} onClick={() => onClip(60)}>Last 60s</Button>
          <Button type="button" className="account-danger" disabled={stopping} onClick={onStop}>
            <Square size={14} aria-hidden="true" /> Stop
          </Button>
        </div>
      </div>

      <div className="live-stats-row">
        <div className="live-stat"><b>{recordedFor(live.elapsed ?? 0)}</b><span>Recorded</span></div>
        <div className="live-stat"><b>{Math.round((live.buffer_sec ?? 0) / 60)} min</b><span>Kept in buffer</span></div>
        <div className="live-stat">
          <label className="live-interval">AI checks every
            <select value={every} disabled={savingEvery} onChange={(event) => void changeEvery(Number(event.target.value))}>
              {everyOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        <div className="live-stat">
          <b>{live.checks ?? 0}</b>
          <span>AI calls{live.skipped ? ` · ${live.skipped} skipped` : ""}{live.rejected ? ` · ${live.rejected} turned down` : ""}</span>
        </div>
        <div className="live-stat"><b>{job.clips.length}</b><span>Clips so far</span></div>
        {!!live.pending_clips && <div className="live-stat"><b>{live.pending_clips}</b><span>Hand clip being prepared</span></div>}
      </div>

      <div className="live-meters">
        <div className="live-meter">
          <h3>Loudness, last minute</h3>
          <Spark values={sparkHeights(level, -55, -8)} label="Loudness in the last minute" />
        </div>
        {chat.length > 0 && (
          <div className="live-meter">
            <h3>Chat messages per second</h3>
            <Spark values={sparkHeights(chat, 0, chatPeak)} className="chat" label="Chat messages per second" />
          </div>
        )}
        <div className="live-meter">
          <h3>Latest AI decisions</h3>
          {verdicts.length ? (
            <ul className="live-verdicts">
              {verdicts.map((verdict, index) => (
                <li key={`${verdict.t}-${index}`}>
                  {recordedFor(verdict.t)}
                  {verdict.transcript != null && ` · words ${verdict.transcript}`}
                  {verdict.reaction != null && ` · reaction ${verdict.reaction}`}
                  {` · ${verdict.result}`}
                </li>
              ))}
            </ul>
          ) : <p className="settings-help">First check soon…</p>}
        </div>
        <div className="live-meter">
          <h3>What was just said</h3>
          {live.lines?.length
            ? <div className="live-said">{live.lines.map((line, index) => <p key={index}>{line}</p>)}</div>
            : <p className="settings-help">Listening…</p>}
        </div>
      </div>
      {job.error && <p role="alert" className="settings-note"><TriangleAlert size={15} aria-hidden="true" /> {job.error}</p>}
    </section>
  );
}

function Spark({ values, className, label }: { values: number[]; className?: string; label: string }) {
  if (!values.length) return <p className="settings-help">Waiting for the first samples…</p>;
  return <div className={`live-spark ${className ?? ""}`} role="img" aria-label={label}>
    {values.map((height, index) => <i key={index} style={{ height: `${height}%` }} />)}
  </div>;
}

function PlatformBadge({ platform }: { platform: Platform }) {
  const info = platforms[platform];
  if (!info) return null;
  return (
    <span className="channel-mark" style={{ background: info.color, color: info.ink }}>
      <svg viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: info.mark }} />
    </span>
  );
}
