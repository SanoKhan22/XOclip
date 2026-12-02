import { notFound } from "next/navigation";
import { LocalUsage } from "@/features/usage/local-usage";
import { StagingUpload } from "@/features/staging/staging-upload";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <LocalUsage />;
  if (process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1") return <StagingUpload account="usage" />;
  notFound();
}
