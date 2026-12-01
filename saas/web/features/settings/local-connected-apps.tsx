"use client";

import { Copy, ExternalLink } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { request } from "./local-settings-request";

const providers = {
  youtube: {
    name: "YouTube", text: "Post clips to your channel as Shorts.", site: "https://console.cloud.google.com/apis/credentials",
    instructions: "Enable YouTube Data API v3 and create a Web application OAuth client. Add the redirect URL under Authorised redirect URIs. Until Google verifies the app, uploads stay private.",
  },
  instagram: {
    name: "Instagram", text: "Post Reels from a Creator or Business account.", site: "https://developers.facebook.com/apps",
    instructions: "Create a Business app with Instagram login. Register the redirect URL and request instagram_business_basic, instagram_business_content_publish and instagram_business_manage_insights. Until review, only testers can connect.",
  },
  facebook: {
    name: "Facebook", text: "Post clips to a Facebook Page you manage.", site: "https://developers.facebook.com/apps",
    instructions: "Create a Business app with Facebook Login. Register the redirect URL and request pages_show_list, pages_manage_posts, pages_read_engagement and read_insights. Until review, only testers can connect.",
  },
  tiktok: {
    name: "TikTok", text: "Send clips to your TikTok inbox or post automatically.", site: "https://developers.tiktok.com/apps",
    instructions: "Set up Login Kit and Content Posting API, with Direct Post enabled for automatic posting. Register the redirect URL. Add sandbox testers before approval. Request user.info.profile and use video.upload for the inbox or video.publish for Direct Post.",
  },
} as const;

const marks = {
  youtube: { background: "#FF0000", path: "M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.5 3.55 12 3.55 12 3.55s-7.5 0-9.38.5A3.02 3.02 0 0 0 .5 6.19C0 8.07 0 12 0 12s0 3.93.5 5.81a3.02 3.02 0 0 0 2.12 2.14c1.88.5 9.38.5 9.38.5s7.5 0 9.38-.5a3.02 3.02 0 0 0 2.12-2.14C24 15.93 24 12 24 12s0-3.93-.5-5.81zM9.55 15.57V8.43L15.82 12l-6.27 3.57z" },
  instagram: { background: "linear-gradient(45deg,#F58529,#DD2A7B,#8134AF)", path: "M12 2.16c3.2 0 3.58.01 4.85.07 1.17.05 1.8.25 2.23.41.56.22.96.48 1.38.9.42.42.68.82.9 1.38.16.42.36 1.06.41 2.23.06 1.27.07 1.65.07 4.85s-.01 3.58-.07 4.85c-.05 1.17-.25 1.8-.41 2.23a3.7 3.7 0 0 1-.9 1.38c-.42.42-.82.68-1.38.9-.42.16-1.06.36-2.23.41-1.27.06-1.65.07-4.85.07s-3.58-.01-4.85-.07c-1.17-.05-1.8-.25-2.23-.41a3.7 3.7 0 0 1-1.38-.9 3.7 3.7 0 0 1-.9-1.38c-.16-.42-.36-1.06-.41-2.23C2.17 15.58 2.16 15.2 2.16 12s.01-3.58.07-4.85c.05-1.17.25-1.8.41-2.23.22-.56.48-.96.9-1.38.42-.42.82-.68 1.38-.9.42-.16 1.06-.36 2.23-.41C8.42 2.17 8.8 2.16 12 2.16zM12 5.84a6.16 6.16 0 1 0 0 12.32 6.16 6.16 0 0 0 0-12.32zm0 10.16a4 4 0 1 1 0-8 4 4 0 0 1 0 8zm6.4-11.85a1.44 1.44 0 1 0 0 2.88 1.44 1.44 0 0 0 0-2.88z" },
  facebook: { background: "#1877F2", path: "M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.96h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07z" },
  tiktok: { background: "#000", path: "M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64c.3 0 .59.04.86.13v-3.5a6.37 6.37 0 0 0-.86-.05A6.34 6.34 0 0 0 3.15 15.7a6.34 6.34 0 0 0 10.86 4.43 6.3 6.3 0 0 0 1.81-4.43V8.73a8.2 8.2 0 0 0 4.77 1.52V6.8a4.85 4.85 0 0 1-1-.11z" },
} as const;

