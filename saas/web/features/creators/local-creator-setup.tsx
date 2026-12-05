"use client";

import { Check, Trash2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import type { RecentJob } from "@/features/staging/staging-client";
import type { LocalCreator } from "./local-creators";
import { compact, costHint, platformKeys, platforms, platformOf, when, type Platform } from "./platforms";

export type Account = { id: string; name: string; label: string; platform: string };

// The fields saved with Save changes. Channel edits and switches save on their own, as they do in
// the built-in Setup, so this list deliberately leaves those out.
const textFields = [
  "min_score", "live_per_hour", "min_len", "max_len", "max_clips", "buffer_min", "game",
  "post_min_score", "post_gap_min", "daily_cap", "rate_per_1k", "post_footer",
] as const;
const selectFields = ["ai_every_min", "decide_mode", "must_clip_min", "min_gap_min", "privacy", "style", "layout", "trigger_words"] as const;
const facecamFields = ["facecam_mode", "facecam_corner", "facecam_side", "facecam_ratio"] as const;
const switchFields = ["auto_watch", "captions", "autopost"] as const;

type Field = typeof textFields[number] | typeof selectFields[number] | typeof facecamFields[number] | typeof switchFields[number] | "accounts";
type Draft = Partial<Record<Field, string | boolean | number | string[]>>;

const everyOptions = [[1, "1 minute"], [2, "2 minutes"], [3, "3 minutes"], [5, "5 minutes"], [10, "10 minutes"]] as const;
const gapOptions = [[0, "Off"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"]] as const;

// What the form holds when nothing has been typed yet: the saved creator, reduced to the editable fields.
function fromCreator(creator: LocalCreator): Draft {
  const draft: Draft = { accounts: [...(creator.accounts ?? [])] };
  for (const key of textFields) {
    const value = creator[key];
    draft[key] = value === undefined || value === null ? "" : String(value);
  }
  for (const key of selectFields) {
    const value = creator[key];
    draft[key] = value === undefined || value === null ? "" : String(value);
  }
  for (const key of facecamFields) {
    const value = creator[key];
    draft[key] = value === undefined || value === null ? "" : String(value);
  }
  for (const key of switchFields) draft[key] = Boolean(creator[key]);
  return draft;
}

export function CreatorSetup({ creator, styles, layouts, onSaved, onDeleted, saveCloud }: {
  creator: LocalCreator;
  styles: Record<string, string>;
  layouts: Record<string, string>;
  onSaved: (creator: LocalCreator) => void;
  onDeleted: () => void;
  saveCloud?: (defaults: object) => Promise<LocalCreator>;
}) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [draft, setDraft] = useState<Draft>(() => fromCreator(creator));
  const [saved, setSaved] = useState<Draft>(() => fromCreator(creator));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [typedName, setTypedName] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [channelInputs, setChannelInputs] = useState<Partial<Record<Platform, string>>>({});

  useEffect(() => {
    if (saveCloud) return;
    const controller = new AbortController();
    fetch("/api/accounts", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (response.ok && !controller.signal.aborted) setAccounts(await response.json());
    }).catch(() => { if (!controller.signal.aborted) setAccounts([]); });
    return () => controller.abort();
  }, [saveCloud]);

  // A background refresh (the creator list polls live status) must not overwrite what is being typed.
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved]);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    if (dirtyRef.current) return;
    const next = fromCreator(creator);
    setDraft(next);
    setSaved(next);
  }, [creator]);

  const set = useCallback(<K extends Field>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  }, []);

  async function save(body: object, { quiet = false } = {}) {
    setBusy(true);
    setError("");
    if (!quiet) setNotice("");
    try {
      const result = saveCloud ? await saveCloud(body) : await saveLocal();
      onSaved(result);
      const next = fromCreator(result);
      setDraft(next);
      setSaved(next);
      if (!quiet) setNotice("Saved");
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t save these settings.");
      return false;
    } finally {
      setBusy(false);
    }

    async function saveLocal() {
      const response = await fetch(`/api/creators/${encodeURIComponent(creator.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t save these settings.");
      return result;
    }
  }

  // Channels save the moment they are connected, removed or chosen as the recording source.
  async function saveChannels(channels: Record<string, string>, main?: string) {
    const body: Record<string, unknown> = { channels };
    if (main) body.channel = main;
    else if (Object.keys(channels).length) body.channel = creator.channel && channels[platformOf(creator.channel)] === creator.channel
      ? creator.channel : Object.values(channels)[0];
    else body.channel = "";
    await save(body);
  }

  async function connect(platform: Platform) {
    const typed = (channelInputs[platform] ?? "").trim();
    if (!typed) { setError(`Paste their ${platforms[platform].name} channel link.`); return; }
    const url = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
    const found = platformOf(url);
    if (!found) { setError("Channel links must be from YouTube, Twitch or Kick."); return; }
    if (found !== platform) { setError(`That link isn’t a ${platforms[platform].name} channel.`); return; }
    setChannelInputs((current) => ({ ...current, [platform]: "" }));
    await saveChannels({ ...(creator.channels ?? {}), [platform]: url });
  }

  async function remove(platform: Platform) {
    const channels = { ...(creator.channels ?? {}) };
    delete channels[platform];
    await saveChannels(channels);
  }

  async function saveForm() {
    if (saveCloud) {
      await save({ captions: Boolean(draft.captions), style: draft.style, layout: draft.layout,
        min_len: Number(draft.min_len), max_len: Number(draft.max_len), max_clips: Number(draft.max_clips) });
      return;
    }
    const body: Record<string, unknown> = { accounts: Array.isArray(draft.accounts) ? draft.accounts : [] };
    // Text fields are numbers except the game and the post footer, which are free text.
    for (const key of textFields) {
      const value = draft[key];
      if (key === "game" || key === "post_footer") body[key] = value === undefined ? "" : String(value);
      else if (value !== "" && value !== undefined) body[key] = Number(value);
    }
    for (const key of selectFields) {
      const value = draft[key];
      if (key === "ai_every_min" || key === "must_clip_min" || key === "min_gap_min") {
        if (value !== "" && value !== undefined) body[key] = Number(value);
      } else body[key] = value === undefined ? "" : String(value);
    }
    for (const key of facecamFields) {
      const value = draft[key];
      if (value !== "" && value !== undefined) body[key] = key === "facecam_ratio" ? Number(value) : String(value);
    }
    await save(body);
  }

  async function removeCreator() {
    setDeleting(true);
    setError("");
    try {
      const response = await fetch(`/api/creators/${encodeURIComponent(creator.id)}`, { method: "DELETE" });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail
        : response.status === 409 ? "This creator is busy right now. Stop their recording, then try again."
        : "Couldn’t delete this creator.");
      onDeleted();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t delete this creator.");
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  const chs = creator.channels ?? {};
  const manyChannels = Object.keys(chs).length > 1;
  const selectedAccounts = Array.isArray(draft.accounts) ? draft.accounts : [];
  const number = (key: Field) => String(draft[key] ?? "");
  const text = (key: Field) => String(draft[key] ?? "");
  const checked = (key: Field) => Boolean(draft[key]);

  return (
    <div className="creator-setup">
      {error && <p role="alert" className="settings-note">{error}</p>}

      {!saveCloud && <>
      {/* Their stream */}
      <section className="home-card">
        <h2>Their stream</h2>
        <p className="settings-help">Where to record from, and whether to start by itself.</p>
        <div className="channel-rows">
          {platformKeys.map((platform) => {
            const link = chs[platform];
            const profile = creator.profiles?.[platform];
            const known = link && profile && profile.channel === link;
            if (!link) {
              return (
                <div className="channel-row" key={platform}>
                  <PlatformMark platform={platform} />
                  <input aria-label={`${platforms[platform].name} channel link`} placeholder={platforms[platform].hint}
                    value={channelInputs[platform] ?? ""} disabled={busy}
                    onChange={(event) => setChannelInputs((current) => ({ ...current, [platform]: event.target.value }))}
                    onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void connect(platform); } }} />
                  <Button type="button" variant="secondary" disabled={busy} onClick={() => void connect(platform)}>Connect</Button>
                </div>
              );
            }
            return (
              <div className="channel-row" key={platform}>
                <PlatformMark platform={platform} />
                {known && profile?.pic && (
                  <img className="channel-pic" alt="" src={`/api/creators/${encodeURIComponent(creator.id)}/avatar?p=${platform}&v=${Math.round(profile.at ?? 0)}`} />
                )}
                <div className="channel-who">
                  <strong>{known && profile?.name ? profile.name : link}</strong>
                  <span>{[platforms[platform].name, known ? profile?.followers : "Looking it up…"].filter(Boolean).join(" · ")}</span>
                </div>
                {known && profile?.at !== undefined && (
                  profile.live
                    ? <span className="status-badge live">Live{profile.viewers ? ` · ${compact(profile.viewers)}` : ""}</span>
                    : <span className="status-badge">Offline</span>
                )}
                {manyChannels && (
                  <label className="channel-main" title="Start recording uses this channel unless another one is live">
                    <input type="radio" name={`main-${creator.id}`} checked={creator.channel === link} disabled={busy}
                      onChange={() => void saveChannels(chs, link)} /> Record from
                  </label>
                )}
                <Button type="button" variant="quiet" className="px-2" aria-label={`Remove ${platforms[platform].name} channel`}
                  disabled={busy} onClick={() => void remove(platform)}><Trash2 size={15} aria-hidden="true" /></Button>
              </div>
            );
          })}
        </div>
        <label className="switch-row">
          <input type="checkbox" checked={checked("auto_watch")} disabled={busy}
            onChange={() => { const next = !checked("auto_watch"); set("auto_watch", next); void save({ auto_watch: next }, { quiet: true }); }} />
          <span>Record automatically when they go live<small>Checks straight away, then every two minutes.</small></span>
        </label>
      </section>

      {/* How the AI decides */}
      <section className="home-card">
        <h2>How the AI decides</h2>
        <p className="settings-help">Two separate AI checks. The words judge reads only what was said. The reaction judge sees only how loud the streamer got and how busy chat was, never the words.</p>
        <div className="field-grid">
          <label>Check the live stream every
            <select value={number("ai_every_min")} disabled={busy} onChange={(event) => set("ai_every_min", event.target.value)}>
              {everyOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <small className="field-note">{costHint(Number(draft.ai_every_min) || 3)}</small>
          </label>
          <p className="settings-help field-wide">On top of that, the AI always looks straight away when the stream suddenly gets louder or chat gets busier, and when someone says “clip” or “clip it”.</p>
          <label>Most live clips per hour<input type="number" min={1} max={60} value={number("live_per_hour")} disabled={busy} onChange={(event) => set("live_per_hour", event.target.value)} /></label>
          <label>Make a clip when
            <select value={number("decide_mode")} disabled={busy} onChange={(event) => set("decide_mode", event.target.value)}>
              <option value="both">Both judges say yes</option>
              <option value="either">Both say yes, or the words judge is very sure (90+)</option>
            </select>
          </label>
          <label>Words judge must score at least<input type="number" min={0} max={100} value={number("min_score")} disabled={busy} onChange={(event) => set("min_score", event.target.value)} /></label>
          <label>Make sure there’s a live clip at least every
            <select value={number("must_clip_min")} disabled={busy} onChange={(event) => set("must_clip_min", event.target.value)}>
              {gapOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label>Minimum gap between live clips (minutes)<input type="number" min={0} max={60} value={number("min_gap_min")} disabled={busy} onChange={(event) => set("min_gap_min", event.target.value)} /></label>
          <label className="field-wide">Always clip the last 30 seconds when someone says
            <input value={text("trigger_words")} placeholder="clip that, clip it" disabled={busy} onChange={(event) => set("trigger_words", event.target.value)} />
            <small className="field-note">Separate phrases with commas. Matched on the transcript, so it needs no AI call.</small>
          </label>
        </div>
      </section>


      </>}
      {/* Clips */}
      <section className="home-card">
        <h2>Clips</h2>
        <p className="settings-help">How this creator’s clips look.</p>
        <label className="switch-row">
          <input type="checkbox" checked={checked("captions")} disabled={busy}
            onChange={() => { const next = !checked("captions"); set("captions", next); void save({ captions: next }, { quiet: true }); }} />
          Generate captions
        </label>
        <div className="field-grid">
          <label>Caption style
            <select value={number("style")} disabled={busy || !checked("captions")} onChange={(event) => set("style", event.target.value)}>
              {Object.entries(styles).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label>Layout
            <select value={number("layout")} disabled={busy} onChange={(event) => set("layout", event.target.value)}>
              {Object.entries(layouts).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          {!saveCloud && draft.layout === "gameplay" && (
            <>
              <label>Facecam arrangement
                <select value={number("facecam_mode")} disabled={busy} onChange={(event) => set("facecam_mode", event.target.value)}>
                  <option value="overlay">Corner overlay</option><option value="split">Separate panels</option>
                </select>
              </label>
              {draft.facecam_mode !== "split" ? (
                <label>Facecam corner
                  <select value={number("facecam_corner")} disabled={busy} onChange={(event) => set("facecam_corner", event.target.value)}>
                    <option value="top-left">Top left</option><option value="top-right">Top right</option>
                    <option value="bottom-left">Bottom left</option><option value="bottom-right">Bottom right</option>
                  </select>
                </label>
              ) : (
                <>
                  <label>Facecam panel
                    <select value={number("facecam_side")} disabled={busy} onChange={(event) => set("facecam_side", event.target.value)}>
                      <option value="top">Top</option><option value="bottom">Bottom</option>
                    </select>
                  </label>
                  <label>Facecam / gameplay
                    <select value={number("facecam_ratio")} disabled={busy} onChange={(event) => set("facecam_ratio", event.target.value)}>
                      <option value="30">30% / 70%</option><option value="50">50% / 50%</option><option value="70">70% / 30%</option>
                    </select>
                  </label>
                </>
              )}
            </>
          )}
          {!saveCloud && <label>Game
            <input value={text("game")} placeholder="Read from the title" disabled={busy} onChange={(event) => set("game", event.target.value)} />
            <small className="field-note">Left empty, the game is read from the stream’s title. Set it for a streamer whose title says nothing: GTA 6, Fortnite, Elden Ring.</small>
          </label>}
          <label>Shortest clip (seconds)<input type="number" value={number("min_len")} disabled={busy} onChange={(event) => set("min_len", event.target.value)} /></label>
          <label>Longest clip (seconds)<input type="number" value={number("max_len")} disabled={busy} onChange={(event) => set("max_len", event.target.value)} /></label>
          <label>Clips per video<input type="number" value={number("max_clips")} disabled={busy} onChange={(event) => set("max_clips", event.target.value)} /></label>
          {!saveCloud && <label>Minutes of live stream to keep<input type="number" value={number("buffer_min")} disabled={busy} onChange={(event) => set("buffer_min", event.target.value)} /></label>}
        </div>
      </section>

      {!saveCloud && <>
      {/* Posting */}
      <section className="home-card">
        <h2>Posting</h2>
        <p className="settings-help">{accounts === null ? "Looking for connected accounts…"
          : accounts.length ? "Choose the accounts this creator’s clips go to. One account can be shared by several creators."
          : "No accounts are connected yet. Connect one in Settings, then come back."}</p>
        {accounts?.length ? (
          <div className="account-picker">
            {accounts.map((account) => (
              <label key={account.id}>
                <input type="checkbox" checked={selectedAccounts.includes(account.id)} disabled={busy}
                  onChange={() => {
                    set("accounts", selectedAccounts.includes(account.id)
                      ? selectedAccounts.filter((id) => id !== account.id)
                      : [...selectedAccounts, account.id]);
                  }} />
                {account.label} · {account.name}
              </label>
            ))}
          </div>
        ) : accounts?.length === 0 ? (
          <Link className={buttonClass("secondary", "mb-3")} href="/settings/apps/">Open Settings</Link>
        ) : null}
        <label className="switch-row">
          <input type="checkbox" checked={checked("autopost")} disabled={busy}
            onChange={(event) => {
              const next = event.target.checked;
              // Turning auto-posting on is a real change in what leaves the app without review, so it is confirmed
              // first. Saying no leaves the switch exactly as it was, because the saved value never changes.
              if (next && !window.confirm("Turn on auto-posting?\n\nClips that score high enough will be posted to the ticked accounts without you seeing them first.")) {
                setDraft((current) => ({ ...current, autopost: false }));
                return;
              }
              set("autopost", next);
              void save({ autopost: next }, { quiet: true });
            }} />
          <span>Post new clips automatically<small>Clips that score high enough go out without you approving them.</small></span>
        </label>
        <div className="field-grid">
          <label>Only auto-post clips scoring at least<input type="number" min={0} max={100} value={number("post_min_score")} disabled={busy} onChange={(event) => set("post_min_score", event.target.value)} /></label>
          <label>Minutes between posts on one account<input type="number" value={number("post_gap_min")} disabled={busy} onChange={(event) => set("post_gap_min", event.target.value)} /></label>
          <label>Most posts per account per day<input type="number" value={number("daily_cap")} disabled={busy} onChange={(event) => set("daily_cap", event.target.value)} /></label>
          <label>Who can see posts (YouTube, TikTok)
            <select value={number("privacy")} disabled={busy} onChange={(event) => set("privacy", event.target.value)}>
              <option value="public">Public</option><option value="unlisted">Unlisted</option><option value="private">Private</option>
            </select>
          </label>
          <label>Campaign pay per 1,000 views ($)<input type="number" step={0.1} min={0} value={number("rate_per_1k")} disabled={busy} onChange={(event) => set("rate_per_1k", event.target.value)} /></label>
          <label className="field-wide">Line added to every post (credit, campaign tag)
            <input value={text("post_footer")} placeholder="Clipped from @streamer" disabled={busy} onChange={(event) => set("post_footer", event.target.value)} />
          </label>
        </div>
      </section>

      {/* Delete */}
      <section className="home-card danger-card">
        <h2>Delete this creator</h2>
        <p className="settings-help">Removes {creator.name}, their settings and every video and clip filed under them. This cannot be undone.</p>
        {!confirmDelete ? (
          <Button type="button" className="account-danger" onClick={() => { setConfirmDelete(true); setTypedName(""); }}>
            <Trash2 size={15} aria-hidden="true" /> Delete creator
          </Button>
        ) : (
          <div className="typed-confirm">
            <p className="settings-note"><TriangleAlert size={15} aria-hidden="true" /> Type <strong>{creator.name}</strong> to confirm.</p>
            <label>Creator name<input value={typedName} onChange={(event) => setTypedName(event.target.value)} autoFocus /></label>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)} disabled={deleting}>Cancel</Button>
              <Button type="button" className="account-danger" disabled={deleting || typedName !== creator.name} onClick={() => void removeCreator()}>
                {deleting ? "Deleting…" : "Delete creator"}
              </Button>
            </div>
          </div>
        )}
      </section>
      </>}


      {dirty && (
        <div className="save-bar" role="status">
          <span><TriangleAlert size={15} aria-hidden="true" /> You have unsaved changes</span>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => { const next = fromCreator(creator); setDraft(next); setSaved(next); setNotice("Changes discarded"); }}>Discard</Button>
            <Button type="button" disabled={busy} onClick={() => void saveForm()}><Check size={15} aria-hidden="true" /> Save changes</Button>
          </div>
        </div>
      )}
      {notice && !dirty && <p role="status" className="settings-note">{notice}</p>}
    </div>
  );
}

function PlatformMark({ platform }: { platform: Platform }) {
  const info = platforms[platform];
  return (
    <span className="channel-mark" style={{ background: info.color, color: info.ink }}>
      <svg viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: info.mark }} />
    </span>
  );
}

function recordedActivityStatus(job: RecentJob) {
  switch (job.status) {
    case "queued": return "Waiting to process";
    case "running": return job.cancel_requested ? "Stopping generation…" : "Processing";
    case "cancelled": return "Generation stopped";
    case "failed": return "Generation failed";
    case "done": {
      const clips = job.clip_count ?? 0;
      return clips ? `${clips} ${clips === 1 ? "clip" : "clips"} ready` : "Finished with no clips";
    }
  }
}

export function CreatorActivity({ creator, jobs }: { creator: LocalCreator; jobs?: RecentJob[] }) {
  const log = creator.log ?? [];
  if (!(jobs ?? log).length) {
    return <div className="empty">
      <b>Nothing has happened yet</b>
      <p>{jobs ? "Recorded videos and their clip status will be listed here." : "Recordings, clips and posts for this creator will be listed here."}</p>
    </div>;
  }
  return (
    <div className="home-card">
      <ol className="activity-log" aria-label="Creator activity">
        {jobs ? jobs.map((job) => (
          <li key={job.id}>
            {job.created_at && <time dateTime={job.created_at} title="Submitted">{when(Date.parse(job.created_at) / 1000)}</time>}
            <div>
              <Link className="font-medium underline underline-offset-2" href={`/videos/?job=${encodeURIComponent(job.id)}`}>{job.filename}</Link>
              <div>{recordedActivityStatus(job)}{(job.attempt_count ?? 0) > 1 ? ` · ${job.attempt_count} attempts` : ""}</div>
            </div>
          </li>
        )) : log.map((entry, index) => (
          <li key={`${entry.t}-${index}`}><time dateTime={new Date(entry.t * 1000).toISOString()}>{when(entry.t)}</time><span>{entry.msg}</span></li>
        ))}
      </ol>
    </div>
  );
}
