/**
 * The clip's heading (the "hook"), and how the browser draws it exactly as the renderer does.
 *
 * The bug this fixes: the hook lived only on `clip_artifacts.hook`, never in the edit document. So the dialog showed it
 * while it was playing the RENDERED mp4 (where the heading is already pixels), and it vanished the instant any change
 * switched the preview to the canvas - the canvas draws from the document, which had no hook. Exports lost it too.
 *
 * The heading is deliberately NOT drawn as a text overlay. On screen they are different things:
 *
 *   hook      dark text in a WHITE ROUNDED BOX, auto-fitted over one or two balanced lines, positioned per layout
 *             (`_hook_y` moves it below the webcam in the gameplay layout)
 *   overlay   plain outlined text, fixed size, at a stored fraction, with a start and an end
 *
 * So this module reproduces `studio/render.py::_hook_events`, and `hookGeometry` is the only place that turns the stored
 * text into boxes. `clip-player` draws from it, and a test compares it against the Python geometry so the preview cannot
 * drift from the export.
 */
import { emOf, HOOK } from "./caption-style.ts";

export type Hook = { kind: "text"; text: string };

/** The document's stored hook, or null. Tolerates a document written before the field existed. */
export function hookOf(document: { hook?: unknown } | null | undefined): Hook | null {
  const raw = document?.hook as Partial<Hook> | null | undefined;
  if (!raw || raw.kind !== "text") return null;
  if (typeof raw.text !== "string" || !raw.text.trim()) return null;
  return { kind: "text", text: raw.text.trim() };
}

/**
 * The heading's lines and boxes, in the renderer's 1080x1920 space.
 *
 * Every number here mirrors `_hook_events`:
 *   - measure at HOOK.size;
 *   - if it overflows `maxW` and there is more than one word, split at the point that BALANCES the two lines (the
 *     renderer minimises the longer line, not the first line that fits);
 *   - if a line is still too wide, shrink the size until it fits, never below 40;
 *   - box = widest line + 2*padX by lineHeight*n + 2*padY, centred on the frame width, centred on `y`.
 *
 * `measure` is injected so this is testable without a browser canvas, and so the caller can pass the same font metrics
 * the renderer uses (a canvas `measureText` is close but not identical, which is why the caller passes the real one).
 */
export function hookGeometry(
  hook: Hook | null,
  frame: { w: number; h: number; y: number; x?: number; scale?: number },
  measure: (text: string, sizePx: number) => number,
): { lines: string[]; sizePx: number; box: { x: number; y: number; w: number; h: number }; lineHeight: number } | null {
  if (!hook || !hook.text.trim()) return null;
  const words = hook.text.trim().split(/\s+/);
  if (!words.length) return null;

  // `HOOK.size` is an ASS font size, not a pixel height. The renderer turns it into real pixels with
  // `size * upm / (asc + desc)` - the same conversion `emOf` performs for captions - which for Poppins ExtraBold is
  // 96 -> 54.5 px. This used to be `size * 1.0` with a comment admitting the mismatch, so the canvas drew the heading at
  // 96 CSS px while the renderer drew it at 54.5 ASS px: the preview was 1.76x the exported heading, and a creator saw it
  // jump larger the moment they opened the editor. Everything below - measuring, wrapping, the box, the paint - uses the
  // converted value, because they all have to agree with each other and with the renderer.
  const em = (size: number) => emOf(HOOK.font, size);
  let lines = [words.join(" ")];
  let size: number = HOOK.size;

  // Every width below is measured at `em(size)`, the pixels the renderer will actually paint. Measuring at the raw ASS
  // size compared a 96px canvas string against a 900px budget that the renderer fills with 54.5px text, so the auto-fit
  // wrapped and shrank at the wrong thresholds too - the size error was never only about how big the last line looked.
  const widthOf = (text: string) => measure(text, em(size));

  // Two balanced lines when one does not fit. `max()` over the two candidates is what "balanced" means.
  if (widthOf(lines[0]) > HOOK.maxW && words.length > 1) {
    let best = 1;
    let bestWidth = Infinity;
    for (let cut = 1; cut < words.length; cut += 1) {
      const width = Math.max(widthOf(words.slice(0, cut).join(" ")), widthOf(words.slice(cut).join(" ")));
      if (width < bestWidth) { bestWidth = width; best = cut; }
    }
    lines = [words.slice(0, best).join(" "), words.slice(best).join(" ")];
  }

  let widest = Math.max(...lines.map(widthOf));
  if (widest > HOOK.maxW) {
    size = Math.max(40, Math.floor((size * HOOK.maxW) / widest));
    widest = Math.max(...lines.map(widthOf));
  }
  // The creator's own scale, applied AFTER the auto-fit and re-clamped by the same width rule - which is what keeps the
  // non-overflow guarantee whatever was dragged. Mirrors `render.py::_hook_events`.
  const scale = frame.scale ?? 1;
  if (scale !== 1) {
    size = Math.max(40, Math.round(size * scale));
    widest = Math.max(...lines.map(widthOf));
    if (widest > HOOK.maxW) {
      size = Math.max(40, Math.floor((size * HOOK.maxW) / widest));
      widest = Math.max(...lines.map(widthOf));
    }
  }

  const lineHeight = em(size) * 1.16;
  const w = widest + 2 * HOOK.padX;
  const h = lineHeight * lines.length + 2 * HOOK.padY;
  return {
    lines,
    // The REAL pixel size. `paintHook` feeds this straight to `context.font`, so it has to be the converted value rather
    // than the ASS size - setting the canvas font to the ASS number is exactly the bug this fixes.
    sizePx: em(size),
    lineHeight,
    // The creator's own centre, defaulting to the frame's middle - which is where every document before DG4.1 put it.
    box: { x: (frame.x ?? frame.w / 2) - w / 2, y: frame.y - h / 2, w, h },
  };
}

