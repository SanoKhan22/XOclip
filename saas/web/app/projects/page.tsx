import { Suspense } from "react";
import { ProjectList } from "@/features/projects/project-list";

export default function Page() {
  return <Suspense fallback={<h1>Projects</h1>}><ProjectList /></Suspense>;
}
