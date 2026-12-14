"use client";

import { ChevronsLeft, ChevronsRight, Film, FolderOpen, House, Menu, Settings, Upload, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { CreatorNavigation, LocalCreatorsProvider } from "@/features/creators/local-creators";
import { Button, buttonClass } from "@/components/ui/button";
import { NotificationBell } from "@/features/shell/notifications";
import { AccountMenu, type Account } from "@/features/shell/account-menu";
import { Tour } from "@/features/shell/tour";
import { StatusBanner } from "@/features/shell/status-banner";
import { HostedSignIn } from "@/features/staging/hosted-dashboard";
import { useHostedSession } from "@/features/staging/hosted-session";

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const local = process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1";
  const cloud = process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1";
  const route = pathname.replace(/\/$/, "");
  if (route.startsWith("/staging/") || (route === "/staging" && !cloud)) return children;
  // A route missing from this list loses the shell entirely - no rail, no nav - which is exactly what happened to
  // `/settings/usage` when Usage moved into Settings. Sections are listed explicitly because the shell is a static export
  // and cannot pattern-match a prefix at runtime.
  const hosted = cloud && ["", "/videos", "/creators", "/settings/profile", "/settings/security", "/settings/usage",
    "/settings/ai", "/usage", "/staging"].includes(route);
  const shell = <Shell local={local} hosted={hosted} cloud={cloud}>{children}</Shell>;
  if (hosted && route === "/creators") return <LocalCreatorsProvider hosted>{shell}</LocalCreatorsProvider>;
  return local && !hosted ? <LocalCreatorsProvider>{shell}</LocalCreatorsProvider> : shell;
}

