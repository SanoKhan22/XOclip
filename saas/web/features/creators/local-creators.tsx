"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, UserRound } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

import { useHostedSession } from "@/features/staging/hosted-session";
import { useHostedLibrary } from "@/features/staging/hosted-library";
import { request } from "@/features/staging/staging-client";

type CloudCreator = { id: string; name: string; twitch_channel?: LocalCreator["twitchChannel"]; defaults: Omit<LocalCreator, "id" | "name"> };
const fromCloud = ({id, name, defaults, twitch_channel}: CloudCreator): LocalCreator => ({ ...defaults, id, name, twitchChannel: twitch_channel });

type Profile = { channel: string; name?: string; followers?: string; live?: boolean; viewers?: number; pic?: string; at?: number };

// Every field the API returns for a creator, as stored by `DEFAULTS` in studio/creators.py. Setup edits these;
// the composer reads the clip ones as the starting point for a batch.
export type LocalCreator = {
  id: string;
  name: string;
  channel?: string;
  twitchChannel?: { id: string; login: string } | null;
  channels?: Record<string, string>;
  profiles?: Record<string, Profile>;
  profile?: Profile;
  live_job?: string | null;
  log?: { t: number; msg: string }[];
  // Clips
  captions?: boolean;
  style?: string;
  layout?: string;
  min_len?: number;
  max_len?: number;
  max_clips?: number;
  facecam_mode?: string;
  facecam_corner?: string;
  facecam_side?: string;
  facecam_ratio?: number;
  game?: string;
  buffer_min?: number;
  // How the AI decides
  ai_every_min?: number;
  live_per_hour?: number;
  decide_mode?: string;
  min_score?: number;
  must_clip_min?: number;
  min_gap_min?: number;
  trigger_words?: string;
  auto_watch?: boolean;
  // Posting
  autopost?: boolean;
  accounts?: string[];
  post_min_score?: number;
  post_gap_min?: number;
  daily_cap?: number;
  privacy?: string;
  post_footer?: string;
  rate_per_1k?: number;
  plan?: string;
};

type CreatorContext = { endpoint?: string; token?: string; hosted?: boolean; signedOut?: boolean; saveDefaults?: (id: string, defaults: object) => Promise<LocalCreator>; creators?: LocalCreator[]; failed: boolean; reload: () => void; openNew: () => void };
const LocalCreatorContext = createContext<CreatorContext>({ failed: false, reload: () => {}, openNew: () => {} });
export const useLocalCreators = () => useContext(LocalCreatorContext);

export function creatorHref(id: string, tab: "clips" | "setup" | "activity" = "clips") {
  return `/creators/?id=${encodeURIComponent(id)}&tab=${tab}`;
}

export function creatorStatus(creator: LocalCreator) {
  if (creator.live_job) return "Recording";
  const liveProfiles = Object.entries(creator.profiles ?? {}).filter(([platform, profile]) => profile.live && creator.channels?.[platform] === profile.channel);
  const live = liveProfiles.find(([, profile]) => profile.channel === creator.channel) ?? liveProfiles[0];
  if (live) {
    const platforms: Record<string, string> = { youtube: "YouTube", twitch: "Twitch", kick: "Kick" };
    return `Live on ${platforms[live[0]] || live[0]}`;
  }
  if (!creator.channel && !Object.keys(creator.channels ?? {}).length) return "No channel yet";
  return creator.auto_watch ? "Offline · records when live" : "Offline";
}

