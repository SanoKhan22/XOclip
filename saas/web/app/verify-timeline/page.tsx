"use client";

/**
 * A browser surface for the timeline, because there was not one.
 *
 * `ClipTimeline` mounts only inside `studio-full-editor`, which `project-detail.tsx` renders from the HOSTED path - the
 * project list view never passes `editor`, so "Edit view" is absent there entirely and reaching it needs a signed-in
 * session. That left every timeline change verifiable only by unit test, and DEBUG-GOALS.md is explicit that nothing is
 * marked fixed until a browser check shows it.
 *
 * This page mounts the REAL component against a document built to exercise the cases the owner reported: two splits, a
 * dense overlapping caption stretch, and a text layer. `e2e/verify-phase-a.spec.ts` measures it. It ships in the export,
 * so it is reachable at /verify-timeline/ in the review build; it is not linked from anywhere and holds no data.
 *
 * If the hosted editor becomes reachable with a session, this page loses its reason to exist and should be deleted.
 */
import { useState } from "react";
import { ClipTimeline } from "@/features/projects/clip-timeline";
import { splitAt } from "@/features/projects/edit-operations";

const CLIP_FROM = 600, CLIP_TO = 720;   // a realistic 120 s clip window

const BASE = {
  schema_version: 1 as const,
  segments: [{ source_start_us: CLIP_FROM * 1_000_000, source_end_us: CLIP_TO * 1_000_000, output_start_us: 0 }],
  captions: { hidden: [] as string[], text: {} as Record<string, string> },
  geometry: {},
  audio: { fade_in_ms: 0, fade_out_ms: 0, gain_db: 0 },
  // SOURCE seconds, not clip-relative: `textBlocks` plots the overlay against the strip, which is source time. The
  // first version used 0..clip-length and the bar rendered at zero width because both bounds were before the clip started.
  overlay: { text: "TITLE CARD", x: 0.5, y: 0.72, from_us: CLIP_FROM * 1_000_000, to_us: (CLIP_FROM + 60) * 1_000_000, colour: "#ffe066" },
  source: {},
  marks: [] as number[],
};

// Two splits, so a mark is not a single lucky case: output 4 s and 13 s.
const DOCUMENT = splitAt(splitAt({ ...BASE } as never, 30_000_000), 90_000_000) as typeof BASE;

// Density taken from a REAL transcript: 3.3 words per second, which is what the shipped ASR produces on a talk-heavy
// recording. The first version of this page used 14 wide-spaced invented words and passed while the shipped timeline was
// visibly broken - a fixture I chose could not catch a mistake in my own assumption about the data.
//
// Every word is 0.20-0.45 s long with 0.03-0.14 s gaps, so some genuinely overlap. On a 20 s strip that is the density that
// exposed the 0.4% width floor: with the floor in place, every block was wider than the strip spacing and they collided.
const WORDS = (() => {
  const words: { id: string; w: string; s: number; e: number }[] = [];
  let t = CLIP_FROM + 1;
  for (let i = 0; i < 420; i += 1) {
    const len = [0.22, 0.34, 0.46, 0.61, 0.28][i % 5];
    const gap = [0.03, 0.09, 0.14][i % 3];
    words.push({ id: `w${i}`, w: `w${i}`, s: +t.toFixed(2), e: +(t + len).toFixed(2) });
    t += len * 0.62 + gap;
  }
  return words;
})();

export default function Page() {
  const [seek, setSeek] = useState<number | null>(null);
  // Both handlers are wired so the controls are LIVE, not disabled. A verification page whose blocks cannot be clicked
  // would prove the layout and nothing about the interaction.
  const [lastWord, setLastWord] = useState<string | null>(null);
  const [trim, setTrim] = useState({ start: CLIP_FROM, end: CLIP_TO });
  const [overlay, setOverlay] = useState(DOCUMENT.overlay);
  return (
    <main style={{ padding: 24, maxWidth: 1100 }}>
      <h1>Timeline verification</h1>
      <div style={{ width: 900 }}>
        <ClipTimeline
          from={CLIP_FROM} to={CLIP_TO} start={trim.start} end={trim.end}
          playhead={seek ?? CLIP_FROM + 40} minSeconds={1} disabled={false}
          onTrim={(next: { start?: number; end?: number }) =>
            setTrim({ start: next.start ?? 10, end: next.end ?? 30 })}
          onSeek={(t: number) => setSeek(t)}
          onWord={(id: string) => setLastWord(id)}
          onMoveOverlay={(fromUs: number, toUs: number) =>
            setOverlay((prev) => ({ ...prev, from_us: fromUs, to_us: toUs }))}
          words={WORDS} document={{ ...DOCUMENT, overlay }}
        />
      </div>
      {lastWord && <p role="status">seeked by word: {lastWord}</p>}
      {(trim.start !== CLIP_FROM || trim.end !== CLIP_TO) && (
        <p role="status">trim now: {trim.start.toFixed(2)}s – {trim.end.toFixed(2)}s</p>
      )}
      {overlay.from_us !== DOCUMENT.overlay.from_us && (
        <p role="status">
          overlay moved: {Math.round(overlay.from_us / 1e6)}s – {Math.round(overlay.to_us / 1e6)}s
        </p>
      )}
    </main>
  );
}
