import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { CAPTION_STYLES, LAYOUTS } from "./caption-style";
import { ClipPlayer } from "./clip-player";
import type { Revision } from "./edit-document";
import { setCaptionStyle, setLayout } from "./edit-operations";
import { prepareRevisionWrite, putRevision, type RevisionWrite } from "./edit-save";
import { pendingRetryMs, refreshAt } from "./proxy-grant";

export type QuickMedia = {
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
  const [styleSelection, setStyleSelection] = useState<string>();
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

  // The media this dialog draws over. It used to take `transcript.source_preview_url`, which is the WHOLE source
  // recording - 75.8 MB and 1225 s in this workspace. A <video> given that URL never reached `loadedmetadata` (25 s
  // timeout, measured), so the preview reported "The live preview couldn't load" while the same clip's proxy decoded in
  // 137 ms. The endpoint is derived from the edit path: `…/clips/{id}/edit` -> `…/clips/{id}/proxy`.
  const proxyPath = useMemo(() => path ? path.replace(/\/edit$/, "/proxy") : undefined, [path]);
  const [grant, setGrant] = useState<{ url: string; startUs: number; endUs: number }>();

  useEffect(() => {
    if (!active || !proxyPath || !token) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => {
      request<{ url: string; expires_in?: number; fallback?: boolean; start_us?: number; end_us?: number }>(
        proxyPath, token, { signal: controller.signal })
        .then((body) => {
          if (controller.signal.aborted || !body?.url) return;
          // The server's window is what the proxy contains; the document describes the edit, not the media.
          setGrant({ url: body.url, startUs: Number(body.start_us ?? 0), endUs: Number(body.end_us ?? 0) });
          // A PENDING grant means the proxy is still encoding and the server served the source fallback. Re-check on the
          // same short interval the editor uses, or the dialog holds the uncut source for the whole session.
          const pending = pendingRetryMs(body);
          if (pending !== null) { timer = setTimeout(load, pending); return; }
          const due = refreshAt(body, Math.floor(Date.now() / 1000));
          if (due !== null) timer = setTimeout(load, Math.max(5_000, due - Date.now()));
        })
        .catch(() => { /* the caller falls back to the rendered clip; no timer, because we do not know a lifetime */ });
    };
    load();
    return () => { controller.abort(); if (timer !== null) clearTimeout(timer); };
  }, [active, proxyPath, token]);

  const coverage = useMemo(() => grant ? ({ startUs: grant.startUs, endUs: grant.endUs })
    : head && ({ startUs: 0, endUs: Math.max(...head.document.segments.map((segment) => segment.source_end_us)) }), [grant, head]);

  if (!path) return children({ saving: false });

  const savedLayout = String(head?.document.geometry.layout ?? "blur");
  const layout = selection ?? savedLayout;
  const savedStyle = String(head?.document.geometry.caption_style ?? "bounce");
  const style = styleSelection ?? savedStyle;
  const conflict = feedback?.kind === "conflict";
  // One Apply for both controls. They write the same document, so two buttons would mean two revisions for one intent.
  const dirty = layout !== savedLayout || style !== savedStyle;

  async function apply() {
    if (!head || !path || !token || loading || loadError || conflict || !dirty || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setFeedback(undefined);
    try {
      // Caption style is a DOCUMENT field (`geometry.caption_style`). The panel's own dropdown posted the flat remake
      // payload instead, which the render and the preview ignore - so choosing a style there changed nothing the export
      // or the editor could see. Writing it here means one surface, one place, and one revision.
      const document = setCaptionStyle(setLayout(head.document, layout), style);
      const write = prepareRevisionWrite({ base_revision: head.revision, document }, pending.current);
      pending.current = write;
      const outcome = await putRevision(path, token, write);
      if (outcome.kind === "saved") {
        pending.current = undefined;
        setHead(outcome);
        setSelection(undefined);
        setStyleSelection(undefined);
        setShowLivePreview(true);
        setFeedback({ kind: "saved", message: dirty && style !== savedStyle ? "Caption style saved." : "Layout saved." });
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

  const source = grant?.url;
  const mediaUnavailable = media?.failed || Boolean(source && source === failedSource);
  // Open the finished clip first. Switch to the source-based player only after a layout change.
  const preview = active && showLivePreview && head && coverage && source && media && !mediaUnavailable ? (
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
      {/* Caption style belongs here because THIS component owns the document. It reads the saved value and writes a
          revision, which is what the render and the preview both read. */}
      <label>Caption style
        <select value={style} disabled={!head || loading || saving}
          onChange={(event) => {
            setStyleSelection(event.target.value);
            if (!conflict) setFeedback(undefined);
          }}>
          {Object.entries(CAPTION_STYLES).map(([id, entry]) => <option key={id} value={id}>{entry.label}</option>)}
        </select>
      </label>
      <Button type="button" variant="secondary" disabled={!head || loading || loadError || saving || conflict || !dirty}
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
