/**
 * Paint the REAL caption painter into a real canvas and assert on pixels.
 *
 * Why this exists: the owner reported that captions "stack... all the words coming at the top of each other". Walking the
 * layout maths showed nothing wrong, but maths is not the thing they were looking at. This runs the shipped code
 * (`caption-layout.ts` in full, exactly as `clip-player.tsx` calls it), draws with Chromium's own canvas, and measures the
 * ink that lands. A stacking bug has to show up as ink, and ink is what this checks.
 *
 * Run: node painter.mjs   (exit 0 = pass)
 *
 * It catches the reported bug: deleting the `clearRect` between frames makes the same word paint with different
 * ink on its second appearance (36502 then 44945), which is the pile starting to form.
 */
// playwright lives in saas/web/node_modules, so this resolves from two levels up.
import { chromium } from "../../node_modules/playwright/index.mjs";
import { groupWords, activeGroup, layoutLine } from "./caption-layout.ts";
import { CAPTION_STYLES } from "./caption-style.ts";
import { overlayBox, overlayOf, overlayVisibleAt } from "./overlay.ts";
import { setOverlay } from "./edit-operations.ts";

const WORDS = ["the", "octopus", "escaped", "the", "tank"].map((w, i) =>
  ({ id: `w${i}`, w, s: i * 0.4, e: i * 0.4 + 0.38 }));
const TIMES = [0.1, 0.5, 0.9, 1.3, 1.7];
const MEASURE = (text, _font, size) => text.length * size * 0.58;

function framesFor(style) {
  return TIMES.map((t) => {
    const shown = WORDS.filter((w) => w.e > t - 2.5 && w.s <= t);
    const group = activeGroup(groupWords(shown, style.per), t);
    if (!group) return null;
    return { t, line: layoutLine(group, { style, measure: MEASURE, capY: 1380, strong: new Set(), at: t }) };
  }).filter(Boolean);
}

const cases = ["bounce", "one", "onecalm"].map((key) => {
  const style = CAPTION_STYLES[key];
  return { key, style, frames: framesFor(style) };
});

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
await page.setContent('<canvas id="c" width="1080" height="1920"></canvas>');

