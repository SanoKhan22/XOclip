/**
 * Mapping the edit window onto the proxy's timeline (Goals.md G3.2.2).
 *
 * The proxy is encoded from the CLIP's source window, so its t=0 is the clip start, not the source start. The edit
 * document can trim narrower than the clip, but never wider: the proxy does not contain those frames.
 *
 * Off by one clip-start is invisible in the code and obvious on screen - the caption for the first second of the clip
 * would show words from the whole video - so the conversion lives here, alone, with tests.
 *
 * Units: the document is microseconds; the video element is seconds.
 */
import type { EditDocument } from "./edit-document.ts";

const US = 1_000_000;

export type Window = { fromSeconds: number; toSeconds: number };

/** The clip artifact's own source window, which is what the proxy was encoded from. */
export type ProxyCoverage = { startUs: number; endUs: number };

export function sourceToProxy(sourceUs: number, coverage: ProxyCoverage): number {
  return (sourceUs - coverage.startUs) / US;
}

export function proxyToSource(proxySeconds: number, coverage: ProxyCoverage): number {
  return Math.round(coverage.startUs + proxySeconds * US);
}

function documentRange(document: EditDocument): { startUs: number; endUs: number } {
  const first = document.segments[0];
  const last = document.segments[document.segments.length - 1];
  return { startUs: first.source_start_us, endUs: last.source_end_us };
}

/**
 * Where to start and stop inside the proxy for the current edit.
 *
 * Both bounds are clamped to the proxy: a stale revision naming a wider range would otherwise play past the end and stall
 * on a buffering spinner, which is worse than simply stopping.
 */
export function playWindow(document: EditDocument, coverage: ProxyCoverage): Window {
  const range = documentRange(document);
  if (range.endUs <= range.startUs) {
    throw new Error("The edit window has no length.");
  }
  const from = Math.max(0, sourceToProxy(range.startUs, coverage));
  const to = Math.min(sourceToProxy(coverage.endUs, coverage), sourceToProxy(range.endUs, coverage));
  return { fromSeconds: from, toSeconds: Math.max(from, to) };
}

/** Where a seek should land when the clip is (re)opened. */
export function seekTarget(document: EditDocument, coverage: ProxyCoverage): number {
  return playWindow(document, coverage).fromSeconds;
}

/** Half-open: at the end bound the clip is over, and the last frame must not be shown twice. */
export function shouldStop(nowSeconds: number, window: Window): boolean {
  return nowSeconds >= window.toSeconds;
}
