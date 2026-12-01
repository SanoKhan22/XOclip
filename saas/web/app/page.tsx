import { Suspense } from "react";
import { LocalHome } from "@/features/home/local-home";
import { ProjectList } from "@/features/projects/project-list";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <LocalHome />;
  return <Suspense fallback={<h1>Projects</h1>}><ProjectList /></Suspense>;
}
