"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, Loader2, Redo2, Save, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditStore, type EditDocument, type EditState } from "./edit-document";
import { readDraft, writeDraft, clearDraft, draftKey, saveResult } from "./edit-save";
import { trim, setHidden, correctWord, setCaptionStyle, setCrop, setLayout, cutGap, LAYOUTS } from "./edit-operations";
import { isSpoken, pauseLabel, transcriptFlow } from "./transcript-flow";
import { CAPTION_STYLES, LAYOUTS as LAYOUT_LABEL } from "./caption-style";
import { Autosaver } from "./edit-autosave";
import { ClipPlayer } from "./clip-player";
import { classifyLoadFailure, loadMessage, shouldRetry, type LoadFailure } from "./edit-load";

/**
 * The clip editor (Goals.md G2.4).
 *
 * Saving here renders nothing. That is the whole point: before this, any change to a clip went through the remake
 * endpoint and cost a Modal render. Export is the only thing that should ever render, and it lives in G3.
 */

type Word = { id: string; w: string; s: number; e: number };

/** What the stage needs to render the local preview. Exported so the inspector can hold it without redeclaring the shape. */
export type Preview = { src: string; document: EditDocument; words: Word[];
                        coverage: { startUs: number; endUs: number }; fallback: boolean;
                        revision: number;
                        // The source's intrinsic size, when the caller already knows it. Optional: the player reads
                        // `videoWidth`/`videoHeight` from the element when it is absent, which is where the layout
                        // geometry comes from and therefore what makes "Full frame + blurred fill" look like itself.
                        sourceSize?: { w: number; h: number } | null };

/** 3.93 -> "0:04". A creator reads a clock; a raw decimal is a developer's number. */
function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export const STATE_LABEL: Record<EditState, string> = {
  clean: "Saved",
  dirty: "Unsaved changes",
  saving: "Saving…",
  saved: "Saved",
  conflict: "Someone else saved this clip",
};

/**
 * The editor's own actions, published upward so the dialog header can render them.
 *
 * The reference puts undo, redo, "Save changes" and "Export" in the header, above all three panels. Those actions belong
 * to the edit document, which lives inside this component - so the component hands them out through this shape rather
 * than the dialog reaching in. `version` changes whenever the enablement changes, which is what lets the header re-render
 * without the store becoming React state (it is a ref on purpose; see below).
 */
export type EditorActions = {
  version: number;
  undo: () => void;
  redo: () => void;
  save: () => void;
  exportNow: () => void;
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  saving: boolean;
  conflict: boolean;
  exporting: boolean;
  state: EditState;
  // The two things the reference's right rail offers that we actually have.
  captionStyle: string;
  layout: string;
  setCaptionStyle: (name: string) => void;
  setLayout: (name: string) => void;
  /** Move one edge of the trim, from the timeline's handles. */
  setTrim: (next: { start?: number; end?: number }) => void;
};

