/**
 * Drag with a REAL pointer, in Chromium, through the SHIPPED `beginDrag`.
 *
 * `clip-timeline-math.beginDrag` is what every draggable thing in the editor uses: the trim handles, the playhead, and the
 * text bar added in this round. Its unit tests call `apply` directly, which proves the arithmetic but not the wiring -
 * whether a real pointer press, move and release reaches it, whether it keeps running after the pointer leaves the element,
 * and whether it stops cleanly.
 *
 * The function itself is imported here (Node strips the types) and handed to the page via `toString()`, so the code under
 * test is the code that ships rather than a re-typed copy.
 */
import { chromium } from "../../node_modules/playwright/index.mjs";
import { beginDrag } from "./clip-timeline-math.ts";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.setContent(`
  <div id="strip" style="position:absolute;left:100px;top:200px;width:800px;height:60px;background:#222"></div>
  <div id="handle" style="position:absolute;left:400px;top:200px;width:16px;height:60px;background:#f0f"></div>
`);

await page.addScriptTag({ content: `
  const beginDrag = ${beginDrag.toString()};
  window.__values = [];
  window.__done = 0;
  const strip = document.getElementById("strip");
  const handle = document.getElementById("handle");
  const at = (clientX) => {
    const box = strip.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - box.left) / box.width));
  };
  window.__start = () => {
    window.__drag = beginDrag({
      element: handle,
      pointerId: 1,
      at: (clientX) => at(clientX),
      apply: (v) => window.__values.push(v),
      target: window,
      onDone: () => { window.__done += 1; },
    });
  };
`});

const box = await page.locator("#handle").boundingBox();
await page.evaluate(() => window.__start());
await page.mouse.move(box.x + 4, box.y + 20);
await page.mouse.down();
await page.mouse.move(box.x + 200, box.y + 20, { steps: 4 });
// Move FAR outside the element: the drag must keep running.
await page.mouse.move(1200, 700, { steps: 4 });
await page.mouse.up();

const out = await page.evaluate(() => ({ values: window.__values, done: window.__done }));
await browser.close();
console.log(JSON.stringify(out));
