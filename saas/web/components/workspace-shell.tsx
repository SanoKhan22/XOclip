"use client";

import { Film, FolderOpen, House, Settings, Upload } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { CreatorNavigation, LocalCreatorsProvider } from "@/features/creators/local-creators";
import { buttonClass } from "@/components/ui/button";
import { NotificationBell } from "@/features/shell/notifications";

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/staging" || pathname.startsWith("/staging/")) return children;
  const local = process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1";
  const hosted = !local && process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1"
    && (pathname === "/" || pathname.replace(/\/$/, "") === "/videos");
  const shell = <Shell local={local} hosted={hosted}>{children}</Shell>;
  return local ? <LocalCreatorsProvider>{shell}</LocalCreatorsProvider> : shell;
}

function Shell({ children, local, hosted }: { children: ReactNode; local: boolean; hosted: boolean }) {
  const pathname = usePathname();
  const settings = pathname === "/settings" || pathname.startsWith("/settings/");
  const videos = pathname.replace(/\/$/, "") === "/videos";
  const BrandLink = hosted ? "a" : Link;
  // The unread count comes from /api/status, which the whole page already loads.
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!local) return;
    const controller = new AbortController();
    fetch("/api/status", { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((status) => { if (!controller.signal.aborted) setUnread(Number(status?.unread ?? 0)); })
      .catch(() => { /* No badge beats a broken header. */ });
    return () => controller.abort();
  }, [local, pathname]);

  return (
    <div className={local || hosted ? "workspace workspace-local" : "workspace"}>
      <a className="skip-link" href="#main">Skip to content</a>
      <aside className="rail">
        <BrandLink className="brand" href="/">
          <img src="/xoclip-mark.svg" width={28} height={28} alt="" />
          XOclip
        </BrandLink>
        {hosted ? (
          <nav className="local-navigation" aria-label="Workspace">
            <a className="rail-link" href="/" aria-current={pathname === "/" ? "page" : undefined}><House size={16} aria-hidden="true" /> Home</a>
            <a className="rail-link" href="/videos/" aria-current={videos ? "page" : undefined}><Film size={16} aria-hidden="true" /> All videos</a>
            {!videos && <a className="rail-link" href="#recent-clip-jobs"><FolderOpen size={16} aria-hidden="true" /> Recent jobs</a>}
          </nav>
        ) : local ? (
          <>
            <nav className="local-navigation" aria-label="Workspace">
              <Link className="rail-link" href="/" aria-current={pathname === "/" ? "page" : undefined}>
                <House size={16} aria-hidden="true" /> Home
              </Link>
              <Link className="rail-link" href="/videos/" aria-current={pathname === "/videos/" || pathname === "/videos" ? "page" : undefined}><Film size={16} aria-hidden="true" /> All videos</Link>
            </nav>
            <Suspense fallback={null}><CreatorNavigation /></Suspense>
            <Link className="rail-link local-settings" href="/settings/" aria-current={settings ? "page" : undefined}><Settings size={16} aria-hidden="true" /> Settings</Link>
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
          <span className="topbar-label">{(local || hosted) && pathname === "/" ? "Home" : (local || hosted) && videos ? "All videos" : local && settings ? "Settings" : "Creator workspace"}</span>
          {local && <NotificationBell unread={unread} onCountChange={setUnread} />}
          {!local && !hosted && <Link className={buttonClass()} href="/upload/">
            <Upload size={16} aria-hidden="true" /> Upload video
          </Link>}
        </header>
        <main className="content" id="main" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}
