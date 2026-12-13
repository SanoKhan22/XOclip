"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EditDocument } from "./edit-document";
import { captionLines, type Word } from "./caption-painter";
import { playWindow, proxyToSource, reloadTarget, seekPositionAt, shouldStop, skipToAfterGap, sourceToProxy, type ProxyCoverage } from "./player-time";
import { gainAt } from "./audio-preview";
import { totalUs } from "./edit-operations";
import { sourceToOutput } from "./player-time";
import { FrameScheduler, paintKey, shouldRunLoop } from "./frame-loop";
import { hookOf, paintHook } from "./hook-layer.ts";
import { FALLBACK_NOTE, capabilityOf } from "./player-fallback";
import {
  FRAME_H, FRAME_W, HOOK, geometryOf, hexOf, LAYOUTS, styleOf, type Geometry, type Layout,
} from "./caption-style";
import { activeGroup, groupWords, layoutLine, type Measure } from "./caption-layout";
import { dragOverlayTo, drawOrder, hitOverlay, nudgeOverlay, overlayBounds, overlayBox, overlayOf, overlayVisibleAt } from "./overlay";
import { handleAt, handleBoxes, sizeFromHandleDrag } from "./overlay-handles";
import {
  FRAME, captionCentre, hookCentre, hookSizeFor, layerAt, layerPlacements, type LayerKind,
} from "./text-layers";
import { SkipBack, SkipForward } from "lucide-react";

/** Clock text for the transport. */
function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const US = 1_000_000;

/** Source time in SECONDS, which is what the caption painter works in. */
function sourceSeconds(proxySeconds: number, coverage: ProxyCoverage): number {
  return proxyToSource(proxySeconds, coverage) / 1_000_000;
}

/**
 * The local preview (Goals.md G3.2).
 *
 * The video element shows the PROXY - the source window with no burned-in captions - and a transparent canvas above it
 * draws the captions from the edit document. Because the canvas only ever holds text, it is never tainted and needs no
 * CORS grant; the video is displayed, not read.
 *
 * This is why an edit is visible immediately and costs nothing: hiding a word changes what the canvas draws, so the next
 * frame is different. No render, no upload, no request.
 *
 * The canvas draws in the RENDERER'S OWN coordinate space (1080 x 1920) and is scaled to the box, and every number it
 * uses comes from `caption-style.ts`, which is checked against `studio/render.py` by `caption-style.test.mjs`. That is
 * what makes the preview and the exported MP4 the same picture: the engine draws placed words with a measured font, and
 * so does this.
 */

/** The selection ring's colour. Amber, the editor's accent, and distinct from every caption style's own colours. */
const SELECTION_COLOUR = "#FF8B33";

type Props = {
  src: string;
  document: EditDocument;
  words: Word[];
  coverage: ProxyCoverage;
  /** Called when playback reaches the trim's end, so the parent can stop the transport. */
  onEnded?: () => void;
  /** Why the preview fell back to a rendered clip, when it did. */
  fallbackReason?: string;
  onMediaError?: () => void;
  /** Whether the text layer is the selected thing on the canvas (4.3.02). Drives the ring and what a drag moves. */
  selected?: boolean;
  /** Called with the new stored position while a layer is dragged. `kind` says WHICH of the three moved. */
  onDragLayer?: (x: number, y: number, kind?: LayerKind) => void;
  /**
   * The span of one drag, so the editor records it as ONE undo step (DG4.2).
   *
   * `onDragLayer` fires per pointer move. Without these two the history takes an entry per move, and undo steps back a pixel
   * at a time - which looks like it works until the creator presses it expecting the drag to disappear.
   */
  onDragStart?: () => void;
  onDragEnd?: () => void;
  /**
   * Called with a new size while a corner handle is dragged (DG4.1).
   *
   * `value` means `size` for the caption (a fraction of the frame height) and `scale` for the hook (a multiplier on its
   * auto-fitted size), because those are the two different things the schema stores.
   */
  onResizeLayer?: (value: number, kind?: LayerKind) => void;
  /** Draw the platform safe-zone guides over the stage. Off for the small thumbnails. */
  guides?: boolean;
  revision: number;
  /** Intrinsic source size, once known, so the layout geometry matches what the renderer will produce. */
  sourceSize?: { w: number; h: number } | null;
  /** The current position in SOURCE seconds, so the transcript can mark what has been said and a timeline can follow. */
  onPosition?: (sourceSeconds: number) => void;
  /** A source second to jump to, set by the timeline. A value rather than a callback so the flow stays one-directional. */
  seekRequest?: number | null;
};

/**
 * Measure with a canvas, so a line breaks where it will break in the video.
 *
 * One context is reused: creating a new one per word would be the slowest thing in the frame loop. `font` strings are
 * cached per family+weight because setting `.font` reparses a CSS font shorthand, which is not free at 30 fps.
 */
function makeMeasure(context: CanvasRenderingContext2D): Measure {
  const fonts = new Map<string, string>();
  return (text, family, size) => {
    const key = `${size}|${family}`;
    let shorthand = fonts.get(key);
    if (shorthand === undefined) {
      shorthand = `800 ${size}px "${family}"`;
      fonts.set(key, shorthand);
    }
    if (context.font !== shorthand) context.font = shorthand;
    return context.measureText(text).width;
  };
}

