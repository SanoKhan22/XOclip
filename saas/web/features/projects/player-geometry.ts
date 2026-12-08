/**
 * Crop and aspect arithmetic for the preview (Goals.md G3.2.3).
 *
 * The crop in the edit document is FRACTIONS of the oriented frame. The proxy is already rotated by ffmpeg, so the oriented
 * frame is the video's own naturalWidth/naturalHeight - but fractions must still be converted against those, not against a
 * coded frame, or a rotated video crops from the wrong axis.
 *
 * Kept as pure arithmetic: an off-by-one-pixel crop is visible on screen and invisible in a review, so the numbers are
 * checked without a video element.
 */

export type Frame = { width: number; height: number };
export type Crop = { x: number; y: number; w: number; h: number } | null;
export type Rect = { sx: number; sy: number; sw: number; sh: number };
export type Size = { width: number; height: number };

export function cropRect(frame: Frame, crop: Crop): Rect {
  if (!crop || (crop.x === 0 && crop.y === 0 && crop.w === 1 && crop.h === 1)) {
    return { sx: 0, sy: 0, sw: frame.width, sh: frame.height };
  }
  // Clamp before rounding, so an out-of-range crop draws inside the frame instead of off it.
  const x = Math.min(Math.max(crop.x, 0), 1);
  const y = Math.min(Math.max(crop.y, 0), 1);
  const w = Math.min(Math.max(crop.w, 0.001), 1 - x);
  const h = Math.min(Math.max(crop.h, 0.001), 1 - y);
  // Whole pixels: a fractional source rect blurs the edge on some drivers.
  return {
    sx: Math.round(x * frame.width),
    sy: Math.round(y * frame.height),
    sw: Math.max(1, Math.round(w * frame.width)),
    sh: Math.max(1, Math.round(h * frame.height)),
  };
}

/** The destination size that fits the crop inside the box without distorting it. */
export function scaledSize(source: Rect, box: Size): Size {
  const scale = Math.min(box.width / source.sw, box.height / source.sh);
  return { width: Math.round(source.sw * scale), height: Math.round(source.sh * scale) };
}

/** Constrain a box to a named aspect ratio, keeping the larger dimension. */
export function aspectBox(box: Size, aspect: string): Size {
  const [w, h] = aspect.split(":").map(Number);
  if (!w || !h) return box;
  const target = w / h;
  if (box.width / box.height > target) {
    // Too wide: reduce the width.
    return { width: Math.round(box.height * target), height: box.height };
  }
  return { width: box.width, height: Math.round(box.width / target) };
}

/** How far to scale the video so the crop region covers the box. max(), not min(): the region must overflow and be
 *  trimmed, otherwise a partial crop shrinks inside the frame and appears to do nothing. */
export function cropScale(crop: Crop): number {
  if (!crop || crop.w <= 0 || crop.h <= 0) return 1;
  return Math.max(1 / crop.w, 1 / crop.h);
}
