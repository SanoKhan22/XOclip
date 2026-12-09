"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EditDocument } from "./edit-document";
import { captionLines, type Word } from "./caption-painter";
import { playWindow, proxyToSource, shouldStop, type ProxyCoverage } from "./player-time";
import { FrameScheduler, paintKey } from "./frame-loop";
import { FALLBACK_NOTE, capabilityOf } from "./player-fallback";
import {
  FRAME_H, FRAME_W, geometryOf, hexOf, LAYOUTS, styleOf, type Geometry, type Layout,
} from "./caption-style";
import { activeGroup, groupWords, layoutLine, type Measure } from "./caption-layout";
import { SkipBack, SkipForward } from "lucide-react";

/** Clock text for the transport. */
function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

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

type Props = {
  src: string;
  document: EditDocument;
  words: Word[];
  coverage: ProxyCoverage;
  /** Called when playback reaches the trim's end, so the parent can stop the transport. */
  onEnded?: () => void;
  /** Why the preview fell back to a rendered clip, when it did. */
  fallbackReason?: string;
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

export function ClipPlayer({ src, document, words, coverage, onEnded, fallbackReason, revision, sourceSize, onPosition, seekRequest }: Props) {
  const video = useRef<HTMLVideoElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const scheduler = useRef(new FrameScheduler());
  const window_ = useRef(playWindow(document, coverage));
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

  const resolved: Geometry | null = intrinsic
    ? geometryOf(intrinsic.w, intrinsic.h, layout)
    : null;

  // The inner video box is the foreground band; the blurred fill (if any) is a CSS backdrop behind it. Doing the fill
  // with CSS rather than a canvas keeps cross-origin pixels out of the caption canvas, which is what makes it safe.
  const isFill = layout === "blur" || layout === "zoom";
  const bandTop = resolved && isFill ? resolved.fgTop : 0;
  const bandH = resolved && isFill ? resolved.fgH : FRAME_H;

  const draw = useCallback((atSeconds: number) => {
    const canvasEl = canvas.current;
    if (!canvasEl) return;
    const key = `${paintKey(document, words, atSeconds)}|${layout}|${style.key}|${intrinsic?.w ?? 0}x${intrinsic?.h ?? 0}`;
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

    context.clearRect(0, 0, canvasEl.width, canvasEl.height);
    const visible = captionLines(document, words, atSeconds);
    if (visible.length === 0) return;

    // Work in the renderer's 1080 x 1920 space, then scale to the box in one transform.
    const scale = (width / FRAME_W) * ratio;
    context.setTransform(scale, 0, 0, scale, 0, 0);

    // The moments the painter's line covers: every non-hidden word already begun, within its window.
    const hidden = new Set(document.captions.hidden);
    const shown = words
      .filter((w) => !hidden.has(w.id))
      .filter((w) => Math.round(w.e * 1_000_000) > Math.round((atSeconds - 2.5) * 1_000_000)
        && Math.round(w.s * 1_000_000) <= Math.round(atSeconds * 1_000_000))
      .map((w) => ({ ...w, w: document.captions.text[w.id]?.trim() ? document.captions.text[w.id] : w.w }))
      .sort((a, b) => a.s - b.s);
    if (shown.length === 0) return;

    const measure = makeMeasure(context);
    const capY = resolved?.capY ?? 1380;
    const groups = groupWords(shown, style.per);
    // The group being spoken, not the last one in the clip: the renderer draws a line only during its own window, so
    // choosing the tail would show a line before it is said and leave the current one off screen.
    const group = activeGroup(groups, atSeconds);
    const strong = new Set(
      (Array.isArray(geometry.highlight_words) ? geometry.highlight_words as string[] : [])
        .map((w) => String(w).toLowerCase().replace(/[^a-z0-9']/g, "")),
    );

    if (!group) return;
    const line = layoutLine(group, { style, measure, capY, strong, at: atSeconds });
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
  }, [document, words, layout, style, intrinsic, resolved, geometry]);

  // Draw once when the fonts arrive, so the first painted frame is not in a fallback face.
  useEffect(() => {
    if (fontsReady && ready) {
      scheduler.current.reset();
      draw(sourceSeconds(video.current?.currentTime ?? 0, coverage));
    }
  }, [fontsReady, ready, draw, coverage]);

  const bounds = window_.current;
  const duration = Math.max(0, bounds.toSeconds - bounds.fromSeconds);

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
    scheduler.current.reset();
    draw(sourceSeconds(videoEl.currentTime, coverage));
  }, [bounds.fromSeconds, bounds.toSeconds, draw, coverage]);

  const [capability] = useState(() => capabilityOf({
    hasCanvas: typeof globalThis.document !== "undefined"
      && Boolean(globalThis.document.createElement("canvas").getContext),
    hasFrameCallback: typeof HTMLVideoElement !== "undefined"
      && "requestVideoFrameCallback" in HTMLVideoElement.prototype,
  }));

  // Paint on every presented frame while playing, and once after any seek. requestVideoFrameCallback is what keeps the
  // caption locked to the picture instead of to the wall clock; the rAF path is the fallback for browsers without it.
  useEffect(() => {
    const videoEl = video.current;
    if (!videoEl || !ready) return;
    let handle = 0;
    let stopped = false;

    const paint = () => {
      if (stopped) return;
      const at = sourceSeconds(videoEl.currentTime, coverage);
      draw(at);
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
    if (!videoEl.paused) schedule();
    return () => {
      stopped = true;
      if ("cancelVideoFrameCallback" in videoEl) {
        (videoEl as HTMLVideoElement & { cancelVideoFrameCallback: (h: number) => void }).cancelVideoFrameCallback(handle);
      } else {
        cancelAnimationFrame(handle);
      }
    };
  }, [ready, draw, coverage, bounds, position, onEnded]);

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
  useEffect(() => {
    const videoEl = video.current;
    if (seekRequest === null || seekRequest === undefined || !videoEl || !ready) return;
    if (Math.abs(videoEl.currentTime - seekRequest) < 0.05) return;
    videoEl.currentTime = seekRequest;
    scheduler.current.reset();
    draw(sourceSeconds(seekRequest, coverage));
  }, [seekRequest, ready, coverage, draw]);

  useEffect(() => {
    try { window_.current = playWindow(document, coverage); }
    catch { window_.current = { fromSeconds: 0, toSeconds: 0 }; }
  }, [document, coverage, revision]);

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
      {isFill && <video aria-hidden="true" className="clip-player-fill" src={src} tabIndex={-1} muted playsInline style={fillStyle} />}
      <div className={isFill ? "clip-player-band" : "clip-player-band-full"} style={bandStyle}>
        <video ref={video} src={src} playsInline preload="auto" controls={false} onClick={toggle}
          style={isFill ? { width: "100%", height: "100%", objectFit: "cover" } : undefined}
          onLoadedMetadata={() => {
            const videoEl = video.current;
            if (!videoEl) return;
            if (!sourceSize && videoEl.videoWidth > 0) setIntrinsic({ w: videoEl.videoWidth, h: videoEl.videoHeight });
            const target = window_.current.fromSeconds;
            // Unconditionally, not "if it differs": Chrome restores a media position per URL, so a reload opened the clip
            // already at its final frame with ended=true and the transport showing 0:15.
            videoEl.currentTime = target;
            setPosition(target);
            setReady(true);
          }}
          onError={() => setError("Couldn’t load the preview. The rendered clip is shown instead.")}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={() => {
            const t = video.current?.currentTime;
            if (t !== undefined) {
              setPosition(t);
              onPosition?.(sourceSeconds(t, coverage));
            }
          }}
          onEnded={() => { setPlaying(false); onEnded?.(); }} />
      </div>
      <canvas ref={canvas} className="clip-player-captions" aria-hidden="true" />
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
