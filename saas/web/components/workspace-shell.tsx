"use client";

import { Film, FolderOpen, House, Settings, Upload } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { CreatorNavigation, LocalCreatorsProvider } from "@/features/creators/local-creators";
import { buttonClass } from "@/components/ui/button";

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/staging" || pathname.startsWith("/staging/")) return children;
  const local = process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1";
  const shell = <Shell local={local}>{children}</Shell>;
  return local ? <LocalCreatorsProvider>{shell}</LocalCreatorsProvider> : shell;
}

function Shell({ children, local }: { children: ReactNode; local: boolean }) {
  const pathname = usePathname();
  const settings = pathname === "/settings" || pathname.startsWith("/settings/");

  return (
    <div className={local ? "workspace workspace-local" : "workspace"}>
      <a className="skip-link" href="#main">Skip to content</a>
      <aside className="rail">
        <Link className="brand" href="/">
          <img src="/xoclip-mark.svg" width={28} height={28} alt="" />
          XOclip
        </Link>
        {local ? (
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
          <span className="topbar-label">{local && pathname === "/" ? "Home" : local && pathname.replace(/\/$/, "") === "/videos" ? "All videos" : local && settings ? "Settings" : "Creator workspace"}</span>
          {!local && <Link className={buttonClass()} href="/upload/">
            <Upload size={16} aria-hidden="true" /> Upload video
          </Link>}
        </header>
        <main className="content" id="main" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}
