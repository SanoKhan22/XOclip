"use client";

import { Folder, Heart, Link2, Plus, Scissors, SlidersHorizontal, Upload, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { formatTime, localVideoTitle, type LocalJob } from "./local-project";
import { clipOptions, LocalClipOptions } from "./local-clip-options";
import { issueForLink, linkDelay, previewLink, type LinkPreview } from "./local-link-preview";
import { bytesPerMiB, uploadLocalFile, type UploadLimits } from "./local-upload";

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

type LinkAttachment = { url: string; preview?: LinkPreview; error?: string; sending?: boolean };

type Attachment = { file: File; progress?: number; error?: string };
const allowedVideo = /\.(mp4|mov|mkv|webm|m4v|ts|flv)$/i;

function VideoPreview({ file }: { file: File }) {
  const [src, setSrc] = useState("");
  const [duration, setDuration] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <div className="upload-preview">
    {src && <video src={src + "#t=1"} muted playsInline preload="metadata"
      onLoadedMetadata={(event) => {
        if (Number.isFinite(event.currentTarget.duration)) setDuration(formatTime(event.currentTarget.duration));
      }} />}
    {duration && <span>{duration}</span>}
  </div>;
}

export function LinkComposer({ creators, limits, onQueued }: {
  creators: { id: string; name: string }[];
  limits: UploadLimits;
  onQueued: (job: LocalJob) => void;
}) {
  const [url, setUrl] = useState("");
  const [creator, setCreator] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [links, setLinks] = useState<LinkAttachment[]>([]);
  const tasks = useRef(new Map<string, Promise<LinkAttachment>>());
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [optionsOpened, setOptionsOpened] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const limit = limits.max_batch;
  const activeLinks = links.filter((link) => link.preview || !link.error).length;
  const count = files.length + activeLinks + Number(!!url.trim() && !tasks.current.has(url.trim()));

  const stageLink = useCallback((value: string) => {
    const linkError = issueForLink(value);
    if (linkError) {
      setFeedback({ text: linkError, error: true });
      return null;
    }
    const existing = tasks.current.get(value);
    if (existing) { setUrl(""); return existing; }
    if (files.length + activeLinks >= limit) {
      setFeedback({ text: `You can send up to ${limit} videos at a time. Remove one first.`, error: true });
      return null;
    }
    setUrl("");
    setFeedback(undefined);
    setLinks((current) => [...current, { url: value }]);
    const task = previewLink(value).then(
      (preview): LinkAttachment => ({ url: value, preview }),
      (error): LinkAttachment => ({ url: value, error: error instanceof Error ? error.message : "Couldn’t open that video." }),
    ).then((result) => {
      if (tasks.current.get(value) === task) {
        setLinks((current) => current.map((item) => item.url === value ? result : item));
      }
      return result;
    });
    tasks.current.set(value, task);
    return task;
  }, [activeLinks, files.length, limit]);

  useEffect(() => {
    const value = url.trim();
    if (!value || sending || issueForLink(value)) return;
    const timer = window.setTimeout(() => { if (!busy.current) stageLink(value); }, linkDelay(value));
    return () => window.clearTimeout(timer);
  }, [url, stageLink, sending]);

  function removeLink(value: string) {
    tasks.current.delete(value);
    setLinks((items) => items.filter((item) => item.url !== value));
  }

  const attach = useCallback((selected: FileList | null) => {
    if (!selected || busy.current) return;
    const updated = [...files];
    const errors: string[] = [];
    for (const file of selected) {
      if (!file.type.startsWith("video/") && !allowedVideo.test(file.name)) {
        errors.push(`${file.name} is not a video file.`);
        continue;
      }
      if (file.size === 0 || file.size > limits.max_upload_mb * bytesPerMiB) {
        errors.push(file.size ? `${file.name} is over the ${limits.max_upload_mb} MB limit.` : `${file.name} is empty.`);
        continue;
      }
      if (updated.some((item) => item.file.name === file.name && item.file.size === file.size)) continue;
      if (updated.length + activeLinks + Number(!!url.trim()) >= limit) {
        errors.push(`You can send up to ${limit} videos at a time.`);
        break;
      }
      updated.push({ file });
    }
    setFiles(updated);
    setFeedback(errors.length ? { text: errors.join(" "), error: true } : undefined);
  }, [activeLinks, files, limit, limits.max_upload_mb, url]);

  useEffect(() => {
    function dragOver(event: DragEvent) {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      if (!busy.current) setDragging(true);
    }
    function dragLeave(event: DragEvent) {
      if (!event.relatedTarget) setDragging(false);
    }
    function drop(event: DragEvent) {
      if (event.dataTransfer?.files.length) {
        event.preventDefault();
        setDragging(false);
        attach(event.dataTransfer.files);
      }
    }
    document.addEventListener("dragover", dragOver);
    document.addEventListener("dragleave", dragLeave);
    document.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("dragover", dragOver);
      document.removeEventListener("dragleave", dragLeave);
      document.removeEventListener("drop", drop);
    };
  }, [attach]);

  function updateFile(file: File, change: Partial<Attachment>) {
    setFiles((items) => items.map((item) => item.file === file ? { ...item, ...change } : item));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    if (!count || count > limit) {
      setFeedback({ text: count ? `You can send up to ${limit} videos at a time.` : "Paste a video link or upload a file first.", error: true });
      return;
    }
    const options = clipOptions(event.currentTarget);
    const typed = url.trim();
    if (typed) stageLink(typed);
    busy.current = true;
    setSending(true);
    setFeedback(undefined);
    setQueueing(links.some((item) => !item.preview && !item.error) || Boolean(typed && !issueForLink(typed)));
    let queued = 0;
    const errors: string[] = [];
    try {
      if (typed) {
        const problem = issueForLink(typed);
        if (problem) errors.push(problem);
      }
      const resolved = await Promise.all(tasks.current.values());
      setQueueing(false);
      for (const item of resolved) {
        if (!item.preview) continue;
        setLinks((current) => current.map((link) => link.url === item.url ? { ...link, error: undefined, sending: true } : link));
        try {
          const job = await postLocal<LocalJob>("/api/jobs", {
            url: item.url, creator, ...(Object.keys(options).length ? { options } : {}),
          });
          onQueued(job);
          removeLink(item.url);
          queued++;
        } catch (error) {
          const message = error instanceof Error ? error.message : "Couldn’t queue the video link.";
          setLinks((current) => current.map((link) => link.url === item.url ? { ...link, error: message, sending: false } : link));
          errors.push(message);
        }
      }
      if (!queued && !files.length && resolved.length && resolved.every((item) => !item.preview) && !errors.length) {
        errors.push("No video could be queued. Check the link previews.");
      }
      for (const { file } of files) {
        updateFile(file, { progress: 0, error: undefined });
        try {
          onQueued(await uploadLocalFile(file, creator, limits.upload_part_mb, options, (progress) => updateFile(file, { progress })));
          setFiles((items) => items.filter((item) => item.file !== file));
          queued++;
        } catch (error) {
          const message = error instanceof Error ? error.message : "Upload failed.";
          updateFile(file, { progress: undefined, error: message });
          errors.push(`${file.name}: ${message}`);
        }
      }
      const message = queued === 1 ? "Video queued. Follow its progress in Videos." :
        queued > 1 ? `${queued} videos queued. Follow their progress in Videos.` : "";
      setFeedback({ text: [message, ...errors].filter(Boolean).join(" "), error: !!errors.length });
    } finally {
      busy.current = false;
      setQueueing(false);
      setSending(false);
    }
  }

  return (
    <form className={dragging ? "library-composer library-composer-dragging" : "library-composer"} onSubmit={(event) => void submit(event)}>
      <label className="library-link">
        <Link2 size={17} aria-hidden="true" />
        <span className="sr-only">Video link</span>
        <input ref={linkInput} type="url" maxLength={500} placeholder={files.length || links.length ? "Paste another link" : "Paste a YouTube, Twitch or Kick video link"}
          value={url} disabled={sending} onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && url.trim()) { event.preventDefault(); stageLink(url.trim()); }
          }} />
      </label>
      <input ref={picker} type="file" aria-label="Video files" accept="video/*,.mp4,.mov,.mkv,.webm,.m4v,.ts,.flv" multiple hidden
        onChange={(event) => { attach(event.currentTarget.files); event.currentTarget.value = ""; }} />
      {!!links.length && <ul className="library-attachments">
        {links.map((item) => (
          <li key={item.url} className="library-attachment">
            <div className="upload-preview">
              {item.preview?.thumb && <img src={item.preview.thumb} alt="" referrerPolicy="no-referrer" />}
              {item.preview?.duration && !item.preview.is_live ? <span>{formatTime(item.preview.duration)}</span> : null}
            </div>
            <div className="min-w-0 flex-1">
              <strong>{item.preview?.title || item.url}</strong>
              <p>{item.error || item.preview?.uploader || (item.preview ? "Video link" : "Finding video…")}</p>
            </div>
            {item.sending ? <span>Sending</span> : item.preview && !item.error && <span>{item.preview.is_live ? "Live now" : "Ready"}</span>}
            {!sending && <Button type="button" className="px-2" variant="quiet" aria-label={`Remove ${item.preview?.title || "link"}`}
              onClick={() => removeLink(item.url)}><X size={16} aria-hidden="true" /></Button>}
          </li>
        ))}
      </ul>}
      {!!files.length && <ul className="library-attachments">
        {files.map(({ file, progress, error }) => (
          <li key={JSON.stringify([file.name, file.size])} className="library-attachment">
            <VideoPreview file={file} />
            <div className="min-w-0 flex-1">
              <strong>{file.name}</strong>
              <p>{error || `${file.size >= 1e9 ? (file.size / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(file.size / 1e6)) + " MB"} · uploaded file`}</p>
              {progress !== undefined && <progress max={100} value={progress} aria-label={`Upload progress for ${file.name}`} />}
            </div>
            {progress !== undefined ? <span>{progress === 100 ? "Starting" : `${progress}%`}</span> : error ? null : <span>Ready</span>}
            {!sending && <Button type="button" className="px-2" variant="quiet" aria-label={`Remove ${file.name}`}
              onClick={() => setFiles((items) => items.filter((item) => item.file !== file))}><X size={16} aria-hidden="true" /></Button>}
          </li>
        ))}
      </ul>}
      {!!(files.length || links.length) && count < limit && !sending && (
        <Button type="button" variant="quiet" className="px-2" onClick={() => {
          if (url) picker.current?.click();
          else {
            linkInput.current?.focus();
            setFeedback({ text: "Paste another link, or drop a video file here.", error: false });
          }
        }}>
          <Plus size={15} aria-hidden="true" /> Add another video <span>{count} of {limit}</span>
        </Button>
      )}
      <div className="library-composer-actions">
        <Button type="button" variant="quiet" className="px-2" disabled={sending} onClick={() => picker.current?.click()}>
          <Upload size={15} aria-hidden="true" /> Upload video
        </Button>
        <label>
          <span className="sr-only">File under creator</span>
          <select value={creator} disabled={sending} onChange={(event) => setCreator(event.target.value)}>
            <option value="">No creator</option>
            {creators.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <Button type="button" variant="quiet" className="px-2" aria-expanded={optionsOpen} aria-controls="local-clip-options"
          disabled={sending} onClick={() => { setOptionsOpened(true); setOptionsOpen(!optionsOpen); }}>
          <SlidersHorizontal size={15} aria-hidden="true" /> Options
        </Button>
        <span className="text-xs text-[var(--secondary)]">or drop a video file here</span>
        <Button type="submit" className="ml-auto" disabled={sending}>
          <Scissors size={16} aria-hidden="true" /> {queueing ? "Finding video…" : sending ? "Sending…" : count > 1 ? `Make clips (${count})` : "Make clips"}
        </Button>
      </div>
      {optionsOpened && <LocalClipOptions visible={optionsOpen} busy={sending} styles={limits.styles} layouts={limits.layouts} />}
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