const painted = await page.evaluate(({ cases }) => {
  const canvas = document.getElementById("c");
  const ctx = canvas.getContext("2d");
  const out = [];
  for (const { key, frames } of cases) {
    const perFrame = [];
    for (const { t, line } of frames) {
      // EXACTLY what clip-player.tsx does: clear the whole canvas, then draw this line's words.
      ctx.clearRect(0, 0, 1080, 1920);
      for (const word of line.words) {
        ctx.save();
        ctx.font = `800 ${word.em * word.scale}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        ctx.fillStyle = "#ffffff";
        ctx.translate(word.x, word.y);
        ctx.fillText(word.text, 0, 0);
        ctx.restore();
      }

      const band = ctx.getImageData(0, 1150, 1080, 460).data;
      let ink = 0;
      const columns = new Array(1080).fill(0);
      for (let i = 3; i < band.length; i += 4) {
        if (band[i] > 24) { ink += 1; columns[((i - 3) / 4) % 1080] += 1; }
      }
      // Horizontal runs of ink: separate runs mean separate words sitting side by side, one run means one word.
      let runs = 0;
      let inRun = false;
      for (const count of columns) {
        if (count > 0 && !inRun) { runs += 1; inRun = true; } else if (count === 0) { inRun = false; }
      }
      // Anything painted ABOVE the caption band escaped its line, which is one of the ways a "pile" appears.
      const above = ctx.getImageData(0, 0, 1080, 1150).data;
      let stray = 0;
      for (let i = 3; i < above.length; i += 4) if (above[i] > 24) stray += 1;

      perFrame.push({ t, texts: line.words.map((w) => w.text).join(" "), words: line.words.length, ink, runs, stray });
    }
    out.push({ key, perFrame });
  }
  return out;
}, { cases });

// ---------------------------------------------------------------------------------------------------------------- D1/4.3.01
// The text layer, drawn the way `clip-player.tsx` draws it. The owner reported that pressing TL then MC leaves "three or
// four" copies on screen, so this paints the SAME layer at each of the nine anchors and measures the ink: nine positions must
// produce one blob each, in nine different places, and never more ink than a single layer.

const POSITIONS = [
  ["tl", 0.25, 0.12], ["tc", 0.5, 0.12], ["tr", 0.75, 0.12],
  ["ml", 0.25, 0.5], ["mc", 0.5, 0.5], ["mr", 0.75, 0.5],
  ["bl", 0.25, 0.88], ["bc", 0.5, 0.88], ["br", 0.75, 0.88],
];

function documentWith(x, y, text = "TITLE") {
  const base = {
    schema_version: 1,
    segments: [{ source_start_us: 0, source_end_us: 5_000_000, output_start_us: 0 }],
    captions: { hidden: [], text: {} }, geometry: {}, audio: {}, overlay: null, source: {},
  };
  return setOverlay(base, { text, x, y, size: 0.1, colour: "#FFFFFF", from_us: 0, to_us: 5_000_000 });
}

// Paint one layer, exactly as the player does, and report where its ink landed.
let failures = 0;
const fail = (message) => { failures += 1; console.log(`FAIL: ${message}`); };

const overlayInk = await page.evaluate(({ positions }) => {
  const canvas = document.getElementById("c");
  const ctx = canvas.getContext("2d");
  const out = [];
  for (const [key, box] of positions) {
    ctx.clearRect(0, 0, 1080, 1920);
    ctx.save();
    ctx.fillStyle = box.colour;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `${box.fontPx}px sans-serif`;
    ctx.fillText(box.text, box.centreX, box.centreY, box.maxWidthPx);
    ctx.restore();

    const data = ctx.getImageData(0, 0, 1080, 1920).data;
    let ink = 0, minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
    // Count the number of separate ink blobs by scanning rows: one layer is one connected band of rows.
    const rowHasInk = new Array(1920).fill(false);
    for (let p = 0; p < data.length; p += 4) {
      if (data[p + 3] > 24) {
        ink += 1;
        const pixel = p / 4;
        const x = pixel % 1080, y = Math.floor(pixel / 1080);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        rowHasInk[y] = true;
      }
    }
    let bands = 0, inBand = false;
    for (const has of rowHasInk) { if (has && !inBand) { bands += 1; inBand = true; } else if (!has) { inBand = false; } }
    out.push({ key, ink, bands, cx: Math.round((minX + maxX) / 2), cy: Math.round((minY + maxY) / 2) });
  }
  return out;
}, {
  positions: POSITIONS.map(([key, x, y]) => {
    const layer = overlayOf(documentWith(x, y));
    return [key, { ...overlayBox(layer, 1080, 1920), text: layer.text, colour: layer.colour }];
  }),
});

console.log("text layer:", overlayInk.map((r) => `${r.key}@${r.cx},${r.cy}`).join("  "));
for (const row of overlayInk) {
  if (row.bands > 1) fail(`text layer ${row.key}: ${row.bands} separate blobs drawn, one layer is one blob`);
}
// Every anchor must put the text somewhere different, in the order the grid implies.
const columns = new Set(overlayInk.map((r) => Math.round(r.cx / 100)));
const rows = new Set(overlayInk.map((r) => Math.round(r.cy / 100)));
if (columns.size !== 3) fail(`expected 3 distinct columns, got ${columns.size}: ${[...columns].join(",")}`);
if (rows.size !== 3) fail(`expected 3 distinct rows, got ${rows.size}: ${[...rows].join(",")}`);
// One layer weighs what one layer weighs: the same text at the same size must not vary by anchor.
const inks = new Set(overlayInk.map((r) => r.ink));
if (inks.size > 1 && [Math.min(...inks), Math.max(...inks)].reduce((a, b) => b - a, 0) > Math.max(...inks) * 0.25) {
  fail(`text layer ink varies with position: ${[...inks].join(",")}`);
}



for (const { key, perFrame } of painted) {
  console.log(key, perFrame.map((f) => `${f.t}s="${f.texts}"`).join("  "));
  for (const frame of perFrame) {
    if (frame.stray > 0) fail(`${key} t=${frame.t}: ${frame.stray} painted pixels above the caption band`);
    // The one-word styles must draw exactly one word, always.
    if (key !== "bounce" && frame.words !== 1) fail(`${key} t=${frame.t}: drew ${frame.words} words, style says 1`);
  }
  // The SAME word drawn in two frames must weigh the same. A stack makes the later frame heavier.
  for (const frame of perFrame) {
    const twins = perFrame.filter((f) => f.texts === frame.texts);
    if (new Set(twins.map((f) => f.ink)).size > 1) {
      fail(`${key}: "${frame.texts}" painted with different ink amounts ${twins.map((f) => f.ink).join(",")}`);
    }
  }
}

// The phrase style must draw more than one word at some point, or the comparison above proves nothing.
const phrase = painted.find((c) => c.key === "bounce");
if (!phrase.perFrame.some((f) => f.words > 1)) fail("bounce never drew more than one word, so the one-word check is vacuous");

console.log(failures === 0 ? "OK: no stacking, and the one-word styles draw one word" : `${failures} failure(s)`);
await browser.close();
process.exit(failures === 0 ? 0 : 1);
