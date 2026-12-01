"use client";

import { Folder, Heart, Link2, Scissors, Upload } from "lucide-react";
import Link from "next/link";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { localVideoTitle, type LocalJob } from "./local-project";

export type LocalLibrary = {
  favourites: string[];
  collections: { id: string; name: string; clips: string[] }[];
};

export async function postLocal<T>(path: string, payload: object): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "XOclip couldn’t complete the request.");
  return result;
}

export function LinkComposer({ creators, onQueued }: {
  creators: { id: string; name: string }[];
  onQueued: (job: LocalJob) => void;
}) {
  const [url, setUrl] = useState("");
  const [creator, setCreator] = useState("");
  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setFeedback(undefined);
    try {
      const job = await postLocal<LocalJob>("/api/jobs", { url: url.trim(), creator });
      onQueued(job);
      setUrl("");
      setFeedback({ text: "Video queued. Follow its progress in Videos.", error: false });
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Couldn’t queue the video.", error: true });
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  return (
    <form className="library-composer" onSubmit={(event) => void submit(event)}>
      <label className="library-link">
        <Link2 size={17} aria-hidden="true" />
        <span className="sr-only">Video link</span>
        <input type="url" required maxLength={500} placeholder="Paste a YouTube, Twitch or Kick video link"
          value={url} onChange={(event) => setUrl(event.target.value)} />
      </label>
      <div className="library-composer-actions">
        <a className={buttonClass("quiet", "px-2")} href="http://127.0.0.1:8768/app/videos">
          <Upload size={15} aria-hidden="true" /> Upload video or set options
        </a>
        <label>
          <span className="sr-only">File under creator</span>
          <select value={creator} onChange={(event) => setCreator(event.target.value)}>
            <option value="">No creator</option>
            {creators.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <Button type="submit" className="ml-auto" disabled={sending}>
          <Scissors size={16} aria-hidden="true" /> {sending ? "Starting…" : "Make clips"}
        </Button>
      </div>
      {feedback && <p className="mt-2 text-sm" role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
    </form>
  );
}

export function SavedLibraryItems({ keys, jobs, renderVideo }: {
  keys: string[];
  jobs: LocalJob[];
  renderVideo: (job: LocalJob) => ReactNode;
}) {
  const items = [...new Set(keys)].flatMap((key) => {
    if (key.startsWith("j:")) {
      const job = jobs.find((item) => item.id === key.slice(2));
      return job ? [<li key={key}>{renderVideo(job)}</li>] : [];
    }
    const [jobId, clipId] = key.slice(2).split(".");
    const job = jobs.find((item) => item.id === jobId);
    const clip = job?.clips.find((item) => item.id === clipId);
    if (!job || !clip) return [];
    const id = encodeURIComponent(jobId);
    const title = clip.title || clip.hook || "Untitled clip";
    const content = <><span>{title}</span><small>{localVideoTitle(job)}</small></>;
    const playable = job.status === "done" && clip.status === "done" && clip.file && clip.cover;
    return [
      <li key={key}>
        {playable ? (
          <Link className="library-saved-clip" href={`/project/?localJob=${id}&clip=${encodeURIComponent(clipId)}`}>{content}</Link>
        ) : (
          <a className="library-saved-clip" href={`http://127.0.0.1:8768/app/videos/${id}`}>{content}</a>
        )}
      </li>,
    ];
  });
  return items.length ? <ul className="saved-videos-grid">{items}</ul> : <p className="empty">Nothing saved here yet.</p>;
}

export function SavedCollectionList({ library, select, create, busy }: {
  library: LocalLibrary;
  select: (id: string) => void;
  create: (name: string) => Promise<boolean>;
  busy: boolean;
}) {
  const [name, setName] = useState("");
  return (
    <>
      <form className="collection-create" onSubmit={async (event) => {
        event.preventDefault();
        if (name.trim() && await create(name.trim())) setName("");
      }}>
        <label>Collection name<input maxLength={60} required value={name} onChange={(event) => setName(event.target.value)} /></label>
        <Button type="submit" disabled={busy}>New collection</Button>
      </form>
      {library.collections.length ? (
        <ul className="saved-videos-grid">
          {library.collections.map((collection) => (
            <li key={collection.id}>
              <Button type="button" className="library-collection" variant="secondary" onClick={() => select(collection.id)}>
                <Folder size={17} aria-hidden="true" /> {collection.name}
                <small>{collection.clips.length} saved</small>
              </Button>
            </li>
          ))}
        </ul>
      ) : <p className="empty">No collections yet. Create one to keep related clips and videos together.</p>}
    </>
  );
}

export function SaveVideoActions({ job, library, busy, onSave }: {
  job: LocalJob;
  library: LocalLibrary;
  busy: boolean;
  onSave: (path: string, payload: object) => Promise<boolean>;
}) {
  const key = `j:${job.id}`;
  const favourite = library.favourites.includes(key);
  return (
    <div className="library-save-actions">
      <Button type="button" variant="quiet" className="px-2" aria-pressed={favourite} disabled={busy}
        aria-label={favourite ? "Remove from favourites" : "Add to favourites"}
        onClick={() => void onSave("/api/library/favourite", favourite ? { remove: [key] } : { add: [key] })}>
        <Heart size={16} fill={favourite ? "currentColor" : "none"} aria-hidden="true" />
      </Button>
      {!!library.collections.length && (
        <label>
          <span className="sr-only">Change collection membership</span>
          <select disabled={busy} value="" onChange={(event) => {
            const collection = library.collections.find((item) => item.id === event.target.value);
            if (!collection) return;
            void onSave(`/api/collections/${encodeURIComponent(collection.id)}/clips`,
              collection.clips.includes(key) ? { remove: [key] } : { add: [key] });
          }}>
            <option value="">Collections</option>
            {library.collections.map(({ id, name, clips }) => (
              <option value={id} key={id}>{clips.includes(key) ? "Remove from" : "Add to"} {name}</option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
