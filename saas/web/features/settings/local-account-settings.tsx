"use client";

import { LogOut, Trash2 } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { request } from "./local-settings-request";

const studio = "http://127.0.0.1:8768";
const avatarGradients = [
  ["#FF8B33", "#FFB27A"], ["#7C5CFF", "#B9A7FF"], ["#0EA5E9", "#7DD3FC"], ["#10B981", "#6EE7B7"],
  ["#F43F5E", "#FDA4AF"], ["#F59E0B", "#FDE68A"], ["#EC4899", "#F9A8D4"], ["#14B8A6", "#99F6E4"],
];

export type LocalUser = {
  email: string;
  name: string;
  is_admin: boolean;
  has_password: boolean;
  google: boolean;
  created_at?: number;
  verified?: boolean;
  photo?: number;
};

function post(payload?: object): RequestInit {
  return payload ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  } : { method: "POST" };
}

export function LocalProfile({ user, onSignOut }: { user: LocalUser; onSignOut?: () => void }) {
  const [photoFailed, setPhotoFailed] = useState(false);
  let hash = 0;
  for (const character of user.email || user.name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  const [start, end] = avatarGradients[hash % avatarGradients.length];
  const joined = user.created_at && new Date(user.created_at * 1000)
    .toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

  return (
    <section className="settings-panel">
      <h2>Profile</h2>
      <p>This is how you appear in XOclip.</p>
      <div className="local-profile">
        {user.photo && !photoFailed ? (
          <img className="local-profile-avatar" src={`/api/me/photo?v=${encodeURIComponent(user.photo)}`} alt=""
            width={48} height={48} onError={() => setPhotoFailed(true)} />
        ) : (
          <span className="local-profile-avatar" aria-hidden="true" style={{ background: `linear-gradient(135deg,${start},${end})` }}>
            {(user.name || "?")[0].toUpperCase()}
          </span>
        )}
        <div><strong>{user.name}</strong><p>{user.email}</p></div>
      </div>
      <dl className="local-profile-details">
        <div><dt>Email</dt><dd>{user.email} <span className={`status ${user.verified === false ? "status--processing" : "status--ready"}`}>{user.verified === false ? "Not confirmed" : "Confirmed"}</span></dd></div>
        <div><dt>Sign-in method</dt><dd>{user.google ? (user.has_password ? "Google and password" : "Google") : "Email and password"}</dd></div>
        {!onSignOut && <div><dt>Account type</dt><dd>{user.is_admin ? "Admin" : "Standard"}</dd></div>}
        {joined ? <div><dt>Member since</dt><dd>{joined}</dd></div> : null}
      </dl>
      {onSignOut ? <Button type="button" className="mt-4" variant="secondary" onClick={onSignOut}>
        <LogOut size={16} aria-hidden="true" /> Sign out
      </Button> : user.google && <p className="mt-4">Your name and picture come from your Google account.</p>}
    </section>
  );
}

export function LocalSecurity({ user }: { user: LocalUser }) {
  const [hasPassword, setHasPassword] = useState(user.has_password);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [confirmed, setConfirmed] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const confirmation = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  async function run(action: () => Promise<void>, showError: (message: string) => void, privateValues: string[] = []) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
    } catch (error) {
      let text = error instanceof Error ? error.message : "XOclip couldn’t complete the request.";
      for (const value of privateValues.filter(Boolean)) text = text.split(value).join("[password]");
      showError(text);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const showError = (text: string) => setNotice({ text, error: true });

  function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const current = String(values.get("current") ?? "");
    const next = String(values.get("new") ?? "");
    void run(async () => {
      await request("/api/auth/password", post({ current, new: next }));
      setHasPassword(true);
      form.reset();
      setNotice({ text: `Password ${hasPassword ? "changed" : "set"}. Other devices were signed out.`, error: false });
    }, showError, [current, next]);
  }

  const matches = !!user.email && confirmed.trim().toLowerCase() === user.email.toLowerCase();
  const exit = () => window.location.assign(studio + "/");

  function deleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!matches) return;
    setDeleteError("");
    void run(async () => {
      await request("/api/account/delete", post({ confirm: confirmed.trim() }));
      exit();
    }, setDeleteError);
  }

  return (
    <div className="local-security">
      {notice && <p className="storage-note" role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      <section className="settings-panel">
        <h2>Password</h2>
        <p>{hasPassword ? "Change the password you use to sign in. Other devices are signed out when you do." :
          user.google ? "You sign in with Google. You can also set a password, to sign in with your email." : ""}</p>
        <form className="storage-form ai-settings-form" onSubmit={savePassword} method="post">
          {hasPassword && <label>Current password<input name="current" type="password" autoComplete="current-password" required disabled={busy} /></label>}
          <label>{hasPassword ? "New password" : "Password"}<input name="new" type="password" autoComplete="new-password" placeholder="At least 8 characters" minLength={8} maxLength={200} required disabled={busy} /></label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>{hasPassword ? "Change password" : "Set password"}</Button>
            {hasPassword && <a className={buttonClass("quiet")} href={studio + "/reset"}>Forgot it?</a>}
          </div>
        </form>
      </section>
      <section className="settings-panel">
        <h2>Sessions</h2>
        <p>Sign out of XOclip on this device. Changing your password signs out every other device too.</p>
        <Button type="button" className="mt-3" variant="secondary" disabled={busy} onClick={() => void run(async () => {
          await request("/api/auth/logout", post());
          exit();
        }, showError)}><LogOut size={16} aria-hidden="true" /> Sign out</Button>
      </section>
      <section className="settings-panel">
        <h2 className="text-red-800">Delete account</h2>
        <p>Removes your account and everything in it for good: creators, recordings, videos, clips and history.</p>
        <Button ref={opener} type="button" className="account-danger mt-3" disabled={busy} onClick={() => {
          setConfirmed("");
          setDeleteError("");
          confirmation.current?.showModal();
        }}><Trash2 size={16} aria-hidden="true" /> Delete my account</Button>
      </section>
      <dialog ref={confirmation} className="account-delete-dialog" aria-labelledby="account-delete-title"
        onCancel={(event) => { if (inFlight.current) event.preventDefault(); }}
        onClose={() => opener.current?.focus({ preventScroll: true })}>
        <form className="settings-panel" method="post" onSubmit={deleteAccount}>
          <h2 id="account-delete-title">Delete your account?</h2>
          <p>This removes your account and everything in it for good: creators, recordings, videos, clips, connected accounts and history.</p>
          <label className="account-confirm-label">Type <strong>{user.email}</strong> to confirm
            <input autoFocus type="text" autoComplete="off" spellCheck={false} value={confirmed} disabled={busy}
              onChange={(event) => setConfirmed(event.target.value)} />
          </label>
          {deleteError && <p className="storage-note" role="alert">{deleteError}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => confirmation.current?.close()}>Cancel</Button>
            <Button type="submit" className="account-danger" disabled={!matches || busy}>Delete my account</Button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
