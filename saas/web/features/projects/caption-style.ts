/**
 * The caption look, ported from the renderer (Goals.md G3.2.1, corrected).
 *
 * The engine already draws beautiful captions: `studio/render.py` holds `STYLES`, the bundled fonts, and the rule that
 * turns a run of words into one measured line with a pop. The preview used to invent its own look - one hard-coded
 * `system-ui` size, white fill, black stroke - so a creator picked "Bounce" and watched something that was not Bounce.
 *
 * This file is the single place that answers "what does a caption look like", and it is deliberately a TRANSCRIPTION of
 * the Python rather than a fresh design: the same three styles, the same fonts, the same sizes, the same grouping and the
 * same pop curve. `caption-style.test.mjs` parses `studio/render.py` and fails when the two drift, which is the check
 * whose absence let the preview and the MP4 disagree in the first place.
 *
 * Every number below is in the renderer's own coordinate space: a 1080 x 1920 frame. The player scales that space to
 * whatever box it is given, so a caption is the same fraction of the picture on a phone and on a desktop.
 */

export const FRAME_W = 1080;
export const FRAME_H = 1920;

/** Captions never run wider than this, whatever is said (`CAP_MAX_W` in render.py). */
export const CAP_MAX_W = 960;

export type CaptionStyle = {
  key: string;
  label: string;
  /** The family name as the renderer asks for it; the browser loads the same file under this name. */
  font: string;
  /** ASS font size - a line height, not a pixel height. Use `emOf` to get real pixels. */
  size: number;
  /** RRGGBB, matching the ASS `&HBBGGRR` values in render.py with the byte order already swapped. */
  base: string;
  active: string;
  strong: string;
  outline: number;
  pop: number;
  upper: boolean;
  /** Words per line. */
  per: number;
};

/**
 * `STYLES` from studio/render.py, unchanged. Colours are RRGGBB here; the engine writes them as `&HBBGGRR` and swaps the
 * bytes, which is why "00F0FF" in Python is the same cyan as "00F0FF" here.
 */
export const CAPTION_STYLES: Record<string, CaptionStyle> = {
  bounce: {
    key: "bounce", label: "Bounce", font: "Poppins ExtraBold", size: 132,
    base: "FFFFFF", active: "00F0FF", strong: "FFFFFF", outline: 7, pop: 112, upper: true, per: 3,
  },
  hype: {
    key: "hype", label: "Hype", font: "Anton", size: 152,
    base: "FFFFFF", active: "3C3CFF", strong: "00D7FF", outline: 7, pop: 114, upper: true, per: 2,
  },
  // `per: 1` modes (Goals.md 4.2.02). The product had no way to ask for one word at a time: every style showed 2-4, so the
  // dominant short-form look was unavailable. These change the WORD COUNT rather than only the colour.
  one: {
    key: "one", label: "One word", font: "Poppins ExtraBold", size: 168,
    base: "FFFFFF", active: "FFE066", strong: "FFFFFF", outline: 8, pop: 118, upper: true, per: 1,
  },
  onecalm: {
    key: "onecalm", label: "One word calm", font: "Archivo Black", size: 156,
    base: "FFFFFF", active: "FFFFFF", strong: "FFE066", outline: 6, pop: 104, upper: false, per: 1,
  },
  clean: {
    key: "clean", label: "Clean", font: "Poppins ExtraBold", size: 100,
    base: "FFFFFF", active: "6BD7FF", strong: "FFFFFF", outline: 5, pop: 106, upper: false, per: 4,
  },
};

/** The style the renderer falls back to when a clip names one it does not know (`STYLES["bounce"]`). */
export const DEFAULT_STYLE = "bounce";

export function styleOf(name: unknown): CaptionStyle {
  return CAPTION_STYLES[String(name ?? "")] ?? CAPTION_STYLES[DEFAULT_STYLE];
}

/** The heading box (`HOOK` in render.py). */
export const HOOK = {
  font: "Poppins ExtraBold",
  size: 96,
  ink: "14100E",
  box: "FFFFFF",
  padX: 36,
  padY: 22,
  radius: 26,
  maxW: 900,
} as const;

