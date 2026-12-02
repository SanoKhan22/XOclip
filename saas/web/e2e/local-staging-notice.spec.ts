import { expect, test } from "@playwright/test";

test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

test("the staging page says hosted clips need the cloud site", async ({ page }) => {
  // A local build has no hosted API, so /staging/config is a 404 rather than a config document.
  await page.route("**/staging/config", (route) => route.fulfill({ status: 404, json: { detail: "Not Found" } }));
  await page.goto("/staging/");
  await expect(page.getByText("This page runs on the cloud staging site only.")).toBeVisible();
  await expect(page.getByText(/private R2 uploads and Modal clip generation/)).toBeVisible();
  // It must not offer a sign-in button that cannot work.
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toHaveCount(0);
  // And it must not show a raw fetch error. Next.js adds its own route announcer with role="alert", so the
  // check looks at the page's own error slot instead of every alert on the document.
  await expect(page.locator("main p[role=alert]")).toHaveCount(0);
});
