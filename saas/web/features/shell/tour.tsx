"use client";

import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

// `startTour` in web/dashboard.js:207. The steps and their wording are copied from it, so the tour says the same
// things in the same order.
type Step = { title: string; body: string; chips: string[] };

const steps: Step[] = [
  { title: "Welcome to XOclip", body: "Long videos and live streams go in, captioned vertical clips come out. Here is a quick look around.",
    chips: ["Paste a link", "Get clips", "Live streams", "Post them"] },
  { title: "Start with any video", body: "Paste a YouTube, Twitch or Kick link here, or upload a file. XOclip finds the best moments and makes each one a short with captions.",
    chips: ["YouTube", "Twitch", "Kick", "Upload"] },
  { title: "Your day at a glance", body: "Home shows what is recording, how many clips were made and posted today, and what is waiting to go out.",
    chips: ["Recording", "Clips today", "Posted", "Waiting"] },
  { title: "Every video in one place", body: "All videos lists everything you have processed. Open a video to see its clips, trim them, change the captions or download them.",
    chips: ["All videos", "Preview", "Edit", "Download"] },
  { title: "Add the creators you clip", body: "Give each creator a workspace with their channels. XOclip can record them when they go live and clip the highlights as they happen.",
    chips: ["New creator", "Record live", "Clip highlights"] },
  { title: "The AI picks the moments", body: "This shows which AI this server uses and how much it has worked today. Open it to see what the AI was used for.",
    chips: ["AI", "See usage"] },
  { title: "Your account and alerts", body: "The bell tells you when clips are ready or a recording ends. Your name opens Settings, where you connect the accounts you post to.",
    chips: ["Notifications", "Settings", "Connect accounts"] },
  { title: "You're ready to clip", body: "Everything you make here is private to your account. Paste your first link and press Make clips.",
    chips: ["Paste a link", "Make clips"] },
];

export function Tour({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  const step = steps[index];
  const last = index === steps.length - 1;

  const move = useCallback((by: number) => {
    setIndex((current) => {
      const next = current + by;
      return next < 0 || next >= steps.length ? current : next;
    });
  }, []);

  // Escape closes, the arrow keys step, and Tab stays inside the card — the same keys the built-in binds.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
      if (event.key === "ArrowRight") { event.preventDefault(); if (!last) move(1); return; }
      if (event.key === "ArrowLeft") { event.preventDefault(); move(-1); return; }
      if (event.key !== "Tab") return;
      const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
      if (!focusable.length) return;
      const at = focusable.indexOf(document.activeElement as HTMLElement);
      focusable[(at + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length]?.focus();
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [last, move, onClose]);

  // The card holds the keyboard while it is open, as the built-in's modal does.
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("button")?.focus();
  }, []);

  return (
    <div className="tour" role="presentation">
      <div className="tour-dim" />
      <div className="tour-card" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
        <button type="button" className="tour-x" aria-label="Close the tour" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
        <div className="tour-chips" aria-hidden="true">
          {step.chips.map((chip) => <span key={chip}>{chip}</span>)}
        </div>
        <h2 id="tour-title">{step.title}</h2>
        <p id="tour-body">{step.body}</p>
        <div className="tour-foot">
          <span className="tour-progress"><i style={{ width: `${((index + 1) / steps.length) * 100}%` }} /></span>
          <span className="tour-n">{index + 1} of {steps.length}</span>
          <button type="button" className="tour-back" aria-label="Back" disabled={index === 0} onClick={() => move(-1)}>
            <ArrowLeft size={15} aria-hidden="true" />
          </button>
          {last
            ? <button type="button" className="tour-next" onClick={onClose}>Done <ArrowRight size={15} aria-hidden="true" /></button>
            : <button type="button" className="tour-next" onClick={() => move(1)}>Next <ArrowRight size={15} aria-hidden="true" /></button>}
        </div>
      </div>
    </div>
  );
}
