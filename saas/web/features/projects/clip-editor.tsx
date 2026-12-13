"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, Loader2, Redo2, Save, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditStore, type EditDocument, type EditState } from "./edit-document";
import { readDraft, writeDraft, clearDraft, draftKey, saveResult } from "./edit-save";
import { formatClockMs, parseClock } from "./clip-time";
import { trim, setHidden, correctWord, setCaptionStyle, setHook, setCrop, setLayout, cutGap, setOverlay, setAudio, splitAt, mergeAt,
  zoomOf, cropForZoom, panCrop, resetCrop,
         type AudioInput, type OverlayInput } from "./edit-operations";
import { resizeOverlay as resizeText } from "./overlay.ts";
import { clampCaptionSize, clampHookScale } from "./text-layers.ts";

/**
 * Write one text layer's placement into `geometry`, keeping the document valid.
 *
 * The API's `_normalise_geometry` refuses unknown keys and out-of-range fractions, so a drag that produced `x: 1.02` would
 * be a 422 on save - the whole edit lost, not just the position. Clamping here keeps the document storable at every pointer
 * position rather than only at the ones a creator happens to stop on.
 */
function setGeometryLayer(document: EditDocument, kind: "caption" | "hook", patch: Record<string, number>): EditDocument {
  const geometry = { ...(document.geometry as Record<string, unknown>) };
  const current = (geometry[kind] as Record<string, unknown> | undefined) ?? {};
  const next: Record<string, number> = { ...(current as Record<string, number>) };
  for (const [key, value] of Object.entries(patch)) {
    if (!Number.isFinite(value)) continue;
    next[key] = key === "x" || key === "y" ? Math.min(1, Math.max(0, value)) : value;
  }
  geometry[kind] = next;
  return { ...document, geometry } as EditDocument;
}
import { cuttablePauses, isSpoken, pauseLabel, transcriptFlow } from "./transcript-flow";
import { searchTranscript } from "./transcript-search";
import { piecesOf } from "./player-time";
import { pendingRetryMs, refreshAt } from "./proxy-grant";
import { splitTargetAt } from "./timeline-tracks";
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
  /**
   * Move a text layer to a stored position, for a drag on the canvas (4.3.02, DG4.1).
   *
   * `kind` selects WHICH layer: the custom overlay (stored on the layer itself) or the captions / heading (stored under
   * `geometry`). Without it only the overlay was reachable, which is why a clip with a caption and a heading and no overlay
   * had nothing draggable at all.
   */
  moveOverlay: (x: number, y: number, kind?: "caption" | "hook" | "overlay") => void;
  /**
   * The start and end of one canvas drag (DG4.2).
   *
   * `moveOverlay` fires per pointer move; together these make the whole drag ONE undo step instead of one per pixel. Exposed
   * on the actions object rather than handled inside the player so the history stays in the one place that owns it.
   */
  beginOverlayGesture: () => void;
  endOverlayGesture: () => void;
  /**
   * Resize a text layer (DG4.1).
   *
   * `value` is a fraction of the frame height for the caption and a multiplier on the auto-fitted size for the heading,
   * because those are the two different things the schema stores.
   */
  resizeOverlay: (value: number, kind?: "caption" | "hook" | "overlay") => void;
  /** Move the text layer's span on the timeline, in document microseconds (DG4.2). */
  moveOverlaySpan: (fromUs: number, toUs: number) => void;
  /** Cut a silence out of the clip, in SOURCE microseconds (DG3.4). Same operation as the transcript's pause chip. */
  removeSilence: (fromUs: number, toUs: number) => void;
  /**
   * Record a division at the playhead (DG3.3). The playhead is SOURCE seconds; the stored instant is OUTPUT microseconds,
   * and the conversion plus both refusals live in `splitTargetAt` so they are testable outside a click handler.
   */
  splitAtPlayhead: () => void;
  /** Remove the division under the playhead (DG3.3). The other half of the Split control. */
  mergeAtPlayhead: () => void;
  /**
   * Whether the last export finished.
   *
   * `setExported(true)` ran on success and `exported` was never read by anything: the button said "Exporting…", went back to
   * "Export", and nothing else happened. The owner's "nothing is exporting, nothing is changing" was exactly right - the
   * work was being dispatched and the result thrown away. Published here so the header can say so and offer the file.
   */
  exported: boolean;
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
  /**
   * The clip's CURRENT bounds, in microseconds, from the document rather than from the artifact row.
   *
   * `project-detail.tsx` used to hand the timeline `selected.local.start`/`end`, which is the artifact's immutable range: a
   * trim changed the document, the exporter honoured it, and the timeline went on drawing the original clip. That is the
   * owner's "clip length I cannot adjust" - the control moved, the picture did not.
   */
  trimStartUs: number;
  trimEndUs: number;
  /** The ARTIFACT's own start/end, the only range with footage in it. A trim can widen back to these, never past. */
  boundsStartUs: number;
  boundsEndUs: number;
  // The two things the reference's right rail offers that we actually have.
  captionStyle: string;
  layout: string;
  /** The crop window's zoom, 1 = the whole frame. */
  cropZoom: number;
  /** Set the zoom, keeping the centre the creator panned to. */
  setCropZoom: (zoom: number) => void;
  /** Nudge the crop window by a fraction of the source. */
  panCropBy: (dx: number, dy: number) => void;
  /** Back to the whole frame. Removes the crop rather than storing a full-frame one. */
  resetCropTo: () => void;
  setCaptionStyle: (name: string) => void;
  setLayout: (name: string) => void;
  /**
   * The clip's heading, as stored in the document.
   *
   * It used to live only on the artifact row, so this panel had no way to reach it - which is why the heading vanished the
   * moment an edit switched the preview off the rendered file. Reading and writing the document is what makes it survive.
   */
  hook: string;
  setHook: (text: string) => void;
  /** The output aspect, as stored: "9:16", "1:1", "16:9" or "4:5". */
  aspect: string;
  setAspect: (name: string) => void;
  /** The output height profile: "480p", "720p", "1080p" or "4k". */
  resolution: string;
  setResolution: (name: string) => void;
  /** Move one edge of the trim, from the timeline's handles. */
  setTrim: (next: { start?: number; end?: number }) => void;
  /** The text layer as stored, or null. Published so the editor's panel can edit it like any other setting. */
  overlay: OverlayInput | null;
  setOverlay: (next: OverlayInput | null) => void;
  /** Fades and gain, as stored. Published so the panel can edit them like any other setting. */
  audio: AudioInput;
  setAudio: (next: AudioInput) => void;
};

