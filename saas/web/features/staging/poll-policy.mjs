/**
 * How often to ask the server about a job (Goals.md G1.5).
 *
 * Three pollers ran on separate hardcoded numbers with no shared reason: the library at 3000 ms, the detail
 * view at 2500 ms. Neither knew whether the tab was visible, so an open background tab kept polling at full
 * rate all night.
 *
 * The rules, in one place now:
 *   * nothing active, nothing polled;
 *   * an active job polls at one base rate;
 *   * a hidden tab slows down rather than stopping, so returning shows current data without every tab
 *     waking at once;
 *   * a failing request backs off instead of hammering;
 *   * everything stays under a ceiling so a finished job cannot take minutes to appear.
 */

/** The interval for one active job on a visible tab. */
export const BASE_MS = 2_500;

/** A hidden tab waits this much longer per tick. */
const HIDDEN_MULTIPLIER = 4;

/** A failing request waits this much longer, and is multiplied with the hidden factor. */
const FAILING_MULTIPLIER = 2;

/** No poll should ever be slower than this, however hidden or however many failures. */
export const MAX_MS = 60_000;

/**
 * The polling interval in milliseconds, or `false` to stop polling.
 *
 * `active` is the number of jobs still running. The query batches every active job into one request, so the
 * count changes nothing here -- it only decides whether to poll at all.
 */
export function pollInterval({ active = 0, visible = true, failing = false, terminal = false } = {}) {
  // A finished job needs no further asking, whatever the caller believes about `active`.
  if (terminal) return false;
  if (active <= 0) return false;

  let interval = BASE_MS;
  if (!visible) interval *= HIDDEN_MULTIPLIER;
  if (failing) interval *= FAILING_MULTIPLIER;

  return Math.min(MAX_MS, Math.round(interval));
}

/**
 * Whether the tab is currently visible.
 *
 * Read at the moment of asking rather than captured once, so a tab that was hidden when the dashboard loaded
 * still starts polling properly when the creator comes back.
 */
export function isVisible() {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}
