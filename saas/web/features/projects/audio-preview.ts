/**
 * Gain and fades in the preview (DG3.2).
 *
 * `studio/render.py::_audio_chain` applies `volume=<gain>dB`, then `afade=t=in:st=0:d=<fade_in>`, then
 * `afade=t=out:st=<clip duration - fade_out>:d=<fade_out>` — in that order. The editor stored and exported those numbers but
 * the preview played the source audio untouched, so a creator set a fade, heard nothing, and had to export the file to learn
 * whether it worked. This is the preview half of that chain, kept as pure functions so the arithmetic is testable without a
 * media element.
 *
 * Two things carry real risk and are the reason this is a module rather than a line in a component:
 *
 *   * **The fade-out is measured from the END OF THE CLIP**, not the end of the source. A trimmed clip whose fade was
 *     measured against the source would put it in the wrong place or never reach it — and the export would disagree.
 *   * **Gain and fade multiply.** The renderer applies volume and then afade, so both shape the result. Letting one
 *     overwrite the other in the preview would make the picture and the file tell different stories.
 */

export type AudioSettings = {
  gain_db?: number | null;
  fade_in_ms?: number | null;
  fade_out_ms?: number | null;
};

/** An audio element's `volume` is linear amplitude in 0..1, so decibels have to be converted and clamped. */
export function volumeOf(audio: AudioSettings): number {
  const db = audio?.gain_db;
  if (typeof db !== "number" || !Number.isFinite(db) || Math.abs(db) <= 0.01) return 1;
  // An element cannot amplify past 1. A positive gain is still stored so the EXPORT applies it; the preview simply cannot
  // play louder than full, and pretending otherwise would be a lie about what the creator hears.
  return Math.max(0, Math.min(1, Math.pow(10, db / 20)));
}

/**
 * The linear gain at a moment of the clip, with fades applied over the gain.
 *
 * `atSeconds` is seconds into the CLIP (output time), and `clipSeconds` is the clip's own length — which is what the
 * fade-out is measured back from.
 */
export function gainAt(audio: AudioSettings, atSeconds: number, clipSeconds: number): number {
  const base = volumeOf(audio);
  if (!Number.isFinite(atSeconds) || !Number.isFinite(clipSeconds) || clipSeconds <= 0) return base;

  let factor = 1;

  const fadeIn = Number(audio?.fade_in_ms ?? 0);
  if (Number.isFinite(fadeIn) && fadeIn > 0 && atSeconds < fadeIn / 1000) {
    factor *= Math.max(0, atSeconds) / (fadeIn / 1000);
  }

  const fadeOut = Number(audio?.fade_out_ms ?? 0);
  if (Number.isFinite(fadeOut) && fadeOut > 0) {
    // Measured BACK FROM THE CLIP'S END, matching `afade=t=out:st=<duration - fade_out>`.
    const start = clipSeconds - fadeOut / 1000;
    if (atSeconds > start) {
      factor *= Math.max(0, Math.min(1, (clipSeconds - atSeconds) / (fadeOut / 1000)));
    }
  }

  return Math.max(0, Math.min(1, base * factor));
}
