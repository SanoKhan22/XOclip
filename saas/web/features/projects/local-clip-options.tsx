"use client";

import { Minus, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { RangeTimeline } from "./range-timeline";
import { Button } from "@/components/ui/button";

export type ClipOptions = {
  max_clips?: number; min_len?: number; max_len?: number; captions?: boolean;
  style?: string; layout?: string; quality?: number; range_start?: number; range_end?: number;
  facecam_mode?: string; facecam_corner?: string; facecam_side?: string; facecam_ratio?: number;
};

export function clipOptions(form: HTMLFormElement): ClipOptions {
  const values = new FormData(form);
  if (!values.has("layout")) return {};
  const numeric = (name: string) => {
    const value = values.get(name);
    return value === null || value === "" ? undefined : Number(value);
  };
  const string = (name: string) => {
    const value = values.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const from = numeric("range_from");
  const to = numeric("range_to");
  return {
    max_clips: numeric("max_clips"), min_len: numeric("min_len"), max_len: numeric("max_len"),
    captions: values.has("captions"), style: string("style"), layout: string("layout"), quality: numeric("quality"),
    range_start: from === undefined ? undefined : from * 60, range_end: to === undefined ? undefined : to * 60,
    facecam_mode: string("facecam_mode"), facecam_corner: string("facecam_corner"),
    facecam_side: string("facecam_side"), facecam_ratio: numeric("facecam_ratio"),
  };
}

const labels: Record<string, string> = { blur: "Blurred fill", zoom: "Zoomed in", crop: "Fill screen", gameplay: "Gameplay + facecam" };

function Stepper({ name, label, initial, min, max, step, unit }: {
  name: string; label: string; initial: number; min: number; max: number; step: number; unit?: string;
}) {
  const [value, setValue] = useState(String(initial));
  const move = (delta: number) => setValue(String(Math.min(max, Math.max(min, (Number(value) || 0) + delta * step))));
  return (
    <div>
      <label htmlFor={name}>{label}</label>
      <div className="composer-stepper">
        <Button type="button" className="px-2" variant="quiet" aria-label={`Less: ${label}`} onClick={() => move(-1)}><Minus size={14} /></Button>
        <input id={name} name={name} type="number" value={value} min={min} max={max} step={step} onChange={(event) => setValue(event.target.value)} />
        {unit && <span>{unit}</span>}
        <Button type="button" className="px-2" variant="quiet" aria-label={`More: ${label}`} onClick={() => move(1)}><Plus size={14} /></Button>
      </div>
    </div>
  );
}

// The composer opens on the creator's saved clip settings when it is filed under one, and on the built-in
// defaults otherwise. Changing anything here only affects this batch: the creator's saved settings stay as they are.
export function LocalClipOptions({ visible, busy, styles, layouts, captions, setCaptions, defaults, hosted, recipe, duration }: {
  visible: boolean; busy: boolean; styles: Record<string, string>; layouts: Record<string, string>;
  captions: boolean; setCaptions: (value: boolean) => void; defaults?: ClipOptions; hosted?: boolean;
  recipe?: { min_len: number; max_len: number; revision: number };
  /** Length of the chosen source, so the range can default to the whole file or to the first 20 minutes. */
  duration?: number;
}) {
  const [style, setStyle] = useState(defaults?.style ?? "bounce");
  const fromRef = useRef<HTMLInputElement | null>(null);
  const toRef = useRef<HTMLInputElement | null>(null);
  const [ranged, setRanged] = useState(false);
  const minutes = (seconds: number) => {
    const whole = Math.round(seconds / 60);
    return `${whole} min`;
  };
  const [layout, setLayout] = useState(defaults?.layout ?? "blur");
  const [mode, setMode] = useState(defaults?.facecam_mode ?? "overlay");
  const [quality, setQuality] = useState(defaults?.quality ?? 720);

  return (
    <fieldset id="local-clip-options" className="local-clip-options" hidden={!visible} disabled={busy}>
      <div className="composer-option-wide">
        <h3>Clips</h3>
        <div className="composer-option-fields">
          <Stepper name="max_clips" label="How many" initial={defaults?.max_clips ?? 6} min={1} max={20} step={1} />
          <Stepper key={`min-${recipe?.revision}`} name="min_len" label="Shortest" initial={recipe?.min_len ?? defaults?.min_len ?? 15} min={5} max={120} step={5} unit="s" />
          <Stepper key={`max-${recipe?.revision}`} name="max_len" label="Longest" initial={recipe?.max_len ?? defaults?.max_len ?? 60} min={10} max={180} step={5} unit="s" />
        </div>
      </div>
      <div>
        <h3>Caption style</h3>
        <label className="composer-check">
          <input type="checkbox" name="captions" checked={captions} onChange={(event) => setCaptions(event.target.checked)} /> Generate captions
        </label>
        <input type="hidden" name="style" value={style} />
        <div className="composer-choices" role="group" aria-label="Caption style">
          {Object.entries(styles).map(([id, name]) => (
            <button type="button" key={id} disabled={!captions} aria-pressed={style === id} onClick={() => setStyle(id)}>
              <span className="caption-sample" data-style={id} aria-hidden="true">Clip <b>this</b></span>{name}
            </button>
          ))}
        </div>
      </div>
      <div>
        <h3>Layout</h3>
        <input type="hidden" name="layout" value={layout} />
        <div className="composer-choices" role="group" aria-label="Layout">
          {Object.entries(layouts).map(([id, name]) => (
            <button type="button" key={id} aria-pressed={layout === id} title={name} onClick={() => setLayout(id)}>
              <span className="layout-sample" data-layout={id} aria-hidden="true"><i /></span>{labels[id] || name}
            </button>
          ))}
        </div>
        {!hosted && <div hidden={layout !== "gameplay"} className="composer-option-fields mt-3">
          <label>Facecam arrangement<select name="facecam_mode" value={mode} onChange={(event) => setMode(event.target.value)}>
            <option value="overlay">Corner overlay</option><option value="split">Separate panels</option>
          </select></label>
          <label hidden={mode !== "overlay"}>Facecam corner<select name="facecam_corner" defaultValue={defaults?.facecam_corner ?? "top-right"}>
            <option value="top-left">Top left</option><option value="top-right">Top right</option>
            <option value="bottom-left">Bottom left</option><option value="bottom-right">Bottom right</option>
          </select></label>
          <label hidden={mode !== "split"}>Facecam panel<select name="facecam_side" defaultValue={defaults?.facecam_side ?? "top"}>
            <option value="top">Top</option><option value="bottom">Bottom</option>
          </select></label>
          <label hidden={mode !== "split"}>Facecam / gameplay<select name="facecam_ratio" defaultValue={String(defaults?.facecam_ratio ?? 30)}>
            <option value="30">30% / 70%</option><option value="50">50% / 50%</option><option value="70">70% / 30%</option>
          </select></label>
        </div>}
      </div>
      {!hosted && <><div>
        <h3>Video quality</h3>
        <input type="hidden" name="quality" value={quality} />
        <div className="composer-choices" role="group" aria-label="Video quality">
          <button type="button" aria-pressed={quality === 720} onClick={() => setQuality(720)}>720p <small>Fast</small></button>
          <button type="button" aria-pressed={quality === 1080} onClick={() => setQuality(1080)}>1080p <small>Sharper, about 2x slower</small></button>
        </div>
      </div>
      </>}
      <div>
        <h3>Part of the video</h3>
        <p className="composer-option-hint">
          {duration
            ? duration > 1200
              ? `Long video detected — defaulted to the first 20:00 of ${minutes(duration)}. Adjust to clip another part.`
              : `Whole video selected (${minutes(duration)}). Narrow it to clip one part.`
            : "The whole video is clipped. Set a range to clip one part."}
        </p>
        {duration ? <RangeTimeline duration={duration} fromRef={fromRef} toRef={toRef}
          onCommit={() => setRanged(true)} /> : null}
        <div className="composer-option-fields">
          <label>From<input ref={fromRef} type="number" name="range_from" min="0" step="any"
            defaultValue={duration ? 0 : undefined} placeholder="start" aria-label="From minute"
            onChange={() => setRanged(true)} /></label>
          <label>To<input ref={toRef} type="number" name="range_to" min="0" step="any"
            defaultValue={duration ? Math.round(Math.min(duration, 1200) / 6) / 10 : undefined}
            placeholder="end" aria-label="Up to minute" onChange={() => setRanged(true)} /></label>
        </div>
      </div>
    </fieldset>
  );
}