function Shell({ children, local, hosted, cloud }: {
  children: ReactNode; local: boolean; hosted: boolean; cloud: boolean;
}) {
  const pathname = usePathname();
  const settings = pathname === "/settings" || pathname.startsWith("/settings/");
  const videos = pathname.replace(/\/$/, "") === "/videos";
  const dashboard = local || hosted;
  const legacy = local && !hosted;
  const settingsReturn = pathname.startsWith("/settings/ai") ? "/settings/ai/" : "/settings/profile/";
  const account = useHostedSession(cloud, videos ? "/videos/" : settings ? settingsReturn : pathname === "/usage/" ? "/usage/" : pathname === "/creators/" ? "/creators/" : "/");
  // The unread count comes from /api/status, which the whole page already loads.
  const [unread, setUnread] = useState(0);
  const [user, setUser] = useState<Account>();
  const [accounts, setAccounts] = useState(false);
  // `localStorage.setItem("mini", ...)` in the built-in shell: the collapsed rail is remembered.
  const [mini, setMini] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [tour, setTour] = useState(false);
  const [meta, setMeta] = useState<{ update?: unknown; verified?: boolean; follow?: string }>({});
  const [notice, setNotice] = useState("");

  useEffect(() => {
    try { setMini(localStorage.getItem("mini") === "1"); } catch { /* A private window cannot remember. */ }
  }, []);

  function collapse(next: boolean) {
    setMini(next);
    try { localStorage.setItem("mini", next ? "1" : ""); } catch { /* Keep going without the memory. */ }
  }
  useEffect(() => {
    if (!legacy) return;
    const controller = new AbortController();
    fetch("/api/status", { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((status) => {
        if (controller.signal.aborted) return;
        setUnread(Number(status?.unread ?? 0));
        setUser(status?.user ?? undefined);
        setAccounts(status?.accounts !== false);
        setMeta({ update: status?.update ?? null, verified: status?.user?.verified, follow: status?.links?.follow });
      })
      .catch(() => { /* No badge beats a broken header. */ });
    return () => controller.abort();
  }, [legacy, pathname]);

  return (
    <div className={dashboard ? "workspace workspace-local" : "workspace"}>
      <a className="skip-link" href="#main">Skip to content</a>
      {drawer && <button type="button" className="rail-scrim" aria-label="Close the menu" onClick={() => setDrawer(false)} />}
      <aside className={dashboard ? `rail local-rail${drawer ? " open" : mini ? " mini" : ""}` : "rail"}
        onClick={(event) => {
          if (drawer && event.target instanceof Element && event.target.closest("a[href], [data-close-drawer]")) setDrawer(false);
        }}>
        <Link className="brand" href="/">
          <img src="/xoclip-mark.svg" width={28} height={28} alt="" />
          XOclip
        </Link>
        {dashboard ? (
          <>
            {/* Profile and Usage are NOT here. Both are account settings, and both were competing with the four things a creator
                actually does: Profile linked to the same URL as Settings below, and Usage is a billing page. They live in
                Settings now, beside each other. See docs/superpowers/specs/2026-12-14-settings-and-rail-design.md. */}
            <nav className="local-navigation" aria-label="Workspace">
              <Link className="rail-link" href="/" aria-current={pathname === "/" ? "page" : undefined}>
                <House size={16} aria-hidden="true" /> Home
              </Link>
              <Link className="rail-link" href="/videos/" aria-current={pathname === "/videos/" || pathname === "/videos" ? "page" : undefined}><Film size={16} aria-hidden="true" /> All videos</Link>
              {/* A CHILD of Home, not a sibling. It scrolls to the section on the page it is already on, so it belongs under
                  Home and only while Home is open - which also makes the menu's shape change explainable rather than random.
                  The indent and the connector line are what say "this belongs to the item above". */}
              {hosted && pathname === "/" && (
                <a className="rail-link rail-child" href="#recent-clip-jobs">
                  <FolderOpen size={16} aria-hidden="true" /> Recent jobs
                </a>
              )}
            </nav>
            {(legacy || (hosted && pathname.startsWith("/creators"))) && <Suspense fallback={null}><CreatorNavigation /></Suspense>}
            {hosted && !pathname.startsWith("/creators") && <Link className="rail-link" href="/creators/" title="Creators"><Users size={16} aria-hidden="true" /> Creators</Link>}
            {/* Settings sits at the BOTTOM of the rail, with Collapse under it. `local-settings` carries the `margin-top: auto`
                that pushes both down; Collapse must not have its own, or the free space is split between them and Settings
                floats halfway up the rail. */}
            <Link className="rail-link local-settings" href={local ? "/settings/" : "/settings/profile/"} aria-current={settings ? "page" : undefined} title="Settings"><Settings size={16} aria-hidden="true" /> Settings</Link>
            <button type="button" className="rail-link rail-toggle" aria-label={mini ? "Expand the sidebar" : "Collapse the sidebar"}
              onClick={() => collapse(!mini)}>
              {mini ? <ChevronsRight size={16} aria-hidden="true" /> : <ChevronsLeft size={16} aria-hidden="true" />}
              <span>Collapse</span>
            </button>
          </>
        ) : (
          <>
            <nav aria-label="Workspace">
              <Link className="rail-link" href="/"><FolderOpen size={17} aria-hidden="true" /> Projects</Link>
            </nav>
            <span className="rail-note">Design preview</span>
          </>
        )}
      </aside>

      <div className="workspace-body">
        <header className="topbar">
          {dashboard && (
            <button type="button" className="rail-open" aria-label="Show the menu" onClick={() => setDrawer(true)}>
              <Menu size={18} aria-hidden="true" />
            </button>
          )}
          <span className="topbar-label">{dashboard && pathname === "/" ? "Home" : dashboard && videos ? "All videos" : dashboard && settings ? "Settings" : "Creator workspace"}</span>
          {legacy && <NotificationBell unread={unread} onCountChange={setUnread} />}
          {legacy && <AccountMenu user={user} accounts={accounts} follow={meta.follow} onTour={() => setTour(true)} />}
          {cloud && (account.user ? (
            <Button type="button" variant="secondary" onClick={() => void account.signOut()}>Sign out</Button>
          ) : <HostedSignIn account={account} />)}
          {!local && !hosted && <Link className={buttonClass()} href="/upload/">
            <Upload size={16} aria-hidden="true" /> Upload video
          </Link>}
        </header>
        <main className="content" id="main" tabIndex={-1}>
          {legacy && (
            <StatusBanner update={meta.update as never}
              unverifiedEmail={meta.verified === false ? user?.email : undefined}
              onDismissUpdate={() => setMeta((current) => ({ ...current, update: null }))}
              onResend={async () => {
                try {
                  const response = await fetch("/api/auth/resend-verification", { method: "POST" });
                  const result = await response.json().catch(() => null);
                  if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t send the link.");
                  setNotice(result?.verified
                    ? "Your email is already confirmed."
                    : result?.mail_ready
                      ? `New link sent to ${user?.email}. Check your spam folder too.`
                      : "Email isn't set up on this server yet, so the link was written to the server log.");
                } catch (reason) {
                  setNotice(reason instanceof Error ? reason.message : "Couldn’t send the link.");
                }
              }} />
          )}
          {cloud && account.user && account.error && <p role="alert">{account.error}</p>}
          {legacy && notice && <p className="vb-note" role="status">{notice}</p>}
          {children}
        </main>
        {legacy && tour && <Tour onClose={() => {
          setTour(false);
          void fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tour_done: true }) }).catch(() => { /* It will be offered again next time. */ });
        }} />}
      </div>
    </div>
  );
}
