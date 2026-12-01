import { LocalVideos } from "@/features/projects/local-videos";
import { StagingUpload } from "@/features/staging/staging-upload";
import { notFound } from "next/navigation";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <LocalVideos />;
  if (process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1") return <StagingUpload library />;
  notFound();
}
