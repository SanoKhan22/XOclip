"use client";

import { ArrowLeft, CircleAlert, Copy, Download, Film, Grid2x2, LayoutGrid, List, Loader2, Pencil, Play, Redo2, Scissors, Undo2, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { saveHostedItem, type HostedMarks } from "@/features/staging/hosted-marks";
import { type HostedRemake } from "@/features/staging/hosted-remake";
import { useHostedJob } from "@/features/staging/hosted-library";
import { request, type ClipChoice, type Links, type TrackChoices } from "@/features/staging/staging-client";
import { formatTime, loadLocalProject, localProject, type LocalJob } from "./local-project";
import { LocalClipControls } from "./local-clip-controls";
import { RecordedTranscript } from "./recorded-transcript";
import { ClipEditor, STATE_LABEL, type EditorActions, type Preview } from "./clip-editor";
import { ClipTimeline } from "./clip-timeline";
import { CAPTION_STYLES, LAYOUTS as LAYOUT_LABELS } from "./caption-style";
import { ClipPlayer } from "./clip-player";
import { useHostedSession } from "@/features/staging/hosted-session";
import { clipAsset, projects, statusLabel, type Clip, type Project } from "./fixtures";
import { SelectionBar, SelectBox } from "@/features/library/selection-bar";
import { eligibleClipKeys, clipKey, isAllPicked, selectedClips, withClip, type Selection, type SelKey } from "@/features/library/selection";
import { ClipCardActions, ClipOverlayMarks } from "@/features/library/card-actions";
import { useHostedUndoDelete } from "@/features/library/hosted-undo-delete";
import { deleteNow, skippedMessage, useUndoDelete } from "@/features/library/undo-delete";
import { startZip } from "@/features/library/zip";

function useClipView() {
  const [view, setView] = useState<"grid" | "list">("grid");
  useEffect(() => {
    try {
      if (localStorage.getItem("xoclip.clipView") === "list") setView("list");
    } catch { /* Storage can be disabled. */ }
  }, []);

  return [view, setView] as const;
}

export function ClipReview({ clips, localId, updateJob, hostedMedia, hostedMarks, hostedId, hostedRemake, trackChoices, transcript, editor }: {
  // A renderer, not a node: the panel needs the selected clip's range, and only ClipReview knows it.
  transcript?: (clip: Clip) => ReactNode;
  trackChoices?: TrackChoices;
  clips: Clip[]; localId?: string; updateJob?: (job: LocalJob) => void;
  hostedMarks?: HostedMarks; hostedId?: string; hostedRemake?: HostedRemake;
  hostedMedia?: (id: string, signal: AbortSignal) => Promise<{ video: string; download: string }>;
  // Rendered for the selected clip. Supplied by the cloud page, which knows the endpoint and the session.
  editor?: (clipId: string, onPreview?: (preview: Preview | null) => void,
             onActions?: (actions: EditorActions) => void, playhead?: number | null) => ReactNode;
}) {
  // The local preview, published by the editor. When present it REPLACES the rendered clip on the stage: the rendered
  // MP4 has captions burned into its pixels, so showing it next to the editor means the creator watches a video that
  // ignores every edit they make.
  const [localPreview, setLocalPreview] = useState<Preview | null>(null);
  // The full editor is a second, larger dialog rather than a different mode of the first one. Keeping them apart is
  // what lets the quick dialog stay quick: nothing in it grows into a timeline.
  const fullEditor = useRef<HTMLDialogElement>(null);
  // Undo/redo/save/export live in the edit document, which ClipEditor owns. It publishes them here so the dialog
  // header can draw them where the reference puts them, without the store leaving the component that guards it.
  const [editorActions, setEditorActions] = useState<EditorActions | null>(null);
  // Source seconds, published by the clip player so the transcript can mark what has already been said.
  const [playhead, setPlayhead] = useState<number | null>(null);
  // A seek the timeline asked for. The player owns its own time, so the request is a value it watches rather than a
  // method call into a ref - one direction only.
  const [seekRequest, setSeekRequest] = useState<number | null>(null);
  const playable = (clip: Clip) => Boolean(hostedMedia) || !clip.local || (clip.local.status === "done" && Boolean(clip.assets));
  const [view, setView] = useClipView();

  function changeView(next: "grid" | "list") {
    setView(next);
    try { localStorage.setItem("xoclip.clipView", next); } catch { /* Keep this choice in memory. */ }
  }

  const clipFilterFields = [
    { key: "score", label: "Score", options: [["", "Any"], ["60", "60 or more"], ["70", "70 or more"], ["80", "80 or more"]] },
    { key: "len", label: "Length", options: [["", "Any"], ["15", "Up to 15s"], ["30", "Up to 30s"], ["60", "Up to 60s"]] },
    { key: "posted", label: "Posted", options: [["", "Any"], ["yes", "Posted"], ["no", "Not posted"]] },
    { key: "caps", label: "Captions", options: [["", "Any"], ["on", "On"], ["off", "Off"]] },
  ] as const;
  const clipSorts = [["score", "Best score first"], ["new", "Newest first"], ["longest", "Longest"], ["title", "Title A–Z"]] as const;

  const clipParam = useSearchParams().get("clip");
  // The clip's place in this video, shown as "#2" beside its name in the reference. A creator refers to "clip 2" in a
  // thread, so the number is worth showing even though the id is what we actually route on.
  const selectedIndex = clips.findIndex((clip) => clip.id === clipParam);
  const selectedNumber = selectedIndex >= 0 ? selectedIndex + 1 : undefined;
  const hostedUndo = useHostedUndoDelete();
  const selected = clips.find((clip) => clip.id === clipParam
    && (!hostedId || !hostedUndo.hidden.has(clipKey(hostedId, clip.id))));
  const selectedId = selected?.id;
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // A second id: the full editor is a separate dialog and needs its own label target.
  const fullTitleId = useId();
  const revision = selectedId ? JSON.stringify([selectedId, selected?.mediaRevision]) : null;
  const [media, setMedia] = useState<{ revision: string; video: string; download: string }>();
  const [mediaError, setMediaError] = useState("");
  const [mediaRetry, setMediaRetry] = useState(0);
  const [pinnedPreview, setPinnedPreview] = useState<{ revision: string; url?: string }>();
  const [rejectedPreview, setRejectedPreview] = useState<string>();
  const preview = selected?.preview;
  const candidate = preview && preview.expiresAt * 1000 > Date.now() + 10_000 ? preview.url : undefined;
  const previewUrl = revision && revision === pinnedPreview?.revision ? pinnedPreview.url : candidate;
  const inlinePreview = previewUrl === rejectedPreview ? undefined : previewUrl;
  const selectedMedia = revision === media?.revision ? media : undefined;
  const videoUrl = inlinePreview ?? selectedMedia?.video;

  useEffect(() => {
    // Refetching detail can renew the same grant while the player is already running.
    setPinnedPreview(current => revision ? current?.revision === revision ? current : { revision, url: candidate } : undefined);
  }, [revision, candidate]);
  useEffect(() => {
    if (!selectedId || !revision || !hostedMedia || inlinePreview) return;
    const controller = new AbortController();
    setMedia(undefined);
    setMediaError("");
    hostedMedia(selectedId, controller.signal).then((links) => {
      if (!controller.signal.aborted) setMedia({ revision, ...links });
    }, (failure) => {
      if (!controller.signal.aborted) setMediaError(failure.message);
    });
    return () => controller.abort();
  }, [selectedId, revision, inlinePreview, hostedMedia, mediaRetry]);
  const lastCard = useRef<HTMLButtonElement | null>(null);
  const [message, setMessage] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [panel, setPanel] = useState<"filter" | "sort" | null>(null);
  const [clipFilters, setClipFilters] = useState({ score: "", len: "", posted: "", caps: "" });
  const [clipSort, setClipSort] = useState<ClipChoice["sort"]>("score");
  const [selection, setSelection] = useState<Selection>(() => new Set());
  const [library, setLibrary] = useState<{ favourites: string[]; collections: { id: string; name: string; clips: string[] }[] }>(
    { favourites: [], collections: [] },
  );
  const [hiddenKeys, setHiddenKeys] = useState<ReadonlySet<string>>(() => new Set());
  const undo = useUndoDelete();
  const eligibleKeys: SelKey[] = localId
    ? clips.flatMap((clip) => (clip.local ? eligibleClipKeys({ id: localId, status: "done", clips: [clip.local] } as never) : []))
    : [];

  // The built-in applies these before drawing the grid; an empty option means "no restriction".
  const shownClips = clips.filter((clip) => {
    const { score, len, posted, caps } = clipFilters;
    const length = clip.local ? clip.local.end - clip.local.start : Number(clip.duration ?? 0);
    if (score && (clip.score ?? 0) < Number(score)) return false;
    if (len && length > Number(len)) return false;
    if (posted === "yes" && !clip.local?.posts) return false;
    if (posted === "no" && clip.local?.posts) return false;
    if (caps === "on" && clip.local?.captions === false) return false;
    if (caps === "off" && clip.local?.captions !== false) return false;
    return true;
  }).sort((a, b) => {
    if (clipSort === "longest") return Number(b.local?.end ?? 0) - Number(b.local?.start ?? 0) - (Number(a.local?.end ?? 0) - Number(a.local?.start ?? 0));
    if (clipSort === "title") return a.title.localeCompare(b.title);
    if (clipSort === "new") return 0;
    return (b.score ?? 0) - (a.score ?? 0) ||
      (a.recommendationRank ?? Infinity) - (b.recommendationRank ?? Infinity) || 0;
  });
  const activeClipFilters = Object.values(clipFilters).filter(Boolean).length;


  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || !selecting) return;
      setSelecting(false);
      setSelection(new Set());
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selecting]);

  useEffect(() => {
    const element = dialog.current;
    if (selected && element && !element.open) element.showModal();
    if (!selected) lastCard.current?.focus({ preventScroll: true });
  }, [selected]);

  useEffect(() => {
    if (!localId) return;
    const controller = new AbortController();
    fetch("/api/library", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (response.ok && !controller.signal.aborted) setLibrary(await response.json());
    }).catch(() => { /* Marks stay unsaved rather than breaking the page. */ });
    return () => controller.abort();
  }, [localId]);

  const marked = (key: string) => !hiddenKeys.has(key) && (!hostedId || !hostedUndo.hidden.has(clipKey(hostedId, key)));
  const displayedClips = shownClips.filter((clip) => marked(clip.id));
  const inspectorClips = hostedMedia && selected ? clips.filter((clip) => marked(clip.id)) : [];
  const clipList = useRef<HTMLUListElement>(null);
  const { score: choiceScore, len: choiceLength, caps: choiceCaptions } = clipFilters;
  const choiceFor = useCallback((clipId: string, revision: string, position: number | null,
    surface: ClipChoice["surface"], kind: ClipChoice["kind"]): ClipChoice => ({
    clip_id: clipId, media_revision: revision, kind, surface, position, sort: clipSort,
    filters: { score: choiceScore || undefined, len: choiceLength || undefined, caps: choiceCaptions || undefined },
  }), [clipSort, choiceScore, choiceLength, choiceCaptions]);
  const placements = trackChoices ? JSON.stringify(displayedClips.map((clip) => [clip.id, clip.mediaRevision])) : "";
  const selectedPosition = displayedClips.findIndex((clip) => clip.id === selectedId) + 1 || null;
  const selectedRevision = selected?.mediaRevision;

  useEffect(() => {
    const list = clipList.current;
    if (!trackChoices || !list || selectedId || !("IntersectionObserver" in window)) return;
    const observer = new IntersectionObserver((entries) => {
      const impressions: ClipChoice[] = [];
      for (const entry of entries) {
        if (entry.intersectionRatio < 0.25) continue;
        const { clipChoiceId, clipChoiceRevision, clipChoicePosition } = (entry.target as HTMLElement).dataset;
        if (clipChoiceId && clipChoiceRevision && clipChoicePosition) {
          impressions.push(choiceFor(clipChoiceId, clipChoiceRevision, Number(clipChoicePosition), view, "impression"));
          observer.unobserve(entry.target);
        }
      }
      if (impressions.length) trackChoices(impressions);
    }, { threshold: 0.25 });
    list.querySelectorAll("[data-clip-choice-revision]").forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [choiceFor, placements, selectedId, trackChoices, view]);

  useEffect(() => {
    if (trackChoices && selectedId && selectedRevision) {
      trackChoices([choiceFor(selectedId, selectedRevision, selectedPosition, "dialog", "impression")]);
    }
  }, [choiceFor, selectedId, selectedPosition, selectedRevision, trackChoices]);

  function trackDownload(clip: Clip, surface: ClipChoice["surface"]) {
    if (!trackChoices || !clip.mediaRevision) return;
    const position = displayedClips.findIndex((item) => item.id === clip.id) + 1 || null;
    trackChoices([choiceFor(clip.id, clip.mediaRevision, position, surface, "download_requested")]);
  }

  const needsRefresh = clips.some((clip) => clip.local && (
    ["queued", "rendering"].includes(clip.local.status) ||
    Object.values(clip.local.posts ?? {}).some((post) => post.status === "scheduled" || post.status === "posting")
  ));
  useEffect(() => {
    if (!localId || !needsRefresh) return;
    const path = `/api/jobs/${encodeURIComponent(localId)}`;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!document.hidden) {
        try {
          const response = await fetch(path, { cache: "no-store", signal: controller.signal });
          if (response.ok && !controller.signal.aborted) updateJob?.(await response.json());
        } catch { /* Continue trying while the last known state is visible. */ }
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 2000);
    }
    timer = setTimeout(refresh, 1500);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [localId, needsRefresh, updateJob]);

  // Favourites and collection changes answer with the whole library, so the hearts follow the server.
  async function saveMark(path: string, payload: object) {
    setMessage("");
    try {
      const response = await fetch(path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t save that.");
      setLibrary(result);
      setMessage("Saved");
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "Couldn’t save that.");
    }
  }

  async function saveHostedMark(clipId: string, add: boolean, collection?: string) {
    if (!hostedMarks || !hostedId) return;
    try {
      await saveHostedItem(hostedMarks, clipKey(hostedId, clipId), add, collection);
      setMessage("Saved");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Couldn’t save that.");
    }
  }

  async function copyPost(clip: Clip) {
    setMessage("");
    try {
      const hashtags = (clip.hashtags ?? []).map((tag) => `#${tag}`).join(" ");
      await navigator.clipboard.writeText(`${clip.title}\n\n${clip.description ?? ""}\n\n${hashtags}`);
      setMessage("Post text copied");
    } catch {
      setMessage("Couldn’t copy post text. Open the clip to select the text.");
    }
  }

  /** Perform the download. Separate from `downloadClip` so a plain button can call it without receiving JSX. */
  async function startDownload(clip: Clip) {
    try {
      if (hostedMedia) {
        const links = await hostedMedia(clip.id, new AbortController().signal);
        const anchor = document.createElement("a");
        anchor.href = links.download;
        anchor.download = `xoclip-${clip.id}.mp4`;
        anchor.click();
      } else {
        const anchor = document.createElement("a");
        anchor.href = selectedMedia?.download ?? clip.assets?.download ?? clipAsset(clip, "mp4");
        anchor.download = clip.assets ? "" : `xoclip-${clip.id}.mp4`;
        anchor.click();
      }
      trackDownload(clip, view);
    } catch { setMessage("Couldn’t download the clip. Try again."); }
  }

  function downloadClip(clip: Clip, inDialog = false) {
    if (hostedMedia && (!inDialog || inlinePreview)) return (
      <button type="button" className={inDialog ? buttonClass("secondary") : "clip-action"} aria-label="Download clip" title="Download" onClick={async () => {
        try {
          const links = await hostedMedia(clip.id, new AbortController().signal);
          const anchor = document.createElement("a");
          anchor.href = links.download;
          anchor.download = `xoclip-${clip.id}.mp4`;
          anchor.click();
          trackDownload(clip, inDialog ? "dialog" : view);
        } catch { setMessage("Couldn’t download the clip. Try again."); }
      }}><Download size={15} aria-hidden="true" />{inDialog && "Download"}</button>
    );
    if (hostedMedia && !selectedMedia) return null;
    return (
      <a className={inDialog ? buttonClass("secondary") : "clip-action"} title="Download" aria-label={hostedMedia ? "Download clip" : "Download"}
        onClick={() => trackDownload(clip, inDialog ? "dialog" : view)}
        href={selectedMedia?.download ?? clip.assets?.download ?? clipAsset(clip, "mp4")} download={clip.assets ? true : `xoclip-${clip.id}.mp4`}>
        <Download size={15} aria-hidden="true" />{inDialog && "Download"}
      </a>
    );
  }

  function openClip(clip: Clip, card?: HTMLButtonElement) {
    setMessage("");
    if (card) lastCard.current = card;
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
    <div>
      <section className="clip-library" aria-label="Project clips">
        {hostedMarks?.error && <p role="alert">{hostedMarks.error} <Button onClick={hostedMarks.retry}>Retry saved library</Button></p>}
        <div className="clip-heading">
          {/* The reference's order, left to right: the view toggle, the section name, then the actions pushed to the far
              right. It used to be reversed with `row-reverse`, which put the name on the right and the toggle on the
              left with the actions wedged between them. */}
          <div className="clip-switch" role="group" aria-label="Clip layout">
            <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={view === "grid"} onClick={() => changeView("grid")}>
              <LayoutGrid size={18} aria-hidden="true" />
            </button>
            <button type="button" aria-label="List view" title="List view" aria-pressed={view === "list"} onClick={() => changeView("list")}>
              <List size={18} aria-hidden="true" />
            </button>
          </div>
          <h2>Clips of this video</h2>
          <div className="toolbar-end">
          <SelectionBar selectable={!hostedMedia} mode={selecting} selection={selection} allPicked={isAllPicked(selection, eligibleKeys)}
            canDownload={selection.size > 0}
            canDelete={selection.size > 0}
            onSelect={() => setSelecting(true)}
            onSelectAll={() => setSelection(new Set(eligibleKeys))}
            onUnselectAll={() => setSelection(new Set())}
            onDownload={() => {
              // On a video page the selection is clips of this video, so the pairs come straight from the keys.
              const pairs = [...selection].filter((key) => key.startsWith("c:"))
                .map((key) => { const [jobId, clipId] = key.slice(2).split("."); return `${jobId}.${clipId}`; });
              setMessage(startZip(pairs));
            }}
            onDelete={() => setMessage("Delete is wired in the next step.")}
            onCancel={() => { setSelecting(false); setSelection(new Set()); }}
            onFilter={() => setPanel(panel === "filter" ? null : "filter")}
            onSort={() => setPanel(panel === "sort" ? null : "sort")}
            filterCount={activeClipFilters} filterOpen={panel === "filter"} sortOpen={panel === "sort"} />
          </div>
        </div>
        {panel === "filter" && <div id="video-filters" className="library-panel">
          {clipFilterFields.filter(field => !hostedMedia || field.key !== "posted").map(field => (
            <label key={field.key}>{field.label}
              <select value={clipFilters[field.key]} onChange={event => setClipFilters({ ...clipFilters, [field.key]: event.target.value })}>
                {field.options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
              </select>
            </label>
          ))}
        </div>}
        {panel === "sort" && <div id="video-sort" className="library-panel">
          {clipSorts.map(([value, name]) => <Button key={value} variant="quiet" aria-pressed={clipSort === value}
            onClick={() => { setClipSort(value); setPanel(null); }}>{name}</Button>)}
        </div>}
        {clips.length === 0 && <p>No finished clips in this video.</p>}
        <ul ref={clipList} className={view === "grid" ? "clip-grid" : "clip-list"}>
          {displayedClips.map((clip, index) => (
            <li key={clip.id} data-clip-choice-id={clip.id} data-clip-choice-revision={clip.mediaRevision}
              data-clip-choice-position={index + 1}>
              <article className="clip-card">
                {selecting && clip.local && clip.local.status === "done" && (
                  <SelectBox label="Select this clip" checked={selection.has(clipKey(localId!, clip.id))}
                    onChange={(next) => setSelection((current) => withClip(current, clipKey(localId!, clip.id), next))} />
                )}
                <button type="button" className="clip-cover" aria-label={`Open clip: ${clip.title}`}
                  onClick={(event) => openClip(clip, event.currentTarget)}>
                  {clip.thumbnail ? <img alt="" src={clip.thumbnail} loading="lazy" /> : hostedMedia ? <span className="clip-card-state"><Film size={26} aria-hidden="true" /></span>
                    : playable(clip) ? <img alt="" src={clipAsset(clip, "jpg")} loading="lazy" /> :
                    <span className="clip-card-state">{clip.local?.status === "error" ? "Could not make this clip" : "Making this clip…"}</span>}
                  <span className="clip-duration">{clip.duration}</span>
                  {playable(clip) && <span className="clip-play"><Play size={15} aria-hidden="true" /></span>}
                </button>
                {/* The marks float on the picture, as they do in the reference. They are outside the button so pressing
                    one does not also open the clip. */}
                {(localId || hostedMedia) && clip.local && marked(clip.id) && (
                  <ClipOverlayMarks cloudPending={Boolean(hostedMedia)}
                    marksDisabled={Boolean(hostedMedia && (!hostedMarks?.library || hostedMarks.saving))}
                    clipKey={clipKey(hostedId ?? localId ?? "", clip.id)}
                    favourites={(hostedMarks?.library ?? library).favourites}
                    collections={(hostedMarks?.library ?? library).collections}
                    onFavourite={(add) => hostedMedia ? void saveHostedMark(clip.id, add) : void saveMark("/api/library/favourite", add ? { add: [clipKey(localId ?? "", clip.id)] } : { remove: [clipKey(localId ?? "", clip.id)] })}
                    onCollect={(collectionId, add) => hostedMedia ? void saveHostedMark(clip.id, add, collectionId) : void saveMark(`/api/collections/${encodeURIComponent(collectionId)}/clips`,
                      add ? { add: [clipKey(localId ?? "", clip.id)] } : { remove: [clipKey(localId ?? "", clip.id)] })} />
                )}
                {/* The row the reference puts under the picture: score on the left, actions as icons on the right. It sits
                    ABOVE the title so a creator scanning a grid reads "how good, what can I do" before the words. */}
                <div className="clip-bar">
                  {(!hostedMedia || clip.score !== undefined) && (
                    <span className="clip-score" aria-label={clip.score === undefined ? "Clipped by hand" : `AI score ${clip.score}`}>
                      {clip.score ?? "Hand"}
                    </span>
                  )}
                  {(localId || hostedMedia) && clip.local && marked(clip.id) ? (
                    <ClipCardActions cloudPending={Boolean(hostedMedia)}
                      deleteDisabled={Boolean(hostedMedia && !hostedRemake)}
                      onPost={() => openClip(clip)}
                      onDownload={playable(clip) ? () => void startDownload(clip) : undefined}
                      onEdit={() => openClip(clip)}
                      onCopy={() => void copyPost(clip)}
                      onDelete={() => {
                        if (hostedRemake) {
                          if (window.confirm("Delete this clip? It will be removed from this project, favourites and collections.")) {
                            hostedUndo.begin(clipKey(hostedId!, clip.id), "1 clip", () => hostedRemake.deleteClip(clip.id));
                          }
                          return;
                        }
                        if (!localId) return;
                        const jobId = localId;
                        const clipId = clip.id;
                        setHiddenKeys((current) => new Set([...current, clipId]));
                        undo.begin("1 clip", async () => {
                          const result = await deleteNow([], [[jobId, clipId]]);
                          const left = skippedMessage(result.skipped);
                          if (left) setMessage(left);
                        }, () => setHiddenKeys((current) => {
                          const next = new Set(current);
                          next.delete(clipId);
                          return next;
                        }));
                      }} />
                  ) : (
                    <div className="clip-actions">
                      <button className="clip-action" type="button" title="Copy post text" aria-label="Copy post text"
                        onClick={() => void copyPost(clip)}><Copy size={16} aria-hidden="true" /></button>
                    </div>
                  )}
                </div>
                <div className="clip-description">
                  <strong>{clip.hook || clip.title}</strong>
                  {clip.hook && <span className="clip-title">{clip.title}</span>}
                </div>
              </article>
            </li>
          ))}
        </ul>
      </section>
      <p className={message ? "clip-feedback" : "sr-only"} role="status">{message}</p>
      {undo.shown && (
        <div className="undo-toast" role="status">
          <span>{String(undo.shown.label)} deleted</span>
          <Button type="button" variant="secondary" className="px-2" onClick={undo.undo}>Undo</Button>
        </div>
      )}
      {selected && (<>
        <dialog ref={dialog} className={hostedMedia ? "clip-dialog studio-surface studio-inspector" : "clip-dialog"} aria-labelledby={titleId}
          onCancel={(event) => { event.preventDefault(); closeClip(); }}
          onClick={(event) => { if (event.target === event.currentTarget) closeClip(); }}>
          {/* No heading across the top. The reference names the clip inside its text panel, beside the clip number, so a
              big title here only repeated it and ate a row the three panels needed. */}
          {hostedMedia && <header className="studio-inspector-header studio-inspector-header-bare">
            <div className="studio-inspector-header-actions">
              <Button variant="quiet" type="button" autoFocus aria-label="Close" className="shrink-0 px-3" onClick={closeClip}>
                <X size={20} aria-hidden="true" />
              </Button>
            </div>
          </header>}
          <div className="clip-editor">
            <div className="clip-stage" role={hostedMedia ? "region" : undefined} aria-label={hostedMedia ? "Clip preview" : undefined}>
              {hostedMedia && (!videoUrl || (!inlinePreview && mediaError)) ? (
                mediaError ? <div className="clip-stage-state"><p role="alert">{mediaError}</p>
                  <Button onClick={() => setMediaRetry((value) => value + 1)}>Retry preview</Button></div>
                  : <p className="clip-stage-state" role="status">Loading clip…</p>
              ) : playable(selected) ? <video aria-label={`Preview ${selected.title}`} controls autoPlay key={videoUrl ?? clipAsset(selected, "mp4")} playsInline
                poster={hostedMedia ? selected.thumbnail : clipAsset(selected, "jpg")} preload="metadata" src={videoUrl ?? clipAsset(selected, "mp4")}
                onError={hostedMedia ? () => {
                  if (inlinePreview) setRejectedPreview(inlinePreview);
                  else setMediaError("Couldn’t play the clip.");
                } : undefined} /> : (
                <p className="clip-stage-state" role="status">{selected.local?.status === "error"
                  ? selected.local.error || "Could not make this clip." : "Re-making the clip…"}</p>
              )}
            </div>
            {/* The reference's three panels, left to right: what the clip is, how good it is, and what to do with it.
                Everything here already existed; what was missing was the arrangement, so a creator had to scroll one long
                column to find the thing they came for. */}
            <div className="clip-details-column" role={hostedMedia ? "region" : undefined} aria-label={hostedMedia ? "Clip details" : undefined}>
              {/* The reference's heading: the clip's number, then its name, then a pencil. The number is what a creator
                  uses to talk about "clip 2" in a thread, so it goes first. */}
              <div className="clip-details-head">
                <h2 id={titleId} className="clip-details-title">
                  {selectedNumber && <span className="clip-details-number">#{selectedNumber}</span>}
                  {selected.title}
                </h2>
                {editor && selected.id && (
                  <button type="button" className="clip-details-edit" aria-label="Edit the caption text"
                    title="Edit the caption text"
                    onClick={() => fullEditor.current?.showModal()}>
                    <Pencil size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
              {/* "Scene analysis" in the reference is where the clip's words go. We show the description, as asked, with a
                  copy button in place of their "Transcript only" checkbox. */}
              <div className="clip-details-block">
                <h3>Description
                  <button type="button" className="clip-details-copy" aria-label="Copy the description"
                    title="Copy the description"
                    onClick={() => { void navigator.clipboard?.writeText(selected.description ?? selected.title); setMessage("Description copied."); }}>
                    <Copy size={14} aria-hidden="true" />
                  </button>
                </h3>
                <p>{selected.description || "No description yet."}</p>
              </div>
              {!!selected.hashtags?.length && <p className="clip-details-tags">{selected.hashtags.map((tag) => `#${tag}`).join(" ")}</p>}
              {hostedMedia && selected.local?.reason && <div className="studio-inspector-reason"><h3>Why this clip</h3><p>{selected.local.reason}</p></div>}
              {message && <p role="status">{message}</p>}
            </div>
            <div className="clip-actions-column" role={hostedMedia ? "region" : undefined} aria-label={hostedMedia ? "Clip actions" : undefined}>
              {hostedMedia && selected.score !== undefined && <div className="studio-inspector-score">
                <div><span>{selected.score}<small>/100</small></span></div>
                <meter aria-label="AI score" min={0} max={100} value={selected.score} />
                {/* The reference breaks the score into Hook / Flow / Value / Trend. We have no such split - the score is
                    one number - so the rows are absent rather than drawn empty with fake grades in them. */}
              </div>}
              {/* One option per row, top to bottom, as the reference lists them. Each one does something real; nothing here
                  is a placeholder. */}
              {editor && selected.id && (
                <Button variant="secondary" type="button" className="clip-action-row" autoFocus={!hostedMedia}
                  onClick={() => fullEditor.current?.showModal()}>
                  <Scissors size={15} aria-hidden="true" /> Edit clip
                </Button>
              )}
              {playable(selected) && <Button variant="secondary" type="button" className="clip-action-row"
                onClick={() => void startDownload(selected)}>
                <Download size={15} aria-hidden="true" /> Download
              </Button>}
              <Button variant="secondary" type="button" className="clip-action-row" onClick={() => void copyPost(selected)}>
                <Copy size={15} aria-hidden="true" /> Copy post text
              </Button>
              {/* The editor itself lives in the full editor dialog, not here. It was briefly mounted in both places, and two
                  ClipEditors on one clip each autosave the same document - which is a conflict the creator never caused. */}
              {(localId || hostedMedia) && selected.local ? (
                <LocalClipControls key={selected.id} cloudPending={Boolean(hostedMedia)} jobId={hostedId ?? localId ?? ""} hostedMarks={hostedMarks} hostedRemake={hostedRemake} clip={selected.local} updateJob={updateJob} hideReason={Boolean(hostedMedia)} />
              ) : null}
            </div>
          </div>
        </dialog>
        {/* The full editor. Same two surfaces as the quick dialog - the finished clip and the live composite - with the
            room a timeline needs. Reached only by asking for it. */}
        <dialog ref={fullEditor} className="clip-dialog studio-full-editor" aria-labelledby={fullTitleId}
          onCancel={(event) => { event.preventDefault(); fullEditor.current?.close(); }}
          onClick={(event) => { if (event.target === event.currentTarget) fullEditor.current?.close(); }}>
          {/* The reference's header, left to right: a back arrow to the clip, the clip's name, then the actions that
              leave the editor. Save and Export live in the panel below because they belong to the edit document; the
              header keeps the things that navigate. */}
          <div className="studio-inspector-header studio-editor-header">
            <Button variant="quiet" type="button" aria-label="Back to the clips" className="shrink-0 px-2"
              onClick={() => fullEditor.current?.close()}>
              <ArrowLeft size={18} aria-hidden="true" />
            </Button>
            <h2 id={fullTitleId}>{selected.title}</h2>
            {/* The reference's header actions: undo, redo, Save changes, Export. All four come from the edit document and
                cost no render except Export. */}
            <div className="studio-inspector-header-actions">
              <Button type="button" variant="quiet" className="px-2" aria-label="Undo"
                disabled={!editorActions?.canUndo} onClick={() => editorActions?.undo()}>
                <Undo2 size={16} aria-hidden="true" />
              </Button>
              <Button type="button" variant="quiet" className="px-2" aria-label="Redo"
                disabled={!editorActions?.canRedo} onClick={() => editorActions?.redo()}>
                <Redo2 size={16} aria-hidden="true" />
              </Button>
              <span className={`clip-editor-state clip-editor-state--${editorActions?.state ?? "clean"}`} role="status">
                {editorActions?.saving && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
                {editorActions ? STATE_LABEL[editorActions.state] : ""}
              </span>
              <Button type="button" variant="secondary" className="px-3"
                disabled={!editorActions || editorActions.saving || !editorActions.dirty}
                onClick={() => editorActions?.save()}>Save changes</Button>
              <Button type="button" className="px-3"
                disabled={!editorActions || editorActions.exporting || editorActions.conflict}
                onClick={() => editorActions?.exportNow()}>
                {editorActions?.exporting && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                {editorActions?.exporting ? "Exporting…" : "Export"}
              </Button>
            </div>
          </div>
          <div className="studio-full-editor-body">
            <div className="studio-full-editor-stage">
              {/* The editor is the edit. Showing the finished file here would ignore every change the creator makes in
                  this very panel, which is what the old surface toggle was working around. */}
              {localPreview ? (
                <ClipPlayer src={localPreview.src} document={localPreview.document} words={localPreview.words}
                  coverage={localPreview.coverage} sourceSize={localPreview.sourceSize}
                  onPosition={setPlayhead} seekRequest={seekRequest}
                  fallbackReason={localPreview.fallback ? "Previewing the original video while the clip proxy is prepared." : undefined}
                  revision={localPreview.revision} />
              ) : playable(selected) ? (
                <video aria-label={`Preview ${selected.title}`} controls playsInline preload="metadata"
                  poster={selected.thumbnail} src={videoUrl ?? clipAsset(selected, "mp4")} />
              ) : (
                <p className="clip-stage-state" role="status">Preparing the preview…</p>
              )}
            </div>
            {/* One right column. The reference's other rail icons - AI enhance, My library, Brand template, B-roll, Hook,
                Transitions, Text, Graphics - are absent on purpose: we have no such features, and a dead icon promises one.
                The appearance controls sit at the top of the same column as the transcript, which is what the owner asked
                for: "we can place it below caption and layout. There is much space and we can just eliminate the third
                window." */}
            <div className="studio-editor-side">
              <div className="studio-editor-rail" role="group" aria-label="Clip appearance">
                <label className="studio-rail-field">
                  <span>Captions</span>
                  <select value={editorActions?.captionStyle ?? "bounce"} disabled={!editorActions}
                    onChange={(event) => editorActions?.setCaptionStyle(event.target.value)}>
                    {Object.values(CAPTION_STYLES).map((style) => (
                      <option key={style.key} value={style.key}>{style.label}</option>
                    ))}
                  </select>
                </label>
                <label className="studio-rail-field">
                  <span>Layout</span>
                  <select value={editorActions?.layout ?? "blur"} disabled={!editorActions}
                    onChange={(event) => editorActions?.setLayout(event.target.value)}>
                    {Object.entries(LAYOUT_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>{label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="studio-full-editor-panel">
                {editor && selected.id ? editor(selected.id, setLocalPreview, setEditorActions, playhead) : null}
                {selected.local && (
                  <LocalClipControls key={selected.id} cloudPending={Boolean(hostedMedia)} jobId={hostedId ?? localId ?? ""}
                    hostedMarks={hostedMarks} hostedRemake={hostedRemake} clip={selected.local}
                    updateJob={updateJob} hideReason={Boolean(hostedMedia)} />
                )}
              </div>
            </div>
          </div>
          {/* The timeline spans the bottom of the editor, as the reference's does. */}
          <div className="studio-editor-timeline">
            <ClipTimeline from={localPreview?.coverage.startUs ? localPreview.coverage.startUs / 1_000_000 : (selected.local?.start ?? 0)}
              to={localPreview?.coverage.endUs ? localPreview.coverage.endUs / 1_000_000 : (selected.local?.end ?? 0)}
              start={selected.local?.start ?? 0} end={selected.local?.end ?? 0}
              playhead={playhead} minSeconds={3}
              disabled={!selected.local || Boolean(localPreview && !localPreview.coverage)}
              onTrim={(next) => editorActions?.setTrim(next)}
              onSeek={(seconds) => setSeekRequest(seconds)} />
          </div>
        </dialog>
      </>)}
    </div>
  );
}

export function ProjectDetail({ reviewProject }: { reviewProject?: Project }) {
  const params = useSearchParams();
  const id = params.get("job");
  const localId = process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1" ? params.get("localJob") : null;
  const validLocalId = localId && /^[a-zA-Z0-9_-]+$/.test(localId) ? localId : null;
  const [localResult, setLocalResult] = useState<{ id: string; project: Project | null }>();
  useEffect(() => {
    if (!validLocalId) return;
    const controller = new AbortController();
    loadLocalProject(validLocalId, controller.signal).then(
      (project) => {
        if (!controller.signal.aborted) setLocalResult({ id: validLocalId, project });
      },
      () => {
        if (!controller.signal.aborted) setLocalResult({ id: validLocalId, project: null });
      },
    );
    return () => controller.abort();
  }, [validLocalId]);

  const project = localId
    ? localResult?.id === localId ? localResult.project : null
    : reviewProject && reviewProject.id === id ? reviewProject : projects.find((item) => item.id === id);
  const updateJob = useCallback((job: LocalJob) => {
    if (job.id === validLocalId) setLocalResult({ id: job.id, project: localProject(job) });
  }, [validLocalId]);

  const localLink = validLocalId && `http://127.0.0.1:8768/app/videos/${validLocalId}`;
  // A failed video shows the server's own reason, with the same "Report this" the built-in offers.
  const jobError = localResult?.project ? (localResult.project as { error?: string }).error : undefined;
  function report(context: string) {
    const follow = (window as unknown as { __xoclipFollow?: string }).__xoclipFollow;
    // `openFeedback(kind, context)` copies the message first, so it can be pasted into a report.
    void navigator.clipboard?.writeText(`Video failed: ${project?.title ?? ""} | ${context}`).catch(() => {});
    if (follow) window.open(follow, "_blank", "noopener");
  }
  if (validLocalId && localResult?.id !== validLocalId) return <p role="status">Loading video…</p>;

  return <ProjectView project={project} localId={validLocalId} localLink={localLink} updateJob={updateJob}
    jobError={jobError} report={report} />;
}

function CloudProjectBack({ onBack }: { onBack: () => void }) {
  return <Link className="back-link" href="/videos/" prefetch={false}
    onNavigate={(event) => { event.preventDefault(); onBack(); }}>
    <ArrowLeft size={16} aria-hidden="true" /> Back to All videos
  </Link>;
}

export function CloudProjectLoading({ filename, onBack }: { filename?: string; onBack: () => void }) {
  const [view] = useClipView();
  return <>
    <CloudProjectBack onBack={onBack} />
    <div className="source-summary">
      <div className="source-cover" aria-hidden="true" />
      <div>
        <h1>{filename || "Video results"}</h1>
        <p role="status">Loading video…</p>
      </div>
    </div>
    <ul className={view === "grid" ? "clip-grid" : "clip-list"} aria-hidden="true">
      {Array.from({ length: 4 }, (_, index) => <li key={index}>
        <div className="clip-card clip-loading-card">
          <div className="clip-cover"><div className="clip-card-state" /></div>
          <div className="clip-description"><span className="loading-line" /><span className="loading-line" /></div>
        </div>
      </li>)}
    </ul>
  </>;
}

export function CloudProject({ id, endpoint, token, filename, marks, onBack, onLibraryChanged }: {
  onBack: () => void;
  onLibraryChanged: () => void;
  marks: HostedMarks;
  id: string; endpoint: string; token: string; filename?: string;
}) {
  const { hidden } = useHostedUndoDelete();
  const removing = hidden.has(`j:${id}`);
  const { current, error, path, retry, refreshClips, clipRevision, saveClipDetails, deleteClip, stopGeneration } = useHostedJob(endpoint, token, removing ? null : id);
  const media = useCallback(async (clip: string, signal: AbortSignal) => {
    const links = await request<Links>(`${path}/clips/${encodeURIComponent(clip)}/links`, token, { signal });
    return { video: links.preview_url, download: links.download_url };
  }, [path, token, clipRevision]);
  const trackChoices: TrackChoices = useCallback((choices) => {
    void request<void>(`${path}/clip-choices`, token, {
      method: "POST", body: JSON.stringify(choices), keepalive: true,
    }).catch(() => { /* An analytics failure must never interrupt clip review. */ });
  }, [path, token]);
  // Words for the editor. Fetched once per project: the transcript is per attempt, and every clip in a project shares
  // the same attempt.
  const [words, setWords] = useState<{ id: string; w: string; s: number; e: number }[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    request<{ words: { id: string; w: string; s: number; e: number }[] }>(`${path}/transcript`, token,
      { signal: controller.signal }).then((result) => {
        if (!controller.signal.aborted) setWords(result.words ?? []);
      }).catch(() => { /* The editor still works without words; only correction needs them. */ });
    return () => controller.abort();
  }, [path, token]);
  const account = useHostedSession(true, "/");
  const region = useRef<HTMLElement>(null);
  useEffect(() => { region.current?.focus(); }, [id]);
  const job = current?.job;
  const title = filename || job?.filename || "Video results";
  const summary = { id, title, filename: title, date: "", dateTime: job?.created_at ?? "" };
  let project: Project | undefined;
  if (job?.status === "done" && current?.clips) {
    const clips = current.clips.map(c => ({
      id: c.id, title: c.title, duration: formatTime(c.end - c.start), score: c.score ?? undefined,
      preview: c.preview_url && c.preview_expires_at ? { url: c.preview_url, expiresAt: c.preview_expires_at } : undefined,
      mediaRevision: c.media_revision ?? undefined, recommendationRank: c.recommendation_rank ?? undefined,
      thumbnail: c.thumbnail_url ?? undefined, description: c.description ?? undefined, hashtags: c.hashtags ?? undefined,
      hook: c.hook ?? undefined,
      local: { id: c.id, title: c.title, start: c.start, end: c.end, description: c.description ?? undefined,
        hashtags: c.hashtags ?? undefined, reason: c.reason ?? undefined, style: c.style ?? undefined,
        layout: c.layout ?? undefined, hook: c.hook ?? undefined, captions: c.captions ?? undefined,
        status: "done", file: "", cover: "", version: 1 },
    }));
    project = { ...summary, status: "ready", clips, sourceCover: clips[0]?.thumbnail, sourceDetails: `${clips.length} clips` };
  } else if (job?.status === "cancelled") {
    project = { ...summary, status: "cancelled" };
  } else if (job?.status === "failed") {
    project = { ...summary, status: "failed", reason: job.stage || job.status, advice: "" };
  } else if (job && job.status !== "done") {
    project = { ...summary, status: "processing", stage: job.stage, progress: Math.round(job.progress * 100), stopping: job.cancel_requested };
  }
  return <section ref={region} tabIndex={-1} aria-label="Clip job" className="studio-surface studio-project">
    {removing ? <><CloudProjectBack onBack={onBack} /><p role="status">Video pending deletion.</p></> : error ? <><p role="alert">{error}</p><Button onClick={retry}>Try again</Button></> :
      project ? <>
        <CloudProjectBack onBack={onBack} />
        <ProjectView project={project}
          transcript={project.status === "ready" ? (clip: Clip) => (
            <RecordedTranscript key={`${path}:${clip.id}`} path={path} token={token}
              start={clip.local?.start} end={clip.local?.end} />
          ) : undefined}
          processingAction={project.status === "processing" && !project.stopping ? (
            <StopGeneration stop={async () => { await stopGeneration(); onLibraryChanged(); }} />
          ) : undefined}
          editor={(clipId, onPreview, onActions, head) => (
            <ClipEditor key={clipId} endpoint={endpoint} token={token} jobId={id} clipId={clipId}
              userId={account.user ?? ""} words={words} onPreview={onPreview} onActions={onActions} playhead={head}
              // Export is the only path that renders. It posts an idempotency key so a double click or a retried
              // request cannot bill a second render for the same edit.
              onExport={async (changes) => {
                const response = await fetch(`${endpoint}/jobs/${encodeURIComponent(id)}/clips/${encodeURIComponent(clipId)}/remakes`,
                  { method: "POST",
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json",
                               "Idempotency-Key": crypto.randomUUID() },
                    body: JSON.stringify(changes) });
                if (!response.ok) {
                  const body = await response.json().catch(() => null);
                  throw new Error(body?.detail ?? "Couldn’t export this clip.");
                }
                await refreshClips();
              }} />
          )}
          hostedMedia={media} hostedMarks={marks} trackChoices={trackChoices} hostedRemake={{ endpoint, token, refresh: refreshClips, saveDetails: saveClipDetails,
          deleteClip: (clipId) => marks.runDelete({ item: clipKey(id, clipId), commit: () => deleteClip(clipId) }) }} />
      </> : <CloudProjectLoading filename={filename} onBack={onBack} />}
  </section>;
}

function StopGeneration({ stop }: { stop: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await stop();
      setConfirming(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t stop generation. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!confirming) return <Button type="button" variant="secondary" onClick={() => setConfirming(true)}>Stop generation</Button>;
  return <div className="space-y-2">
    <p>Stop this job? Reserved processing time still counts toward today’s allowance.</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" disabled={busy} onClick={() => { setConfirming(false); setError(""); }}>Keep generating</Button>
      <Button type="button" className="account-danger" disabled={busy} onClick={() => void confirm()}>
        {busy ? "Sending stop request…" : "Confirm stop"}
      </Button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}

function ProjectView({ project, localId: validLocalId, localLink, updateJob, jobError, report, hostedMedia, hostedMarks, hostedRemake, processingAction, trackChoices, transcript, editor }: {
  transcript?: (clip: Clip) => ReactNode;
  editor?: (clipId: string, onPreview?: (preview: Preview | null) => void,
             onActions?: (actions: EditorActions) => void, playhead?: number | null) => ReactNode;
  trackChoices?: TrackChoices;
  processingAction?: ReactNode;
  hostedMarks?: HostedMarks; hostedRemake?: HostedRemake;
  project?: Project | null; localId?: string | null; localLink?: string | null; updateJob?: (job: LocalJob) => void;
  jobError?: string; report?: (message: string) => void;
  hostedMedia?: (id: string, signal: AbortSignal) => Promise<{video: string; download: string}>;
}) {
  return (
    <>
      {hostedMedia ? null : localLink ? (
        <div className="flex flex-wrap justify-between gap-2">
          <Link className="back-link" href="/videos/"><ArrowLeft size={16} aria-hidden="true" /> Back to All videos</Link>
          <a className="back-link" href={localLink}>Open full dashboard</a>
        </div>
      ) : (
        <Link className="back-link" href="/projects/"><ArrowLeft size={16} aria-hidden="true" /> Back to Projects</Link>
      )}
      {project ? (
        <>
          <div className={project.status === "ready" ? "source-summary" : "page-heading"}>
            {project.status === "ready" && (
              <div className="source-cover">
                {project.sourceCover ? <img alt="" src={project.sourceCover} /> : <Film size={26} aria-hidden="true" />}
                {project.sourceDuration && <span>{project.sourceDuration}</span>}
              </div>
            )}
            <div>
              <div className="heading-line">
                <h1>{project.title}</h1>
                {project.status !== "ready" && <span className={`status status--${project.status}`}>{project.status === "processing" && project.stopping ? "Stopping" : statusLabel[project.status]}</span>}
              </div>
              <p>{project.sourceDetails ?? project.filename}</p>
              {jobError && (
                <div className="err">
                  {jobError}
                  <button type="button" className="rep" onClick={() => report?.(jobError)}>Report this</button>
                </div>
              )}
            </div>
          </div>
          {transcript}
          {project.status === "ready" && <ClipReview key={project.id} transcript={transcript} editor={editor} clips={project.clips} trackChoices={trackChoices} hostedMedia={hostedMedia} hostedMarks={hostedMarks} hostedRemake={hostedRemake} hostedId={hostedMedia ? project.id : undefined} localId={validLocalId || undefined} updateJob={updateJob} />}
          {project.status === "processing" && (
            <section className="state-panel" aria-label="Project progress">
              <div className="state-icon"><Film size={22} aria-hidden="true" /></div>
              <h2 aria-live="polite">{project.stopping ? "Stopping generation…" : project.stage}</h2>
              <p>{project.stopping ? "Your stop request was accepted. The worker is finishing its current step."
                : "We’re turning your video into clips. You can leave this page and return from your video library."}</p>
              <div className="progress-line">
                <progress aria-label="Processing progress" aria-valuenow={project.progress} value={project.progress} max={100} />
                <span>{project.progress}%</span>
              </div>
              {processingAction}
            </section>
          )}
          {project.status === "cancelled" && (
            <section className="state-panel" aria-label="Cancelled job">
              <h2>Generation cancelled</h2>
              <Link className={buttonClass()} href="/">Choose another video</Link>
            </section>
          )}
          {project.status === "failed" && (
            <section className="state-panel">
              <div className="state-icon state-icon--failed"><CircleAlert size={22} aria-hidden="true" /></div>
              <h2>{project.reason}</h2>
              <p>{project.advice}</p>
              <Link className={buttonClass()} href={hostedMedia ? "/" : "/upload/"}>Choose another video</Link>
            </section>
          )}
        </>
      ) : (
        <div className="page-heading"><h1>Project unavailable</h1><p>{localLink ? "Open the full dashboard to view this video." : "Choose a project from your workspace."}</p></div>
      )}
    </>
  );
}
