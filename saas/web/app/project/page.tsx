import { Suspense } from "react";
import { ProjectDetail } from "@/features/projects/project-detail";

export default function Page() {
  return <Suspense fallback={<p>Loading project…</p>}><ProjectDetail /></Suspense>;
}
