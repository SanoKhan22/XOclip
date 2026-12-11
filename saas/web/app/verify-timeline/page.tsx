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

const BASE = {
  schema_version: 1 as const,
  segments: [{ source_start_us: 10_000_000, source_end_us: 30_000_000, output_start_us: 0 }],
  captions: { hidden: [] as string[], text: {} as Record<string, string> },
  geometry: {},
  audio: { fade_in_ms: 0, fade_out_ms: 0, gain_db: 0 },
  overlay: { text: "TITLE CARD", x: 0.5, y: 0.72, from_us: 0, to_us: 20_000_000, colour: "#ffe066" },
  source: {},
  marks: [] as number[],
};

// Two splits, so a mark is not a single lucky case: output 4 s and 13 s.
const DOCUMENT = splitAt(splitAt({ ...BASE } as never, 4_000_000), 13_000_000) as typeof BASE;

// Dense and deliberately overlapping. Fourteen words 0.9 s long starting every 0.35 s means up to three occupy one instant,
// which is the case that used to draw on top of itself.
const WORDS = Array.from({ length: 14 }, (_, i) => ({
  id: `w${i}`, w: `word${i}`, s: 12 + i * 0.35, e: 12 + i * 0.35 + 0.9,
}));

export default function Page() {
  const [seek, setSeek] = useState<number | null>(null);
  // Both handlers are wired so the controls are LIVE, not disabled. A verification page whose blocks cannot be clicked
  // would prove the layout and nothing about the interaction.
  const [lastWord, setLastWord] = useState<string | null>(null);
  const [trim, setTrim] = useState({ start: 10, end: 30 });
  const [overlay, setOverlay] = useState(DOCUMENT.overlay);
  return (
    <main style={{ padding: 24, maxWidth: 1100 }}>
      <h1>Timeline verification</h1>
      <div style={{ width: 900 }}>
        <ClipTimeline
          from={10} to={30} start={trim.start} end={trim.end}
          playhead={seek ?? 14} minSeconds={1} disabled={false}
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
      {(trim.start !== 10 || trim.end !== 30) && (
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
