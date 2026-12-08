"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EditDocument } from "./edit-document";
import { captionLines, type Word } from "./caption-painter";
import { playWindow, proxyToSource, shouldStop, type ProxyCoverage } from "./player-time";

/** Clock text for the transport. */
function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Source time in SECONDS, which is what the caption painter works in. */
function sourceSeconds(proxySeconds: number, coverage: ProxyCoverage): number {
  return proxyToSource(proxySeconds, coverage) / 1_000_000;
}
import { FrameScheduler, paintKey } from "./frame-loop";
import { FALLBACK_NOTE, capabilityOf } from "./player-fallback";

/**
 * The local preview (Goals.md G3.2).
 *
 * The video element shows the PROXY - the source window with no burned-in captions - and a transparent canvas above it
 * draws the captions from the edit document. Because the canvas only ever holds text, it is never tainted and needs no
 * CORS grant; the video is displayed, not read.
 *
 * This is why an edit is visible immediately and costs nothing: hiding a word changes what the canvas draws, so the next
 * frame is different. No render, no upload, no request.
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
};

export function ClipPlayer({ src, document, words, coverage, onEnded, fallbackReason, revision }: Props) {
  const video = useRef<HTMLVideoElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const scheduler = useRef(new FrameScheduler());
  const window_ = useRef(playWindow(document, coverage));
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  // The transport. Without this the preview is a still picture: no play button, no scrubber, nothing to press. That is
  // exactly what the owner reported - a small box with a thumbnail and no way to watch the edit.
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);

  // A browser without canvas cannot composite at all. Checked once: the capability does not appear later.
  // The crop is fractions of the oriented frame. Scaling and offsetting the video shows exactly the cropped region, with
  // the caption canvas untouched above it - so the canvas still only ever holds text and is never tainted.
  const crop = (document.geometry as { crop?: { x: number; y: number; w: number; h: number } }).crop;
  const cropStyle = crop && crop.w > 0 && crop.h > 0 ? {
    overflow: "hidden" as const,
    // Grow the video so the crop region fills the box, then shift it by the crop's origin.
    // max(), not min(): the crop region must COVER the box and be trimmed by overflow, not shrink inside it. With min(),
    // a crop of {w:.8,h:1} produced scale 1 and changed nothing at all.
    ["--crop-scale" as string]: `${Math.max(1 / crop.w, 1 / crop.h)}`,
    ["--crop-x" as string]: `${-crop.x / crop.w * 100}%`,
    ["--crop-y" as string]: `${-crop.y / crop.h * 100}%`,
  } : undefined;

  const [capability] = useState(() => capabilityOf({
    // `globalThis.document`: the prop named `document` shadows the DOM one inside this component.
    hasCanvas: typeof globalThis.document !== "undefined"
      && Boolean(globalThis.document.createElement("canvas").getContext),
    hasFrameCallback: typeof HTMLVideoElement !== "undefined"
      && "requestVideoFrameCallback" in HTMLVideoElement.prototype,
  }));

  const bounds = window_.current;
  const duration = Math.max(0, bounds.toSeconds - bounds.fromSeconds);

  const draw = useCallback((atSeconds: number) => {
    const videoEl = video.current;
    const canvasEl = canvas.current;
    if (!videoEl || !canvasEl) return;
    const line = captionLines(document, words, atSeconds);
    const key = paintKey(document, words, atSeconds);
    if (!scheduler.current.due(key)) return;

    // Size the backing store to the element, so text is not blurry on a high-density display.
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

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    if (line.length === 0) return;

    const size = Math.max(14, Math.round(width / 16));
    context.font = `700 ${size}px system-ui, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
    context.lineJoin = "round";
    // A stroke behind the fill is what keeps a caption readable over both a bright sky and a dark room.
    context.lineWidth = Math.max(3, size / 7);
    context.strokeStyle = "rgba(0,0,0,.82)";
    context.fillStyle = "#fff";
    const y = height - size * 1.3;
    ctxText(context, line[0].text, width / 2, y, width - size);
  }, [document, words]);

  const toggle = useCallback(() => {
    const videoEl = video.current;
    if (!videoEl) return;
    if (videoEl.paused) {
      // Resuming at or past the end restarts, so the button is never a no-op.
      if (videoEl.currentTime >= bounds.toSeconds - 0.02) videoEl.currentTime = bounds.fromSeconds;
      void videoEl.play().catch(() => setError("Couldn’t play the preview."));
    } else {
      videoEl.pause();
    }
  }, [bounds.fromSeconds, bounds.toSeconds]);

  const seekTo = useCallback((absolute: number) => {
    const videoEl = video.current;
    if (!videoEl) return;
    const clamped = Math.min(Math.max(absolute, bounds.fromSeconds), bounds.toSeconds);
    videoEl.currentTime = clamped;
    setPosition(clamped);
    scheduler.current.reset();
    draw(sourceSeconds(clamped, coverage));
  }, [bounds.fromSeconds, bounds.toSeconds, coverage, draw]);

  // The paint loop. requestVideoFrameCallback fires per decoded frame; requestAnimationFrame is the fallback when it does
  // not exist, at the cost of painting on ticks rather than frames.
  useEffect(() => {
    const videoEl = video.current;
    if (!videoEl) return;
    let cancelled = false;
    let handle: number | undefined;

    const tick = () => {
      if (cancelled) return;
      // Ignore a position outside the window: on mount the element can briefly report the previous session's time, and
      // stopping on that would leave the preview parked at its last frame.
      if (!ready) { schedule(); return; }
      const now = videoEl.currentTime;
      if (shouldStop(now, window_.current)) {
        videoEl.pause();
        onEnded?.();
        return;
      }
      // The painter works in SOURCE seconds; the video element is in PROXY seconds, whose t=0 is the clip start.
      draw(sourceSeconds(now, coverage));
      schedule();
    };

    const schedule = () => {
      if (cancelled) return;
      if (typeof videoEl.requestVideoFrameCallback === "function") {
        handle = videoEl.requestVideoFrameCallback(tick);
      } else {
        handle = requestAnimationFrame(tick);
      }
    };

    schedule();
    return () => {
      cancelled = true;
      if (handle !== undefined) {
        if (typeof videoEl.cancelVideoFrameCallback === "function") videoEl.cancelVideoFrameCallback(handle);
        else cancelAnimationFrame(handle);
      }
    };
  }, [draw, document, coverage, onEnded, ready]);

  // Redraw whenever the document changes, even while paused: an edit made while paused must be visible immediately, and
  // that is the entire point of this slice. requestVideoFrameCallback cannot cover it because it only fires for PRESENTED
  // frames, and a paused video presents none - which is exactly how the editor sits most of the time.
  useEffect(() => {
    const videoEl = video.current;
    if (!videoEl || !ready) return;
    const from = window_.current.fromSeconds;
    scheduler.current.reset();
    draw(sourceSeconds(videoEl.currentTime || from, coverage));
  }, [draw, ready, coverage]);

  // Seeking must also repaint: scrubbing while paused is the primary way a creator reviews a trim.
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

  useEffect(() => {
    try { window_.current = playWindow(document, coverage); }
    catch { window_.current = { fromSeconds: 0, toSeconds: 0 }; }
  }, [document, coverage, revision]);

  return (
    <div className="clip-player" style={cropStyle}>

      <video ref={video} src={src} playsInline preload="auto" controls={false} onClick={toggle}
        onLoadedMetadata={() => {
          const target = window_.current.fromSeconds;
          // Unconditionally, not "if it differs": Chrome restores a media position per URL, so a reload opened the clip
          // already at its final frame with ended=true and the transport showing 0:15. The preview must always open at the
          // trim's start.
          if (video.current) {
            video.current.currentTime = target;
            setPosition(target);
          }
          setReady(true);
        }}
        onError={() => setError("Couldn’t load the preview. The rendered clip is shown instead.")}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={() => {
          const t = video.current?.currentTime;
          if (t !== undefined) setPosition(t);
        }}
        onEnded={() => { setPlaying(false); onEnded?.(); }} />
      <canvas ref={canvas} className="clip-player-captions" aria-hidden="true" />
      <div className="clip-player-transport">
        <button type="button" className="clip-player-play" onClick={toggle}
          aria-label={playing ? "Pause" : "Play"} data-playing={playing ? "true" : "false"}>
          {playing ? "❚❚" : "▶"}
        </button>
        <input className="clip-player-scrub" type="range" min={0} max={duration || 0} step={0.01}
          value={position} aria-label="Position in clip"
          onChange={(event) => seekTo(Number(event.target.value))} />
        <span className="clip-player-time">{formatTime(position)}</span>
      </div>
      {error && <p className="clip-player-note" role="alert">{error}</p>}
      {capability === "fallback" && <p className="clip-player-note">{FALLBACK_NOTE}</p>}
      {fallbackReason && <p className="clip-player-note">{fallbackReason}</p>}
    </div>
  );
}

/** Draw text, shrinking the font until it fits, so a long line is not clipped off the edges. */
function ctxText(context: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number) {
  let size = parseFloat(/(\d+(?:\.\d+)?)px/.exec(context.font)?.[1] ?? "24");
  const family = context.font.replace(/^\d+(?:\.\d+)?px\s*/, "");
  while (context.measureText(text).width > maxWidth && size > 10) {
    size -= 1;
    context.font = `700 ${size}px ${family}`;
  }
  context.strokeText(text, x, y);
  context.fillText(text, x, y);
}