/**
 * Draw an injected 2D context. Kept separate from `clip-player` so the geometry can be tested without a browser.
 *
 * The box is a rounded rectangle filled white, then the lines in dark ink, centred line by line. Dashes and colour are not
 * configurable because the renderer's are not either: `HOOK` is a single fixed style.
 */
export function paintHook(
  // The narrow slice of 2D context this needs, named structurally so a test can pass a stub. `fillStyle` accepts the same
  // union the real context does, so a real CanvasRenderingContext2D satisfies it directly.
  context: {
    save(): void; restore(): void; fillStyle: string | CanvasGradient | CanvasPattern;
    font: string; textAlign: CanvasTextAlign; textBaseline: CanvasTextBaseline;
    measureText?(text: string): { width: number };
    fillText(text: string, x: number, y: number): void;
    beginPath(): void; moveTo(x: number, y: number): void; lineTo(x: number, y: number): void;
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void; closePath(): void; fill(): void;
  },
  hook: Hook | null,
  frame: { w: number; h: number; y: number; x?: number; scale?: number },
  measure: (text: string, sizePx: number) => number,
): void {
  const geometry = hookGeometry(hook, frame, measure);
  if (!geometry) return;
  const { box, lines, sizePx, lineHeight } = geometry;
  context.save();
  context.fillStyle = `#${HOOK.box}`;
  const r = Math.min(HOOK.radius, box.h / 2);
  context.beginPath();
  context.moveTo(box.x + r, box.y);
  context.lineTo(box.x + box.w - r, box.y);
  context.quadraticCurveTo(box.x + box.w, box.y, box.x + box.w, box.y + r);
  context.lineTo(box.x + box.w, box.y + box.h - r);
  context.quadraticCurveTo(box.x + box.w, box.y + box.h, box.x + box.w - r, box.y + box.h);
  context.lineTo(box.x + r, box.y + box.h);
  context.quadraticCurveTo(box.x, box.y + box.h, box.x, box.y + box.h - r);
  context.lineTo(box.x, box.y + r);
  context.quadraticCurveTo(box.x, box.y, box.x + r, box.y);
  context.closePath();
  context.fill();

  context.fillStyle = `#${HOOK.ink}`;
  context.font = `${sizePx}px "${HOOK.font}", system-ui, sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  const centreX = frame.x ?? frame.w / 2;
  lines.forEach((line, index) => {
    // The renderer centres the whole block vertically: first line starts half a block above the anchor.
    const cy = frame.y - (lineHeight * (lines.length - 1)) / 2 + index * lineHeight;
    context.fillText(line, centreX, cy);
  });
  context.restore();
}
