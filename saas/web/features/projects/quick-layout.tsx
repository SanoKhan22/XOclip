import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { CAPTION_STYLES, LAYOUTS } from "./caption-style";
import { ClipPlayer } from "./clip-player";
import type { Revision } from "./edit-document";
import { draftDocument, describeOutcome, isDirty, prefersLivePreview, savedFrom, whatChanged, type SaveNotice } from "./quick-edit-draft.ts";
import { Autosaver } from "./edit-autosave";
import { prepareRevisionWrite, putRevision, type RevisionWrite } from "./edit-save.ts";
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
  const [hookSelection, setHookSelection] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [feedback, setFeedback] = useState<SaveNotice>();
  const [failedSource, setFailedSource] = useState<string>();
  const pending = useRef<RevisionWrite>(undefined);
  // The save runs from a debounced autosaver, so a burst of dropdown changes is ONE revision. The editor uses the same
  // class for the same reason, and it already suspends itself on a failure or a conflict - which is the error policy
  // chosen here: show it, do not retry behind the creator's back.
  const saver = useRef<Autosaver | undefined>(undefined);
  // Everything the debounced save needs, kept current on every render so `save` never reads a stale closure. `ready`
  // replaces the `loading`/`loadError` guard for the same reason.
  const latest = useRef<{
    document?: Revision["document"]; revision?: number; ready?: boolean;
    path?: string; token?: string; moved?: "Caption style" | "Layout" | "Hook"; dirty?: boolean;
  }>({});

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

  const saved = savedFrom(head?.document);
  const layout = selection ?? saved.layout;
  const style = styleSelection ?? saved.style;
  const hook = hookSelection ?? saved.hook;
  const current = { layout, style, hook };
  const conflict = feedback?.kind === "conflict";
  const dirty = isDirty(current, saved);
  // The preview draws the DRAFT, through the same function the save uses. Drawing `head.document` is why a choice was
  // invisible until Apply - and the editor's instant feel comes from exactly this, not from saving eagerly.
  const previewDocument = useMemo(
    () => (head ? draftDocument(head.document, current) : undefined),
    [head, layout, style, hook]);

  async function save() {
    // Read the live values from `latest`, NOT from this closure. `save` is recreated every render but the Autosaver is
    // created once and keeps the first one - on which `head` was undefined and `loading` was true. A guard on those
    // closure values silently returned every time and nothing was ever saved.
    const target = latest.current;
    if (!target.ready) return;
    if (!target.document || target.revision === undefined) return;
    // What moved, read from the ref and captured BEFORE the selections are cleared - after a successful save they match
    // the stored values and `whatChanged` would honestly answer "nothing", which is how the message became "Change saved."
    const moved = target.moved;
    setSaving(true);
    setFeedback(undefined);
    try {
      // Caption style is a DOCUMENT field (`geometry.caption_style`). The panel's own dropdown posted the flat remake
      // payload instead, which the render and the preview ignore - so choosing a style there changed nothing the export
      // or the editor could see. Writing it here means one surface, one place, and one revision.
      const write = prepareRevisionWrite({ base_revision: target.revision, document: target.document }, pending.current);
      pending.current = write;
      const outcome = await putRevision(target.path as string, target.token as string, write);
      if (outcome.kind === "saved") {
        pending.current = undefined;
        setHead(outcome);
        setSelection(undefined);
        setStyleSelection(undefined);
        setHookSelection(undefined);
        setFeedback(describeOutcome("saved", undefined, moved));
      } else if (outcome.kind === "conflict") {
        pending.current = undefined;
        setFeedback(describeOutcome("conflict"));
      } else {
        pending.current = undefined;
        setFeedback(describeOutcome(outcome.kind === "refused" ? "refused" : "network",
                                     outcome.kind === "refused" ? outcome.message : undefined, moved));
      }
    } catch {
      pending.current = undefined;
      setFeedback(describeOutcome("network", undefined, moved));
    } finally {
      setSaving(false);
    }
  }

  // Keep the saver pointed at the latest selection. The save callback reads a ref rather than a closure so the debounce
  // sees the value at FIRE time, not the value at arm time - otherwise changing two controls quickly would save the
  // first selection twice.
  latest.current = {
    document: previewDocument,
    revision: head?.revision,
    ready: Boolean(head && path && token && !loading && !loadError),
    path, token,
    moved: whatChanged(current, saved),
    dirty,
  };
  // Create the saver ONCE. An effect with no dependency array runs after every render, and its cleanup would cancel the
  // pending save on every keystroke - the debounce would never fire. The cleanup that matters is on unmount only.
  useEffect(() => {
    if (!saver.current) saver.current = new Autosaver({ save });
    return () => {
      // UNMOUNT is the real close path: `closeClip` drops `?clip=`, which unmounts this component. Cancel the debounce,
      // but do not drop the change - fire it now. A save the creator watched happen in the preview must not be the one
      // that gets thrown away.
      saver.current?.cancel();
      saver.current = undefined;
      if (latest.current.dirty && latest.current.ready) void save();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A save the creator cannot see is worse than a save they wait for: suspend while there is an unresolved failure or
  // conflict, and resume when they act on it.
  useEffect(() => {
    if (!saver.current) return;
    if (feedback?.kind === "error" || feedback?.kind === "conflict") saver.current.suspend();
    else saver.current.resume();
  }, [feedback?.kind]);

  function choose(next: Partial<typeof current>) {
    if (next.layout !== undefined) setSelection(next.layout);
    if (next.style !== undefined) setStyleSelection(next.style);
    if (next.hook !== undefined) setHookSelection(next.hook);
    if (!conflict) setFeedback(undefined);
    saver.current?.touch();
  }

  const source = grant?.url;
  const mediaUnavailable = media?.failed || Boolean(source && source === failedSource);
  // Draw the DOCUMENT, not the finished file (bug 1). The rendered MP4 has the heading and captions baked in at the previous
  // export's coordinates, so opening on it meant a typed hook or a moved layer changed nothing until the creator pressed
  // Apply - and then the screen refreshed to a file that was itself out of date. The editor always draws the document, and
  // "matches Editor view identically" can only mean the same here. The finished clip stays as the fallback for when the
  // source proxy cannot be drawn at all.
  const livePreview = prefersLivePreview({
    ready: Boolean(head), sourceAvailable: Boolean(coverage && source && media), sourceFailed: Boolean(mediaUnavailable),
  }) && active;
  const preview = livePreview && head && coverage && source && media ? (
    <ClipPlayer key={source} src={source} document={previewDocument ?? head.document} words={media.words} revision={head.revision}
      coverage={coverage}
      onMediaError={() => setFailedSource(source)} />
  ) : undefined;
  const controls = (
    <section className="clip-edit-fields" aria-label="Quick Edit layout">
      {/* The heading. `onBlur` rather than `onChange`: typing is not a settled choice, and saving per keystroke would make a
          revision for every letter. Enter commits immediately so a keyboard user does not have to click away. */}
      <label>Hook
        <input name="hook" value={hook} maxLength={60} disabled={!head || loading}
          placeholder="Text at the top of the clip"
          onChange={(event) => setHookSelection(event.target.value)}
          onBlur={(event) => choose({ hook: event.target.value })}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); choose({ hook: event.currentTarget.value }); } }} />
      </label>
      <label>Layout
        <select value={layout} disabled={!head || loading}
          onChange={(event) => choose({ layout: event.target.value })}>
          {Object.entries(LAYOUTS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {/* Caption style belongs here because THIS component owns the document. It reads the saved value and writes a
          revision, which is what the render and the preview both read. */}
      <label>Caption style
        <select value={style} disabled={!head || loading}
          onChange={(event) => choose({ style: event.target.value })}>
          {Object.entries(CAPTION_STYLES).map(([id, entry]) => <option key={id} value={id}>{entry.label}</option>)}
        </select>
      </label>
      {/* No Apply button. The preview follows the selection immediately and the change saves itself once the creator
          stops changing it - which is what the editor does, and what the owner asked for. */}
      {loading && <p role="status">Loading saved layout…</p>}
      {loadError && <p role="alert">Couldn’t load the saved layout.</p>}
      {saving && <p role="status">Saving…</p>}
      {feedback && <p role={feedback.kind === "saved" ? "status" : "alert"}>{feedback.message}</p>}
      {feedback?.actionable && <Button type="button" variant="quiet" disabled={saving}
        onClick={() => {
          // Acting on the message is what resumes the saver: a failure must not retry behind the creator's back, and a
          // conflict must not overwrite the other tab's work.
          setFeedback(undefined);
          saver.current?.resume();
          saver.current?.touch();
        }}>Try again</Button>}
      {loadError && <Button type="button" variant="quiet" disabled={loading}
        onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Retry loading layout</Button>}
      {feedback?.kind === "conflict" && <Button type="button" variant="quiet" disabled={loading}
        onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Load latest version</Button>}
      {livePreview && mediaUnavailable && <>
        <p role="alert">The live preview couldn’t load. The last rendered clip is shown when available.</p>
        <Button type="button" variant="quiet" onClick={() => { setFailedSource(undefined); media?.retry(); }}>Retry live preview</Button>
      </>}
    </section>
  );
  return children({ controls, preview, saving });
}