type Platform = keyof typeof providers;
type Account = { id: string; platform: Platform; name: string; detail?: string };
type AppConfig = {
  ready: boolean;
  id_label: string;
  secret_label: string;
  id_hint: string;
  redirect: string;
  https: boolean;
  via_facebook: boolean;
  mode: string;
};
type Apps = Partial<Record<Platform, AppConfig>>;
type ConnectedState = { accounts: Account[]; canConnect: Partial<Record<Platform, boolean>>; apps: Apps };

async function load(admin: boolean, signal?: AbortSignal): Promise<ConnectedState> {
  const [accounts, status, apps] = await Promise.all([
    request<Account[]>("/api/accounts", { signal }),
    request<{ connect: ConnectedState["canConnect"] }>("/api/status", { signal }),
    admin ? request<Apps>("/api/apps", { signal }) : Promise.resolve({}),
  ]);
  return { accounts, canConnect: status.connect, apps };
}

function put(payload: object): RequestInit {
  return { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) };
}

export function LocalConnectedApps({ admin }: { admin: boolean }) {
  const [data, setData] = useState<ConnectedState>();
  const [setup, setSetup] = useState<Platform>();
  const [confirm, setConfirm] = useState<string>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    load(admin, controller.signal).then(
      (value) => { if (!controller.signal.aborted) { setData(value); setLoading(false); } },
      () => { if (!controller.signal.aborted) { setNotice({ text: "Couldn’t load Connected apps.", error: true }); setLoading(false); } },
    );
    return () => controller.abort();
  }, [admin]);

  async function act(action: () => Promise<void>, success?: string, confidential?: string) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
      if (success) setNotice({ text: success, error: false });
    } catch (error) {
      const text = error instanceof Error ? error.message : "Couldn’t complete the request.";
      setNotice({ text: confidential ? text.split(confidential).join("[secret]") : text, error: true });
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="settings-panel">
      <h2>Connected apps</h2>
      <p>Connect the accounts XOclip posts to. Provider sign-in opens in another tab. After completing sign-in, return here and refresh the accounts.</p>
      <Button type="button" className="mt-3" variant="secondary" disabled={busy || loading}
        onClick={() => void act(async () => setData(await load(admin)), "Accounts refreshed.")}>Refresh accounts</Button>
      {notice && <p className="storage-note" role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      {loading && <p className="mt-4" role="status">Loading connected apps…</p>}
      {data && <div className="connected-apps">
        {(Object.keys(providers) as Platform[]).map((platform) => {
          const { name, text } = providers[platform];
          const mark = marks[platform];
          const config = data.apps[platform];
          const accounts = data.accounts.filter((account) => account.platform === platform);
          return (
            <section className="connected-app" key={platform} aria-label={name}>
              <div className="connected-app-header">
                <span className="connected-app-mark" style={{ background: mark.background }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d={mark.path} /></svg>
                </span>
                <div>
                  <h3>{name}</h3>
                  <p>{text}</p>
                  {config?.via_facebook && <p>Connects through this server’s Facebook app.</p>}
                </div>
                {data.canConnect[platform] ? (
                  <a className={buttonClass()} href={`http://127.0.0.1:8768/oauth/${platform}/start`}
                    target="_blank" rel="noopener noreferrer" aria-label={`${accounts.length ? "Add another" : "Connect"} ${name} (opens in a new tab)`}>
                    {accounts.length ? "Add another" : "Connect"} <ExternalLink size={14} aria-hidden="true" />
                  </a>
                ) : !admin && <span className="status status--processing">Not available here yet</span>}
                {config && !config.via_facebook &&
                  <Button type="button" variant="secondary" aria-expanded={setup === platform}
                    onClick={() => setSetup(setup === platform ? undefined : platform)}>
                    {config.ready ? "App settings" : "Set up"}
                  </Button>}
              </div>
              {platform === "tiktok" && config && (
                <div className="connected-app-mode">
                  <p>{config.mode === "auto"
                    ? "XOclip posts for you. Posts stay private until TikTok reviews the app."
                    : "Finish posting in your TikTok inbox. Use Copy post text to add the caption."}</p>
                  <Button type="button" variant="quiet" disabled={busy} onClick={() => void act(async () => {
                    const tt_mode = config.mode === "auto" ? "inbox" : "auto";
                    await request("/api/settings", put({ tt_mode }));
                    setData({ ...data, apps: { ...data.apps, tiktok: { ...config, mode: tt_mode } } });
                  }, "Posting mode saved. Connect TikTok again for the change to take effect.")}>
                    {config.mode === "auto" ? "Send to my inbox instead" : "Post automatically instead"}
                  </Button>
                </div>
              )}
              {accounts.length > 0 && <ul className="connected-accounts">
                {accounts.map((account) => (
                  <li key={account.id}>
                    <div className="connected-account">
                      <div className="connected-account-name">
                        <img src={`/api/accounts/${encodeURIComponent(account.id)}/avatar`} alt="" width={28} height={28}
                          loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />
                        <div><strong>{account.name}</strong>{account.detail && <p>{account.detail}</p>}</div>
                      </div>
                      {confirm !== account.id && <Button type="button" variant="quiet" disabled={busy}
                        aria-label={`Disconnect ${account.name}`} onClick={() => setConfirm(account.id)}>Disconnect</Button>}
                    </div>
                    {confirm === account.id && <div className="storage-note">
                      <p>Posts still waiting for this account will fail.</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Button type="button" disabled={busy} onClick={() => void act(async () => {
                          await request(`/api/accounts/${encodeURIComponent(account.id)}`, { method: "DELETE" });
                          setData({ ...data, accounts: data.accounts.filter(({ id }) => id !== account.id) });
                          setConfirm(undefined);
                        }, `${account.name} disconnected.`)}>Disconnect</Button>
                        <Button type="button" variant="quiet" disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</Button>
                      </div>
                    </div>}
                  </li>
                ))}
              </ul>}
              {setup === platform && config && (
                <AppSetup key={platform} platform={platform} config={config} busy={busy} close={() => setSetup(undefined)}
                  copy={() => void act(() => navigator.clipboard.writeText(config.redirect), "Redirect URL copied.")}
                  submit={(id, secret) => void act(async () => {
                    const apps = await request<Apps>("/api/apps", put({ platform, client_id: id, client_secret: secret }));
                    setData({ ...data, apps, canConnect: { ...data.canConnect, ...Object.fromEntries(
                      Object.entries(apps).map(([name, app]) => [name, app.ready]),
                    ) } });
                    setSetup(undefined);
                  }, "Setup saved.", secret.trim())} />
              )}
            </section>
          );
        })}
      </div>}
    </section>
  );
}

function AppSetup({ platform, config, busy, copy, submit, close }: {
  platform: Platform;
  config: AppConfig;
  busy: boolean;
  copy: () => void;
  submit: (id: string, secret: string) => void;
  close: () => void;
}) {
  const { name, site, instructions } = providers[platform];
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    submit(String(values.get("client_id") ?? ""), String(values.get("client_secret") ?? ""));
  }
  return (
    <form className="storage-form ai-settings-form" onSubmit={save} method="post">
      <p>Register XOclip in <a className="underline" href={site} target="_blank" rel="noreferrer">{name} developer settings</a>. {instructions}</p>
      <div className="storage-path">
        <code>{config.redirect}</code>
        <Button type="button" variant="secondary" disabled={busy} onClick={copy}><Copy size={15} aria-hidden="true" /> Copy redirect URL</Button>
      </div>
      {(platform === "facebook" || platform === "instagram") &&
        <p>Use <code>{config.redirect.split("/oauth/")[0]}/data-deletion</code> as the Data Deletion Request URL.</p>}
      {!config.https && platform !== "youtube" && <p>{name} requires an HTTPS callback. Set <code>XOCLIP_PUBLIC_URL</code> to the HTTPS address of XOclip.</p>}
      <label>{config.id_label}<input name="client_id" type="text" maxLength={200} autoComplete="off" spellCheck={false}
        placeholder={config.ready ? `Saved: ${config.id_hint}` : ""} disabled={busy} /></label>
      <label>{config.secret_label}<input name="client_secret" type="password" maxLength={300} autoComplete="new-password"
        placeholder={config.ready ? "Saved. Leave blank to keep it." : ""} disabled={busy} /></label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>Save</Button>
        <Button type="button" variant="quiet" disabled={busy} onClick={close}>Close</Button>
      </div>
    </form>
  );
}
