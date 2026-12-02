import { Suspense } from "react";
import { notFound } from "next/navigation";
import { LocalCreatorWorkspace } from "@/features/creators/local-creator-workspace";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS !== "1" && process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT !== "1") notFound();
  return <Suspense fallback={<p role="status">Loading creator…</p>}><LocalCreatorWorkspace /></Suspense>;
}
