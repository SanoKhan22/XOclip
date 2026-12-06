import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { HostedQueryProvider } from "@/features/staging/hosted-query";
import { HostedSessionProvider } from "@/features/staging/hosted-session";
import "./globals.css";

// The build this export came from. Written into the head so a page can be compared against the API that
// serves it, which is what makes a stale bundle distinguishable from a live one (Goals.md G0.1). Without a
// consumer Next tree-shakes the value away, so it has to reach the markup.
const BUILD = process.env.NEXT_PUBLIC_XOCLIP_BUILD ?? "unknown";

export const metadata: Metadata = {
  title: "XOclip | Creator workspace",
  description: "XOclip’s creator workspace.",
  robots: { index: false, follow: false },
  other: { "x-xoclip-build": BUILD },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" data-build={BUILD}><body className={GeistSans.variable}><HostedSessionProvider enabled={process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1"}>
    <HostedQueryProvider><WorkspaceShell>{children}</WorkspaceShell></HostedQueryProvider>
  </HostedSessionProvider></body></html>;
}
