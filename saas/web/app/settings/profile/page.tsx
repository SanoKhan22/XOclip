import { notFound } from "next/navigation";
import { LocalSettings } from "@/features/settings/local-storage-settings";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <LocalSettings section="profile" />;
  if (process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1") return <LocalSettings section="profile" hosted />;
  notFound();
}
