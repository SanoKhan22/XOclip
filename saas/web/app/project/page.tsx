import { readFile } from "node:fs/promises";
import type { Project } from "@/features/projects/fixtures";
import { Suspense } from "react";
import { ProjectDetail } from "@/features/projects/project-detail";

export default async function Page() {
  const fixture = process.env.XOCLIP_REVIEW_FIXTURE;
  const reviewProject: Project | undefined = fixture ? JSON.parse(await readFile(fixture, "utf8")) : undefined;
  return <Suspense fallback={<p>Loading project…</p>}><ProjectDetail reviewProject={reviewProject} /></Suspense>;
}
