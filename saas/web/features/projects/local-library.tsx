"use client";

import { Folder, Link2, Plus, Scissors, SlidersHorizontal, TriangleAlert, Upload, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { CreatorPicker, useLocalCreators } from "@/features/creators/local-creators";
import { Button, buttonClass } from "@/components/ui/button";
import { CollectionCard, DeleteCollectionDialog, RenameCollectionDialog } from "@/features/library/collection-card";
import { formatTime, localVideoTitle, type LocalJob } from "./local-project";
import { clipOptions, LocalClipOptions, type ClipOptions } from "./local-clip-options";
import { VideoSourceDetails } from "./video-source-details";
import { issueForLink, linkDelay, previewLink } from "./local-link-preview";
import { draftFor, type Attachment, type ComposerScope, type LinkAttachment } from "./local-composer-draft";
import { bytesPerMiB, uploadLocalFile, type UploadLimits } from "./local-upload";
import { StagingError } from "@/features/staging/staging-client";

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

const clipRecipes = [
  { label: "Quick cuts", min_len: 10, max_len: 30 },
  { label: "Highlights", min_len: 20, max_len: 60 },
  { label: "Longer moments", min_len: 45, max_len: 90 },
];

export function LinkComposer({ scope, limits, lockedCreator, onQueued, onBatchQueued, hostedUpload, hostedLinkPreview, onFileDrop, blocked = false, hostedIntake, actionRow = false }: {
  scope: ComposerScope;
  limits: UploadLimits;
  // On a creator's own page the batch always belongs to that creator, so the picker is not shown. The chosen
  // creator is captured when the batch starts, so switching pages mid-upload cannot move a job to another creator.
  lockedCreator?: string;
  onQueued?: (job: LocalJob) => void;
  onBatchQueued?: (creator: string) => void;
  hostedUpload?: {
    account: string;
    submit: (file: File, progress: (percent: number) => void, creator: string, options: ClipOptions) => Promise<LocalJob>;
    /** Start a source the worker already fetched, so a Twitch recording needs no second button. */
    submitSource: (sourceId: string, creator: string, options: ClipOptions) => Promise<LocalJob>;
  };
  hostedLinkPreview?: ReactNode;
  /** A Twitch recording the preview card has already fetched, ready to become a job. */
  /** A resolved Twitch recording whose import and job the composer's Make clips performs. */
  hostedIntake?: { ready: boolean; duration?: number; start: (w?: { start_seconds?: number; end_seconds?: number }) => Promise<string | null> } | null;
  /** Render the hosted three-trigger row (Upload / Options / Creator) instead of the legacy action cluster. */
  actionRow?: boolean;
  onSourceQueued?: () => void;
  onFileDrop?: () => void;
  blocked?: boolean;
}) {
  const [url, setUrl] = useState("");
  const [creator, setCreator] = useState(lockedCreator ?? "");
  const [captionOverride, setCaptionOverride] = useState<boolean>();
  const { creators } = useLocalCreators();
  const target = creators?.find(({ id }) => id === creator);
  const captions = captionOverride ?? (target?.captions !== false);
  // The built-in composer opens on the creator's saved clip settings; the first batch filed under a creator
  // starts from those settings, and an explicit change here only applies to this batch.
  const defaults: ClipOptions | undefined = target && {
    style: target.style, layout: target.layout, min_len: target.min_len, max_len: target.max_len,
    max_clips: target.max_clips, facecam_mode: target.facecam_mode, facecam_corner: target.facecam_corner,
    facecam_side: target.facecam_side, facecam_ratio: target.facecam_ratio,
  };
  const draft = draftFor(hostedUpload ? `hosted:${hostedUpload.account}:${scope}` : scope);
  const { files, links, sending, queueing, feedback } = useSyncExternalStore(draft.subscribe, draft.snapshot, draft.serverSnapshot);
  const { tasks, setFiles, setLinks, setSending, setQueueing, setFeedback } = draft;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [optionsOpened, setOptionsOpened] = useState(false);
  const [appliedRecipe, setAppliedRecipe] = useState<{ index: number; revision: number }>();
  const [editedOptions, setEditedOptions] = useState(false);
  const recipe = appliedRecipe && clipRecipes[appliedRecipe.index];
  const homeStudio = Boolean(hostedUpload && scope === "home");
  const picker = useRef<HTMLInputElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const limit = limits.max_batch;
  const activeLinks = links.filter((link) => link.preview || !link.error).length;
  // Rejected files stay visible but are not part of the batch, so they cannot block "Make clips" or be submitted.
  const usableFiles = files.filter((item) => !item.rejected);
  const count = usableFiles.length + activeLinks + Number(!!url.trim() && !tasks.has(url.trim()));

  const stageLink = useCallback((value: string) => {
    const linkError = issueForLink(value);
    if (linkError) {
      setFeedback({ text: linkError, error: true });
      return null;
    }
    const existing = tasks.get(value);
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
      (error): LinkAttachment => ({
        url: value,
        error: error instanceof Error ? error.message : "Couldn’t open that video.",
        reason: error instanceof Error ? (error as Error & { reason?: string }).reason : undefined,
      }),
    ).then((result) => {
      if (tasks.get(value) === task) {
        setLinks((current) => current.map((item) => item.url === value ? result : item));
      }
      return result;
    });
    tasks.set(value, task);
    return task;
  }, [activeLinks, files.length, limit, setFeedback, setLinks, tasks]);

  useEffect(() => {
    const value = url.trim();
    if (!value || sending || issueForLink(value)) return;
    const timer = window.setTimeout(() => { if (!draft.busy) stageLink(value); }, linkDelay(value));
    return () => window.clearTimeout(timer);
  }, [draft, url, stageLink, sending]);

  function removeLink(value: string) {
    tasks.delete(value);
    setLinks((items) => items.filter((item) => item.url !== value));
  }

  /** Length a person reads, matching the server's wording so both agree. */
  function spokenLength(seconds: number) {
    const whole = Math.round(seconds);
    if (whole < 60) return `${whole} second${whole === 1 ? "" : "s"}`;
    const minutes = Math.floor(whole / 60), rest = whole % 60;
    const head = `${minutes} minute${minutes === 1 ? "" : "s"}`;
    return rest ? `${head} ${rest} seconds` : head;
  }

  /** Read the length the browser can get from the file itself, before any bytes are sent. */
  function fileSeconds(file: File): Promise<number | null> {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement("video");
      let settled = false;
      const finish = (value: number | null) => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        resolve(Number.isFinite(value ?? NaN) && (value ?? 0) > 0 ? (value as number) : null);
      };
      // Metadata can fail on a file the browser cannot decode; the server still checks the final length.
      video.onloadedmetadata = () => finish(video.duration);
      video.onerror = () => finish(null);
      window.setTimeout(() => finish(null), 8000);
      video.preload = "metadata";
      video.src = url;
    });
  }

  // Length of the first usable file, read from the file itself before any bytes are sent.
  const [fileSecondsState, setFileSecondsState] = useState<number | undefined>(undefined);
  const linkSeconds = hostedIntake?.duration;
  // A file wins when both exist: an attached upload is what the submit will send.
  const sourceSeconds = fileSecondsState ?? linkSeconds;
  useEffect(() => {
    const first = usableFiles.find(({ rejected }) => !rejected)?.file;
    if (!first) { setFileSecondsState(undefined); return; }
    let live = true;
    void fileSeconds(first).then((seconds) => { if (live) setFileSecondsState(seconds ?? undefined); });
    return () => { live = false; };
  }, [usableFiles]);

  const attach = useCallback((selected: FileList | null) => {
    if (!selected || draft.busy || blocked) return;
    const chosen = [...selected];
    void (async () => {
      const updated = [...files];
      const errors: string[] = [];
      for (const file of chosen) {
        if (hostedUpload ? !/\.mp4$/i.test(file.name) : !file.type.startsWith("video/") && !allowedVideo.test(file.name)) {
          errors.push(hostedUpload ? "Choose an MP4 video." : `${file.name} is not a video file.`);
          continue;
        }
        if (file.size === 0 || file.size > limits.max_upload_mb * bytesPerMiB) {
          errors.push(file.size ? `${file.name} is over the ${limits.max_upload_mb} MB limit.` : `${file.name} is empty.`);
          continue;
        }
        // Reject a clip that is too short here, before any megabytes are uploaded. The server checks the
        // measured length again at finalize, because the browser cannot always read it. The file stays in the
        // list as a rejected tile so the reason is visible and the item is not silently dropped.
        const seconds = await fileSeconds(file);
        if (seconds !== null && seconds < limits.min_source_seconds) {
          updated.push({ file, rejected: true, error: `Too short — ${spokenLength(seconds)}. Needs ${spokenLength(limits.min_source_seconds)} or more.` });
          continue;
        }
        if (updated.some((item) => item.file.name === file.name && item.file.size === file.size)) continue;
        if (updated.filter((item) => !item.rejected).length + activeLinks + Number(!!url.trim()) >= limit) {
          errors.push(`You can send up to ${limit} videos at a time.`);
          break;
        }
        updated.push({ file });
      }
      setFiles(updated);
      setFeedback(errors.length ? { text: errors.join(" "), error: true } : undefined);
    })();
  }, [activeLinks, blocked, draft, files, hostedUpload, limit, limits.max_upload_mb, limits.min_source_seconds, setFeedback, setFiles, url]);

  useEffect(() => {
    function dragOver(event: DragEvent) {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      if (!draft.busy) setDragging(true);
    }
    function dragLeave(event: DragEvent) {
      if (!event.relatedTarget) setDragging(false);
    }
    function drop(event: DragEvent) {
      if (event.dataTransfer?.files.length) {
        event.preventDefault();
        setDragging(false);
        onFileDrop?.();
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
  }, [attach, draft, onFileDrop]);

  function updateFile(file: File, change: Partial<Attachment>) {
    setFiles((items) => items.map((item) => item.file === file ? { ...item, ...change } : item));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.busy || blocked) return;

    // A resolved Twitch recording: the composer's single Make clips imports the chosen window and admits the
    // job, so the person presses one button from paste to clips rather than fetch-then-clip.
    if (hostedIntake && !usableFiles.length && !url.trim()) {
      if (!hostedIntake.ready) {
        setFeedback({ text: "Paste a Twitch recording link first.", error: true });
        return;
      }
      setSending(true);
      setFeedback({ text: "Importing the recording…", error: false });
      try {
        const chosen = clipOptions(event.currentTarget);
        const jobId = await hostedIntake.start({
          start_seconds: chosen.range_start, end_seconds: chosen.range_end,
        });
        if (!jobId) setFeedback({ text: "Couldn’t start the clips.", error: true });
      } catch (failure) {
        setFeedback({ text: failure instanceof Error ? failure.message : "Couldn’t start the clips.", error: true });
      } finally {
        setSending(false);
      }
      return;
    }

    if (!count || count > limit) {
      setFeedback({ text: count ? `You can send up to ${limit} videos at a time.` : "Paste a video link or upload a file first.", error: true });
      return;
    }
    const options = clipOptions(event.currentTarget);
    if (!captions || captionOverride !== undefined) options.captions = captions;
    // Take the creator now, not when each request finishes: a request that is still running when someone
    // switches page must still land in the creator that was chosen when Make clips was pressed.
    const who = creator;
    const typed = url.trim();
    if (typed) stageLink(typed);
    draft.busy = true;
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
      const resolved = await Promise.all(tasks.values());
      setQueueing(false);
      for (const item of resolved) {
        if (!item.preview) continue;
        setLinks((current) => current.map((link) => link.url === item.url ? { ...link, error: undefined, sending: true } : link));
        try {
          const job = await postLocal<LocalJob>("/api/jobs", {
            url: item.url, creator: who, ...(Object.keys(options).length ? { options } : {}),
          });
          if (mounted.current) onQueued?.(job);
          removeLink(item.url);
          queued++;
        } catch (error) {
          const message = error instanceof Error ? error.message : "Couldn’t queue the video link.";
          setLinks((current) => current.map((link) => link.url === item.url ? { ...link, error: message, sending: false } : link));
          errors.push(message);
        }
      }
      if (!queued && !usableFiles.length && resolved.length && resolved.every((item) => !item.preview) && !errors.length) {
        errors.push("No video could be queued. Check the link previews.");
      }
      for (const { file, rejected } of usableFiles) {
        if (rejected) continue;
        updateFile(file, { progress: 0, error: undefined });
        try {
          const progress = (value: number) => updateFile(file, { progress: value });
          const job = hostedUpload ? await hostedUpload.submit(file, progress, who, options)
            : await uploadLocalFile(file, who, limits.upload_part_mb, options, progress);
          if (mounted.current) onQueued?.(job);
          setFiles((items) => items.filter((item) => item.file !== file));
          queued++;
        } catch (error) {
          const message = error instanceof Error ? error.message : "Upload failed.";
          // A 4xx means these bytes cannot be accepted however many times they are sent (no audio track,
          // unreadable length, wrong size). Keep the message but drop the attachment, so Make clips is not
          // offered a retry that cannot succeed. Transport failures keep the file so a real retry still works.
          const permanent = error instanceof StagingError && error.status >= 400 && error.status < 500;
          if (permanent) setFiles((items) => items.filter((item) => item.file !== file));
          else updateFile(file, { progress: undefined, error: message });
          errors.push(`${file.name}: ${message}`);
        }
      }
      const message = queued === 1 ? "Video queued. Follow its progress in Videos." :
        queued > 1 ? `${queued} videos queued. Follow their progress in Videos.` : "";
      setFeedback({ text: [message, ...errors].filter(Boolean).join(" "), error: !!errors.length });
      if (queued > 0 && !errors.length && mounted.current) onBatchQueued?.(who);
    } finally {
      draft.busy = false;
      setQueueing(false);
      setSending(false);
    }
  }

  const uploadButton = <Button type="button" variant={homeStudio ? "secondary" : "quiet"} className="px-3"
    disabled={sending || blocked} onClick={() => picker.current?.click()}>
    <Upload size={16} aria-hidden="true" /> Upload video
  </Button>;

  return (
    <form className={`library-composer${dragging ? " library-composer-dragging" : ""}${homeStudio ? " studio-composer" : ""}`} onSubmit={(event) => void submit(event)}>
      {hostedLinkPreview}
      {!hostedUpload && <label className="library-link">
        <Link2 size={17} aria-hidden="true" />
        <span className="sr-only">Video link</span>
        <input ref={linkInput} type="url" maxLength={500} placeholder={files.length || links.length ? "Paste another link" : "Paste a YouTube, Twitch or Kick video link"}
          value={url} disabled={sending} onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && url.trim()) { event.preventDefault(); stageLink(url.trim()); }
          }} />
      </label>}
      <input ref={picker} type="file" aria-label="Video files"
        accept={hostedUpload ? "video/mp4,.mp4" : "video/*,.mp4,.mov,.mkv,.webm,.m4v,.ts,.flv"} multiple={!hostedUpload} hidden
        disabled={blocked}
        onChange={(event) => { attach(event.currentTarget.files); event.currentTarget.value = ""; }} />
      {homeStudio && !files.length && <div className="studio-composer-source">
        <span className="studio-source-icon"><Upload size={23} aria-hidden="true" /></span>
        <div><strong>Drop an MP4 here</strong><small>One video at a time</small></div>
        {!actionRow && uploadButton}
      </div>}
      {!!links.length && <ul className="library-attachments">
        {links.map((item) => (
          <li key={item.url} className="library-attachment">
            <VideoSourceDetails thumbnail={item.preview?.thumb} duration={item.preview?.is_live ? undefined : item.preview?.duration}
              title={item.preview?.title || item.url}
              details={item.error || item.preview?.uploader || (item.preview ? "Video link" : "Finding video…")} />
            {item.sending ? <span>Sending</span> : item.preview && !item.error && <span>{item.preview.is_live ? "Live now" : "Ready"}</span>}
            {!sending && <Button type="button" className="px-2" variant="quiet" aria-label={`Remove ${item.preview?.title || "link"}`}
              onClick={() => removeLink(item.url)}><X size={16} aria-hidden="true" /></Button>}
          </li>
        ))}
      </ul>}
      {!!files.length && <ul className="library-attachments">
        {files.map(({ file, progress, error, rejected }) => (
          <li key={JSON.stringify([file.name, file.size])}
            className={rejected ? "library-attachment library-attachment-rejected" : "library-attachment"}>
            <VideoPreview file={file} />
            <div className="min-w-0 flex-1">
              <strong>{file.name}</strong>
              <p>{error || `${file.size >= 1e9 ? (file.size / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(file.size / 1e6)) + " MB"} · uploaded file`}</p>
              {progress !== undefined && <progress max={100} value={progress} aria-label={`Upload progress for ${file.name}`} />}
            </div>
            {rejected
              ? <span className="library-attachment-badge"><TriangleAlert size={12} aria-hidden="true" /> Won’t be sent</span>
              : progress !== undefined ? <span>{progress === 100 ? "Starting" : `${progress}%`}</span> : error ? null : <span>Ready</span>}
            {!sending && <Button type="button" className="px-2" variant="quiet" aria-label={`Remove ${file.name}`}
              onClick={() => setFiles((items) => items.filter((item) => item.file !== file))}><X size={16} aria-hidden="true" /></Button>}
          </li>
        ))}
      </ul>}
      {!hostedUpload && !!(files.length || links.length) && count < limit && !sending && (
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
      {homeStudio && <div className="studio-recipes" role="group" aria-label="Clip recipes">
        {clipRecipes.map(({ label, min_len, max_len }, index) => (
          <button key={label} type="button" aria-pressed={appliedRecipe?.index === index && !editedOptions}
            disabled={sending} onClick={() => {
              setAppliedRecipe(current => ({ index, revision: (current?.revision ?? 0) + 1 }));
              setEditedOptions(false);
              setOptionsOpened(true);
            }}>{label}<span>{min_len}–{max_len}s</span></button>
        ))}
      </div>}
      <div className={actionRow ? "intake-actions-row" : "library-composer-actions"}>
        {(!homeStudio || actionRow || files.length > 0) && uploadButton}
        {actionRow ? <>
          {/* Three triggers, each doing one thing. "Creator" files the job; it does not open a separate flow. */}
          <CreatorPicker value={creator} disabled={sending} locked={!!lockedCreator} onChange={setCreator} />
          <Button type="button" variant="quiet" aria-expanded={optionsOpen} aria-controls="local-clip-options"
            disabled={sending} onClick={() => { setOptionsOpened(true); setOptionsOpen(!optionsOpen); }}>
            <SlidersHorizontal size={15} aria-hidden="true" /> Options
          </Button>
        </> : <>
          <CreatorPicker value={creator} disabled={sending} locked={!!lockedCreator} onChange={setCreator} />
          <Button type="button" variant="quiet" className="px-2" aria-expanded={optionsOpen} aria-controls="local-clip-options"
            disabled={sending} onClick={() => { setOptionsOpened(true); setOptionsOpen(!optionsOpen); }}>
            <SlidersHorizontal size={15} aria-hidden="true" /> Options
          </Button>
          {!homeStudio && <span className="text-xs text-[var(--secondary)]">or drop a video file here</span>}
        </>}
        {(actionRow && hostedIntake?.ready ? null : <Button type="submit" className="ml-auto" disabled={sending || blocked || Boolean(hostedUpload && !usableFiles.length && !hostedIntake?.ready)}>
          <Scissors size={16} aria-hidden="true" /> {queueing ? "Finding video…" : sending ? "Sending…" : count > 1 ? `Make clips (${count})` : "Make clips"}
        </Button>)}
      </div>
      {optionsOpened && <div className="studio-option-group"
        onChange={(event) => { if ((event.target as HTMLInputElement).matches('[name="min_len"], [name="max_len"]')) setEditedOptions(true); }}
        onClick={(event) => {
          const button = (event.target as Element).closest("button");
          if (button?.parentElement?.querySelector('[name="min_len"], [name="max_len"]')) setEditedOptions(true);
        }}>
        <LocalClipOptions hosted={Boolean(hostedUpload)} key={creator || "none"}
          visible={optionsOpen} busy={sending} styles={limits.styles} layouts={limits.layouts}
          captions={captions} setCaptions={setCaptionOverride}
          defaults={defaults} duration={sourceSeconds}
          recipe={recipe && appliedRecipe ? { ...recipe, revision: appliedRecipe.revision } : undefined} />
      </div>}
      {feedback && <p className="mt-2 text-sm" role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
    </form>
  );
}

export function SavedLibraryItems({ keys, jobs, renderVideo, openClip, removeClip }: {
  keys: string[];
  jobs: LocalJob[];
  renderVideo: (job: LocalJob) => ReactNode;
  openClip?: (job: string, clip: string) => void;
  removeClip?: (key: string) => void;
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
        {openClip ? <button type="button" className="library-saved-clip" onClick={() => openClip(jobId, clipId)}>{content}</button>
          : playable ? (
          <Link className="library-saved-clip" href={`/project/?localJob=${id}&clip=${encodeURIComponent(clipId)}`}>{content}</Link>
        ) : (
          <a className="library-saved-clip" href={`http://127.0.0.1:8768/app/videos/${id}`}>{content}</a>
        )}
        {removeClip && <Button type="button" variant="quiet" onClick={() => removeClip(key)}>Remove saved clip</Button>}
      </li>,
    ];
  });
  return items.length ? <ul className="saved-videos-grid">{items}</ul> : <p className="empty">Nothing saved here yet.</p>;
}

