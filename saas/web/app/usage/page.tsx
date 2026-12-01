import { notFound } from "next/navigation";
import { LocalUsage } from "@/features/usage/local-usage";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS !== "1") notFound();
  return <LocalUsage />;
}
