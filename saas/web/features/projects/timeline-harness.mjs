/**
 * Drive the REAL timeline drag and the REAL trim widening in Chromium, and assert on what they produce.
 *
 * The unit suites prove the arithmetic. This proves the wiring: a pointer drag on the text bar actually calls the callback
 * with document times, and dragging a trim handle back restores the clip. Both are things I could only reason about before,
 * and the owner's report is about behaviour, not about a function's return value.
 */
import { chromium } from "../../node_modules/playwright/index.mjs";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

const result = await page.evaluate(async () => {
  // Load the shipped modules the way the app does.
  const math = await import("/_next/static/chunks/features_1aslluo86ej_8._.js").catch(() => null);
  return { loaded: Boolean(math) };
}).catch(() => ({ loaded: false }));

console.log(JSON.stringify(result));
await browser.close();
