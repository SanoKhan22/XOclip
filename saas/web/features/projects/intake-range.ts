/**
 * Which part of a recording to clip by default.
 *
 * A two-hour broadcast cannot be clipped whole: the download alone would be enormous and the model would be
 * asked to find a dozen clips across all of it. So anything longer than 20 minutes defaults to the first 20:00,
 * and anything at or under 20 minutes keeps the whole file. The number is a starting point the person can
 * change; the point is that they are never handed a silent, unrequested trim.
 */

export const DEFAULT_WINDOW_SECONDS = 20 * 60;

export function clipRangeFor(duration: number): { start_seconds: number; end_seconds: number } {
  if (!Number.isFinite(duration) || duration <= 0) return { start_seconds: 0, end_seconds: 0 };
  return duration > DEFAULT_WINDOW_SECONDS
    ? { start_seconds: 0, end_seconds: DEFAULT_WINDOW_SECONDS }
    : { start_seconds: 0, end_seconds: Math.floor(duration) };
}
