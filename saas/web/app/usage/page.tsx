import { notFound } from "next/navigation";
import { DashboardUsage } from "@/features/usage/local-usage";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1") return <DashboardUsage hosted />;
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <DashboardUsage />;
  notFound();
}
