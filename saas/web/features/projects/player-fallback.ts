/**
 * Deciding between local compositing and the rendered clip (Goals.md G3.2.5, G3.1.5).
 *
 * Two failures look identical on screen and need opposite responses:
 *
 * - **No canvas**: the browser cannot composite at all. Fall back permanently and explain - retrying cannot help.
 * - **Expired signature**: the media is fine and the URL is stale. Refresh and carry on, without losing the edit.
 *
 * Conflating them either permanently degrades a browser that would have recovered, or loops forever on one that never can.
 */

export type Capability = { hasCanvas: boolean; hasFrameCallback: boolean };

export const REFRESH_LIMIT = 2;

export const FALLBACK_NOTE =
  "Showing the rendered clip. This browser can’t composite the preview, so your edits still save and appear after export.";

export function capabilityOf(capability: Capability): "local" | "fallback" {
  // A frame callback is a refinement: requestAnimationFrame covers captions, which change a few times a second and do not
  // need per-frame accuracy. Only a missing canvas makes compositing impossible.
  return capability.hasCanvas ? "local" : "fallback";
}

export function reactionTo(outcome: { status: number; refreshes: number }): "refresh" | "fallback" {
  const { status, refreshes } = outcome;
  // 0 is a dropped connection, 403 an expired signature, 5xx the server's moment. All are worth one more URL.
  const retryable = status === 0 || status === 403 || status >= 500;
  if (retryable && refreshes < REFRESH_LIMIT) return "refresh";
  return "fallback";
}
