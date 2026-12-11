/**
 * The z-order decision, measured on real canvas pixels.
 *
 * `overlay-zorder.test.mjs` proves `drawOrder` returns the right list. That is the decision; this is the consequence -
 * whether the title actually ends up under or over the caption line when both are painted. A rule nobody follows is the
 * defect this round is about, so the order is checked by looking at the ink.
 *
 * Run: node overlay-zorder-harness.mjs   (exit 0 = pass)
 */
import { chromium } from "../../node_modules/playwright/index.mjs";
import { drawOrder } from "./overlay.ts";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 600, height: 600 } });
await page.setContent("<canvas id='c' width='200' height='200'></canvas>");

const result = await page.evaluate((orders) => {
  const canvas = document.getElementById("c");
  const ctx = canvas.getContext("2d");
  const probe = (order) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, 200, 200);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, 200, 200);
    const paintOverlay = () => {
      ctx.fillStyle = "#ff0000";          // the title: pure red
      ctx.fillRect(50, 50, 100, 100);
    };
    const paintCaptions = () => {
      ctx.fillStyle = "#00ff00";          // the caption line: pure green
      ctx.fillRect(50, 50, 100, 100);
    };
    for (const layer of order) {
      if (layer === "overlay") paintOverlay();
      else paintCaptions();
    }
    // The centre pixel is where both rectangles overlap, so whoever drew last owns it.
    const [r, g] = ctx.getImageData(100, 100, 1, 1).data;
    return r > 200 && g < 60 ? "overlay" : g > 200 && r < 60 ? "captions" : `mixed ${r},${g}`;
  };
  return { plain: probe(orders[0]), selected: probe(orders[1]) };
}, [drawOrder(false), drawOrder(true)]);

await browser.close();

const fails = [];
if (result.plain !== "captions") fails.push(`unselected: expected the caption on top, the canvas shows ${result.plain}`);
if (result.selected !== "overlay") fails.push(`selected: expected the title on top, the canvas shows ${result.selected}`);
console.log(JSON.stringify({ ...result, fails }, null, 2));
process.exit(fails.length ? 1 : 0);
