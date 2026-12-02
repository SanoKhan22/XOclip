import { Suspense } from "react";
import { DashboardHome } from "@/features/home/local-home";
import { ProjectList } from "@/features/projects/project-list";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1") return <DashboardHome hosted />;
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <DashboardHome />;
  return <Suspense fallback={<h1>Projects</h1>}><ProjectList /></Suspense>;
}
