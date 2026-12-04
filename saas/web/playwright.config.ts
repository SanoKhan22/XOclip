import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.XOCLIP_WEB_TEST_URL ?? "http://127.0.0.1:3101";

export default defineConfig({
  testDir: "./e2e",
  use: { baseURL },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
  ],
  webServer: process.env.XOCLIP_WEB_TEST_URL ? undefined : {
    command: process.env.XOCLIP_WEB_TEST_EXPORT === "1"
      ? "npm run preview -- --listen tcp://127.0.0.1:3101"
      : "npm run dev -- --hostname 127.0.0.1 --port 3101",
    url: baseURL,
    timeout: 60_000,
  },
});
