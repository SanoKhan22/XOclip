import type { NextConfig } from "next";

const config: NextConfig = {
  output: "export",
  trailingSlash: true,
  // Stamp the export with the build it came from so a page can be compared against the API that
  // answers it. Without this, a stale bundle and a live one look identical in a report
  // (Goals.md G0.1). Read at build time only; unknown when the build was not told.
  env: {
    NEXT_PUBLIC_XOCLIP_BUILD: process.env.XOCLIP_REVISION || "unknown",
  },
};

export default config;
