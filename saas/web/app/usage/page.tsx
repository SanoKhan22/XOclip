import { DashboardUsage } from "@/features/usage/local-usage";

/**
 * Usage now lives in Settings, at `/settings/usage/`. This route remains as a working screen.
 *
 * I tried to make it a redirect twice and neither worked. `redirect()` from `next/navigation` produces nothing in a static
 * export - there is no server to answer with a 308, and the built page was a blank shell. A `<meta http-equiv="refresh">`
 * is the HTML answer, but this Next version renders metadata `refresh` as `name="refresh"`, which browsers ignore; getting
 * the right attribute would mean patching the document by hand outside the framework.
 *
 * A second copy of a screen is a real cost, so there is only one implementation: `/settings/usage/` renders it inside the
 * Settings layout, and this route renders the same component on its own. Two URLs, one component, nothing to keep in step.
 */
export default function Page() {
  if (process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1") return <DashboardUsage hosted />;
  if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <DashboardUsage />;
  return null;
}
