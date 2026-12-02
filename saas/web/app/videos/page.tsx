import { DashboardVideos } from "@/features/projects/local-videos";
import { notFound } from "next/navigation";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1") return <DashboardVideos hosted />;
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <DashboardVideos />;
  notFound();
}
