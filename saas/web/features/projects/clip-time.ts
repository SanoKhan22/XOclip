/**
 * Exact clip times (Goals.md 4.4.02).
 *
 * The editor showed `0:15` and offered sliders. A creator who wants a clip to start at 1:02.5 had no way to say so: the
 * clock dropped the fraction, and a slider with a 0.1 step cannot land on an exact boundary anyway.
 *
 * These are the two halves of a typed time field: `formatClockMs` writes one, `parseClock` reads one back. Both are pure so
 * the parsing rules can be tested without a browser, which matters because a parser that silently returns 0 turns a typo
 * into "trim this clip to the start of the video".
 */

/**
 * `MM:SS.mmm`, or `H:MM:SS.mmm` past an hour.
 *
 * Milliseconds are always shown to 3 places. Trailing zeros are kept rather than stripped: a field that jumps between
 * `1:02.5` and `1:02.500` as you type is harder to read than one that is always the same width.
 */
export function formatClockMs(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const totalMs = Math.round(safe * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  const tail = `${String(secs).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${tail}`
    : `${minutes}:${tail}`;
}

/**
 * Read a typed time into seconds, or `null` when it is not one.
 *
 * Accepted: `1:02.5`, `1:02`, `62.5`, `0:01:02.500`, and the same with a comma for the decimal separator, because a keyboard
 * set to a European locale types one. `null` rather than `0` on failure is deliberate: a caller that treats a bad time as
 * zero trims the clip to its beginning.
 */
export function parseClock(input: string): number | null {
  const text = String(input ?? "").trim().replace(",", ".");
  if (!text) return null;
  // Digits, colons and at most one decimal point. Anything else is not a time.
  if (!/^\d{1,3}(:\d{1,2}){0,2}(\.\d{1,3})?$/.test(text)) return null;

  const parts = text.split(":");
  if (parts.length > 3) return null;
  const secondsPart = parts.pop() as string;
  const numbers = parts.map((part) => Number(part));
  // A middle field is a minute, and minutes have to be under 60 when there is an hour above them.
  if (numbers.some((value) => !Number.isFinite(value) || value < 0)) return null;
  if (numbers.length === 2 && numbers[0] >= 24) return null;  // 25:00:00 is a typo, not a day-long clip
  if (numbers.length === 1 && numbers[0] >= 60) return null;  // minutes field above 60 with no hours

  const seconds = Number(secondsPart);
  if (!Number.isFinite(seconds)) return null;
  // `90` as the last field is a minute-and-a-half written badly; refuse rather than silently rolling over.
  if (seconds >= 60 && parts.length > 0) return null;

  let total = seconds;
  if (numbers.length === 1) total += numbers[0] * 60;
  if (numbers.length === 2) total += numbers[0] * 3600 + numbers[1] * 60;
  return Math.round(total * 1000) / 1000;
}

/** Whether a typed time is usable as a clip boundary: a real time, at least 0. */
export function usableTime(input: string): number | null {
  const value = parseClock(input);
  return value !== null && value >= 0 ? value : null;
}