export function SavedCollectionList({ library, select, create, rename, remove, busy, pictures }: {
  library: LocalLibrary;
  select: (id: string) => void;
  create: (name: string) => Promise<boolean>;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
  busy: boolean;
  // Up to three pictures from what is inside, as the built-in card shows.
  pictures: (clips: string[]) => string[];
}) {
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  const [deleting, setDeleting] = useState<{ id: string; name: string }>();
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
              <CollectionCard name={collection.name} saved={savedLine(collection.clips)} pictures={pictures(collection.clips)}
                onOpen={() => select(collection.id)}
                onRename={() => setRenaming({ id: collection.id, name: collection.name })}
                onDelete={() => setDeleting({ id: collection.id, name: collection.name })} />
            </li>
          ))}
        </ul>
      ) : <p className="empty">No collections yet. Create one to keep related clips and videos together.</p>}
      {renaming && (
        <RenameCollectionDialog name={renaming.name}
          onSave={(next: string) => { rename(renaming.id, next); setRenaming(undefined); }}
          onClose={() => setRenaming(undefined)} />
      )}
      {deleting && (
        <DeleteCollectionDialog name={deleting.name}
          onConfirm={() => { remove(deleting.id); setDeleting(undefined); }}
          onClose={() => setDeleting(undefined)} />
      )}
    </>
  );
}

// The built-in's "2 videos · 3 clips" line for a collection card.
function savedLine(keys: string[]) {
  const videos = keys.filter((key) => key.startsWith("j:")).length;
  const clips = keys.filter((key) => key.startsWith("c:")).length;
  return `${videos} video${videos === 1 ? "" : "s"} · ${clips} clip${clips === 1 ? "" : "s"}`;
}
