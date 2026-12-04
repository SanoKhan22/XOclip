import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { HostedQueryProvider } from "@/features/staging/hosted-query";
import { HostedSessionProvider } from "@/features/staging/hosted-session";
import "./globals.css";

export const metadata: Metadata = {
  title: "XOclip | Creator workspace",
  description: "XOclip’s creator workspace.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body className={GeistSans.variable}><HostedSessionProvider enabled={process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1"}>
    <HostedQueryProvider><WorkspaceShell>{children}</WorkspaceShell></HostedQueryProvider>
  </HostedSessionProvider></body></html>;
}
