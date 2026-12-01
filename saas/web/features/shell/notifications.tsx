"use client";

import { Bell, Radio, Scissors, TriangleAlert, User } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

// The bell in the built-in shell (`openBell` in web/dashboard.js:465). Notices arrive already written by the
// server; this only decides how to show them and how old they are.
export type Notice = {
  id: number;
  t: number;
  kind: string;
  title: string;
  body?: string;
  link?: string;
  read: boolean;
};

// `ago` in the built-in page: "just now", then minutes, then hours, then a date.
export function ago(at: number) {
  const seconds = Date.now() / 1000 - at;
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

// NT_ICON in the built-in page, so each kind reads at a glance.
function iconFor(kind: string) {
  switch (kind) {
    case "live": return <Radio size={15} aria-hidden="true" />;
    case "clips": return <Scissors size={15} aria-hidden="true" />;
    case "post":
    case "fail": return <TriangleAlert size={15} aria-hidden="true" />;
    case "account": return <User size={15} aria-hidden="true" />;
    default: return <Bell size={15} aria-hidden="true" />;
  }
}

export function NotificationBell({ unread, onCountChange }: { unread: number; onCountChange: (next: number) => void }) {
  const [open, setOpen] = useState(false);
  const [notices, setNotices] = useState<Notice[]>();
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);

  // `if (S.vmenu && !e.target.closest(...))`: close on a click outside and on Escape.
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

  const markAllRead = useCallback(async () => {
    try {
      await fetch("/api/notifications/read", { method: "POST" });
      onCountChange(0);
      setNotices((current) => current?.map((notice) => ({ ...notice, read: true })));
    } catch { /* The badge stays until it can be saved. */ }
  }, [onCountChange]);

  async function show() {
    if (open) { setOpen(false); return; }
    setOpen(true);
    setError("");
    setNotices(undefined);
    try {
      const response = await fetch("/api/notifications", { cache: "no-store" });
      if (!response.ok) throw new Error("Couldn’t load your notifications.");
      const result = await response.json();
      setNotices(result.items ?? []);
      // The built-in clears the badge a moment after opening, not while it is loading.
      if (result.unread) window.setTimeout(() => { void markAllRead(); }, 1500);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t load your notifications.");
    }
  }

  const badge = unread > 9 ? "9+" : String(unread);
  return (
    <div className="bell" ref={box}>
      <button type="button" className="bell-btn" aria-haspopup="dialog" aria-expanded={open}
        aria-label={unread ? `Notifications, ${unread} new` : "Notifications"} onClick={() => void show()}>
        <Bell size={17} aria-hidden="true" />
        {unread > 0 && <span className="bell-dot" aria-hidden="true">{badge}</span>}
      </button>

      {open && (
        <div className="bell-pop" role="dialog" aria-label="Notifications">
          <div className="bell-head">
            <h3>Notifications</h3>
            {unread > 0 && <button type="button" onClick={() => void markAllRead()}>Mark all as read</button>}
          </div>
          {error && <p className="bell-empty" role="alert">{error}</p>}
          {!error && notices === undefined && <p className="bell-empty">Loading…</p>}
          {!error && notices !== undefined && (notices.length ? (
            <div className="bell-list">
              {notices.map((notice) => (
                <button type="button" key={notice.id} className={`notice ${notice.read ? "" : "new"}`}
                  onClick={() => { if (notice.link) window.location.assign(notice.link); }}>
                  <i>{iconFor(notice.kind)}</i>
                  <span className="tx">
                    <b>{notice.title}</b>
                    {notice.body && <span>{notice.body}</span>}
                    <small>{ago(notice.t)}</small>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="bell-empty">Nothing yet. Recordings, finished clips and posts that need a look show up here.</p>
          ))}
        </div>
      )}
    </div>
  );
}
