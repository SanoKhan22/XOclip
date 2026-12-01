import { notFound } from "next/navigation";
import { LocalStorageSettings } from "@/features/settings/local-storage-settings";

export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS !== "1") notFound();
  return <LocalStorageSettings />;
}
