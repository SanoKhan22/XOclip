import { LocalVideos } from "@/features/projects/local-videos";
import { notFound } from "next/navigation";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS !== "1") notFound();
  return <LocalVideos />;
}
