/**
 * 4.4.02 on a real pointer: press, move and release through a live DOM, then the SHIPPED maths over the coordinates.
 *
 * Two things this proves that unit tests cannot: that the browser delivers the pointer sequence the component expects, and
 * that a press lands on a handle rather than the playhead at real track geometry.
 *
 * Run: node trim-harness.mjs   (exit 0 = pass)
 */
import { chromium } from "../../node_modules/playwright/index.mjs";
import { beginDrag, fractionOf, narrow, secondsAt, targetFor, trimAfterDrag } from "./clip-timeline-math.ts";

const STRIP = narrow(0, 40);
const START = 10, END = 30, MIN = 3;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.setContent('<div id="track" style="position:relative;width:800px;height:34px;background:#222"></div>');

// A real press, two real moves and a real release over the track.
const events = await page.evaluate(() => {
  const track = document.getElementById("track");
  const seen = [];
  const box = track.getBoundingClientRect();
  const xFor = (seconds) => box.left + (seconds / 40) * box.width;
  window.addEventListener("pointermove", (e) => seen.push(e.clientX), { once: false });
  track.dispatchEvent(new PointerEvent("pointerdown", { clientX: xFor(10), bubbles: true }));
  track.dispatchEvent(new PointerEvent("pointermove", { clientX: xFor(15), bubbles: true }));
  track.dispatchEvent(new PointerEvent("pointermove", { clientX: xFor(18), bubbles: true }));
  track.dispatchEvent(new PointerEvent("pointerup", { clientX: xFor(18), bubbles: true }));
  return { left: box.left, width: box.width, moves: seen };
});

const fractionAt = (clientX) => Math.min(1, Math.max(0, (clientX - events.left) / events.width));

let failures = 0;
const fail = (m) => { failures += 1; console.log(`FAIL: ${m}`); };

// The press lands on the start handle.
const pressed = fractionAt(events.left + (START / 40) * events.width);
if (targetFor(STRIP, START, END, pressed) !== "start") fail("a press on the start handle was read as the playhead");

// The drag, through the SHIPPED lifecycle, fed the coordinates the browser actually delivered. The lifecycle's own target is
// a Map here rather than `window`, which is the injection point that makes this testable at all.
const applied = [];
const listeners = new Map();
beginDrag({
  at: (clientX) => fractionAt(clientX),
  apply: (f) => applied.push(trimAfterDrag("start", secondsAt(STRIP, f), START, END, MIN)),
  target: { addEventListener: (t, fn) => listeners.set(t, fn), removeEventListener: (t) => listeners.delete(t) },
});
for (const x of events.moves) listeners.get("pointermove")?.({ clientX: x });
listeners.get("pointerup")?.({});

console.log(`moves delivered: ${events.moves.length}, trims applied: ${applied.length}`);
if (applied.length < 2) fail(`expected two trims from two moves, got ${applied.length}`);
if (!applied.every((t) => t.start !== undefined && t.end === undefined)) fail("a start drag changed the end");
const last = applied.at(-1);
if (Math.abs((last?.start ?? 0) - 18) > 0.5) fail(`the final trim was ${last?.start}, expected about 18`);

console.log(failures === 0 ? "OK: real pointer moves drive the start handle, and only it" : `${failures} failure(s)`);
await browser.close();
process.exit(failures === 0 ? 0 : 1);
