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

/** The median. DG6.2 reports p50/p75/p95 for every scenario, so all three live beside the definition. */
export const p50 = (values) => percentile(values, 0.5);
export const p75 = (values) => percentile(values, 0.75);

/**
 * A full summary for one measured scenario.
 *
 * `n` is included because a percentile of three samples is not a percentile in any useful sense, and a reader needs to see how
 * thin the evidence is before trusting the figure. `null` propagates: an unmeasured scenario must not look like an instant one.
 */
export function summarise(values) {
  const usable = values.filter((n) => typeof n === "number" && Number.isFinite(n));
  return {
    n: usable.length,
    min: usable.length ? Math.min(...usable) : null,
    p50: p50(usable),
    p75: p75(usable),
    p95: p95(usable),
    max: usable.length ? Math.max(...usable) : null,
  };
}
