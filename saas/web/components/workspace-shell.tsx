"use client";

import { ChevronsLeft, ChevronsRight, Film, FolderOpen, House, Menu, Settings, Upload } from "lucide-react";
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
  if (pathname === "/staging" || pathname.startsWith("/staging/")) return children;
  const local = process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1";
  const route = pathname.replace(/\/$/, "");
  const cloud = process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1";
  const hosted = cloud && ["", "/videos", "/settings/profile", "/usage"].includes(route);
  const shell = <Shell local={local} hosted={hosted} cloud={cloud}>{children}</Shell>;
  return local && !hosted ? <LocalCreatorsProvider>{shell}</LocalCreatorsProvider> : shell;
}

function Shell({ children, local, hosted, cloud }: {
  children: ReactNode; local: boolean; hosted: boolean; cloud: boolean;
}) {
  const pathname = usePathname();
  const settings = pathname === "/settings" || pathname.startsWith("/settings/");
  const videos = pathname.replace(/\/$/, "") === "/videos";
  const BrandLink = hosted && !local ? "a" : Link;
  const legacy = local && !hosted;
  const account = useHostedSession(cloud, videos ? "/videos/" : settings ? "/settings/profile/" : pathname === "/usage/" ? "/usage/" : "/");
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
    <div className={local || hosted ? "workspace workspace-local" : "workspace"}>
      <a className="skip-link" href="#main">Skip to content</a>
      {drawer && <button type="button" className="rail-scrim" aria-label="Close the menu" onClick={() => setDrawer(false)} />}
      <aside className={hosted && !local ? "rail max-[860px]:static! max-[860px]:transform-none!"
        : local ? `rail local-rail${drawer ? " open" : mini ? " mini" : ""}` : "rail"}
        onClick={(event) => {
          if (drawer && event.target instanceof Element && event.target.closest("a[href]")) setDrawer(false);
        }}>
        <BrandLink className="brand" href="/">
          <img src="/xoclip-mark.svg" width={28} height={28} alt="" />
          XOclip
        </BrandLink>
        {hosted && !local ? (
          <nav className="local-navigation flex-wrap" aria-label="Workspace">
            <a className="rail-link" href="/" aria-current={pathname === "/" ? "page" : undefined}><House size={16} aria-hidden="true" /> Home</a>
            <a className="rail-link" href="/videos/" aria-current={videos ? "page" : undefined}><Film size={16} aria-hidden="true" /> All videos</a>
            {pathname === "/" && <a className="rail-link" href="#recent-clip-jobs"><FolderOpen size={16} aria-hidden="true" /> Recent jobs</a>}
            <a className="rail-link" href="/settings/profile/" aria-current={settings ? "page" : undefined}><Settings size={16} aria-hidden="true" /> Profile</a>
            <a className="rail-link" href="/usage/" aria-current={pathname.replace(/\/$/, "") === "/usage" ? "page" : undefined}>Usage</a>
          </nav>
        ) : local ? (
          <>
            <nav className="local-navigation" aria-label="Workspace">
              <Link className="rail-link" href="/" aria-current={pathname === "/" ? "page" : undefined}>
                <House size={16} aria-hidden="true" /> Home
              </Link>
              <Link className="rail-link" href="/videos/" aria-current={pathname === "/videos/" || pathname === "/videos" ? "page" : undefined}><Film size={16} aria-hidden="true" /> All videos</Link>
              {hosted && pathname === "/" && <a className="rail-link" href="#recent-clip-jobs"><FolderOpen size={16} aria-hidden="true" /> Recent jobs</a>}
              {cloud && <Link className="rail-link" href="/settings/profile/">Profile</Link>}
              {cloud && <Link className="rail-link" href="/usage/">Usage</Link>}
            </nav>
            {legacy && <Suspense fallback={null}><CreatorNavigation /></Suspense>}
            <Link className="rail-link local-settings" href="/settings/" aria-current={settings ? "page" : undefined}><Settings size={16} aria-hidden="true" /> Settings</Link>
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
          {local && (
            <button type="button" className="rail-open" aria-label="Show the menu" onClick={() => setDrawer(true)}>
              <Menu size={18} aria-hidden="true" />
            </button>
          )}
          <span className="topbar-label">{(local || hosted) && pathname === "/" ? "Home" : (local || hosted) && videos ? "All videos" : local && settings ? "Settings" : "Creator workspace"}</span>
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
