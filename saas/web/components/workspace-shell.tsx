import { FolderOpen, Upload } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/components/ui/button";

export function WorkspaceShell({ children }: { children: ReactNode }) {
  return (
    <div className="workspace">
      <a className="skip-link" href="#main">Skip to content</a>
      <aside className="rail">
        <Link className="brand" href="/">
          <img src="/xoclip-mark.svg" width={28} height={28} alt="" />
          XOclip
        </Link>
        <nav aria-label="Workspace">
          <Link className="rail-link" href="/"><FolderOpen size={17} aria-hidden="true" /> Projects</Link>
        </nav>
        <span className="rail-note">Design preview</span>
      </aside>

      <div className="workspace-body">
        <header className="topbar">
          <span className="topbar-label">Creator workspace</span>
          <Link className={buttonClass()} href="/upload/">
            <Upload size={16} aria-hidden="true" /> Upload video
          </Link>
        </header>
        <main className="content" id="main" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}
