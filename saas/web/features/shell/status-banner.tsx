"use client";

import { Copy, Download, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

// The status banner from the built-in shell (`drawShell`). The update notice and the unconfirmed-email notice
// share it; the built-in shows one banner at a time and this keeps that order.
export type Update = {
  current?: string;
  latest?: string;
  behind?: number;
  restart?: boolean;
  url?: string;
  notes?: { title: string; date: string }[];
};

// `xoclip_update_seen` is the key the built-in page uses, so the two agree about what has been dismissed.
export const UPDATE_SEEN = "xoclip_update_seen";

const ASK_AI = "Update this XOclip folder to the latest version from GitHub (git pull), keep my .env and data folder as they are, install any new requirements, and restart XOclip. Read AGENTS.md first: if this folder's path is long or inside a temporary or assistant workspace, ask me before moving it to a short folder like C:\\xoclip, and never delete anything without asking.";

export function StatusBanner({ update, unverifiedEmail, onResend, onDismissUpdate }: {
  update?: Update | null;
  unverifiedEmail?: string;
  onResend: () => void;
  onDismissUpdate: () => void;
}) {
  const [seen, setSeen] = useState("");
  const [showing, setShowing] = useState(false);

  useEffect(() => {
    try { setSeen(localStorage.getItem(UPDATE_SEEN) || ""); } catch { /* A private window forgets. */ }
  }, []);

  // A notice for a version already dismissed stays away until a newer one arrives.
  const fresh = Boolean(update && update.latest && update.latest !== seen);

  function dismiss() {
    try { localStorage.setItem(UPDATE_SEEN, update?.latest || ""); } catch { /* It comes back next visit. */ }
    setSeen(update?.latest || "");
    onDismissUpdate();
  }

  if (unverifiedEmail) {
    return (
      <div className="vb" role="status">
        <TriangleAlert size={16} aria-hidden="true" />
        <span>Confirm your email to start clipping. We sent a link to <b>{unverifiedEmail}</b>.</span>
        <Button type="button" variant="secondary" className="px-2" onClick={onResend}>Send a new link</Button>
      </div>
    );
  }

  if (fresh && update) {
    return (
      <>
        <div className="vb" role="status">
          <Download size={16} aria-hidden="true" />
          <span>{update.restart
            ? <><b>The new version is downloaded.</b> Close XOclip and start it again to use it.</>
            : <>A new version of XOclip is out{update.behind ? <>: <b>{update.behind} update{update.behind === 1 ? "" : "s"}</b> since yours</> : ""}.</>}</span>
          <Button type="button" className="px-2" onClick={() => setShowing(true)}>{update.restart ? "What's new" : "How to update"}</Button>
          <Button type="button" variant="quiet" className="px-2" aria-label="Hide until the next version" onClick={dismiss}>Later</Button>
        </div>
        {showing && <UpdateDialog update={update} onClose={(later) => { setShowing(false); if (later) dismiss(); }} />}
      </>
    );
  }
  return null;
}

// `updateHow` in the built-in page: what changed, and the two ways to update.
function UpdateDialog({ update, onClose }: { update: Update; onClose: (later: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="collection-dialog update-dialog" aria-labelledby="update-title"
      onCancel={(event) => { event.preventDefault(); onClose(false); }}>
      <div className="dlg">
        <h2 id="update-title">{update.restart ? "The new version is ready" : "A new version of XOclip is out"}</h2>
        <p className="help">{update.restart
          ? <>The new files are already in the XOclip folder. <b>Close XOclip and start it again</b> to use them.</>
          : <>You're on <b>{update.current}</b>. {update.behind
            ? <>{update.behind} update{update.behind === 1 ? " has" : "s have"} been added since.</>
            : "Newer changes have been added since."}</>} Your settings, keys and clips stay as they are.</p>
        {Boolean(update.notes?.length) && (
          <ul>{update.notes!.map((note) => <li key={note.title}>{note.title} <small>{note.date}</small></li>)}</ul>
        )}
        {!update.restart && (
          <>
            <Command label="Ask your AI coding assistant (Claude, Cursor, Copilot...)" text={ASK_AI} />
            <Command label="Or run it yourself, in the XOclip folder" text="git pull && pip install -r requirements.txt" />
          </>
        )}
        <p className="sub">
          {!update.restart && <>Then stop XOclip and start it again. With Docker, run <code>git pull && docker compose up -d --build</code> instead. </>}
          {update.url && <a className="lnk" href={update.url} target="_blank" rel="noopener noreferrer">See every change on GitHub</a>}
        </p>
        <div className="dlg-foot">
          <Button type="button" variant="secondary" onClick={() => onClose(true)}>Remind me next version</Button>
          <Button type="button" onClick={() => onClose(false)}>Got it</Button>
        </div>
      </div>
    </dialog>
  );
}

function Command({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <h3>{label}</h3>
      <div className="cmd">
        <code>{text}</code>
        <Button type="button" variant="secondary" className="px-2" aria-label="Copy this text"
          onClick={async () => {
            try { await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* Select it by hand. */ }
          }}>
          <Copy size={14} aria-hidden="true" /> {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </>
  );
}