export function ClipEditor({ endpoint, token, jobId, clipId, userId, words, onPreview, onExport, onExported, onSaved, onActions, playhead }: {
  endpoint: string; token: string; jobId: string; clipId: string; userId: string; words: Word[];
  /** Publishes what the stage needs to render the local preview. The stage owns the big video; the panel owns the edits. */
  onPreview?: (preview: Preview | null) => void;
  /**
   * Renders the saved document to a new MP4. The only action in the editor that costs a render.
   *
   * `revision` travels with the request so the server renders the revision the creator was looking at. Without it a
   * second tab could move head between the press and the worker picking the row up, and the file would not be the one
   * that was approved.
   */
  onExport?: (changes: object, revision: number) => Promise<void>;
  /**
   * A revision was saved (bug 3).
   *
   * The clip list, the quick dialog and the card covers are built from shared query state, and a save changed the stored
   * document without telling any of them. The only hook here was `onExported`, which fires after an EXPORT - so a creator who
   * saved and switched to Quick Edit saw the previous values until a manual reload.
   */
  onSaved?: () => void;
  /** Called once the export was ACCEPTED, so the caller can record the outcome event (G4.5). */
  onExported?: () => void;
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
  const [query, setQuery] = useState("");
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
  //
  // It is fetched once and then REFRESHED BEFORE ITS SIGNED URL EXPIRES. The API signs it for 300 s and reports that as
  // `expires_in`; fetching only on mount meant an editing session longer than five minutes kept the player pointed at a
  // URL that had already died, with nothing telling the creator why the picture stopped (DG2.1). The refresh lands a
  // minute early (`refreshAt`) so a slow request cannot leave a dead URL in the player.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const load = () => {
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
          // A PENDING grant means the proxy is still being built and the server is serving the source fallback. Re-check
          // soon, or an editor opened during that window keeps the un-cut source for the whole session even after the
          // proxy is ready. This is checked FIRST because its interval is much shorter than the expiry refresh.
          const pending = pendingRetryMs(body);
          if (pending !== null) {
            timer = setTimeout(load, pending);
            return;
          }
          // Otherwise schedule the next refresh from the lifetime the server just reported. A grant with no stated
          // lifetime gets no timer: refetching on a guess would be worse than using a URL that may be long-lived.
          const due = refreshAt(body, Math.floor(Date.now() / 1000));
          if (due !== null) {
            const wait = Math.max(5_000, due - Date.now());
            timer = setTimeout(load, wait);
          }
        })
        .catch(() => { /* the rendered clip stays as the fallback; the timer is not rescheduled */ });
    };

    load();
    return () => {
      controller.abort();
      if (timer !== null) clearTimeout(timer);
    };
  }, [endpoint, jobId, clipId, token]);

  useEffect(() => {
    saver.current = new Autosaver({ save: async () => { await saveRef.current("auto"); } });
    return () => {
      saver.current?.cancel();
      // An unmount can happen mid-drag - the dialog closed, the clip switched, the tool changed - and then no `pointerup`
      // or `pointercancel` ever reaches the handler that would close the gesture. Closing it here keeps the undo entry
      // bounded to what was actually dragged, and stops the open gesture folding every later edit into its single step.
      storeRef.current?.endGesture();
    };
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
      trimStartUs: piecesOf(store!.document)[0]?.startUs ?? 0,
      trimEndUs: piecesOf(store!.document).at(-1)?.endUs ?? 0,
      // `coverage` is what the proxy covers, and the proxy is encoded from the artifact's window. It is therefore the
      // widest range the editor can legitimately grow a trim back to.
      boundsStartUs: coverage?.startUs ?? 0,
      boundsEndUs: coverage?.endUs ?? 0,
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
      exported,
      state: store.state,
      captionStyle: String((store.document.geometry as Record<string, unknown>).caption_style ?? "bounce"),
      layout: String((store.document.geometry as Record<string, unknown>).layout ?? "blur"),
      aspect: String((store.document.geometry as Record<string, unknown>).aspect ?? "9:16"),
      resolution: String((store.document.geometry as Record<string, unknown>).resolution ?? "1080p"),
      setAspect: (name) => edit((document) => ({
        ...document, geometry: { ...document.geometry, aspect: name },
      })),
      setResolution: (name) => edit((document) => ({
        ...document, geometry: { ...document.geometry, resolution: name },
      })),
      cropZoom: zoomOf(store.document.geometry.crop as { w?: number } | undefined),
      setCropZoom: setCropTo,
      panCropBy: (dx, dy) => edit((document) => panCrop(document, dx, dy)),
      resetCropTo: () => edit(resetCrop),
      setCaptionStyle: (name) => { update((document) => setCaptionStyle(document, name)); setError(""); },
      hook: String(((store.document.hook ?? {}) as { text?: string }).text ?? ""),
      setHook: (text) => {
        try { update((document) => setHook(document, text)); setError(""); }
        catch (failure) { setError(failure instanceof Error ? failure.message : "That heading isn’t valid."); }
      },
      setLayout: (name) => {
        try { update((document) => setLayout(document, name)); setError(""); }
        catch (failure) { setError(failure instanceof Error ? failure.message : "That layout isn’t available."); }
      },
      audio: (store.document.audio as AudioInput) ?? {},
      setAudio: (next) => {
        try { update((document) => setAudio(document, next)); setError(""); }
        catch (failure) { setError(failure instanceof Error ? failure.message : "Those audio settings aren’t valid."); }
      },
      overlay: (store.document.overlay as OverlayInput | null) ?? null,
      setOverlay: (next) => {
        try { update((document) => setOverlay(document, next)); setError(""); }
        catch (failure) { setError(failure instanceof Error ? failure.message : "That text layer isn’t valid."); }
      },
      moveOverlay: (x, y, kind = "overlay") => {
        if (kind === "overlay") {
          const current = store.document.overlay;
          if (!current) return;
          // Position only: a drag must not disturb the text, colour or timing.
          edit((document) => setOverlay(document, { ...(current as OverlayInput), x, y }));
          return;
        }
        // The caption and the heading are `geometry` fields, not layers: moving one writes its stored placement and nothing
        // else, so the size, the text and the timing survive the drag.
        edit((document) => setGeometryLayer(document, kind, { x, y }));
      },
      resizeOverlay: (size) => {
        const current = store.document.overlay;
        if (!current) return;
        // Size only: dragging a corner must not slide the layer.
        // The clamp is the schema's own range; `kind` is what distinguishes a text layer from the ArtifactOverlay shape
        // `setOverlay` also accepts, and a layer that exists is always a text one here.
        const layer = current as OverlayInput & { kind: "text" };
        const { size: clamped } = resizeText(layer as never, size);
        edit((document) => setOverlay(document, { ...layer, size: clamped }));
      },
      beginOverlayGesture: () => {
        store.beginGesture();
      },
      endOverlayGesture: () => {
        // `rerender` matters here: the gesture records an undo entry only when it ends, so `canUndo` changes at pointerup and
        // the header's Undo button would stay disabled until the next unrelated render.
        store.endGesture();
        rerender();
        if (autosave) saver.current?.touch();
      },
      moveOverlaySpan: (fromUs, toUs) => {
        const current = store.document.overlay;
        if (!current) return;
        // Timing only, for the same reason: dragging the bar on the timeline says WHEN the title is up, not what it says.
        edit((document) => setOverlay(document, { ...(current as OverlayInput), from_us: fromUs, to_us: toUs }));
      },
      removeSilence: (fromUs, toUs) => {
        // The timeline's silence block and the transcript's pause chip must be the SAME edit (DG3.4), so both go through
        // `cutGap` with SOURCE microseconds. `setTrim` above already uses `update` for the same reason: an undo step and
        // an autosave touch are part of what makes an edit real.
        edit((document) => cutGap(document, fromUs, toUs));
      },
      setTrim: ({ start: nextStart, end: nextEnd }) => {
        // One edge at a time: the document already carries the other one, so passing both would fight the stored value.
        // The edges are the OUTER bounds, not segments[0]'s: on a document with a removed gap, using the first segment's
        // far edge would rebuild the clip as one continuous range and silently undo the cut.
        const pieces = piecesOf(store.document);
        if (pieces.length === 0) return;
        const outerStart = pieces[0].startUs;
        const outerEnd = pieces[pieces.length - 1].endUs;
        try {
          update((document) => trim(document,
            nextStart !== undefined ? Math.round(nextStart * 1_000_000) : outerStart,
            nextEnd !== undefined ? Math.round(nextEnd * 1_000_000) : outerEnd,
            { boundsStartUs: coverage?.startUs, boundsEndUs: coverage?.endUs }));
          setError("");
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : "That trim isn’t valid.");
        }
      },
      // DG3.3: a split is now creatable, not only drawn. The decision lives in `splitTargetAt` so the unit conversion and
      // both refusals are tested; this only forwards the result. `edit()` already clears the error on success and surfaces
      // the operation's own message when `splitAt` refuses, so the two refusals below are the ones where it is never
      // called at all.
      splitAtPlayhead: () => {
        const target = splitTargetAt(store!.document, playhead ?? null);
        if (target.outputUs === null) { setError(target.error ?? "That split isn’t valid."); return; }
        edit((document) => splitAt(document, target.outputUs as number));
      },
      mergeAtPlayhead: () => {
        // The playhead is converted through `splitTargetAt` for the same reason as Split: it is SOURCE seconds and `mergeAt`
        // wants OUTPUT microseconds. Inside a removed gap the conversion is null and merging is refused - correct, because a
        // division there marks content that no longer plays.
        const target = splitTargetAt(store!.document, playhead ?? null);
        if (target.outputUs === null) { setError(target.error ?? "There is no split there to merge."); return; }
        edit((document) => mergeAt(document, target.outputUs as number));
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

  // Crop/zoom state, read from the document rather than held locally, so undo and a reopened editor agree with the picture.
  const cropZoom = zoomOf(store?.document.geometry.crop as { w?: number } | undefined);
  function setCropTo(zoom: number) {
    // Zooming keeps the centre the creator already panned to, so a zoom does not silently jump back to the middle.
    const current = store?.document.geometry.crop as { x?: number; y?: number; w?: number; h?: number } | undefined;
    const centreX = current ? (current.x ?? 0) + (current.w ?? 1) / 2 : 0.5;
    const centreY = current ? (current.y ?? 0) + (current.h ?? 1) / 2 : 0.5;
    if (zoom <= 1) edit(resetCrop);
    else edit((document) => setCrop(document, cropForZoom(zoom, centreX, centreY)));
  }
  function edit(change: (document: EditDocument) => EditDocument) {
    try { update(change); setError(""); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "That change isn’t valid."); }
  }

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
      // NOTHING TO SAVE means nothing to re-render. Skipping the save here is the cheap half of the duplicate-render fix:
      // the server also refuses to store an identical document, but not depending on a round trip at all is both faster and
      // one less thing that can fail on the way to an export.
      //
      // This is safe precisely because `dirty` means "the stored head differs from what is on screen". Not dirty => the
      // head IS what the creator is looking at, so exporting its revision renders the picture they see.
      const saved = store?.dirty ? await save("manual") : true;
      if (!saved) {
        setError("This edit is not saved, so exporting would render an older version. Save it, then export.");
        return;
      }
      if (store?.state === "conflict") {
        setError("Resolve the conflicting save before exporting, so the file matches what you see.");
        return;
      }
      const pieces = piecesOf(store!.document);
      await onExport({
        // The OUTER bound of the clip, which is what these flat fields mean. A document with a removed gap has several
        // segments, and `segments[0]` alone would have described only the first of them. The document is authoritative
        // anyway - the server renders from `clip_edits` - so this is a summary, not the instruction.
        start: (pieces[0]?.startUs ?? 0) / 1_000_000,
        end: (pieces[pieces.length - 1]?.endUs ?? 0) / 1_000_000,
        style: (store!.document.geometry.caption_style as string) ?? undefined,
        layout: (store!.document.geometry.layout as string) ?? undefined,
      }, store!.revision);
      setExported(true);
      // The outcome event (G4.5 C5.3), AFTER the server accepted. An export that was refused is not an outcome, and
      // counting it would teach the ranking from something that did not happen.
      onExported?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t export this clip.");
    } finally {
      setExporting(false);
    }
  }

  /**
   * Save the document.
   *
   * Returns whether it actually saved. Export depends on that answer: a failed save used to set a message and return
   * normally, so the export went ahead with the revision from BEFORE the edit and the file did not match the screen.
   */
  async function save(mode: "manual" | "auto" = "manual"): Promise<boolean> {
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
        // Tell the shared state, so the clip list and the quick dialog show this revision without a reload.
        onSaved?.();
        return true;
      }
      if (outcome.kind === "conflict") {
        current.markConflict(outcome.head ?? { revision: current.revision, document: current.document });
        // Autosaving through a conflict would overwrite the other tab without anyone choosing to.
        saver.current?.suspend();
        return false;
      }
      setError(outcome.message);
      if (mode === "auto") saver.current?.suspend();
      return false;
    } catch {
      setError("Couldn’t save. Check your connection and try again.");
      if (mode === "auto") saver.current?.suspend();
      return false;
    } finally {
      rerender();
    }
  }

  async function reloadHead() {
    clearDraft(window.sessionStorage, draft.current);
    await load();
  }

  // The clip's OUTER bounds, not `segments[0]`'s. A document with a removed gap has several segments, and the length
  // control describes the whole clip - using the first piece's far edge here would have shown the wrong length and let
  // `trim()` rebuild the document as one continuous range, silently undoing the cut.
  const pieces = piecesOf(store.document);
  const segment = pieces.length === 0 ? null
    : { source_start_us: pieces[0].startUs, source_end_us: pieces[pieces.length - 1].endUs };
  const clipSeconds = pieces.reduce((total, piece) => total + (piece.endUs - piece.startUs), 0) / 1_000_000;
  const visible = words.filter((word) => !hiddenOnly || store.document.captions.hidden.includes(word.id));
  const flow = transcriptFlow(visible);
  // The transcript covers the whole source video; the clip plays one window of it. A chip outside that window used to be
  // offered and then throw when pressed, which reads as a click that did nothing (DG3.5).
  const clipWindow = segment
    ? { start: segment.source_start_us / 1_000_000, end: segment.source_end_us / 1_000_000 }
    : null;
  const cuttable = new Set(
    cuttablePauses(flow, clipWindow).map((pause) => `${pause.at}:${pause.until}`));
  // Matching runs over every word, not just the visible ones: a creator searching for a word they hid needs to find it.
  // `store` is non-null past the loading guard above; the empty-list default is only so this cannot run before it exists.
  const hits = query.trim() === "" || !store ? [] : searchTranscript(store.document, words, query);
  const matched = new Set(hits.map((hit) => hit.id));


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
          {/* The exact fields (4.4.02). The sliders above are for "a bit later"; these are for "1:02.500", which a slider
              with a 0.1 step cannot express and the old `0:15` clock could not show. */}
          <div className="clip-edit-times">
            <label>
              <span>Start</span>
              <input type="text" inputMode="decimal" aria-label="Clip start time"
                defaultValue={formatClockMs(segment.source_start_us / 1_000_000)}
                key={`start-${segment.source_start_us}`}
                onBlur={(event) => {
                  const typed = parseClock(event.currentTarget.value);
                  if (typed === null) {
                    // Put the real time back: leaving a refused value in the field reads as an accepted edit.
                    event.currentTarget.value = formatClockMs(segment.source_start_us / 1_000_000);
                    setError("That isn’t a time. Write it like 1:02.5.");
                    return;
                  }
                  try {
                    update((document) => trim(document, Math.round(typed * 1_000_000), segment.source_end_us));
                    setError("");
                  } catch (failure) {
                    event.currentTarget.value = formatClockMs(segment.source_start_us / 1_000_000);
                    setError(failure instanceof Error ? failure.message : "That trim isn’t valid.");
                  }
                }} />
            </label>
            <label>
              <span>End</span>
              <input type="text" inputMode="decimal" aria-label="Clip end time"
                defaultValue={formatClockMs(segment.source_end_us / 1_000_000)}
                key={`end-${segment.source_end_us}`}
                onBlur={(event) => {
                  const typed = parseClock(event.currentTarget.value);
                  if (typed === null) {
                    event.currentTarget.value = formatClockMs(segment.source_end_us / 1_000_000);
                    setError("That isn’t a time. Write it like 1:02.5.");
                    return;
                  }
                  try {
                    update((document) => trim(document, segment.source_start_us, Math.round(typed * 1_000_000)));
                    setError("");
                  } catch (failure) {
                    event.currentTarget.value = formatClockMs(segment.source_end_us / 1_000_000);
                    setError(failure instanceof Error ? failure.message : "That trim isn’t valid.");
                  }
                }} />
            </label>
          </div>
          <p className="sub">This clip is <b>{formatClockMs(clipSeconds)}</b> long.
            {pieces.length > 1 && <> It plays in {pieces.length} parts.</>}</p>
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

      {/* Search over the words we already hold: no request, no index (G3.5.6). The match count is shown because a search
          that silently finds nothing is indistinguishable from a search that did not run. */}
      <div className="clip-transcript-search">
        <input value={query} onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="Search the transcript" aria-label="Search the transcript" />
        {query.trim() !== "" && (
          <span className="clip-transcript-count" role="status">
            {hits.length === 0 ? "No matches" : `${hits.length} ${hits.length === 1 ? "match" : "matches"}`}
          </span>
        )}
      </div>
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
        {flow.map((item) => item.kind === "pause" ? (() => {
          // A pause outside this clip's own window is NOT drawn at all (DG3.6).
          //
          // It used to render as a struck-through span, and with 160 of them on a 15-second clip the transcript read as
          // though someone had crossed out most of the video. A pause the clip does not contain is not information about
          // this clip; the words around it still render, so the sentence reads normally.
          if (!cuttable.has(`${item.at}:${item.until}`)) return null;
          return <button key={`pause-${item.at}`} type="button" className="clip-transcript-pause"
            title={`Cut this ${pauseLabel(item.seconds)} of silence out of the clip`}
            aria-label={`Cut the ${pauseLabel(item.seconds)} of silence`}
            onClick={() => {
              try {
                update((document) => cutGap(document, Math.round(item.at * 1_000_000), Math.round(item.until * 1_000_000)));
                setError("");
              } catch (failure) {
                setError(failure instanceof Error ? failure.message : "That pause can’t be cut.");
              }
            }}>{pauseLabel(item.seconds)}</button>;
        })() : (() => {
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
              className={`clip-transcript-word${hidden ? " is-hidden" : ""}${isSpoken(word, playhead ?? null) ? " is-spoken" : ""}${matched.has(word.id) ? " is-match" : ""}`}
              aria-pressed={!hidden} title={`${hidden ? "Show" : "Hide"} “${word.w}” in the captions`}
              onClick={() => update((document) => setHidden(document, word.id, !hidden))}>{text}</button>
          );
        })())}
      </div>


      {/* Crop and caption style now live in the inspector's tabs, which is where a creator looks for them. Keeping a second
          copy here would be two controls for one setting - the defect the rail was built to remove. */}

    </section>
  );
}
