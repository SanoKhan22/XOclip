"use client";

import { ArrowLeft, CircleAlert, Download, Film, LayoutGrid, List } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { clipAsset, projects, statusLabel, type Clip, type Project } from "./fixtures";

function ClipReview({ clips }: { clips: Clip[] }) {
  const [view, setView] = useState<"grid" | "list">("grid");
  useEffect(() => {
    try {
      if (localStorage.getItem("xoclip.clipView") === "list") setView("list");
    } catch { /* Storage can be disabled. */ }
  }, []);

  function changeView(next: "grid" | "list") {
    setView(next);
    try { localStorage.setItem("xoclip.clipView", next); } catch { /* Keep this choice in memory. */ }
  }

  const selectedId = useSearchParams().get("clip");
  const selected = clips.find((clip) => clip.id === selectedId);
  const closeButton = useRef<HTMLButtonElement>(null);
  const lastCard = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (selected) closeButton.current?.focus({ preventScroll: true });
    else lastCard.current?.focus();
  }, [selected]);

  function openClip(clip: Clip, card: HTMLButtonElement) {
    lastCard.current = card;
    const url = new URL(window.location.href);
    url.searchParams.set("clip", clip.id);
    if (selected) window.history.replaceState({ clipReview: window.history.state?.clipReview === true }, "", url);
    else window.history.pushState({ clipReview: true }, "", url);
  }

  function closeClip() {
    if (window.history.state?.clipReview) {
      window.history.back();
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("clip");
    window.history.replaceState(null, "", url);
  }

  return (
    <div className={selected ? "review-layout review-open" : "review-layout"}>
      <section className="clip-library" aria-label="Project clips">
        <div className="clip-heading">
          <h2>Clips <small>{clips.length}</small></h2>
          <div className="clip-switch" role="group" aria-label="Clip layout">
            <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={view === "grid"} onClick={() => changeView("grid")}>
              <LayoutGrid size={18} aria-hidden="true" />
            </button>
            <button type="button" aria-label="List view" title="List view" aria-pressed={view === "list"} onClick={() => changeView("list")}>
              <List size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
        <ul className={view === "grid" ? "clip-grid" : "clip-list"}>
          {clips.map((clip) => (
            <li key={clip.id}>
              <button type="button" className="clip-card" aria-pressed={selected === clip}
                onClick={(event) => openClip(clip, event.currentTarget)}>
                <span className="clip-cover">
                  <img alt="" src={clipAsset(clip, "jpg")} />
                  <span>{clip.duration}</span>
                  {clip.score !== undefined && <span className="clip-score" aria-label={`AI score ${clip.score}`}>{clip.score}</span>}
                </span>
                <span className="clip-description">
                  <strong>{clip.hook || clip.title}</strong>
                  {clip.hook && <small className="clip-title">{clip.title}</small>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      {selected && (
        <aside className="review-panel" aria-label="Selected clip">
          <button type="button" ref={closeButton} className="back-link" onClick={closeClip}>
            <ArrowLeft size={16} aria-hidden="true" /> Back to clips
          </button>
          <h2>{selected.title}</h2>
          <video aria-label={`Preview ${selected.title}`} controls key={selected.id} playsInline
            poster={clipAsset(selected, "jpg")} preload="metadata" src={clipAsset(selected, "mp4")} />
          <a className={buttonClass("primary", "w-full")} href={clipAsset(selected, "mp4")}
            download={`xoclip-${selected.id}.mp4`}>
            <Download size={17} aria-hidden="true" /> Download MP4
          </a>
        </aside>
      )}
    </div>
  );
}

export function ProjectDetail({ reviewProject }: { reviewProject?: Project }) {
  const id = useSearchParams().get("job");
  const project = reviewProject && reviewProject.id === id ? reviewProject : projects.find((item) => item.id === id);
  return (
    <>
      <Link className="back-link" href="/"><ArrowLeft size={16} aria-hidden="true" /> Back to Projects</Link>
      {project ? (
        <>
          <div className="page-heading">
            <div className="heading-line">
              <h1>{project.title}</h1>
              <span className={`status status--${project.status}`}>{statusLabel[project.status]}</span>
            </div>
            <p>{project.filename}</p>
          </div>
          {project.status === "ready" && <ClipReview key={project.id} clips={project.clips} />}
          {project.status === "processing" && (
            <section className="state-panel" aria-label="Project progress">
              <div className="state-icon"><Film size={22} aria-hidden="true" /></div>
              <h2>{project.stage}</h2>
              <p>We’re turning your video into clips. You can leave this page and return from Projects.</p>
              <div className="progress-line">
                <progress aria-label="Processing progress" aria-valuenow={project.progress} value={project.progress} max={100} />
                <span>{project.progress}%</span>
              </div>
            </section>
          )}
          {project.status === "failed" && (
            <section className="state-panel">
              <div className="state-icon state-icon--failed"><CircleAlert size={22} aria-hidden="true" /></div>
              <h2>{project.reason}</h2>
              <p>{project.advice}</p>
              <Link className={buttonClass()} href="/upload/">Choose another video</Link>
            </section>
          )}
        </>
      ) : (
        <div className="page-heading"><h1>Project unavailable</h1><p>Choose a project from your workspace.</p></div>
      )}
    </>
  );
}
