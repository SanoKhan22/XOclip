import { DashboardVideos } from "@/features/projects/local-videos";
import { notFound } from "next/navigation";
import { Suspense } from "react";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1") return <Suspense fallback={<h1>All videos</h1>}><DashboardVideos hosted /></Suspense>;
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <Suspense fallback={<h1>All videos</h1>}><DashboardVideos /></Suspense>;
  notFound();
}