export function ClipEditor({ endpoint, token, jobId, clipId, userId, words, onPreview, onExport, onActions, playhead }: {
  endpoint: string; token: string; jobId: string; clipId: string; userId: string; words: Word[];
  /** Publishes what the stage needs to render the local preview. The stage owns the big video; the panel owns the edits. */
  onPreview?: (preview: Preview | null) => void;
  /** Renders the saved document to a new MP4. The only action in the editor that costs a render. */
  onExport?: (changes: object) => Promise<void>;
  /** Publishes undo/redo/save/export so the header can draw them where the reference puts them. */
  onActions?: (actions: EditorActions) => void;
  /** The playhead in SOURCE seconds, so spoken words can be marked. Null before the player has reported one. */
  playhead?: number | null;
}) {
  // The store is mutated in place for undo/redo, so it cannot be React state: `setStore` with an identical reference
  // makes React bail out of the re-render, and the UI silently stops updating. It lives in a ref, and a tick drives
  // rendering. This was found by saving and watching the status stay "Unsaved changes".
  const storeRef = useRef<EditStore | null>(null);
  const [renderTick, tick] = useState(0);
  const rerender = useCallback(() => tick((n) => n + 1), []);
  const [error, setError] = useState("");
  // Export is the only action that costs a render. Everything before it is free and reversible, which is the whole point
  // of the edit document (G2.4): the owner's words were "they render once and then later on they just do editing".
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState(false);
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null);
  const attempts = useRef(0);
  const [hiddenOnly, setHiddenOnly] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [autosave, setAutosave] = useState(false);
  const [proxy, setProxy] = useState<{ url: string; kind: string; fallback: boolean } | null>(null);
  const saver = useRef<Autosaver | null>(null);
  const draft = useRef(draftKey(userId, clipId));
  // Declared with the other hooks, NOT after the early returns below: a hook reached only on some renders changes the
  // hook count between renders, which React rejects with error #310 and which blanked the whole page.
  const saveRef = useRef<(mode: "manual" | "auto") => Promise<void>>(async () => {});

  const path = `/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/edit`;

  // The proxy is encoded from the CLIP artifact's window, so this is the media the player actually has. The edit document
  // describes a window INSIDE that; using it here would shrink the preview to the trim instead of playing the clip.
  const [coverage, setCoverage] = useState<{ startUs: number; endUs: number } | null>(null);

  const load = useCallback(async () => {
    setLoadFailure(null);
    let status = 0;
    try {
      const response = await fetch(`${endpoint}${path}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      status = response.status;
      if (!response.ok) {
        const kind = classifyLoadFailure(status);
        // A transient failure retries a few times with a backoff before it is shown: a network blip is not a broken
        // clip, and making a creator press "try again" for something that would have recovered is a worse experience
        // than waiting a second. Bounded, so a real outage still surfaces instead of spinning forever.
        if (shouldRetry(status) && attempts.current < 3) {
          attempts.current += 1;
          setLoadFailure(kind);
          setTimeout(() => { void load(); }, 400 * 2 ** (attempts.current - 1));
          return;
        }
        setLoadFailure(kind);
        return;
      }
      attempts.current = 0;
      const head = await response.json();
      // A draft is only offered when it was made against the revision we just loaded; otherwise it would silently
      // overwrite someone else's save the moment it is restored.
      const saved = readDraft(window.sessionStorage, draft.current);
      const base = saved && saved.baseRevision === head.revision ? saved : null;
      storeRef.current = new EditStore((base?.document ?? head.document) as EditDocument, head.revision);
      rerender();
      setError("");
    } catch {
      // No response at all - a dropped connection, which is transient by nature.
      if (attempts.current < 3) {
        attempts.current += 1;
        setLoadFailure("transient");
        setTimeout(() => { void load(); }, 400 * 2 ** (attempts.current - 1));
        return;
      }
      setLoadFailure("transient");
    }
  }, [endpoint, path, token]);

  useEffect(() => { void load(); }, [load]);

  // The proxy is what the overlay draws over: the source window, no burned-in captions.
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${endpoint}/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/proxy`,
      { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        if (controller.signal.aborted || !body) return;
        setProxy(body);
        // The clip's own window, from the server: this is what the proxy covers.
        if (body.start_us !== undefined && body.end_us !== undefined) {
          setCoverage({ startUs: Number(body.start_us), endUs: Number(body.end_us) });
        }
      })
      .catch(() => { /* the rendered clip stays as the fallback */ });
    return () => controller.abort();
  }, [endpoint, jobId, clipId, token]);

  useEffect(() => {
    saver.current = new Autosaver({ save: async () => { await saveRef.current("auto"); } });
    return () => saver.current?.cancel();
  }, []);

  useEffect(() => {
    if (!onPreview) return;
    const current = storeRef.current;
    if (!proxy || !current || !coverage) { onPreview(null); return; }
    onPreview({ src: proxy.url, document: current.document, words, coverage, fallback: proxy.kind === "source", revision: current.revision });
    // `renderTick` is deliberate: it changes on every edit, and the store itself is a ref whose identity never changes.
  }, [proxy, coverage, words, onPreview, renderTick]);

  // Changes are mirrored to the draft so a closed tab does not discard work (G2.4.7).
  useEffect(() => {
    const current = storeRef.current;
    if (!current) return;
    if (current.dirty) writeDraft(window.sessionStorage, draft.current, current.document, current.revision);
  });

  // Hand the header what it needs to draw undo/redo/save/export. `renderTick` is in the deps because the enablement
  // changes when the store changes, and the store is a ref whose identity never does.
  useEffect(() => {
    if (!onActions || !store) return;
    onActions({
      version: renderTick,
      undo: () => { store.undo(); rerender(); },
      redo: () => { store.redo(); rerender(); },
      save: () => void save(),
      exportNow: () => void exportNow(),
      canUndo: store.canUndo,
      canRedo: store.canRedo,
      dirty: store.dirty,
      saving: store.state === "saving",
      conflict: store.state === "conflict",
      exporting,
      state: store.state,
      captionStyle: String((store.document.geometry as Record<string, unknown>).caption_style ?? "bounce"),
      layout: String((store.document.geometry as Record<string, unknown>).layout ?? "blur"),
      setCaptionStyle: (name) => { update((document) => setCaptionStyle(document, name)); setError(""); },
      setLayout: (name) => {
        try { update((document) => setLayout(document, name)); setError(""); }
        catch (failure) { setError(failure instanceof Error ? failure.message : "That layout isn’t available."); }
      },
      setTrim: ({ start: nextStart, end: nextEnd }) => {
        // One edge at a time: the segment already carries the other one, so passing both would fight the stored value.
        const segment = store.document.segments[0];
        if (!segment) return;
        try {
          update((document) => trim(document,
            nextStart !== undefined ? Math.round(nextStart * 1_000_000) : segment.source_start_us,
            nextEnd !== undefined ? Math.round(nextEnd * 1_000_000) : segment.source_end_us));
          setError("");
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : "That trim isn’t valid.");
        }
      },
    });
  });

  if (loadFailure) {
    return <div>
      <p role="alert">{loadMessage(loadFailure)}</p>
      <Button type="button" className="mt-2" onClick={() => { attempts.current = 0; void load(); }}>Try again</Button>
    </div>;
  }
  const store = storeRef.current;
  if (!store) return <p role="status">Loading the edit…</p>;

  function update(change: (document: EditDocument) => EditDocument) {
    // The operations return a whole document, so apply it as a full replacement. Going through `apply` keeps history
    // authoritative rather than editing around it.
    store!.apply(change(store!.document));
    rerender();
    if (autosave) saver.current?.touch();
  }

  /**
   * Save, then render.
   *
   * Saving first is not optional: the export reads the stored document, so exporting an unsaved edit would render the
   * previous revision - the exact "the file does not match what I saw" bug this goal exists to close.
   */
  async function exportNow() {
    if (exporting || !onExport) return;
    setExporting(true);
    setExported(false);
    setError("");
    try {
      await save("manual");
      if (store?.state === "conflict") {
        setError("Resolve the conflicting save before exporting, so the file matches what you see.");
        return;
      }
      await onExport({
        start: store!.document.segments[0].source_start_us / 1_000_000,
        end: store!.document.segments[0].source_end_us / 1_000_000,
        style: (store!.document.geometry.caption_style as string) ?? undefined,
        layout: (store!.document.geometry.layout as string) ?? undefined,
      });
      setExported(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t export this clip.");
    } finally {
      setExporting(false);
    }
  }

  async function save(mode: "manual" | "auto" = "manual") {
    const current = store!;
    current.markSaving();
    rerender();
    setError("");
    try {
      const response = await fetch(`${endpoint}${path}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ base_revision: current.revision, mutation_id: crypto.randomUUID(),
          document: current.document }),
      });
      const body = await response.json().catch(() => null);
      const outcome = saveResult(response.status, body);
      if (outcome.kind === "saved") {
        current.markSaved(outcome.revision, outcome.document);
        clearDraft(window.sessionStorage, draft.current);
        saver.current?.cancel();
      } else if (outcome.kind === "conflict") {
        current.markConflict(outcome.head ?? { revision: current.revision, document: current.document });
        // Autosaving through a conflict would overwrite the other tab without anyone choosing to.
        saver.current?.suspend();
      } else {
        setError(outcome.message);
        if (mode === "auto") saver.current?.suspend();
      }
    } catch {
      setError("Couldn’t save. Check your connection and try again.");
      if (mode === "auto") saver.current?.suspend();
    }
    rerender();
  }

  async function reloadHead() {
    clearDraft(window.sessionStorage, draft.current);
    await load();
  }

  const segment = store.document.segments[0];
  const visible = words.filter((word) => !hiddenOnly || store.document.captions.hidden.includes(word.id));
  const flow = transcriptFlow(visible);


  return (
    <section className="clip-edit-body" aria-label="Edit clip">

      {/* The bar is only drawn when nobody took the actions: in the full editor the header owns undo/redo/save/export, and
          two sets of the same buttons is exactly the duplication this goal is removing. */}
      {!onActions && (
      <div className="clip-editor-bar">
        <span role="status" className={`clip-editor-state clip-editor-state--${store.state}`}>
          {store.state === "saving" && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
          {STATE_LABEL[store.state]}
        </span>
        <Button type="button" variant="quiet" className="px-2" disabled={!store.canUndo}
          onClick={() => { store.undo(); rerender(); }}
          aria-label="Undo"><Undo2 size={15} aria-hidden="true" /></Button>
        <Button type="button" variant="quiet" className="px-2" disabled={!store.canRedo}
          onClick={() => { store.redo(); rerender(); }}
          aria-label="Redo"><Redo2 size={15} aria-hidden="true" /></Button>
        <Button type="button" className="px-2" disabled={store.state === "saving" || !store.dirty}
          onClick={() => void save()}><Save size={15} aria-hidden="true" /> Save</Button>
        {onExport && (
          <Button type="button" className="px-2" disabled={exporting || store.state === "conflict"}
            onClick={() => void exportNow()}>
            {exporting ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Clapperboard size={15} aria-hidden="true" />}
            {exporting ? "Exporting…" : "Export clip"}
          </Button>
        )}
      </div>
      )}
      {store.state === "conflict" && (
        <div className="storage-note" role="alert">
          <p>Another tab or person saved this clip first. Nothing has been overwritten.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" onClick={() => { store.resolveKeepingMine(); saver.current?.resume(); rerender(); }}>
              Keep my changes
            </Button>
            <Button type="button" variant="secondary" onClick={() => void reloadHead()}>Use theirs</Button>
          </div>
        </div>
      )}

      {error && <p role="alert">{error}</p>}

      {segment && (
        <fieldset className="clip-edit-length">
          <legend>Clip length</legend>
          {/* The owner's words: "the start seconds, end seconds ... this UI is scary". A creator does not know what
              source second 3.93 is; they know "this clip is 15 seconds". So the control is a pair of sliders over the
              clip's own range with the length spelled out, and the raw boundaries live behind a disclosure for the rare
              case that needs them. */}
          <label>
            <span>Starts at <b>{formatClock(segment.source_start_us / 1_000_000)}</b></span>
            <input type="range" min={0} max={(segment.source_end_us - 1_000_000) / 1_000_000} step="0.1"
              value={segment.source_start_us / 1_000_000}
              onChange={(event) => {
                const start = Math.round(event.currentTarget.valueAsNumber * 1_000_000);
                try { update((document) => trim(document, start, segment.source_end_us)); setError(""); }
                catch (failure) { setError(failure instanceof Error ? failure.message : "That trim isn’t valid."); }
              }} />
          </label>
          <label>
            <span>Ends at <b>{formatClock(segment.source_end_us / 1_000_000)}</b></span>
            <input type="range" min={(segment.source_start_us + 1_000_000) / 1_000_000} max={segment.source_end_us / 1_000_000 + 120} step="0.1"
              value={segment.source_end_us / 1_000_000}
              onChange={(event) => {
                const end = Math.round(event.currentTarget.valueAsNumber * 1_000_000);
                try { update((document) => trim(document, segment.source_start_us, end)); setError(""); }
                catch (failure) { setError(failure instanceof Error ? failure.message : "That trim isn’t valid."); }
              }} />
          </label>
          <p className="sub">This clip is <b>{formatClock((segment.source_end_us - segment.source_start_us) / 1_000_000)}</b> long.</p>
          <details>
            <summary>Exact times</summary>
            <div className="clip-edit-pair">
              <label>Start
                <input type="number" step="0.01" min="0" value={(segment.source_start_us / 1_000_000).toFixed(2)}
                  onChange={(event) => {
                    const start = Math.round(event.currentTarget.valueAsNumber * 1_000_000);
                    try { update((document) => trim(document, start, segment.source_end_us)); setError(""); }
                    catch (failure) { setError(failure instanceof Error ? failure.message : "That trim isn’t valid."); }
                  }} />
              </label>
              <label>End
                <input type="number" step="0.01" min="0" value={(segment.source_end_us / 1_000_000).toFixed(2)}
                  onChange={(event) => {
                    const end = Math.round(event.currentTarget.valueAsNumber * 1_000_000);
                    try { update((document) => trim(document, segment.source_start_us, end)); setError(""); }
                    catch (failure) { setError(failure instanceof Error ? failure.message : "That trim isn’t valid."); }
                  }} />
              </label>
            </div>
          </details>
        </fieldset>
      )}

      <div className="clip-transcript-tools">
        <label className="clip-option-check">
          <input type="checkbox" checked={hiddenOnly} onChange={(event) => setHiddenOnly(event.target.checked)} />
          Show hidden only
        </label>
        <label className="clip-option-check">
          <input type="checkbox" checked={fixing} onChange={(event) => setFixing(event.target.checked)} />
          Fix wording
        </label>
      </div>
      <label className="clip-option-check">
        <input type="checkbox" checked={autosave} onChange={(event) => {
          setAutosave(event.target.checked);
          // Turning it on must not immediately save work the creator has not finished; turning it off stops the timer.
          if (event.target.checked) { saver.current?.resume(); } else { saver.current?.cancel(); }
        }} />
        Save automatically when I pause
      </label>

      {/* The transcript as the reference draws it: running text, with a chip wherever the speaker stopped. Clicking a
          word still hides or shows it in the captions, which is the existing behaviour - only the shape changed. */}
      <div className="clip-transcript" role="group" aria-label="Transcript">
        {flow.map((item) => item.kind === "pause" ? (
          <button key={`pause-${item.at}`} type="button" className="clip-transcript-pause"
            title={`Cut this ${pauseLabel(item.seconds)} of silence out of the clip`}
            aria-label={`Cut the ${pauseLabel(item.seconds)} of silence`}
            onClick={() => {
              try {
                update((document) => cutGap(document, Math.round(item.at * 1_000_000), Math.round(item.until * 1_000_000)));
                setError("");
              } catch (failure) {
                setError(failure instanceof Error ? failure.message : "That pause can’t be cut.");
              }
            }}>{pauseLabel(item.seconds)}</button>
        ) : (() => {
          const word = item.word;
          const hidden = store.document.captions.hidden.includes(word.id);
          const text = store.document.captions.text[word.id] ?? word.w;
          // Fixing a word's spelling is a real edit (G2.4), so it keeps a home. It lives behind the "Fix wording" toggle
          // rather than always-on: the reference's transcript is a reading surface, and a row of inputs is not.
          if (fixing) {
            return (
              <input key={word.id} className="clip-transcript-fix" aria-label={`Correct “${word.w}”`}
                defaultValue={text}
                onBlur={(event) => {
                  const next = event.currentTarget.value;
                  if (next !== text) update((document) => correctWord(document, word.id, next));
                }} />
            );
          }
          return (
            <button key={word.id} type="button"
              className={`clip-transcript-word${hidden ? " is-hidden" : ""}${isSpoken(word, playhead ?? null) ? " is-spoken" : ""}`}
              aria-pressed={!hidden} title={`${hidden ? "Show" : "Hide"} “${word.w}” in the captions`}
              onClick={() => update((document) => setHidden(document, word.id, !hidden))}>{text}</button>
          );
        })())}
      </div>


      {/* The two looks a creator actually chooses, as choices rather than as a text box. The options come from the same
          table the preview and the renderer draw from, so what is offered is exactly what can be produced. */}
      <div className="clip-edit-pair">
        <label>Caption style
          <select value={(store.document.geometry.caption_style as string) ?? "bounce"}
            onChange={(event) => { update((document) => setCaptionStyle(document, event.currentTarget.value)); setError(""); }}>
            {Object.values(CAPTION_STYLES).map((style) => (
              <option key={style.key} value={style.key}>{style.label}</option>
            ))}
          </select>
        </label>
        <label>Layout
          <select value={(store.document.geometry.layout as string) ?? "blur"}
            onChange={(event) => {
              try { update((document) => setLayout(document, event.currentTarget.value)); setError(""); }
              catch (failure) { setError(failure instanceof Error ? failure.message : "That layout isn’t available."); }
            }}>
            {LAYOUTS.map((layout) => <option key={layout} value={layout}>{LAYOUT_LABEL[layout]}</option>)}
          </select>
        </label>
      </div>
      <div className="clip-edit-pair">
        <Button type="button" variant="secondary" className="px-2" onClick={() => {
          try { update((document) => setCrop(document, { x: 0, y: 0, w: 0.8, h: 1 })); setError(""); }
          catch (failure) { setError(failure instanceof Error ? failure.message : "That crop isn’t valid."); }
        }}>Crop to 80%</Button>
        {(store.document.geometry.crop as { w?: number } | undefined) !== undefined && (
          <Button type="button" variant="secondary" className="px-2" onClick={() => {
            try {
              const next = { ...store.document };
              delete (next.geometry as Record<string, unknown>).crop;
              update(() => next); setError("");
            } catch (failure) { setError(failure instanceof Error ? failure.message : "Couldn’t reset the crop."); }
          }}>Reset crop</Button>
        )}
      </div>
    </section>
  );
}