export function LocalCreatorsProvider({ children, hosted = false, connection }: { children: ReactNode; hosted?: boolean; connection?: { endpoint: string; token: string } }) {
  const account = useHostedSession(hosted && !connection, "/creators/");
  const workspace = useHostedLibrary(account.token, account.user, false);
  const cloud = { ...account, ...workspace, ...connection, libraryError: workspace.error };
  const scope = hosted ? cloud.endpoint : "local";
  const [loadedScope, setLoadedScope] = useState("");
  const [creators, setCreators] = useState<LocalCreator[]>();
  const client = useQueryClient();
  const creatorKey = ["hosted-creators", scope] as const;
  const creatorQuery = useQuery({
    queryKey: creatorKey,
    enabled: Boolean(hosted && scope && cloud.token),
    queryFn: ({ signal }) => request<CloudCreator[]>(scope + "/creators", cloud.token, { signal }).then(rows => rows.map(fromCloud)),
  });
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const [opened, setOpened] = useState(false);
  const router = useRouter();

  useEffect(() => {
    if (hosted) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setFailed(false);
    const options = { cache: "no-store" as const, signal: controller.signal };
    const load = fetch("/api/creators", options).then(async response => {
      if (!response.ok) throw new Error("Unable to load creators");
      return await response.json() as LocalCreator[];
    });
    load.then(result => {
      if (!controller.signal.aborted) {
        setCreators(result);
        setLoadedScope(scope);
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt, hosted, scope]);

  useEffect(() => {
    if (opened && !dialog.current?.open) dialog.current?.showModal();
  }, [opened]);

  async function created(creator: LocalCreator) {
    const append = (items: LocalCreator[] | undefined) => [...(items ?? []).filter(({ id }) => id !== creator.id), creator];
    if (hosted) {
      await client.cancelQueries({ queryKey: creatorKey, exact: true });
      client.setQueryData(creatorKey, append);
    } else {
      activeRequest.current?.abort();
      setCreators(append);
      setAttempt((value) => value + 1);
    }
    dialog.current?.close();
    router.push(creatorHref(creator.id, creator.channel ? "clips" : "setup"));
  }

  async function saveDefaults(id: string, defaults: object) {
    const saved = fromCloud(await request<CloudCreator>(`${scope}/creators/${encodeURIComponent(id)}`,
      cloud.token, { method: "PATCH", body: JSON.stringify({ defaults }) }));
    await client.cancelQueries({ queryKey: creatorKey, exact: true });
    client.setQueryData<LocalCreator[]>(creatorKey, items => items?.map(item => item.id === id ? saved : item));
    return saved;
  }

  return (
    <LocalCreatorContext.Provider value={{ creators: hosted ? creatorQuery.data : scope === loadedScope ? creators : undefined,
      failed: (hosted ? creatorQuery.isError : failed) || Boolean(cloud.libraryError),
      hosted, endpoint: hosted ? scope : undefined, token: hosted ? cloud.token : undefined, signedOut: hosted && cloud.ready && !cloud.token, saveDefaults: hosted && scope ? saveDefaults : undefined,
      reload: () => {
        if (cloud.libraryError) cloud.retry();
        else if (hosted && scope) void creatorQuery.refetch();
        else setAttempt(value => value + 1);
      },
      openNew: () => { if (!hosted || scope) setOpened(true); } }}>
      {children}
      <dialog ref={dialog} className="account-delete-dialog" aria-labelledby="new-creator-title"
        onCancel={(event) => {
          if (event.currentTarget.querySelector('form[aria-busy="true"]')) event.preventDefault();
        }} onClose={() => setOpened(false)}>
        {opened && (!hosted || scope) && <NewCreatorForm hosted={hosted}
          createCloud={hosted ? async name => fromCloud(await request<CloudCreator>(scope + "/creators",
            cloud.token, { method: "POST", body: JSON.stringify({ name }) })) : undefined} onCreated={created} close={() => dialog.current?.close()} />}
      </dialog>
    </LocalCreatorContext.Provider>
  );
}

export function CreatorAvatar({ creator }: { creator: LocalCreator }) {
  const profile = creator.profile ?? Object.values(creator.profiles ?? {}).find((item) => item.channel === creator.channel);
  const src = profile?.pic && profile.channel === creator.channel
    ? `/api/creators/${encodeURIComponent(creator.id)}/avatar?v=${encodeURIComponent(profile.at ?? 0)}`
    : undefined;
  const [failedSource, setFailedSource] = useState<string>();
  const initial = creator.name.trim().slice(0, 1).toUpperCase() || "?";
  return src && src !== failedSource
    ? <img className="creator-avatar" src={src} width={22} height={22} alt="" onError={() => setFailedSource(src)} />
    : <span className="creator-avatar" aria-hidden="true">{initial}</span>;
}

export function CreatorNavigation() {
  const { creators, failed, reload, openNew, hosted } = useLocalCreators();
  const pathname = usePathname();
  const selected = useSearchParams().get("id");
  return (
    <nav className="creator-nav" aria-label="Creators">
      <h2>Creators</h2>
      {creators?.map((creator) => {
        const status = creatorStatus(creator);
        const here = pathname.startsWith("/creators") && selected === creator.id;
        return (
          <Link className="rail-link" key={creator.id} href={creatorHref(creator.id)} aria-current={here ? "page" : undefined}>
            <CreatorAvatar creator={creator} />
            <span className="creator-nav-name">{creator.name}</span>
            {(status === "Recording" || status.startsWith("Live on")) &&
              <span className="creator-nav-badge" title={status}>{status === "Recording" ? "Rec" : "Live"}</span>}
          </Link>
        );
      })}
      <button type="button" className="rail-link" data-close-drawer disabled={hosted && !creators} onClick={openNew}><Plus size={16} aria-hidden="true" /> New creator</button>
      {failed && <button type="button" className="rail-link" onClick={reload}>Reload creators</button>}
    </nav>
  );
}

export function CreatorPicker({ value, onChange, disabled, locked }: {
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
  // On a creator's page the batch is always theirs, so the choice is shown but cannot be changed.
  locked?: boolean;
}) {
  const { creators, openNew } = useLocalCreators();
  const [open, setOpen] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const selected = creators?.find(({ id }) => id === value);
  useEffect(() => {
    if (open) (picker.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]'))?.focus();
  }, [open]);
  function close() { setOpen(false); toggle.current?.focus(); }
  if (locked) {
    return (
      <Button type="button" variant="secondary" className="px-2" disabled aria-label="File under creator"
        aria-description={selected?.name || "No creator"} title="This page files new videos under this creator.">
        {selected ? <CreatorAvatar creator={selected} /> : <UserRound size={15} aria-hidden="true" />}
        <span className="creator-picker-name">{selected?.name || "No creator"}</span>
      </Button>
    );
  }
  return (
    <div className="creator-picker" ref={picker}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) { event.preventDefault(); close(); return; }
        if (!open || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
        event.preventDefault();
        const choices = Array.from(picker.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
        const index = choices.indexOf(document.activeElement as HTMLButtonElement);
        choices[(index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length]?.focus();
      }}>
      <Button ref={toggle} type="button" variant="secondary" className="px-2" aria-label="File under creator" aria-description={selected?.name || "No creator"} aria-expanded={open} disabled={disabled}
        onClick={() => setOpen(!open)}>
        {selected ? <CreatorAvatar creator={selected} /> : <UserRound size={15} aria-hidden="true" />}
        <span className="creator-picker-name">{selected?.name || "No creator"}</span>
      </Button>
      {open && !disabled && <div className="creator-picker-pop">
        <div role="radiogroup" aria-label="Creator">
          <button type="button" role="radio" aria-checked={value === ""} onClick={() => { onChange(""); close(); }}>
            <UserRound size={16} aria-hidden="true" /> No creator
          </button>
          {creators?.map((creator) => (
            <button type="button" role="radio" aria-checked={value === creator.id} key={creator.id} onClick={() => { onChange(creator.id); close(); }}>
              <CreatorAvatar creator={creator} /> {creator.name}
            </button>
          ))}
        </div>
        {creators?.length === 0 && <p>No creators yet. Add one to keep each streamer’s clips and settings together.</p>}
        <button type="button" onClick={() => { close(); openNew(); }}><Plus size={16} aria-hidden="true" /> New creator</button>
      </div>}
    </div>
  );
}

type ChannelPreview = { name: string; platform?: string; followers?: string; pic?: string };
type PreviewState = { value: ChannelPreview } | { error: string } | { loading: true };

function NewCreatorForm({ onCreated, close, hosted, createCloud }: {
  onCreated: (creator: LocalCreator) => void; close: () => void; hosted: boolean;
  createCloud?: (name: string) => Promise<LocalCreator>;
}) {
  const [channel, setChannel] = useState("");
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<PreviewState>();
  const [error, setError] = useState("");
  const suggested = useRef("");
  const active = useRef(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const value = channel.trim();
    if (!value) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/channel-preview?url=${encodeURIComponent(value)}`, { cache: "no-store", signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t open that channel.");
        if (controller.signal.aborted || active.current) return;
        const previous = suggested.current;
        suggested.current = result.name;
        setName((current) => !current.trim() || current === previous ? result.name : current);
        setPreview({ value: result });
      } catch (reason) {
        if (!controller.signal.aborted) setPreview({ error: reason instanceof Error ? reason.message : "Couldn’t open that channel." });
      }
    }, 400);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [channel]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    active.current = true;
    setSaving(true);
    setError("");
    try {
      if (createCloud) {
        onCreated(await createCloud(name.trim()));
        return;
      }
      const response = await fetch("/api/creators", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), channel: channel.trim() }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t create the workspace.");
      onCreated(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t create the workspace.");
    } finally {
      active.current = false;
      setSaving(false);
    }
  }

  return (
    <form className="settings-panel creator-create" onSubmit={(event) => void submit(event)} method="post" aria-busy={saving}>
      <h2 id="new-creator-title">New creator</h2>
      <p>{hosted ? "Save a creator profile and its clip defaults." : "Each creator gets their own workspace, folder, settings and accounts."}</p>
      <div className="clip-edit-fields mt-3">
        {!hosted && <label>Channel link<input autoFocus placeholder="YouTube, Twitch or Kick channel" value={channel} disabled={saving} maxLength={300}
          onChange={(event) => {
            const value = event.target.value;
            setChannel(value);
            setPreview(value.trim() ? { loading: true } : undefined);
          }} /></label>}
        {preview && ("loading" in preview ? <p role="status">Looking up the channel…</p> :
          "error" in preview ? <p role="alert">{preview.error}</p> : (
            <div className="creator-channel-preview">
              {preview.value.pic && /^https?:\/\//i.test(preview.value.pic) && <img src={preview.value.pic} alt="" referrerPolicy="no-referrer" />}
              <div><strong>{preview.value.name}</strong><p>{[preview.value.platform, preview.value.followers].filter(Boolean).join(" · ")}</p></div>
            </div>
          ))}
        <label>Name<input autoFocus={hosted} maxLength={hosted ? 100 : undefined} value={name} onChange={(event) => setName(event.target.value)} disabled={saving} required placeholder={hosted ? "Creator name" : "Filled in from the channel, or type one"} /></label>
      </div>
      {error && <p role="alert" className="storage-note">{error}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={saving} onClick={close}>Cancel</Button>
        <Button type="submit" disabled={saving}>Create workspace</Button>
      </div>
    </form>
  );
}
