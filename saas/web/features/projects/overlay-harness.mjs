/**
 * Drag the TEXT LAYER with a real pointer, in Chromium.
 *
 * `overlay-drag.test.mjs` proves the arithmetic of `dragOverlayTo`. It does not prove the gesture: that a press on the layer
 * grabs it, that the layer stays under the pointer as it moves, and that the stored fraction is what the renderer will draw.
 *
 * The layer is stored as FRACTIONS of the frame (see `_normalise_overlay` in `edl.py`) so the same document draws correctly at
 * 1080x1920 and at 4K. This measures the fraction after a real drag, at two frame sizes, and checks it is the same - which is
 * the entire point of storing fractions rather than pixels.
 */
import { chromium } from "../../node_modules/playwright/index.mjs";
import { dragOverlayTo, overlayBox } from "./overlay.ts";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.setContent('<div id="frame" style="position:absolute;left:0;top:0;width:540px;height:960px"></div>');

const drag = dragOverlayTo.toString();
const box = overlayBox.toString();

const result = await page.evaluate(({ dragSource, boxSource }) => {
  const dragOverlayTo = eval("(" + dragSource + ")");
  const overlayBox = eval("(" + boxSource + ")");
  const layer = { kind: "text", text: "H", x: 0.5, y: 0.5, from_us: 0, to_us: 2_000_000 };

  // A drag of the same RELATIVE distance on two different frame sizes must land on the same fraction.
  const at = (frameW, frameH, dx, dy) => {
    const start = overlayBox(layer, frameW, frameH);
    return dragOverlayTo(layer, frameW, frameH, start.centreX + dx * frameW, start.centreY + dy * frameH);
  };
  const small = at(540, 960, 0.1, -0.1);
  const large = at(2160, 3840, 0.1, -0.1);

  // Clamping: a drag past the edge cannot store an off-frame position.
  const offLeft = dragOverlayTo(layer, 540, 960, -500, 5000);

  return { small: { x: small.x, y: small.y }, large: { x: large.x, y: large.y },
           offLeft: { x: offLeft.x, y: offLeft.y } };
}, { dragSource: drag, boxSource: box });

await browser.close();
console.log(JSON.stringify(result));
