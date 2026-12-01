"use client";

import { ChevronRight, Film, Upload } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { buttonClass } from "@/components/ui/button";
import { clipAsset, projects, statusLabel } from "./fixtures";

export function ProjectList() {
  const empty = useSearchParams().get("view") === "empty";
  return (
    <>
      <div className="page-heading">
        <h1>Projects</h1>
        <p>Find your uploads and the clips made from them.</p>
      </div>

      {empty ? (
        <section className="empty">
          <Film size={28} aria-hidden="true" />
          <h2>Make your first clips</h2>
          <p>Upload a video and review the captioned clips in your project.</p>
          <Link className={buttonClass()} href="/upload/"><Upload size={16} aria-hidden="true" /> Upload video</Link>
        </section>
      ) : (
        <ul className="project-list" aria-label="Recent projects">
          {projects.map((project) => (
            <li key={project.id}>
              <Link className="project-row" href={`/project/?job=${project.id}`}>
                <span className="project-icon">
                  {project.status === "ready" ? (
                    <img alt="" width={54} height={46} src={clipAsset(project.clips[0], "jpg")} />
                  ) : <Film size={21} aria-hidden="true" />}
                </span>
                <span className="project-name">
                  <strong>{project.title}</strong>
                  <span>{project.filename}</span>
                </span>
                <time dateTime={project.dateTime}>{project.date}</time>
                <span className={`status status--${project.status}`}>{statusLabel[project.status]}</span>
                <ChevronRight className="row-arrow" size={17} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Link className="sample-nav" href={empty ? "/projects/" : "/projects/?view=empty"}>
        {empty ? "View sample projects" : "Preview the empty workspace"}
      </Link>
    </>
  );
}
