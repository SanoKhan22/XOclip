import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { WorkspaceShell } from "@/components/workspace-shell";
import "./globals.css";

export const metadata: Metadata = {
  title: "XOclip | Creator workspace preview",
  description: "Preview XOclip’s creator workspace.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body className={GeistSans.variable}><WorkspaceShell>{children}</WorkspaceShell></body></html>;
}
