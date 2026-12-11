import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { LAYOUTS } from "./caption-style";
import { ClipPlayer } from "./clip-player";
import type { Revision } from "./edit-document";
import { setLayout } from "./edit-operations";
import { prepareRevisionWrite, putRevision, type RevisionWrite } from "./edit-save";

export type QuickMedia = {
  source?: string;
  words: { id: string; w: string; s: number; e: number }[];
  failed: boolean;
  retry: () => void;
};

export function QuickLayout({ path, token, active, media, children }: {
  path?: string;
  token?: string;
  active: boolean;
  media?: QuickMedia;
  children: (props: { controls?: ReactNode; preview?: ReactNode; saving: boolean }) => ReactNode;
}) {
  const [head, setHead] = useState<Revision>();
  const [selection, setSelection] = useState<string>();
  const [showLivePreview, setShowLivePreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [feedback, setFeedback] = useState<{ kind: "saved" | "error" | "conflict"; message: string }>();
  const [failedSource, setFailedSource] = useState<string>();
  const pending = useRef<RevisionWrite>(undefined);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!active || !path || !token) return;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    request<Revision>(path, token, { signal: controller.signal }).then((revision) => {
      if (controller.signal.aborted) return;
      if (!revision?.document?.geometry || !Number.isInteger(revision.revision)) throw new Error("Missing edit revision.");
      setHead(revision);
      setFeedback((previous) => previous?.kind === "conflict" ? undefined : previous);
      setLoading(false);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setLoadError(true);
      setLoading(false);
    });
    return () => controller.abort();
  }, [active, path, token, loadAttempt]);

  const coverage = useMemo(() => head && ({
    startUs: 0,
    endUs: Math.max(...head.document.segments.map((segment) => segment.source_end_us)),
  }), [head]);

  if (!path) return children({ saving: false });

  const savedLayout = String(head?.document.geometry.layout ?? "blur");
  const layout = selection ?? savedLayout;
  const conflict = feedback?.kind === "conflict";

  async function apply() {
    if (!head || !path || !token || loading || loadError || conflict || layout === savedLayout || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setFeedback(undefined);
    try {
      const document = setLayout(head.document, layout);
      const write = prepareRevisionWrite({ base_revision: head.revision, document }, pending.current);
      pending.current = write;
      const outcome = await putRevision(path, token, write);
      if (outcome.kind === "saved") {
        pending.current = undefined;
        setHead(outcome);
        setSelection(undefined);
        setShowLivePreview(true);
        setFeedback({ kind: "saved", message: "Layout saved." });
      } else if (outcome.kind === "conflict") {
        pending.current = undefined;
        setFeedback({ kind: "conflict", message: "Another tab saved this clip first. Load the latest version, then apply your selected layout again." });
      } else {
        const message = outcome.kind === "refused" ? outcome.message : "Couldn’t save the layout. Choose Apply to try again.";
        setFeedback({ kind: "error", message });
      }
    } catch {
      setFeedback({ kind: "error", message: "Couldn’t save the layout. Choose Apply to try again." });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  // The transcript response already grants access to the clean source. Its clock starts at zero.
  const source = media?.source;
  const mediaUnavailable = media?.failed || Boolean(source && source === failedSource);
  // Open the finished clip first. Switch to the source-based player only after a layout change.
  const preview = active && showLivePreview && head && coverage && source && !mediaUnavailable ? (
    <ClipPlayer key={source} src={source} document={head.document} words={media.words} revision={head.revision}
      coverage={coverage}
      onMediaError={() => setFailedSource(source)} />
  ) : undefined;
  const controls = (
    <section className="clip-edit-fields" aria-label="Quick Edit layout">
      <label>Layout
        <select value={layout} disabled={!head || loading || saving}
          onChange={(event) => {
            setSelection(event.target.value);
            if (!conflict) setFeedback(undefined);
          }}>
          {Object.entries(LAYOUTS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <Button type="button" variant="secondary" disabled={!head || loading || loadError || saving || conflict || layout === savedLayout}
        onClick={() => void apply()}>{saving ? "Applying…" : "Apply"}</Button>
      {loading && <p role="status">Loading saved layout…</p>}
      {loadError && <p role="alert">Couldn’t load the saved layout.</p>}
      {feedback && <p role={feedback.kind === "saved" ? "status" : "alert"}>{feedback.message}</p>}
      {(conflict || loadError) && <Button type="button" variant="quiet" disabled={loading}
        onClick={() => setLoadAttempt((attempt) => attempt + 1)}>{conflict ? "Load latest version" : "Retry loading layout"}</Button>}
      {showLivePreview && mediaUnavailable && <>
        <p role="alert">The live preview couldn’t load. The last rendered clip is shown when available.</p>
        <Button type="button" variant="quiet" onClick={() => { setFailedSource(undefined); media?.retry(); }}>Retry live preview</Button>
      </>}
    </section>
  );
  return children({ controls, preview, saving });
}
