/**
 * Phase A measured in real Chromium: rows stack instead of overlapping, and the lane stays inside its cap.
 *
 * Why a harness rather than the page: `ClipTimeline` only mounts inside `studio-full-editor`, which `project-detail.tsx`
 * renders from the HOSTED path - the project list view never passes `editor`, so "Edit view" is absent there entirely.
 * Reaching it needs a signed-in session. That is the same wall DEBUG-GOALS.md records, so this does what the other
 * harnesses in this directory do: imports the SHIPPED functions, renders the SHIPPED classes against the SHIPPED
 * stylesheet, and measures the geometry a person would see.
 *
 * What this proves: the row maths, the inline height, and the CSS rules produce non-overlapping, correctly-sized blocks.
 * What it does NOT prove: that `ClipTimeline` passes those numbers through. That half is covered by the React prop wiring
 * (`block.row` -> inline `top`, lane height -> inline `height`) which `tsc` checks and `timeline-rows.test.mjs` pins.
 *
 * Run: node rows-harness.mjs   (exit 0 = pass, 1 = a measured failure)
 */
import { chromium } from "../../node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { allocateRows, MAX_ROWS } from "./timeline-tracks.ts";

const css = readFileSync(fileURLToPath(new URL("../../app/globals.css", import.meta.url)), "utf8");
const LANE_ROW_PX = 18;

// A dense caption stretch: five blocks, deliberately overlapping, exactly the case the owner described.
const DENSE = [
  { id: "a", label: "a", left: 0.00, width: 0.40, hidden: false },
  { id: "b", label: "b", left: 0.10, width: 0.40, hidden: false },
  { id: "c", label: "c", left: 0.20, width: 0.40, hidden: false },
  { id: "d", label: "d", left: 0.50, width: 0.20, hidden: false },
  { id: "e", label: "e", left: 0.70, width: 0.25, hidden: false },
];

const rows = allocateRows(DENSE).map((b) => ({ ...b }));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.setContent("<!doctype html><html><head><style></style></head><body></body></html>");
await page.addStyleTag({ content: css });

const measured = await page.evaluate(({ blocks, rowPx, cap }) => {
  const root = document.createElement("div");
  root.className = "clip-timeline-lane clip-timeline-lane--captions";
  root.style.cssText = "position:absolute;left:40px;top:40px;width:800px";
  const name = document.createElement("span");
  name.className = "clip-timeline-lane-name";
  name.textContent = "Captions";
  const body = document.createElement("div");
  body.className = "clip-timeline-lane-body";
  const rowCount = Math.max(1, ...blocks.map((b) => (b.row ?? 0) + 1));
  body.style.height = `${rowCount * rowPx}px`;
  root.append(name, body);
  document.body.append(root);

  for (const block of blocks) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "clip-timeline-block";
    el.textContent = block.label;
    el.style.left = `${block.left * 100}%`;
    el.style.width = `${block.width * 100}%`;
    el.style.top = `${(block.row ?? 0) * rowPx}px`;
    body.append(el);
  }

  const boxes = [...body.querySelectorAll(".clip-timeline-block")].map((el) => {
    const r = el.getBoundingClientRect();
    return { id: el.textContent, x: r.x, y: r.y, w: r.width, h: r.height, row: el.style.top };
  });

  const collisions = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const x = a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1;
      const y = a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
      if (x && y) collisions.push(`${a.id}/${b.id}`);
    }
  }

  return {
    collisions,
    laneHeight: body.clientHeight,
    bodyBox: body.getBoundingClientRect().height,
    rowCount,
    cap,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    boxes,
  };
}, { blocks: rows, rowPx: LANE_ROW_PX, cap: MAX_ROWS });

await browser.close();

const fails = [];
if (measured.collisions.length) fails.push(`blocks drawn on top of each other: ${measured.collisions.join(", ")}`);
if (measured.rowCount > MAX_ROWS) fails.push(`lane grew to ${measured.rowCount} rows, over the cap of ${MAX_ROWS}`);
if (measured.laneHeight > MAX_ROWS * LANE_ROW_PX + 2) {
  fails.push(`lane is ${measured.laneHeight}px tall, over ${MAX_ROWS * LANE_ROW_PX}px`);
}
// Every block must sit INSIDE its lane; a block pushed past the border is invisible in a lane with `overflow: hidden`.
for (const box of measured.boxes) {
  if (box.y + box.h > 40 + measured.laneHeight + 4) fails.push(`${box.id} is outside the lane (y ${Math.round(box.y)} h ${box.h})`);
}

console.log(JSON.stringify({ ...measured, fails }, null, 2));
process.exit(fails.length ? 1 : 0);