export function ClipPlayer({ src, document, words, coverage, onEnded, fallbackReason, onMediaError, revision, sourceSize, onPosition, seekRequest,
  selected = false, onDragLayer, onDragStart, onDragEnd, onResizeLayer, guides = false }: Props) {
  const video = useRef<HTMLVideoElement | null>(null);
  /** One offscreen 2D context, reused: creating one per call would be a canvas allocation per pointer move. */
  let measureContext: CanvasRenderingContext2D | null = null;
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const scheduler = useRef(new FrameScheduler());
  const window_ = useRef(playWindow(document, coverage));
  // Where the creator last was, in SOURCE seconds. A `src` change on an unkeyed <video> resets `currentTime` to 0 before
  // `onLoadedMetadata` fires, so the element's own value cannot be trusted to remember the place across a reload - reading
  // it there always gave the clip start, which is why every edit threw the creator back to the beginning (DG3.3).
  const lastSource = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  // The intrinsic size, taken from the element when the caller has not supplied it: the geometry depends on the source
  // aspect (a landscape source gets a blurred fill, a vertical one is cropped) exactly as the renderer decides it.
  const [intrinsic, setIntrinsic] = useState<{ w: number; h: number } | null>(sourceSize ?? null);
  const [fontsReady, setFontsReady] = useState(false);

  const geometry: Record<string, unknown> = document.geometry as Record<string, unknown>;
  const layout = (geometry.layout as Layout) ?? "blur";
  const style = styleOf(geometry.caption_style);

  // Load the renderer's own font files under the same family names, so measuring and drawing use the real glyphs. Until
  // they are ready a canvas silently falls back to a system font, which would make the preview wrong for one frame.
  useEffect(() => {
    if (typeof document === "undefined" || !("fonts" in globalThis.document)) { setFontsReady(true); return; }
    let live = true;
    void Promise.allSettled([
      globalThis.document.fonts.load(`800 100px "Poppins ExtraBold"`),
      globalThis.document.fonts.load(`800 100px "Anton"`),
    ]).then(() => { if (live) setFontsReady(true); });
    return () => { live = false; };
  }, []);

  // Memoised on the things `geometryOf` reads, NOT recomputed per render.
  //
  // `geometryOf` returns a new object every call, so an unmemoised `resolved` gave this a new identity on every render -
  // and because `draw` lists `resolved`, `draw` was new on every render too. The seek effect depended on `draw`, so once a
  // creator had clicked the timeline (leaving `seekRequest` set for the session) any re-render re-ran that effect. Its only
  // guard is a distance test, so as soon as playback moved past 0.05 s the picture was dragged BACK to the clicked second:
  // the frame stuck, the audio repeated that moment, and it never progressed. That is the reported "buffering", and it was
  // never buffering. The play loop listed `draw` as well, so every render also tore down its frame callback mid-playback.
  /**
   * Measure text the way the renderer will, for the pointer handler as well as the painter.
   *
   * The painter builds its own from the live 2D context (`makeMeasure(context)`); the pointer handler has no context, so this
   * uses an offscreen canvas with the same font shorthand. Both end in `measureText`, so a hit test and a paint agree on how
   * wide a line is - which is what stops a press landing beside the text it visibly covers.
   */
  const measureText = useCallback((text: string, font: string, size: number): number => {
    if (typeof document === "undefined") return text.length * size * 0.55;
    if (!measureContext) {
      const canvas = globalThis.document.createElement("canvas");
      measureContext = canvas.getContext("2d");
    }
    if (!measureContext) return text.length * size * 0.55;
    const shorthand = `800 ${size}px "${font}"`;
    if (measureContext.font !== shorthand) measureContext.font = shorthand;
    return measureContext.measureText(text).width;
  }, []);

  const resolved: Geometry | null = useMemo(
    () => (intrinsic ? geometryOf(intrinsic.w, intrinsic.h, layout) : null),
    [intrinsic, layout],
  );

  // The inner video box is the foreground band; the blurred fill (if any) is a CSS backdrop behind it. Doing the fill
  // with CSS rather than a canvas keeps cross-origin pixels out of the caption canvas, which is what makes it safe.
  /**
   * Whether to draw the blurred fill.
   *
   * `resolved.layout`, NOT the raw `layout`. `geometryOf` resolves the requested layout: a vertical or square source asked
   * for "blur" is drawn as `crop`, because a fill of an already-vertical video gains nothing - and the renderer does the
   * same (`studio/render.py::geometry`). Reading the raw value drew a blurred band with a shrunk foreground on top of a
   * video the renderer had already filled the frame with. That is the owner's "we again did full frame plus blurred fill...
   * it is making it more smaller": the preview composed an arrangement the export never had.
   */
  const isFill = resolved !== null && (resolved.layout === "blur" || resolved.layout === "zoom");
  const bandTop = resolved && isFill ? resolved.fgTop : 0;
  const bandH = resolved && isFill ? resolved.fgH : FRAME_H;

  const draw = useCallback((atSeconds: number) => {
    const canvasEl = canvas.current;
    if (!canvasEl) return;
    const key = `${paintKey(document, words, atSeconds)}|${layout}|${style.key}|${intrinsic?.w ?? 0}x${intrinsic?.h ?? 0}|${hookOf(document)?.text ?? ""}`;
    if (!scheduler.current.due(key)) return;

    const ratio = window.devicePixelRatio || 1;
    const width = canvasEl.clientWidth || 1;
    const height = canvasEl.clientHeight || 1;
    if (canvasEl.width !== Math.round(width * ratio) || canvasEl.height !== Math.round(height * ratio)) {
      canvasEl.width = Math.round(width * ratio);
      canvasEl.height = Math.round(height * ratio);
      scheduler.current.reset();
    }
    const context = canvasEl.getContext("2d");
    if (!context) return;

    // The last frame left the drawing transform scaled. Clear in backing pixels.
    context.resetTransform();
    context.clearRect(0, 0, canvasEl.width, canvasEl.height);

    // Work in the renderer's 1080 x 1920 space, then scale to the box in one transform.
    const scale = (width / FRAME_W) * ratio;
    context.setTransform(scale, 0, 0, scale, 0, 0);

    // The text layer, drawn as one function so it can be called BEFORE captions or after them depending on whether it is
    // selected (DG3.4). It used to be inline here, which fixed the order as "always under the captions" - never chosen,
    // just where the code happened to sit. It still runs before the `visible.length === 0` early return, so a title card
    // survives a stretch with no captions.
    const paintOverlay = () => {
      if (!layer) return;
      const box = overlayBox(layer, FRAME_W, FRAME_H);
      context.save();
      context.fillStyle = layer.colour;
      context.textAlign = "center";
      context.textBaseline = "middle";
      // The same font the renderer uses for the overlay style row (`Style: Overlay`), so the faces match.
      context.font = `${box.fontPx}px "${HOOK.font}", system-ui, sans-serif`;
      // Same anchor as the renderer's \an5: the centre of the text, at the stored fraction of the frame.
      context.fillText(layer.text, box.centreX, box.centreY, box.maxWidthPx);
      // The selection ring. Without it there is no way to tell which layer a control is about to change, and the 9-point grid
      // gives no feedback about what it moved.
      if (selected) {
        const bounds = overlayBounds(layer, FRAME_W, FRAME_H);
        const pad = 10;
        context.strokeStyle = SELECTION_COLOUR;
        context.lineWidth = 3;
        context.setLineDash([10, 6]);
        context.strokeRect(bounds.left - pad, bounds.top - pad,
                           bounds.width + pad * 2, bounds.height + pad * 2);
        context.setLineDash([]);
        // The corner handles (DG4.1). Solid squares on the ring's corners, drawn in the same frame space, so they are the same
        // relative size at every preview width. Only when the layer can actually be resized - a caller with no resize handler
        // gets the ring alone rather than handles that do nothing.
        if (onResizeLayer) {
          context.fillStyle = SELECTION_COLOUR;
          for (const handle of handleBoxes(layer, FRAME_W, FRAME_H)) {
            context.fillRect(handle.cx - handle.size / 2, handle.cy - handle.size / 2, handle.size, handle.size);
          }
        }
      }
      context.restore();
    };

    // The heading first, UNDER everything else. It is drawn before the caption early-returns below, because a stretch
    // with no words must not blank it - and it is drawn once, at the top, because it is on screen for the whole clip.
    //
    // This is the piece that was missing entirely: the hook lived only on `clip_artifacts.hook`, so the rendered mp4 had
    // it baked in while this canvas - which draws the document - did not, and the heading vanished the moment any edit
    // switched the preview off the rendered file.
    const heading = hookOf(document);
    const headMeasure = (text: string, sizePx: number) => {
      context.save();
      context.font = `${sizePx}px "${HOOK.font}", system-ui, sans-serif`;
      const width = context.measureText(text).width;
      context.restore();
      return width;
    };
    // The heading's own placement, if the creator moved or scaled it (DG4.1). `x` and `scale` default to the frame centre and
    // 1, which is exactly what `paintHook` did before, so an untouched clip is unchanged.
    const hookAt = hookCentre(document, resolved);
    if (heading) {
      paintHook(context, heading, { w: FRAME_W, h: FRAME_H, y: hookAt.y, x: hookAt.x, scale: hookAt.scale }, headMeasure);
    }

    const layer = overlayOf(document);
    const layerUp = layer && overlayVisibleAt(layer, Math.round(atSeconds * 1_000_000));
    const order = drawOrder(Boolean(selected) && Boolean(layerUp));
    if (layerUp && order[0] === "overlay") paintOverlay();

    const visible = captionLines(document, words, atSeconds);
    // A selected title is drawn LAST, so it has to happen after the caption draws - but every early return below would
    // skip it. These three guards paint it before leaving: without them a selected layer vanishes the moment the caption
    // line is empty, which is exactly when the creator is trying to place it in the gap between words.
    if (visible.length === 0) { if (order[0] === "captions") paintOverlay(); return; }

    // The moments the painter's line covers: every non-hidden word already begun, within its window.
    const hidden = new Set(document.captions.hidden);
    const shown = words
      .filter((w) => !hidden.has(w.id))
      .filter((w) => Math.round(w.e * 1_000_000) > Math.round((atSeconds - 2.5) * 1_000_000)
        && Math.round(w.s * 1_000_000) <= Math.round(atSeconds * 1_000_000))
      .map((w) => ({ ...w, w: document.captions.text[w.id]?.trim() ? document.captions.text[w.id] : w.w }))
      .sort((a, b) => a.s - b.s);
    if (shown.length === 0) { if (order[0] === "captions") paintOverlay(); return; }

    const measure = makeMeasure(context);
    // The caption's own centre, if the creator moved it. `captionCentre` falls back to the layout's capY and the frame centre.
    const capAt = captionCentre(document, resolved);
    const capY = capAt.y;
    const groups = groupWords(shown, style.per);
    // The group being spoken, not the last one in the clip: the renderer draws a line only during its own window, so
    // choosing the tail would show a line before it is said and leave the current one off screen.
    const group = activeGroup(groups, atSeconds);
    const strong = new Set(
      (Array.isArray(geometry.highlight_words) ? geometry.highlight_words as string[] : [])
        .map((w) => String(w).toLowerCase().replace(/[^a-z0-9']/g, "")),
    );

    if (!group) { if (order[0] === "captions") paintOverlay(); return; }
    const line = layoutLine(group, { style, measure, capY, capX: capAt.x, strong, at: atSeconds });
    const outline = (style.outline * line.size) / style.size;

    for (const word of line.words) {
      const fontSize = word.em * word.scale;
      context.save();
      context.font = `800 ${fontSize}px "${style.font}"`;
      context.textAlign = "center";
      context.textBaseline = "alphabetic";
      context.lineJoin = "round";
      context.miterLimit = 2;
      context.translate(word.x, word.y);
      // ASS scales around the anchor, which is what stops a popping word pushing its neighbours sideways.
      context.scale(word.scale, word.scale);
      context.lineWidth = Math.max(1, outline);
      context.strokeStyle = "rgba(0,0,0,.92)";
      context.strokeText(word.text, 0, 0);
      context.fillStyle = hexOf(word.colour);
      context.fillText(word.text, 0, 0);
      context.restore();
    }

    // The selected title goes on top of the caption line (DG3.4).
    if (order[0] === "captions") paintOverlay();
  }, [document, words, layout, style, intrinsic, resolved, geometry]);

  // Draw once when the fonts arrive, so the first painted frame is not in a fallback face.
  //
  // `draw` is deliberately NOT a dependency. It changes on every document change, so depending on it turned this into an
  // always-repaint: every keystroke and every pointer move during a drag reset the scheduler and redrew the whole canvas.
  // That is a cost, but worse it HID a real defect - the scheduler's own key omitted the caption and hook placement, so a drag
  // would not have repainted on its own, and this effect was quietly doing the work instead. Reading through the ref keeps the
  // effect about fonts while still painting with the current document.
  useEffect(() => {
    if (fontsReady && ready) {
      scheduler.current.reset();
      drawRef.current(sourceSeconds(video.current?.currentTime ?? 0, coverage));
    }
  }, [fontsReady, ready, coverage]);

  // The latest paint, reachable without being a dependency of the loops that call it.
  //
  // A seek is an event, not a state to be recomputed: it must be applied when the request ARRIVES, not whenever a repaint
  // becomes possible. Depending on `draw` made an old request re-apply on every re-render - the stuck-frame bug - and made
  // the play loop tear down its `requestVideoFrameCallback` mid-playback. Reading through a ref keeps the effect keyed on
  // the request while still painting with the current document.
  const drawRef = useRef(draw);
  drawRef.current = draw;

  const bounds = window_.current;
  const duration = Math.max(0, bounds.toSeconds - bounds.fromSeconds);
  // The CLIP's own output length, which is NOT the proxy window: with a removed gap the proxy spans the source while the clip
  // is shorter. `studio/render.py` measures `afade=t=out` back from the clip's length, so the audio preview must too - using
  // the proxy window made the fade start early, and the preview disagreed with the exported file.
  const clipSeconds = totalUs(document) / US;
  // The moment in OUTPUT seconds, which is the clock the fades live on. `currentTime - bounds.fromSeconds` is PROXY seconds:
  // with a removed gap those differ (proxy 3.5 s of a clip with 1 s cut out is output 2.5 s), and using the proxy clock made
  // the fade start at the wrong moment - a fade-out measured from the clip's 3 s length only begins at proxy 3 s, so a position
  // the creator sees as "inside the fade" was not faded at all.
  const outputAt = useCallback((proxySeconds: number): number => {
    const source = proxyToSource(proxySeconds, coverage);
    const outputUs = sourceToOutput(document, source);
    // A position inside a removed gap has no output instant; the nearest thing that plays is the start of the next piece,
    // and lasting one frame at the previous gain is better than a discontinuity.
    return outputUs === null ? Math.max(0, Math.min(clipSeconds, proxySeconds - bounds.fromSeconds)) : outputUs / US;
  }, [document, coverage, bounds.fromSeconds, clipSeconds]);

  const toggle = useCallback(() => {
    const videoEl = video.current;
    if (!videoEl) return;
    if (videoEl.paused) {
      if (videoEl.currentTime >= bounds.toSeconds - 0.02) videoEl.currentTime = bounds.fromSeconds;
      void videoEl.play().catch(() => setError("Couldn’t play the preview."));
    } else {
      videoEl.pause();
    }
  }, [bounds.fromSeconds, bounds.toSeconds]);

  const seekTo = useCallback((absolute: number) => {
    const videoEl = video.current;
    if (!videoEl) return;
    videoEl.currentTime = Math.max(bounds.fromSeconds, Math.min(bounds.toSeconds, absolute));
    setPosition(videoEl.currentTime);
    // Record the place on EVERY path that moves the picture, not only the seek effect and `timeupdate`.
    const landed = sourceSeconds(videoEl.currentTime, coverage);
    lastSource.current = landed;
    // ...and PUBLISH it. Without this the transport's "go to the start" moved the video while the editor's playhead stayed
    // where it was, so the timeline showed one moment and the picture showed another. A paused video fires no `timeupdate`,
    // which is why nothing else reported the move.
    onPosition?.(seekPositionAt(landed));
    scheduler.current.reset();
    draw(sourceSeconds(videoEl.currentTime, coverage));
  }, [bounds.fromSeconds, bounds.toSeconds, draw, coverage, onPosition]);

  const [capability] = useState(() => capabilityOf({
    hasCanvas: typeof globalThis.document !== "undefined"
      && Boolean(globalThis.document.createElement("canvas").getContext),
    hasFrameCallback: typeof HTMLVideoElement !== "undefined"
      && "requestVideoFrameCallback" in HTMLVideoElement.prototype,
  }));

  // The audio preview must not wait for playback (DG3.2). The frame loop below applies `gainAt` per presented frame, which
  // covers a fade as it ramps - but a PAUSED video presents no frames, so moving the Volume slider while paused left the
  // element's volume at whatever the last played frame set. A creator would change the volume, hear nothing, and conclude the
  // control was broken. This applies the same function whenever the settings or the position change.
  useEffect(() => {
    const videoEl = video.current;
    if (!videoEl) return;
    videoEl.volume = gainAt(document.audio ?? {}, outputAt(videoEl.currentTime), clipSeconds);
  }, [document.audio, outputAt, clipSeconds, position]);

  // Paint on every presented frame while playing, and once after any seek. requestVideoFrameCallback is what keeps the
  // caption locked to the picture instead of to the wall clock; the rAF path is the fallback for browsers without it.
  //
  // DEPENDS ON `playing` (bug 4, the reported freeze). It used to list `[ready, coverage, bounds, onEnded]` and end with
  // `if (!videoEl.paused) schedule()` - a guard evaluated ONCE, when the effect happened to run. A press on the canvas that
  // hit no layer called `toggle()`, pausing; the click that resumed playback updated state nothing listened to, so this effect
  // never ran again and no frame callback was ever re-registered. The video carried on and the caption sat on the last word it
  // had drawn. Keying on `playing` means every play/pause transition re-runs it, which is the only way a callback that only
  // fires while frames are presented can be brought back.
  useEffect(() => {
    const videoEl = video.current;
    if (!videoEl || !shouldRunLoop({ playing, ready })) return;
    let handle = 0;
    let stopped = false;

    const paint = () => {
      if (stopped) return;
      // The audio preview (DG3.2). `studio/render.py::_audio_chain` applies volume then afade; the preview applied neither,
      // so a creator set a fade and heard nothing. `gainAt` takes seconds into the CLIP (which is what its fade-out is
      // measured back from) and the clip's own length.
      videoEl.volume = gainAt(document.audio ?? {}, outputAt(videoEl.currentTime), clipSeconds);
      const at = sourceSeconds(videoEl.currentTime, coverage);
      // The proxy plays continuously, so a removed gap has to be skipped here or the preview shows footage the export
      // cuts. `skipToAfterGap` answers null while inside a piece, so the common case costs one comparison.
      // `at` is SOURCE seconds; the mapping works in microseconds. A null answer means "inside a piece", which is the
      // normal case and costs one comparison.
      const jump = skipToAfterGap(document, Math.round(at * 1_000_000));
      if (jump !== null) {
        const proxy = (jump - coverage.startUs) / 1_000_000;
        // Only ever forwards: seeking backwards inside the frame loop would spin.
        if (proxy > videoEl.currentTime) {
          videoEl.currentTime = proxy;
          scheduler.current.reset();
        }
      }
      drawRef.current(at);
      if (shouldStop(videoEl.currentTime, bounds)) {
        videoEl.pause();
        onEnded?.();
        return;
      }
      schedule();
    };
    const schedule = () => {
      if (stopped) return;
      if ("requestVideoFrameCallback" in videoEl) {
        handle = (videoEl as HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => number })
          .requestVideoFrameCallback(paint);
      } else {
        handle = requestAnimationFrame(paint);
      }
    };
    // `playing` is now a dependency, so this only has to start the callback; a pause re-runs the effect and the cleanup
    // cancels it. Keeping the guard would still be correct, but the state is the authority.
    schedule();
    return () => {
      stopped = true;
      if ("cancelVideoFrameCallback" in videoEl) {
        (videoEl as HTMLVideoElement & { cancelVideoFrameCallback: (h: number) => void }).cancelVideoFrameCallback(handle);
      } else {
        cancelAnimationFrame(handle);
      }
    };
  }, [playing, ready, coverage, bounds, onEnded]);

  useEffect(() => {
    const videoEl = video.current;
    if (!videoEl) return;
    const onSeek = () => {
      if (!ready) return;
      scheduler.current.reset();
      draw(sourceSeconds(videoEl.currentTime, coverage));
    };
    videoEl.addEventListener("seeked", onSeek);
    videoEl.addEventListener("loadeddata", onSeek);
    return () => {
      videoEl.removeEventListener("seeked", onSeek);
      videoEl.removeEventListener("loadeddata", onSeek);
    };
  }, [draw, ready, coverage]);

  // A request from the timeline. Compared against the element's own time so re-rendering does not re-seek in a loop.
  //
  // `seekRequest` is SOURCE seconds, because that is the clock every caller speaks: word times from the transcript, trim
  // edges and the playhead. The video element plays the PROXY, which starts at `coverage.startUs`. Assigning the request
  // straight to `currentTime` was right only when the proxy happened to start at zero; for a clip cut from 00:10 of the
  // source, a click at source 15s sought to proxy 15s = source 25s, ten seconds past the pointer (DG2.1). That is what
  // made the editor feel unresponsive - the picture never landed where the click was.
  useEffect(() => {
    const videoEl = video.current;
    if (seekRequest === null || seekRequest === undefined || !videoEl || !ready) return;
    const target = Math.max(0, sourceToProxy(seekRequest * US, coverage));
    if (Math.abs(videoEl.currentTime - target) < 0.05) return;
    videoEl.currentTime = target;
    scheduler.current.reset();
    const landed = sourceSeconds(target, coverage);
    lastSource.current = landed;
    drawRef.current(landed);
    // Publish where the seek landed. `timeupdate` does not fire while paused, so without this a click moved the picture and
    // left the editor's playhead behind - and Split then acted on the stale moment (DG3.3).
    onPosition?.(seekPositionAt(landed));
  }, [seekRequest, ready, coverage, onPosition]);

  useEffect(() => {
    try { window_.current = playWindow(document, coverage); }
    catch { window_.current = { fromSeconds: 0, toSeconds: 0 }; }
  }, [document, coverage, revision]);

  // Repaint when the DOCUMENT changes, even while paused (DG3.1).
  //
  // Every other draw is triggered by a seek, a load or a resize, and the paint loop below only runs
  // `if (!videoEl.paused)`. requestVideoFrameCallback fires for PRESENTED frames, and a paused video presents none - so
  // nothing redrew when a creator changed a caption style, an overlay or a hidden word without playing. The style select
  // updated and the canvas stayed byte-identical, which is exactly the reported "choosing a caption style does nothing".
  //
  // `draw` is in the dependency list and already closes over `document`, `words`, `style` and `layout`, so a change to any
  // of them produces a new `draw` and re-runs this. `revision` covers a save, and `fontsReady` covers the first paint
  // after the renderer's fonts arrive.
  useEffect(() => {
    if (!ready) return;
    const videoEl = video.current;
    scheduler.current.reset();
    draw(sourceSeconds(videoEl?.currentTime ?? bounds.fromSeconds, coverage));
  }, [draw, ready, coverage, revision]);

  // The blurred fill, drawn in CSS behind the sharp band. `blur(28px)` on a scaled copy is the browser equivalent of the
  // renderer's `scale=270:480, boxblur=6:2, scale=1080:1920, brightness=-0.14, saturation=1.15`.
  const fillStyle = isFill ? {
    position: "absolute" as const,
    inset: 0,
    filter: "blur(28px) brightness(0.86) saturate(1.15)",
    transform: "scale(1.15)",
    transformOrigin: "center",
    objectFit: "cover" as const,
    width: "100%",
    height: "100%",
  } : undefined;

  // Where the sharp band sits, as a fraction of the 1920-tall frame, so the same numbers hold at any box size.
  // The custom reframe (G3.5.1). `geometry.crop` was stored and drawn by NOTHING here or in the renderer, so "Crop to 80%"
  // wrote a value nobody read. This is the preview half; `studio/render.py::_crop_chain` is the export half, and both take
  // the same fractions of the source.
  const crop = document.geometry.crop as { x?: number; y?: number; w?: number; h?: number } | undefined;
  const reframe = crop && crop.w && crop.h && (crop.w < 0.999 || crop.h < 0.999)
    ? {
        // Scale so the chosen window fills the box, then shift so its corner lands at the box corner.
        transform: `scale(${1 / crop.w}, ${1 / crop.h}) translate(${-((crop.x ?? 0) * 100)}%, ${-((crop.y ?? 0) * 100)}%)`,
        transformOrigin: "top left" as const,
      }
    : undefined;

  const bandStyle = isFill ? {
    position: "absolute" as const,
    left: 0,
    right: 0,
    top: `${(bandTop / FRAME_H) * 100}%`,
    height: `${(bandH / FRAME_H) * 100}%`,
    overflow: "hidden",
  } : undefined;

  return (
    <div className="clip-player">
      {/* The safe-zone guides (Goals.md 4.5.01). Platforms crop a 9:16 clip at the top and bottom - a hook in the first
          tenth of the frame is under the platform's header. Drawing the bound is the only way a creator can see that
          before exporting, and they are guides: nothing is burned into the file. */}
      {guides && (
        <div className="clip-player-guides" aria-hidden="true">
          <span className="clip-player-guide clip-player-guide--top" />
          <span className="clip-player-guide clip-player-guide--bottom" />
        </div>
      )}
      {isFill && <video aria-hidden="true" className="clip-player-fill" src={src} tabIndex={-1} muted playsInline style={fillStyle} />}
      <div className={isFill ? "clip-player-band" : "clip-player-band-full"} style={bandStyle}>
        <video ref={video} src={src} playsInline preload="auto" controls={false} onClick={toggle}
          style={{ width: "100%", height: "100%", objectFit: "cover", ...reframe }}
          onLoadedMetadata={() => {
            const videoEl = video.current;
            if (!videoEl) return;
            if (!sourceSize && videoEl.videoWidth > 0) setIntrinsic({ w: videoEl.videoWidth, h: videoEl.videoHeight });
            // Chrome restores a media position per URL, so the position is always assigned rather than only when it
            // differs. But it is assigned to WHERE THE CREATOR WAS, not to the clip start: resetting to the start on every
            // reload meant every edit threw them back to the beginning, and after a split the toggle read "Merge" only
            // because the playhead had silently drifted off the mark (DG3.3).
            const target = reloadTarget(window_.current, coverage, lastSource.current);
            videoEl.currentTime = target;
            setPosition(target);
            setReady(true);
          }}
          onError={() => {
            if (onMediaError) onMediaError();
            else setError("Couldn’t load the preview.");
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={() => {
            const t = video.current?.currentTime;
            if (t !== undefined) {
              setPosition(t);
              lastSource.current = sourceSeconds(t, coverage);
              onPosition?.(sourceSeconds(t, coverage));
            }
          }}
          onEnded={() => { setPlaying(false); onEnded?.(); }} />
      </div>
      <canvas ref={canvas} className={selected ? "clip-player-captions is-selected" : "clip-player-captions"}
        aria-hidden="true"
        // Focusable only while a layer is selected: a canvas that always takes focus would swallow the arrow keys the page
        // uses for scrolling, and the layer is the only thing here the keyboard can move.
        tabIndex={selected ? 0 : undefined}
        onKeyDown={(event) => {
          // Move the text layer with the arrow keys (DG4.1). Shift takes a bigger step, which is the usual accelerator for
          // "move it a visible amount"; the plain step is a fine nudge for lining text up with something in the frame.
          if (!selected || !onDragLayer) return;
          const layer = overlayOf(document);
          if (!layer) return;
          const step = event.shiftKey ? 0.05 : 0.01;
          const deltas: Record<string, [number, number]> = {
            ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
          };
          const delta = deltas[event.key];
          if (!delta) return;
          // Stopping the default only for the keys actually handled: Tab and Escape must still reach the browser.
          event.preventDefault();
          const next = nudgeOverlay(layer.x, layer.y, delta[0], delta[1], step);
          onDragLayer(next.x, next.y);
        }}
        onPointerDown={(event) => {
          // Every visible text layer is grabbable (DG4.1): the captions, the heading, and the custom text layer.
          //
          // This used to test a CUSTOM OVERLAY only, so an ordinary clip - a heading and captions, no overlay - had an inert
          // canvas and every press on the visible text played the video instead. Two layers were on screen and neither could
          // be touched. The target is now resolved against all three, and only a press on EMPTY video means play/pause.
          if (!onDragLayer) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          const toFrame = (clientX: number, clientY: number) => ({
            x: ((clientX - rect.left) / rect.width) * FRAME.w,
            y: ((clientY - rect.top) / rect.height) * FRAME.h,
          });
          const start = toFrame(event.clientX, event.clientY);

          // `text-layers` asks for (text, px) because it does not know a style; bind the active font here.
          const layerMeasure = (text: string, px: number) => measureText(text, style.font, px);
          const heading = hookOf(document);
          const headingSize = heading ? hookSizeFor(heading.text, hookCentre(document, resolved).scale, layerMeasure) : 0;
          const captionBox = (() => {
            const visible = captionLines(document, words, sourceSeconds(video.current?.currentTime ?? 0, coverage));
            if (visible.length === 0) return null;
            const shown = words
              .filter((w) => !new Set(document.captions.hidden).has(w.id))
              .filter((w) => Math.round(w.e * 1_000_000) > Math.round((sourceSeconds(video.current?.currentTime ?? 0, coverage) - 2.5) * 1_000_000)
                && Math.round(w.s * 1_000_000) <= Math.round(sourceSeconds(video.current?.currentTime ?? 0, coverage) * 1_000_000))
              .map((w) => ({ ...w, w: document.captions.text[w.id]?.trim() ? document.captions.text[w.id] : w.w }))
              .sort((a, b) => a.s - b.s);
            if (shown.length === 0) return null;
            const groups = groupWords(shown, style.per);
            const group = activeGroup(groups, sourceSeconds(video.current?.currentTime ?? 0, coverage));
            if (!group) return null;
            // The SAME two anchors the painter uses. Laying this out at the frame centre while the paint used the stored x is
            // what made a moved caption unpressable: the box was computed somewhere the words were not.
            const capAtNow = captionCentre(document, resolved);
            const line = layoutLine(group, { style, measure: measureText, capY: capAtNow.y, capX: capAtNow.x,
                                            strong: new Set(), at: sourceSeconds(video.current?.currentTime ?? 0, coverage) });
            const left = Math.min(...line.words.map((w) => w.x - w.em * 0.5));
            const right = Math.max(...line.words.map((w) => w.x + w.em * 0.5));
            return { width: Math.max(120, right - left), height: Math.max(40, line.size * 1.2) };
          })();
          const placements = layerPlacements({
            document, geometry: resolved, hook: heading, hookSize: headingSize, caption: captionBox, measure: layerMeasure,
          });
          // A corner handle sits OUTSIDE the layer's own text box - it is drawn on the selection ring - so it must be tested
          // BEFORE `layerAt`. Testing the layer first made every corner press on the selected overlay answer "no layer
          // here", fall through to play/pause, and leave the handles visible but unreachable.
          const overlayLayer = overlayOf(document);
          if (onResizeLayer && overlayLayer && selected) {
            const handle = handleAt(overlayLayer, FRAME.w, FRAME.h, start.x, start.y);
            if (handle) {
              onDragStart?.();
              event.currentTarget.setPointerCapture(event.pointerId);
              const resizeMove = (moveEvent: PointerEvent) => {
                const at = toFrame(moveEvent.clientX, moveEvent.clientY);
                onResizeLayer(sizeFromHandleDrag(FRAME.w, FRAME.h, overlayLayer.x * FRAME.w, overlayLayer.y * FRAME.h,
                                                 at.x, at.y, overlayLayer.size), "overlay");
              };
              const resizeUp = () => {
                window.removeEventListener("pointermove", resizeMove);
                window.removeEventListener("pointerup", resizeUp);
                window.removeEventListener("pointercancel", resizeUp);
                onDragEnd?.();
              };
              window.addEventListener("pointermove", resizeMove);
              window.addEventListener("pointerup", resizeUp);
              window.addEventListener("pointercancel", resizeUp);
              return;
            }
          }

          const target = layerAt(placements, start.x, start.y);

          // Empty video: the press means play/pause, which is what a click on the picture has always done.
          if (!target) { toggle(); return; }

          // AFTER the hit test, so a press on empty video records no undo step. BEFORE the first move, so the entry is taken
          // from the document as it stood when the drag began.
          onDragStart?.();
          event.currentTarget.setPointerCapture(event.pointerId);
          const grabX = start.x - target.cx;
          const grabY = start.y - target.cy;
          const move = (moveEvent: PointerEvent) => {
            const at = toFrame(moveEvent.clientX, moveEvent.clientY);
            // Keep the pointer's grip: dragging from a corner must not snap the layer's centre under the hand.
            const x = Math.min(1, Math.max(0, (at.x - grabX) / FRAME.w));
            const y = Math.min(1, Math.max(0, (at.y - grabY) / FRAME.h));
            onDragLayer(x, y, target.kind);
          };
          const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", up);
            // One drag, one undo step.
            onDragEnd?.();
          };
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
          window.addEventListener("pointercancel", up);
        }} />
      {/* The reference's transport: skip to the start, play/pause, skip to the end, then the clock. The two skips were
          missing; before them the only way to get back to the beginning was to drag the scrubber by hand. */}
      <div className="clip-player-transport">
        <button type="button" className="clip-player-skip" onClick={() => seekTo(bounds.fromSeconds)}
          aria-label="Go to the start" title="Go to the start">
          <SkipBack size={15} aria-hidden="true" />
        </button>
        <button type="button" className="clip-player-play" onClick={toggle}
          aria-label={playing ? "Pause" : "Play"} data-playing={playing ? "true" : "false"}>
          {playing ? "❚❚" : "▶"}
        </button>
        <button type="button" className="clip-player-skip" onClick={() => seekTo(bounds.toSeconds)}
          aria-label="Go to the end" title="Go to the end">
          <SkipForward size={15} aria-hidden="true" />
        </button>
        <input className="clip-player-scrub" type="range" min={0} max={duration || 0} step={0.01}
          value={position - bounds.fromSeconds} aria-label="Position in clip"
          onChange={(event) => seekTo(bounds.fromSeconds + Number(event.target.value))} />
        <span className="clip-player-time">{formatTime(position - bounds.fromSeconds)} / {formatTime(duration)}</span>
      </div>
      <span className="clip-player-layout">{LAYOUTS[resolved?.layout ?? layout]}</span>
      {error && <p className="clip-player-note" role="alert">{error}</p>}
      {capability === "fallback" && <p className="clip-player-note">{FALLBACK_NOTE}</p>}
      {fallbackReason && <p className="clip-player-note">{fallbackReason}</p>}
    </div>
  );
}
