/**
 * DG2.1 end to end: clicking a word seeks the PROXY to the right place.
 *
 * The unit tests pin `sourceToProxy`. This drives a real `<video>`: a clip whose coverage starts at 1 second is opened, and
 * a seek to source 2.5s must put the element at 1.5s - not at 2.5s, which is what the unfixed code did and which landed the
 * picture a full clip-start past the pointer.
 *
 * The sample is 3.92s long, so the numbers fit inside real footage rather than a stub.
 */
import { expect, test } from "@playwright/test";
import { sourceToProxy } from "../features/projects/player-time.ts";

const SAMPLE = "/sample/xoclip-demo-clean.mp4";

test("a source-time seek lands at the right moment of the proxy", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  // A same-origin page first, so the sample URL resolves and sessionStorage works.
  await page.goto("/project/", { waitUntil: "domcontentloaded" });
  // The SHIPPED conversion, handed to the page. A re-typed copy would prove only that a video element can seek.
  // `toString()` loses the module-scope `US`, so it is rebound beside the function.
  const convert = `const US = 1_000_000; (${sourceToProxy.toString()})`;
  await page.evaluate(({ src, convert }) => {
    const video = document.createElement("video");
    video.id = "v";
    video.src = src;
    video.preload = "auto";
    video.muted = true;
    document.body.appendChild(video);
    const sourceToProxy = eval(convert);
    const coverage = { startUs: 1_000_000, endUs: 3_900_000 };
    (window as unknown as { __seek: (s: number) => number }).__seek = (sourceSeconds: number) => {
      const target = Math.max(0, sourceToProxy(sourceSeconds * 1_000_000, coverage));
      video.currentTime = target;
      return target;
    };
  }, { src: SAMPLE, convert });

  await page.waitForFunction(() => {
    const v = document.getElementById("v") as HTMLVideoElement | null;
    return v && v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 0;
  }, { timeout: 15000 });

  // Source 2.5s is 1.5s into a proxy that begins at source 1s.
  const target = await page.evaluate(() => (window as unknown as { __seek: (s: number) => number }).__seek(2.5));
  expect(target, "the conversion must map source 2.5s to proxy 1.5s").toBeCloseTo(1.5, 3);

  await page.waitForFunction(() => {
    const v = document.getElementById("v") as HTMLVideoElement;
    return Math.abs(v.currentTime - 1.5) < 0.2;
  }, { timeout: 10000 });

  const landed = await page.evaluate(() => (document.getElementById("v") as HTMLVideoElement).currentTime);
  // The unfixed code assigned 2.5 and would land there; 1.0s is the visible error the owner felt.
  expect(Math.abs(landed - 1.5), `the element landed at ${landed}s, not 1.5s`).toBeLessThan(0.25);
});
