"use client";

import { ChartColumn, Folder, Lock, Plug, User, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { LocalConnectedApps } from "./local-connected-apps";
import { LocalProfile, LocalSecurity, type LocalUser } from "./local-account-settings";
import { HostedAiSettings, LocalAiSettings } from "./local-ai-settings";
import { useHostedProfile } from "@/features/staging/hosted-profile";
import { useHostedSession } from "@/features/staging/hosted-session";
import { request } from "./local-settings-request";
import { DashboardUsage } from "@/features/usage/local-usage";

type StorageInfo = {
  path: string;
  drive: string;
  free_gb: number;
  total_gb: number;
  used_gb: number;
  min_free_gb: number;
  full: boolean;
  fixed: boolean;
  pending: string;
  local: boolean;
};

type Status = { accounts: boolean; user?: LocalUser };
type Data = { status: Status; storage: StorageInfo | null };


const gb = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })} GB`;

export function LocalSettings({ section = "storage", hosted = false }: {
  section?: "storage" | "ai" | "apps" | "profile" | "usage" | "security"; hosted?: boolean;
}) {
  const account = useHostedSession(hosted, "/settings/profile/");
  const profile = useHostedProfile(account.token, account.user);
  const [data, setData] = useState<Data>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    if (hosted) return;
    const controller = new AbortController();
    const init = { signal: controller.signal };
    async function load() {
      try {
        const status = await request<Status>("/api/status", init);
        const storage = section === "storage" && status.user?.is_admin ? await request<StorageInfo>("/api/storage", init) : null;
        if (!controller.signal.aborted) setData({ status, storage });
      } catch {
        if (!controller.signal.aborted) setError("Couldn’t load Settings.");
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt, section, hosted]);

  const tabs = [
    ...(hosted || data?.status.accounts ? [
      { name: "Profile", route: "profile", icon: User, detail: "Your name, email and how you sign in" },
      // Usage sits beside Profile because it describes the same thing - your account - rather than a piece of work.
      // It was a top-level rail item of its own, which gave a billing page the same prominence as All videos.
      { name: "Usage", route: "usage", icon: ChartColumn, detail: "Processing time used and left today" },
      // Security is LEGACY ONLY, and this is a correctness fix rather than a preference. Its three actions post to
      // `/api/auth/password`, `/api/account/delete` and `/api/auth/logout` - none of which exist in the hosted API. Listing it
      // in hosted mode would offer a page whose buttons cannot work, including sign-out, which a creator would reasonably
      // expect to work. It comes back when those endpoints do; hosted sign-out already exists on the shell's own button.
      ...(hosted ? [] : [{ name: "Security", route: "security", icon: Lock, detail: "Password and signing out" }]),
    ] : []),
  ];

  return (
    <section className="settings-page">
      <h1>Settings</h1>
      {hosted && account.user && account.error && <p role="alert">{account.error}</p>}
      {hosted && account.user && !profile.profile && !profile.error && <p role="status">Loading your profile…</p>}
      {hosted && account.user && profile.error && <div className="settings-panel">
        <p role="alert">{profile.error}</p><Button onClick={profile.retry}>Retry profile</Button>
        <Button type="button" variant="secondary" onClick={() => void account.signOut()}>Sign out</Button>
      </div>}
      {!hosted && error && <div className="settings-panel">
        <p role="alert">{error}</p>
        <Button type="button" className="mt-3" onClick={() => { setError(""); setAttempt(attempt + 1); }}>Try again</Button>
      </div>}
      {!hosted && !data && !error && <p role="status">Loading Settings…</p>}
      {/* The section list must not depend on the PROFILE having loaded. It used to, so opening Settings at any other
          section - Usage, Security - showed no navigation at all until a profile request finished, and a failed profile
          request hid every section behind the error panel above. `section === "usage"` and `section === "ai"` render their
          own data, so the layout is available as soon as there is a session. */}
      {(data || (hosted && account.user && (profile.profile || section === "usage" || section === "ai"))) && (
        <div className="settings-layout">
          <nav aria-label="Settings sections" className="settings-nav">
            {(hosted || data?.status.user?.is_admin) && (
              <Link href="/settings/ai/" aria-current={section === "ai" ? "page" : undefined}>
                <Zap size={17} aria-hidden="true" />
                <span><strong>AI</strong><small>{hosted ? "Recorded clipping provider" : "Your AI service, model and key"}</small></span>
              </Link>
            )}
            {/* Every tab is listed in both modes. Hosted used to filter this down to Profile alone, which is why Settings
                looked empty there while the screens for the other sections existed all along.
                `usage` is the one exception, handled inside its own renderer: its data comes from a hosted endpoint, so it
                renders for both modes rather than being hidden from either. */}
            {tabs.map(({ name, route, detail, icon: Icon }) => (
              <Link key={route} href={`/settings/${route}/`} aria-current={section === route ? "page" : undefined}>
                <Icon size={17} aria-hidden="true" />
                <span><strong>{name}</strong><small>{detail}</small></span>
              </Link>
            ))}
            {!hosted && <Link href="/settings/apps/" aria-current={section === "apps" || (section === "storage" && !data?.storage) ? "page" : undefined}>
              <Plug size={17} aria-hidden="true" />
              <span><strong>Connected apps</strong><small>Where your clips get posted</small></span>
            </Link>}
            {data?.status.user?.is_admin && (
              <Link href="/settings/storage/" aria-current={section === "storage" ? "page" : undefined}>
                <Folder size={17} aria-hidden="true" />
                <span><strong>Storage</strong><small>Where videos and clips are kept</small></span>
              </Link>
            )}
          </nav>
          {/* Usage renders itself in both modes: `DashboardUsage` takes `hosted` and uses the session when set. It sits before
              the hosted-profile branch because that branch would otherwise capture every hosted section. */}
          {section === "usage" ? (
            <DashboardUsage hosted={hosted} />
          ) : hosted && section === "ai" && account.user ? (
            <HostedAiSettings key={account.token} token={account.token} />
          ) : hosted && profile.profile ? (
            <LocalProfile user={profile.profile} onSignOut={() => void account.signOut()} />
          ) : data && ((section === "profile" || section === "security") ? (
            data.status.accounts && data.status.user ? (
              section === "profile" ? <LocalProfile user={data.status.user} /> : <LocalSecurity user={data.status.user} />
            ) : <section className="settings-panel"><h2>{section === "profile" ? "Profile" : "Security"}</h2><p>Sign-in is off for this XOclip installation.</p></section>
          ) : section === "ai" ? (
            data.status.user?.is_admin ? <LocalAiSettings /> : <section className="settings-panel"><h2>AI</h2><p>An admin manages the AI service.</p></section>
          ) : section === "apps" || !data.storage ? <LocalConnectedApps admin={Boolean(data.status.user?.is_admin)} />
          : <StoragePanel info={data.storage} onChange={(storage) => setData({ ...data, storage })} />)}
        </div>
      )}
    </section>
  );
}

function StoragePanel({ info, onChange }: { info: StorageInfo; onChange: (info: StorageInfo) => void }) {
  const [editing, setEditing] = useState(false);
  const [path, setPath] = useState("");
  const [move, setMove] = useState(true);
  const pendingRequest = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const percent = info.total_gb ? Math.min(100, Math.max(1, 100 * (info.total_gb - info.free_gb) / info.total_gb)) : 0;

  async function run(action: () => Promise<void>) {
    if (pendingRequest.current) return;
    pendingRequest.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Couldn’t update Storage.", error: true });
    } finally {
      pendingRequest.current = false;
      setBusy(false);
    }
  }

  async function update(payload: { path: string; move: boolean } | { cancel: true }) {
    const updated = await request<StorageInfo>("/api/storage", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    onChange(updated);
    setEditing(false);
    setPath("");
    setMessage({ text: "Storage settings updated.", error: false });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(() => update({ path: path.trim(), move }));
  }

  return (
    <section className="settings-panel">
      <h2>Storage</h2>
      <p>Everything XOclip keeps is in one folder: your videos, clips, recordings, creators and settings. You can open it, back it up, or move it to a drive with more room.</p>
      {info.full && <p className="storage-note" role="status">This drive is almost full. {gb(info.free_gb)} is free on {info.drive}. XOclip needs at least {gb(info.min_free_gb)} to take new videos.</p>}
      {info.pending && (
        <div className="storage-note">
          <p>The folder changes to <strong>{info.pending}</strong> the next time XOclip starts.</p>
          <Button type="button" variant="quiet" disabled={busy} onClick={() => void run(() => update({ cancel: true }))}>Undo</Button>
        </div>
      )}
      <div className="storage-path">
        <code>{info.path}</code>
        {info.local && <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(async () => {
          await request("/api/storage/open", { method: "POST" });
          setMessage({ text: "Opened the storage folder.", error: false });
        })}><Folder size={16} aria-hidden="true" /> Open folder</Button>}
      </div>
      <progress className="storage-progress" value={percent} max={100} aria-label="Drive space used" />
      <div className="storage-numbers">
        <span>XOclip uses <strong>{gb(info.used_gb)}</strong></span>
        <span><strong>{gb(info.free_gb)}</strong> free of {gb(info.total_gb)} on {info.drive}</span>
      </div>
      {message && <p className="storage-note" role={message.error ? "alert" : "status"}>{message.text}</p>}
      {info.fixed ? <p className="mt-4">This folder is set with <code>XOCLIP_DATA</code> in the <code>.env</code> file.</p> :
        editing ? (
          <form className="storage-form" onSubmit={submit}>
            <label>New folder<input type="text" value={path} required spellCheck={false} onChange={(event) => setPath(event.target.value)} /></label>
            {info.local && <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(async () => {
              const result = await request<{ path: string }>("/api/storage/pick", { method: "POST" });
              if (result.path) setPath(result.path);
            })}>Browse</Button>}
            <label className="storage-move"><input type="checkbox" checked={move} onChange={(event) => setMove(event.target.checked)} /> Move everything that is in the current folder there too</label>
            <p>The change takes effect the next time XOclip starts.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy}>Use this folder</Button>
              <Button type="button" variant="quiet" disabled={busy} onClick={() => { setEditing(false); setMessage(undefined); }}>Cancel</Button>
            </div>
          </form>
        ) : <Button type="button" variant="secondary" className="mt-4" disabled={busy} onClick={() => setEditing(true)}>Change folder</Button>}
    </section>
  );
}