/**
 * The font files the renderer bundles, and the metrics it reads out of them.
 *
 * `asc`/`desc`/`cap`/`upm` are taken from the OS/2 and head tables of each TTF, exactly as `render.py::_Font` does. The
 * renderer converts an ASS size into real pixels with `size * upm / (asc + desc)`; the browser needs the same number or
 * every caption would come out at a different height from the one in the exported video.
 */
export const FONT_METRICS: Record<string, { file: string; upm: number; asc: number; desc: number; cap: number }> = {
  "Poppins ExtraBold": { file: "Poppins-ExtraBold.ttf", upm: 1000, asc: 1135, desc: 627, cap: 709 },
  Anton: { file: "Anton-Regular.ttf", upm: 2048, asc: 2876, desc: 674, cap: 1760 },
  "Archivo Black": { file: "ArchivoBlack-Regular.ttf", upm: 1000, asc: 1035, desc: 312, cap: 688 },
};

/** Real pixels for an ASS size, matching `_Font.em`. */
export function emOf(font: string, size: number): number {
  const m = FONT_METRICS[font] ?? FONT_METRICS["Poppins ExtraBold"];
  return (size * m.upm) / (m.asc + m.desc);
}

/**
 * How far the middle of a capital letter sits below the point text is centred on, matching `_Font.cap_shift`.
 *
 * The renderer anchors captions by their centre line and then nudges them by this much, because measured text is not
 * centred on its bounding box. Without it the captions sit a few pixels high relative to the MP4.
 */
export function capShiftOf(font: string, size: number): number {
  const m = FONT_METRICS[font] ?? FONT_METRICS["Poppins ExtraBold"];
  return (((m.asc - m.desc) / 2 - m.cap / 2) * size) / (m.asc + m.desc);
}

/** `#RRGGBB` from the engine's RRGGBB string. */
export function hexOf(rrggbb: string): string {
  return `#${rrggbb}`;
}

/**
 * Where the video sits in the 1080 x 1920 frame (`geometry()` in render.py).
 *
 * Returns the layout that will actually be used - a vertical or square source is drawn as `crop` whatever was asked,
 * because a blurred fill of an already-vertical video gains nothing - plus where the foreground sits and where the hook
 * and captions go.
 */
export type Layout = "blur" | "zoom" | "crop" | "gameplay";

export type Geometry = {
  layout: Layout;
  /** Height of the sharp foreground band. */
  fgH: number;
  /** Top of the foreground band in the 1920-tall frame. */
  fgTop: number;
  hookY: number;
  capY: number;
};

export function geometryOf(srcW: number, srcH: number, layout: Layout, hasFacecam = false): Geometry {
  let used = layout;
  if (srcH >= srcW && layout !== "crop") used = "crop"; // already vertical or square: nothing to gain from a fill
  // The renderer's second rule, applied after geometry() and before drawing: a gameplay layout with no webcam found is
  // drawn as a crop, because the game filling the screen is still the right shape. Without this the preview would show a
  // layout the export will not produce.
  if (used === "gameplay" && !hasFacecam) used = "crop";

  let fgH: number;
  if (used === "blur") fgH = Math.min(FRAME_H, Math.round((FRAME_W * srcH) / srcW / 2) * 2);
  else if (used === "zoom") fgH = 1000;
  else fgH = FRAME_H;

  const top = Math.floor((FRAME_H - fgH) / 2);
  if (used === "crop" || used === "gameplay") {
    return { layout: used, fgH, fgTop: top, hookY: 300, capY: 1380 };
  }
  return {
    layout: used,
    fgH,
    fgTop: top,
    hookY: Math.max(230, top - 190),
    capY: Math.min(1640, top + fgH + 180),
  };
}

/** The layouts the engine can render, with the same labels it shows (`LAYOUTS` in render.py). */
export const LAYOUTS: Record<Layout, string> = {
  blur: "Full frame + blurred fill",
  zoom: "Zoomed in + blurred fill",
  crop: "Fill the screen (centre crop)",
  gameplay: "Gameplay + facecam with placement options",
};
