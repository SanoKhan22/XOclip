"use client";

import { ChartColumn, LogOut, MessageSquare, Play, Settings2, User } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

// `openAcct` in web/dashboard.js:480. With sign-in off there is no identity block and no sign-out, because there
// is nobody to sign out and no address to show.
export type Account = { name?: string; email?: string; photo?: number };

export function AccountMenu({ user, accounts, follow, onTour }: { user?: Account; accounts: boolean; follow?: string; onTour?: () => void }) {
  const [open, setOpen] = useState(false);
  const [noLink, setNoLink] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // The initial shown in the trigger, the same idea as `meAvatar` in the built-in shell.
  const initial = (user?.name || user?.email || "?").trim().charAt(0).toUpperCase();

  return (
    <div className="account" ref={box}>
      <button type="button" className="account-btn" aria-haspopup="menu" aria-expanded={open}
        aria-label={accounts ? `Account: ${user?.name || user?.email || "signed in"}` : "Account"}
        onClick={() => setOpen(!open)}>
        {accounts ? <span className="account-avatar" aria-hidden="true">{initial}</span> : <User size={17} aria-hidden="true" />}
      </button>

      {noLink && <p className="account-note" role="status">There&apos;s no feedback link on this server.</p>}
      {open && (
        <div className="account-pop" role="menu" aria-label="Account">
          {accounts && (
            <div className="account-who">
              <b>{user?.name || user?.email}</b>
              <span>{user?.email}</span>
            </div>
          )}
          <Link role="menuitem" className="account-item" href="/settings/" onClick={() => setOpen(false)}>
            <Settings2 size={15} aria-hidden="true" /> Settings
          </Link>
          <Link role="menuitem" className="account-item" href="/settings/usage/" onClick={() => setOpen(false)}>
            <ChartColumn size={15} aria-hidden="true" /> AI usage
          </Link>
          <button role="menuitem" type="button" className="account-item" onClick={() => { setOpen(false); onTour?.(); }}>
            <Play size={15} aria-hidden="true" /> Take the tour
          </button>
          <button role="menuitem" type="button" className="account-item" onClick={() => {
            setOpen(false);
            // The built-in only offers this when the server names a follow link, and opens it in a new tab.
            if (!follow) { setNoLink(true); return; }
            setNoLink(false);
            window.open(follow, "_blank", "noopener");
          }}>
            <MessageSquare size={15} aria-hidden="true" /> Send feedback
          </button>
          {accounts && (
            <button role="menuitem" type="button" className="account-item danger"
              onClick={async () => {
                setOpen(false);
                try { await fetch("/api/auth/logout", { method: "POST" }); } catch { /* The page reload shows the truth. */ }
                window.location.assign("/");
              }}>
              <LogOut size={15} aria-hidden="true" /> Sign out
            </button>
          )}
        </div>
      )}
    </div>
  );
}
