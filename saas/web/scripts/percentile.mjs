/**
 * The value at a percentile, asked for by the gate's "p95 API" (Goals.md A1).
 *
 * Nearest-rank, not an interpolation: the answer is a value that actually occurred, so a reader can find it in
 * the raw list. An interpolated 95th percentile of four samples is a number no request ever took.
 *
 * Returns `null` for an empty list rather than 0, because "no requests" and "instant answers" are different
 * facts and a report that cannot tell them apart is misleading.
 */
export function percentile(values, fraction) {
  const usable = values.filter((n) => typeof n === "number" && Number.isFinite(n));
  if (!usable.length) return null;
  const sorted = [...usable].sort((a, b) => a - b);
  const rank = Math.ceil(sorted.length * fraction);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

/** The 95th percentile, which is the figure the capacity budgets are written against. */
export const p95 = (values) => percentile(values, 0.95);
