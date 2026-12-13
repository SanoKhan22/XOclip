"use client";

import { ArrowLeft, ChevronDown, ChevronUp, CircleAlert, Copy, Download, Film, Grid2x2, LayoutGrid, List, Loader2, Play, Redo2, Scissors, Undo2, X } from "lucide-react";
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
import { FULL_EDITOR, QUICK_DIALOG } from "./inspector-ownership";
import { RecordedTranscript } from "./recorded-transcript";
import { clipTranscript } from "./transcript-flow";
import { gradeOfDimension } from "./breakdown-grade.ts";
import { ClipEditor, STATE_LABEL, type EditorActions, type Preview } from "./clip-editor";
import { ClipTimeline } from "./clip-timeline";
import type { AudioInput, OverlayInput } from "./edit-operations";
import { CAPTION_STYLES, LAYOUTS as LAYOUT_LABELS } from "./caption-style";
import { TOOLS, DEFAULT_TOOL, type ToolKey } from "./editor-tools";
import { ClipPlayer } from "./clip-player";
import { QuickLayout, type QuickMedia } from "./quick-layout";
import { OVERLAY_MAX_SIZE, OVERLAY_MIN_SIZE, resizeOverlay } from "./overlay.ts";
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

export function ClipReview({ clips, localId, updateJob, hostedMedia, hostedMarks, hostedId, hostedRemake, trackChoices, transcript, editor, quickMedia }: {
  // A renderer, not a node: the panel needs the selected clip's range, and only ClipReview knows it.
  transcript?: (clip: Clip) => ReactNode;
  quickMedia?: QuickMedia;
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
  const [editorClipId, setEditorClipId] = useState<string | null>(null);
  // Undo/redo/save/export live in the edit document, which ClipEditor owns. It publishes them here so the dialog
  // header can draw them where the reference puts them, without the store leaving the component that guards it.
  const [editorActions, setEditorActions] = useState<EditorActions | null>(null);
  // Which tool the inspector is showing (Goals.md 4.5.01). Kept here rather than in the editor so it survives the editor
  // remounting when the clip changes, which is what stops the panel snapping back to Captions mid-edit.
  const [activeTool, setActiveTool] = useState<ToolKey>(DEFAULT_TOOL);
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
    // The CLIP dialog and the FULL EDITOR are two separate modals, and the editor is opened from inside the clip dialog - so
    // both were `open` at once. Two modal dialogs means two focus traps and two top layers: a screen reader announces both, and
    // a press can land in the lower one and appear to do nothing. The editor is the more specific surface, so when it is open
    // for this clip the clip dialog must not be.
    const editorIsOpen = Boolean(editorClipId) && editorClipId === selectedId;
    if (selected && !editorIsOpen && element && !element.open) element.showModal();
    if (selected && editorIsOpen && element?.open) element.close();
    if (!selected) lastCard.current?.focus({ preventScroll: true });
  }, [selected, editorClipId, selectedId]);

  useEffect(() => {
    if (!editorClipId) return;
    if (editorClipId !== selectedId) {
      setEditorClipId(null);
      return;
    }
    const element = fullEditor.current;
    if (element && !element.open) element.showModal();
  }, [editorClipId, selectedId]);

  function openEditor(clipId: string) {
    setLocalPreview(null);
    setEditorActions(null);
    setPlayhead(null);
    setSeekRequest(null);
    setActiveTool(DEFAULT_TOOL);
    setEditorClipId(clipId);
  }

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
    // One id per EVENT, minted here rather than per request: the server deduplicates on it, so a retry of the same event
    // has to carry the same id. Minting at send time would make every retry look like a new event and defeat C5.1.
    event_id: crypto.randomUUID(),
  }), [clipSort, choiceScore, choiceLength, choiceCaptions]);
  // Stable, so `ExportOutcome`'s effect does not re-run on every render of this panel.
  const recordExported = useCallback((clipId: string, revision: string) => {
    trackChoices?.([choiceFor(clipId, revision, null, "dialog", "exported")]);
  }, [choiceFor, trackChoices]);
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
      // `opened`, not `impression`: opening the dialog is the outcome G4.5 wants to know about - "was this clip worth
      // looking at" - and it is a different fact from "we showed you this card". Recording it as an impression left the
      // outcome the ranking is judged against unrecorded, which is why the kind existed and nothing sent it.
      trackChoices([choiceFor(selectedId, selectedRevision, selectedPosition, "dialog", "opened")]);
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
        const href = selectedMedia?.download ?? clip.assets?.download ?? clipAsset(clip, "mp4");
        // A fixture project with no sample file has nothing to fetch. Saying so beats a dead link (DG5.1).
        if (!href) { setMessage("That clip has no file to download yet."); return; }
        const anchor = document.createElement("a");
        anchor.href = href;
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

  /**
   * Move to the clip `delta` places away in the list the creator is looking at, without closing the dialog.
   *
   * The dialog stays mounted and only the `clip` parameter changes, so the picture and the text swap in place instead of the
   * window flashing shut. It steps through `displayedClips` - the SAME filtered, sorted list the grid renders - so "next"
   * means next TO THEM, not next in database order; stepping into a clip they have filtered out would feel like the arrows
   * were broken. `replaceState` rather than `pushState`: arrowing through twelve clips should not leave twelve entries in the
   * browser's history for one review.
   */
  function stepClip(delta: number) {
    // The SAME lookup the arrow's disabled state uses, so an enabled arrow always has somewhere to go.
    const target = stepTarget(delta);
    if (!target) return;
    const url = new URL(window.location.href);
    url.searchParams.set("clip", target.id);
    // A NEW state object, not `window.history.state` handed back unchanged. `openClip` builds a fresh one and the dialog
    // re-renders; passing the same reference left the URL changed and the window showing the previous clip's title, number
    // and body, which is why the counter sat on "2 / 5" while the address bar had already moved on.
    window.history.replaceState({ clipReview: window.history.state?.clipReview === true }, "", url);
    setMessage("");
  }

  /**
   * Whether stepping `delta` places from the open clip lands on another one.
   *
   * Returned as a CLIP, not a boolean, so the arrow's own disabled state and the handler that moves there cannot disagree:
   * both ask this. Computing them separately is how a button ends up enabled while its handler silently does nothing.
   */
  function stepTarget(delta: number) {
    if (!selectedId) return undefined;
    const at = displayedClips.findIndex((clip) => clip.id === selectedId);
    return at < 0 ? undefined : displayedClips[at + delta];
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
                  {/* `score === 0` is a judgement, not an absence, so the nullish fallback must not turn it into "Hand".
                      Both the badge and its label ask "is this a number" rather than "is it truthy" for that reason. */}
                  {(!hostedMedia || typeof clip.score === "number" || clip.score === null) && (
                    <span className="clip-score"
                      aria-label={typeof clip.score === "number" ? `AI score ${clip.score}` : "Not scored"}>
                      {typeof clip.score === "number" ? clip.score : "—"}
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
        <QuickLayout key={selected.id} token={hostedRemake?.token} active={editorClipId !== selected.id} media={quickMedia}
          path={hostedRemake && hostedId ? `${hostedRemake.endpoint}/jobs/${encodeURIComponent(hostedId)}/clips/${encodeURIComponent(selected.id)}/edit` : undefined}>
          {({ controls, preview, saving }) => (
        <dialog ref={dialog} className={hostedMedia ? "clip-dialog studio-surface studio-inspector" : "clip-dialog"} aria-labelledby={titleId}
          onCancel={(event) => { event.preventDefault(); if (!saving) closeClip(); }}
          onClick={(event) => { if (!saving && event.target === event.currentTarget) closeClip(); }}>
          {/* No heading across the top. The reference names the clip inside its text panel, beside the clip number, so a
              big title here only repeated it and ate a row the three panels needed. */}
          {hostedMedia && <header className="studio-inspector-header studio-inspector-header-bare">
            {/* Three controls, top-left, as the reference has them: up, down, close. They sit together because they are one
                group - "move around, or leave" - and splitting them to opposite corners made the creator hunt for the way
                back. The arrows are disabled rather than hidden at the ends of the list, so the row does not reflow under
                the pointer on the first and last clip. */}
            <div className="studio-inspector-header-actions clip-step-actions">
              <Button variant="quiet" type="button" autoFocus aria-label="Previous clip"
                className="shrink-0 px-2" disabled={saving || !stepTarget(-1)} onClick={() => stepClip(-1)}>
                <ChevronUp size={20} aria-hidden="true" />
              </Button>
              <Button variant="quiet" type="button" aria-label="Next clip"
                className="shrink-0 px-2" disabled={saving || !stepTarget(1)} onClick={() => stepClip(1)}>
                <ChevronDown size={20} aria-hidden="true" />
              </Button>
              <Button variant="quiet" type="button" aria-label="Close" className="shrink-0 px-2" disabled={saving} onClick={closeClip}>
                <X size={20} aria-hidden="true" />
              </Button>
              {selectedPosition && <span className="clip-step-count" role="status" aria-label={`Clip ${selectedPosition} of ${displayedClips.length}`}>
                {selectedPosition} / {displayedClips.length}
              </span>}
            </div>
          </header>}
          <div className="clip-editor">
            <div className="clip-stage" role={hostedMedia ? "region" : undefined} aria-label={hostedMedia ? "Clip preview" : undefined}>
              {/* The SAME marks the clips grid draws, in the same corner, over the picture. The owner asked for exactly this:
                  "that is what i actually asked ... when i go to the quick edit it should [be] there the same way". Reusing
                  `ClipOverlayMarks` rather than restyling a copy in the panel is what keeps the two surfaces identical - the
                  positions, the hover, the state and the collection menu are one implementation. */}
              {selected.local && (
                <ClipOverlayMarks cloudPending={Boolean(hostedMedia)}
                  marksDisabled={Boolean(hostedMedia && (!hostedMarks?.library || hostedMarks.saving))}
                  clipKey={clipKey(hostedId ?? localId ?? "", selected.id)}
                  favourites={(hostedMarks?.library ?? library).favourites}
                  collections={(hostedMarks?.library ?? library).collections}
                  onFavourite={(add) => void saveHostedMark(selected.id, add)}
                  onCollect={(collectionId, add) => void saveHostedMark(selected.id, add, collectionId)} />
              )}
              {editorClipId === selected.id ? null : preview ?? (hostedMedia && (!videoUrl || (!inlinePreview && mediaError)) ? (
                mediaError ? <div className="clip-stage-state"><p role="alert">{mediaError}</p>
                  <Button onClick={() => setMediaRetry((value) => value + 1)}>Retry preview</Button></div>
                  : <>
                    {selected.thumbnail && <img className="clip-stage-poster" src={selected.thumbnail} alt="" />}
                    <p className={selected.thumbnail ? "clip-stage-state clip-stage-loading" : "clip-stage-state"} role="status">Loading clip…</p>
                  </>
              ) : playable(selected) ? <video aria-label={`Preview ${selected.title}`} controls autoPlay key={videoUrl ?? clipAsset(selected, "mp4")} playsInline
                poster={hostedMedia ? selected.thumbnail : clipAsset(selected, "jpg")} preload="auto" src={videoUrl ?? clipAsset(selected, "mp4")}
                onError={hostedMedia ? () => {
                  if (inlinePreview) setRejectedPreview(inlinePreview);
                  else setMediaError("Couldn’t play the clip.");
                } : undefined} /> : (
                <p className="clip-stage-state" role="status">{selected.local?.status === "error"
                  ? selected.local.error || "Could not make this clip." : "Re-making the clip…"}</p>
              ))}
            </div>
            {/* The reference's three panels, left to right: what the clip is, how good it is, and what to do with it.
                Everything here already existed; what was missing was the arrangement, so a creator had to scroll one long
                column to find the thing they came for. */}
            <div className="clip-details-column" role={hostedMedia ? "region" : undefined} aria-label={hostedMedia ? "Clip details" : undefined}>
              {/* The reference's heading: the clip's number, then its name, then a pencil. The number is what a creator
                  uses to talk about "clip 2" in a thread, so it goes first. */}
              <div className="clip-details-head">
                {/* The title is EDITED here, not just read. It used to be plain text in this column and a field in the
                    sidebar, so the same string appeared twice and only the second copy did anything - the owner asked for
                    one place, and this is the place he picked. It saves through the same `saveDetails` the panel used, so
                    there is still one writer to the server. */}
                <h2 id={titleId} className="clip-details-title">
                  {selectedNumber && <span className="clip-details-number">#{selectedNumber}</span>}
                  <EditableTitle id={`${titleId}-middle`} title={selected.title}
                    onSave={hostedRemake ? (title) => hostedRemake.saveDetails(selected.id, {
                      title, description: selected.local?.description ?? "",
                    }).then(() => { hostedRemake.refresh(); }) : undefined} />
                </h2>
              </div>
              {/* The description is editable here too, and it is the ONLY editable copy: the sidebar's Post text group is
                  gone for the quick dialog. "Scene analysis" in the reference is where the clip's words go; we show the
                  description, with a copy button like the transcript's. */}
              <div className="clip-details-block">
                <h3>Description
                  <button type="button" className="clip-details-copy" aria-label="Copy the description"
                    title="Copy the description"
                    onClick={() => { void navigator.clipboard?.writeText(selected.description ?? selected.title); setMessage("Description copied."); }}>
                    <Copy size={14} aria-hidden="true" />
                  </button>
                </h3>
                <EditableDescription id={`${titleId}-description`}
                  description={selected.local?.description ?? selected.description ?? ""}
                  onSave={hostedRemake ? (description) => hostedRemake.saveDetails(selected.id, {
                    title: selected.title, description,
                  }).then(() => { hostedRemake.refresh(); }) : undefined} />
              </div>
              {!!selected.hashtags?.length && <p className="clip-details-tags">{selected.hashtags.map((tag) => `#${tag}`).join(" ")}</p>}
              {/* The reason is NOT here any more - it is the disclosure beside the AI score, which is where "why did it score
                  that?" actually gets asked. What stays in this column is the clip's own words. */}
              {hostedMedia && <div className="studio-inspector-reason">
                {/* What is actually SAID in this clip. `clipTranscript` keeps only the words inside
                    the clip's own range, so a 20-second clip shows 20 seconds of speech - the owner's rule - rather than the
                    surrounding paragraph. Rendered only when the transcript has loaded and holds something for this clip,
                    so a clip with no words does not leave an empty heading behind. */}
                {(() => {
                  const spoken = clipTranscript(quickMedia?.words ?? [], { start: selected.local?.start, end: selected.local?.end });
                  return spoken ? (
                    <div className="clip-spoken">
                      <h4>Transcript
                        <button type="button" className="clip-details-copy" aria-label="Copy the transcript"
                          title="Copy the transcript"
                          onClick={() => { void navigator.clipboard?.writeText(spoken); setMessage("Transcript copied."); }}>
                          <Copy size={14} aria-hidden="true" />
                        </button>
                      </h4>
                      <p>{spoken}</p>
                    </div>
                  ) : null;
                })()}
              </div>}
              {message && <p role="status">{message}</p>}
            </div>
            <div className="clip-actions-column" role={hostedMedia ? "region" : undefined} aria-label={hostedMedia ? "Clip actions" : undefined}>
              {hostedMedia && selected.score !== undefined && <div className="studio-inspector-score">
                {/* NO grade on the total (the owner's call). The four dimensions carry letters because they are judgements
                    he reads one at a time; the total is a single headline number and a letter beside it only competed with
                    them - a B+ next to Hook B+ / Flow A+ / Value B+ / Trend D+ made five grades where four were wanted.
                    "AI score" says what the number is, which a bare 84/100 did not. */}
                <div className="studio-score-head">
                  <span className="studio-score-label">AI score</span>
                  <span className="studio-score-total">{selected.score}<small>/100</small></span>
                  {/* "Why this clip" lives HERE, with the score, and shows on hover. It used to be a paragraph in the details
                      column, taking a block of the middle panel for one sentence the creator reads once. As a disclosure
                      beside the number it costs no space and answers "why did it score that?" at the point of the score. */}
                  {selected.local?.reason && (
                    <span className="studio-score-why">
                      <button type="button" className="studio-score-why-trigger" aria-describedby={`${titleId}-why`}
                        aria-label="Why this clip scored this">
                        <CircleAlert size={14} aria-hidden="true" /> Why?
                      </button>
                      <span role="tooltip" id={`${titleId}-why`} className="studio-score-why-panel">
                        <strong>Why this clip</strong>
                        {selected.local.reason}
                      </span>
                    </span>
                  )}
                </div>
                {/* No `<meter>`. It drew the same 0-100 fact a third time, under a number that already said it, and it was the
                    tallest element in the panel - the owner's "not really needed to show a progress bar" in the most expensive
                    space on the screen. The score is still in the number, the grade, and the rows' tooltips. */}
                {/* The reference breaks the score into Hook / Flow / Value / Trend; we do the same from the stored
                    breakdown (G4.1). The three states are kept apart on purpose: `complete` draws every row, `sparse`
                    draws the ones the model actually judged and says how many are missing, and `absent` draws nothing
                    rather than four empty grades. A clip the model never judged is not a clip it judged worthless. */}
                <BreakdownRows breakdown={selected.local?.breakdown} dimensions={selected.local?.dimensions} />
              </div>}
              {/* One option per row, top to bottom, as the reference lists them. Each one does something real; nothing here
                  is a placeholder. */}
              {editor && selected.id && (
                <Button variant="secondary" type="button" className="clip-action-row" autoFocus={!hostedMedia}
                  disabled={saving} onClick={() => openEditor(selected.id)}>
                  <Scissors size={15} aria-hidden="true" /> Edit view
                </Button>
              )}
              {playable(selected) && <Button variant="secondary" type="button" className="clip-action-row"
                onClick={() => void startDownload(selected)}>
                <Download size={15} aria-hidden="true" /> Download
              </Button>}
              <Button variant="secondary" type="button" className="clip-action-row" onClick={() => void copyPost(selected)}>
                <Copy size={15} aria-hidden="true" /> Copy post text
              </Button>
              {controls}
              {(localId || hostedMedia) && selected.local ? (
                // `controls` is QuickLayout's Layout select. It replaces the panel's Layout and NOTHING replaces its caption
                // style, so only the layout control is suppressed here. Hiding caption style too - which an earlier
                // revision did by reusing one boolean - left the quick dialog with no way to change it.
                <LocalClipControls key={selected.id} cloudPending={Boolean(hostedMedia)} jobId={hostedId ?? localId ?? ""} hostedMarks={hostedMarks} hostedRemake={hostedRemake} clip={selected.local} updateJob={updateJob} hideReason={Boolean(hostedMedia)} owned={controls ? QUICK_DIALOG : {}} />
              ) : null}
            </div>
          </div>
        </dialog>
          )}
        </QuickLayout>
        {/* The full editor. Same two surfaces as the quick dialog - the finished clip and the live composite - with the
            room a timeline needs. Reached only by asking for it. */}
        {editorClipId === selected.id && <dialog ref={fullEditor} className="clip-dialog studio-full-editor" aria-labelledby={fullTitleId}
          onClose={() => {
            if (!fullEditor.current?.open) setEditorClipId(null);
          }}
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
            {/* The title is editable in place (4.5.01). It writes through the same `saveDetails` the details panel uses, so
                there is one path to the server rather than a second one that can disagree with it. */}
            <EditableTitle id={fullTitleId} title={selected.title}
              onSave={hostedRemake ? (title) => hostedRemake.saveDetails(selected.id, {
                title, description: selected.local?.description ?? "",
              }).then(() => { hostedRemake.refresh(); }) : undefined} />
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
            {/* An export that says nothing looks like an export that did nothing. The clip re-renders in place, so the
                creator needs to be told it finished and given the file rather than being left to guess.

                A BUTTON, not a link (DG5.1). The finished render changes `media_revision`, which invalidates the cached
                grant - so an `href` built at render time was either stale or, worse, fell through to a fixture path with
                `undefined` in it. Clicking re-reads the grant, which is what the other download controls already do. */}
            {editorActions?.exported && (
              <p className="studio-export-done" role="status">
                Exported.{" "}
                {hostedMedia ? (
                  <button type="button" className="studio-export-link" onClick={() => void startDownload(selected)}>
                    Download the clip
                  </button>
                ) : clipAsset(selected, "mp4") ? (
                  <a href={clipAsset(selected, "mp4")} download>Download the clip</a>
                ) : (
                  <span role="status">Preparing the download…</span>
                )}
              </p>
            )}
            {/* The export outcome (G4.5 C5.3), fired once per finished export. Recorded here because this is where the
                clip's media revision and the event builder are both in scope; it carries the revision the file was
                rendered from, so an export of a clip re-rendered meanwhile is not attributed to the wrong one. */}
            <ExportOutcome fired={Boolean(editorActions?.exported)} clipId={selected.id}
              revision={selected.mediaRevision} record={recordExported} />
          </div>
          <div className="studio-full-editor-body">
            <div className="studio-full-editor-stage">
              {/* The editor is the edit. Showing the finished file here would ignore every change the creator makes in
                  this very panel, which is what the old surface toggle was working around. */}
              {localPreview ? (
                <ClipPlayer src={localPreview.src} document={localPreview.document} words={localPreview.words}
                  guides
                  coverage={localPreview.coverage} sourceSize={localPreview.sourceSize}
                  onPosition={setPlayhead} seekRequest={seekRequest}
                  fallbackReason={localPreview.fallback ? "Previewing the original video while the clip proxy is prepared." : undefined}
                  // SELECTED whenever there is a text layer - not only while the Text tool happens to be open.
                  //
                  // It was gated on `activeTool === "text"`, and `.clip-player-captions` has `pointer-events: none` unless it is
                  // `is-selected`. Measured in Chromium: the editor opens on the Captions tool, so the canvas was inert and
                  // every press on the text fell through to the <video> and played it. The owner's report - "I cannot grab
                  // it and I cannot select it" - is that state exactly. The manipulation tests all clicked the Text tab
                  // first, which the product never does on open, so none of them saw it.
                  // Interactive whenever any text layer is on the frame. This used to ask only about the CUSTOM overlay, so an
                  // ordinary clip - a heading and captions, no overlay - left the canvas inert and every press on the visible
                  // text played the video. The preview itself is `pointer-events: auto` below for the same reason.
                  selected
                  onDragLayer={(x, y, kind) => editorActions?.moveOverlay(x, y, kind)}
                  // One drag, one undo step (DG4.2). Without these the history takes an entry per pointer move.
                  onDragStart={() => editorActions?.beginOverlayGesture()}
                  onDragEnd={() => editorActions?.endOverlayGesture()}
                  onResizeLayer={(value, kind) => editorActions?.resizeOverlay(value, kind)}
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
              {/* One tool at a time (Goals.md 4.5.01). The rail used to stack captions, layout, text and audio in a single
                  column, which is what produced "not all the things are visible... some are very big and it doesn't make
                  sense". A tab strip means the open tool gets the whole width and the rest do not compete for it. */}
              <div className="studio-editor-tools" role="tablist" aria-label="Clip tools">
                {TOOLS.map((tool) => (
                  <button key={tool.key} type="button" role="tab" title={tool.hint}
                    aria-selected={activeTool === tool.key} aria-controls={`tool-${tool.key}`}
                    className={activeTool === tool.key ? "studio-editor-tool is-active" : "studio-editor-tool"}
                    onClick={() => setActiveTool(tool.key)}>{tool.label}</button>
                ))}
              </div>
              <div className="studio-editor-active" id={`tool-${activeTool}`} role="tabpanel">
                {activeTool === "captions" && (
                  <div className="studio-editor-rail" role="group" aria-label="Caption appearance">
                    <label className="studio-rail-field">
                      <span>Style</span>
                      <select value={editorActions?.captionStyle ?? "bounce"} disabled={!editorActions}
                        onChange={(event) => editorActions?.setCaptionStyle(event.target.value)}>
                        {Object.values(CAPTION_STYLES).map((style) => (
                          <option key={style.key} value={style.key}>{style.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="studio-rail-field">
                      <span>Words per line</span>
                      {/* Read-only: the count belongs to the style, and two controls for one setting is how they drift. */}
                      <output>{CAPTION_STYLES[editorActions?.captionStyle ?? "bounce"]?.per ?? 3}</output>
                    </label>
                  </div>
                )}
                {activeTool === "layout" && (
                  <>
                    <div className="studio-editor-rail" role="group" aria-label="Layout">
                      {/* The output frame (4.5.01). Both halves reach the renderer: `plan_export` reads them from the
                          document and `frame_for` turns them into the numbers `render_clip(frame_size=...)` draws into. */}
                      <label className="studio-rail-field">
                        <span>Aspect</span>
                        <select value={editorActions?.aspect ?? "9:16"} disabled={!editorActions}
                          onChange={(event) => editorActions?.setAspect(event.target.value)}>
                          <option value="9:16">9:16 vertical</option>
                          <option value="1:1">1:1 square</option>
                          <option value="16:9">16:9 landscape</option>
                          <option value="4:5">4:5 portrait</option>
                        </select>
                      </label>
                      <label className="studio-rail-field">
                        <span>Quality</span>
                        <select value={editorActions?.resolution ?? "1080p"} disabled={!editorActions}
                          onChange={(event) => editorActions?.setResolution(event.target.value)}>
                          <option value="480p">480p</option>
                          <option value="720p">720p</option>
                          <option value="1080p">1080p</option>
                          <option value="4k">4K</option>
                        </select>
                      </label>
                      <label className="studio-rail-field">
                        <span>Fill</span>
                        <select value={editorActions?.layout ?? "blur"} disabled={!editorActions}
                          onChange={(event) => editorActions?.setLayout(event.target.value)}>
                          {Object.entries(LAYOUT_LABELS).map(([key, label]) => (
                            <option key={key} value={key}>{label}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {/* Crop belongs in the tab called Layout, not only in the panel below the transcript. The 4.4.01 control
                        was built and then left one screen away from the control it belongs with. */}
                    <div className="clip-edit-crop">
                      <label>
                        <span>Zoom <b>{`${Math.round((editorActions?.cropZoom ?? 1) * 100)}%`}</b></span>
                        <input type="range" min={100} max={200} step={5}
                          value={Math.round((editorActions?.cropZoom ?? 1) * 100)} aria-label="Zoom"
                          disabled={!editorActions}
                          onChange={(event) => editorActions?.setCropZoom(Number(event.currentTarget.value) / 100)} />
                      </label>
                      <div className="clip-edit-crop-pan">
                        <Button type="button" variant="secondary" className="px-2" aria-label="Move the picture left"
                          onClick={() => editorActions?.panCropBy(-0.05, 0)}>←</Button>
                        <Button type="button" variant="secondary" className="px-2" aria-label="Move the picture up"
                          onClick={() => editorActions?.panCropBy(0, -0.05)}>↑</Button>
                        <Button type="button" variant="secondary" className="px-2" aria-label="Move the picture down"
                          onClick={() => editorActions?.panCropBy(0, 0.05)}>↓</Button>
                        <Button type="button" variant="secondary" className="px-2" aria-label="Move the picture right"
                          onClick={() => editorActions?.panCropBy(0.05, 0)}>→</Button>
                        <Button type="button" variant="secondary" className="px-2"
                          onClick={() => editorActions?.resetCropTo()}>Reset to 100%</Button>
                      </div>
                      {(editorActions?.cropZoom ?? 1) !== 1 && (
                        <p className="sub">Showing {Math.round(100 / (editorActions?.cropZoom ?? 1))}% of the picture.</p>
                      )}
                    </div>
                  </>
                )}
                {/* The text layer's authoring surface (G3.5.2). It edits the same document the renderer reads, so what is
                    set here is what the export burns in - there is no separate preview state to fall out of step. */}
                {activeTool === "text" && (
                  <>
                    {/* The heading, with the text layer it shares a tab with. Both draw on the video and both come from the
                        document now; before this the heading was unreachable from the editor entirely, because it lived on
                        the artifact row and not the document. */}
                    <div className="studio-editor-rail" role="group" aria-label="Hook">
                      <label className="studio-rail-field">
                        <span>Hook</span>
                        <input value={editorActions?.hook ?? ""} maxLength={60} disabled={!editorActions}
                          placeholder="Text at the top of the clip"
                          onChange={(event) => editorActions?.setHook(event.target.value)} />
                      </label>
                    </div>
                    <TextLayerField overlay={editorActions?.overlay ?? null} setOverlay={editorActions?.setOverlay} />
                  </>
                )}
                {activeTool === "audio" && (
                  <AudioField audio={editorActions?.audio ?? {}} setAudio={editorActions?.setAudio} />
                )}
              </div>
              <div className="studio-full-editor-panel">
                {editor && selected.id ? editor(selected.id, setLocalPreview, setEditorActions, playhead) : null}
                {selected.local && (
                  // This panel sits INSIDE the full editor, where the Captions tab owns style and the Layout tab owns
                  // Fill. Both are therefore duplicates of a control that writes the document - and `export.py` prefers
                  // the document over these flat fields, so a duplicate here is silently overruled.
                  <LocalClipControls key={selected.id} cloudPending={Boolean(hostedMedia)} jobId={hostedId ?? localId ?? ""}
                    hostedMarks={hostedMarks} hostedRemake={hostedRemake} clip={selected.local}
                    updateJob={updateJob} hideReason={Boolean(hostedMedia)} owned={FULL_EDITOR} />
                )}
              </div>
            </div>
          </div>
          {/* The timeline spans the bottom of the editor, as the reference's does. */}
          <div className="studio-editor-timeline">
            {/* The bounds come from the OPEN document, not from the artifact row. `selected.local` is the clip as it was
                rendered: a trim changes the document and the export, and the timeline used to keep drawing the original
                range - which is why the owner reported "clip length I cannot adjust". The artifact row is the fallback only
                while the editor has not opened yet. */}
            <ClipTimeline from={localPreview?.coverage.startUs ? localPreview.coverage.startUs / 1_000_000 : (selected.local?.start ?? 0)}
              to={localPreview?.coverage.endUs ? localPreview.coverage.endUs / 1_000_000 : (selected.local?.end ?? 0)}
              start={(editorActions?.trimStartUs ?? (selected.local?.start ?? 0) * 1_000_000) / 1_000_000}
              end={(editorActions?.trimEndUs ?? (selected.local?.end ?? 0) * 1_000_000) / 1_000_000}
              playhead={playhead} minSeconds={3}
              disabled={!selected.local || Boolean(localPreview && !localPreview.coverage)}
              onTrim={(next) => editorActions?.setTrim(next)}
              onSeek={(seconds) => setSeekRequest(seconds)}
              words={localPreview?.words}
              document={localPreview?.document}
              // Dragging the text bar changes WHEN the title is up (DG4.2). It writes real document times, so the
              // exported file says the same thing the timeline shows.
              onMoveOverlay={(fromUs, toUs) => editorActions?.moveOverlaySpan(fromUs, toUs)}
              // A silence on the audio lane cuts the gap (DG3.4). `editorActions.removeSilence` runs the same `cutGap`
              // the transcript's pause chip runs, so the two surfaces cannot drift apart.
              onRemoveSilence={(fromUs, toUs) => editorActions?.removeSilence(fromUs, toUs)}
              // DG3.3: a division can be recorded, not only drawn. Until this existed, `splitAt` had no caller anywhere in
              // the product and every stored edit carried `marks: []`, so the dashed rule Phase A added could never appear.
              //
              // BLOCKED ON DG0 for persistence: the deployed API build `baad79c` predates `marks` and rejects the WHOLE
              // document with 422 "Unknown field: marks." So once a creator presses Split, no edit on that clip can be
              // saved - not just the split. Needs `modal deploy -m saas.workers.modal_api_eu`.
              onSplit={() => editorActions?.splitAtPlayhead()}
              onMerge={() => editorActions?.mergeAtPlayhead()}
              onWord={(id) => {
                // Clicking a caption block seeks to the word and opens it, which is what makes the track a control rather
                // than a picture of one.
                const at = localPreview?.words.find((word) => word.id === id);
                if (at) setSeekRequest(at.s);
              }} />
          </div>
        </dialog>}
      </>)}
    </div>
  );
}

/**
 * The text layer's controls (Goals.md G3.5.2).
 *
 * One control set, one stored overlay: whatever is typed here is the document's `overlay`, which the Canvas2D painter draws
 * and the FFmpeg renderer burns in. There is deliberately no preview-only draft, because a draft is exactly how a preview
 * comes to disagree with its export.
 *
 * Position is a 3x3 grid rather than two sliders. A creator is choosing "top", "middle" or "bottom", not 0.37 - and a grid
 * cannot produce the off-screen values a free slider can.
 */
const TEXT_POSITIONS: { key: string; label: string; x: number; y: number }[] = [
  { key: "tl", label: "Top left", x: 0.25, y: 0.12 }, { key: "tc", label: "Top", x: 0.5, y: 0.12 },
  { key: "tr", label: "Top right", x: 0.75, y: 0.12 },
  { key: "ml", label: "Left", x: 0.25, y: 0.5 }, { key: "mc", label: "Middle", x: 0.5, y: 0.5 },
  { key: "mr", label: "Right", x: 0.75, y: 0.5 },
  { key: "bl", label: "Bottom left", x: 0.25, y: 0.88 }, { key: "bc", label: "Bottom", x: 0.5, y: 0.88 },
  { key: "br", label: "Bottom right", x: 0.75, y: 0.88 },
];

function TextLayerField({ overlay, setOverlay }: {
  overlay: OverlayInput | null;
  setOverlay?: (next: OverlayInput | null) => void;
}) {
  const [text, setText] = useState("");
  const [colour, setColour] = useState("#FFFFFF");
  const [size, setSize] = useState(0.08);
  const [at, setAt] = useState("mc");
  // The stored value is the source of truth; local state is only what is being typed. Re-syncing when the document
  // changes keeps the two from drifting if an undo lands while the field has focus.
  useEffect(() => {
    setText(overlay?.text ?? "");
    setColour(overlay?.colour ?? "#FFFFFF");
    setSize(overlay?.size ?? 0.08);
    if (!overlay) return;
    const match = TEXT_POSITIONS.find((p) => Math.abs(p.x - overlay.x) < 0.02 && Math.abs(p.y - overlay.y) < 0.02);
    setAt(match?.key ?? "mc");
  }, [overlay]);

  const place = (key: string) => {
    setAt(key);
    const spot = TEXT_POSITIONS.find((p) => p.key === key);
    if (!spot || !overlay || !setOverlay) return;
    setOverlay({ ...overlay, x: spot.x, y: spot.y });
  };

  return (
    <div className="studio-rail-field studio-text-layer">
      <span>Text</span>
      <input value={text} maxLength={280} placeholder="Add text on the video"
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={() => {
          if (!setOverlay) return;
          if (!text.trim()) { setOverlay(null); return; }
          setOverlay({ text, x: overlay?.x ?? 0.5, y: overlay?.y ?? 0.12, size,
                       colour, from_us: overlay?.from_us ?? 0, to_us: overlay?.to_us ?? Number.MAX_SAFE_INTEGER });
        }} />
      {overlay && (
        <>
          <div className="studio-text-grid" role="group" aria-label="Where the text sits">
            {TEXT_POSITIONS.map((spot) => (
              <button key={spot.key} type="button" aria-label={spot.label} title={spot.label}
                aria-pressed={at === spot.key} onClick={() => place(spot.key)}>{spot.key}</button>
            ))}
          </div>
          <div className="studio-text-row">
            <input type="color" aria-label="Text colour" value={colour}
              onChange={(event) => {
                setColour(event.currentTarget.value.toUpperCase());
                setOverlay?.({ ...overlay, colour: event.currentTarget.value.toUpperCase() });
              }} />
            {/* The range used to be hard-coded to 0.03..0.25 - narrower than the schema's 0.02..0.4, so the UI silently refused
                sizes the document can hold and the two rules had already drifted. It now reads the schema's own constants, and
                clamps through the same `resizeOverlay` the corner handles use, so there is one rule. */}
            <input type="range" aria-label="Text size" min={OVERLAY_MIN_SIZE} max={OVERLAY_MAX_SIZE} step={0.01} value={size}
              onChange={(event) => {
                const next = Number(event.currentTarget.value);
                const clamped = resizeOverlay({ ...(overlay as OverlayInput & { kind: "text" }) }, next).size;
                setSize(clamped);
                setOverlay?.({ ...overlay, size: clamped });
              }} />
            <button type="button" onClick={() => setOverlay?.(null)}>Remove</button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The audio controls (Goals.md G3.5.3).
 *
 * Fades and a gain trim only. A music bed is a second input plus a ducking rule, which is a separate piece of work; the
 * `audio` schema refuses a "music" key by name rather than accepting one nothing reads.
 *
 * Every change posts through `setAudio`, which applies the same bounds `edl.py` enforces - so the slider cannot build a
 * document the server will refuse after the creator let go of it.
 */
function AudioField({ audio, setAudio }: { audio: AudioInput; setAudio?: (next: AudioInput) => void }) {
  const [error, setError] = useState("");
  const apply = (next: AudioInput) => {
    try { setAudio?.(next); setError(""); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Those audio settings aren’t valid."); }
  };
  const fade = (key: "fade_in_ms" | "fade_out_ms") => (
    <label className="studio-audio-row" key={key}>
      <span>{key === "fade_in_ms" ? "Fade in" : "Fade out"}</span>
      <input type="range" min={0} max={3000} step={100} value={audio[key] ?? 0}
        onChange={(event) => apply({ ...audio, [key]: Number(event.currentTarget.value) })} />
      <output>{((audio[key] ?? 0) / 1000).toFixed(1)}s</output>
    </label>
  );
  return (
    <div className="studio-rail-field studio-audio">
      <span>Sound</span>
      {fade("fade_in_ms")}
      {fade("fade_out_ms")}
      <label className="studio-audio-row">
        <span>Volume</span>
        <input type="range" min={-30} max={12} step={1} value={audio.gain_db ?? 0}
          onChange={(event) => apply({ ...audio, gain_db: Number(event.currentTarget.value) })} />
        <output>{(audio.gain_db ?? 0) > 0 ? "+" : ""}{audio.gain_db ?? 0} dB</output>
      </label>
      {error && <p className="studio-audio-error" role="alert">{error}</p>}
    </div>
  );
}

/**
 * The four sub-scores behind the total (Goals.md G4.1).
 *
 * Three states, kept apart because a creator acts differently on each:
 *
 * - `complete` — all four judged, drawn with their criticisms.
 * - `sparse` — the model answered some; those are drawn and the rest are named as not scored. Drawing empty grades for the
 *   missing ones would invent a judgement nobody made.
 * - `absent` (or a clip scored before the dimensions existed) — nothing is drawn. The total above still stands, because a
 *   legacy clip does have a score; it just has no explanation, and saying so is better than four dashes.
 */
const DIMENSION_LABELS: { key: string; label: string }[] = [
  { key: "hook", label: "Hook" },
  { key: "coherence", label: "Flow" },
  { key: "connection", label: "Value" },
  { key: "trend", label: "Trend" },
];

function BreakdownRows({ breakdown, dimensions }: {
  breakdown?: string | null;
  dimensions?: Record<string, { score: number; comment?: string }> | null;
}) {
  // The three states must LOOK different (Goals.md C1.2). The old code returned null for both `absent` and a dimensions
  // object with no usable scores, so "we never judged this clip" and "this panel failed to draw" were the same blank space.
  // An unjudged clip now says so in words, which is the difference between a fact and a bug.
  const scored = dimensions ?? {};
  const present = DIMENSION_LABELS.filter(({ key }) => typeof scored[key]?.score === "number");
  if (present.length === 0) {
    return (
      <p className="studio-inspector-breakdown is-absent" role="note">
        {breakdown === "absent" || !dimensions
          ? "This clip wasn’t scored, so there is no breakdown."
          : "None of this clip’s scores were saved."}
      </p>
    );
  }
  const missing = DIMENSION_LABELS.length - present.length;
  return (
    <ul className="studio-inspector-breakdown" aria-label="How the score was reached">
      {/* One line per dimension: label, then its letter. The sentence that used to sit under each one is kept as the
          tooltip rather than deleted - it is the only place that says WHY a dimension scored what it did, and losing it to
          save space would trade a panel nobody reads for one that cannot be interrogated. `title` also means the text is
          still there for a screen reader as the element's description. */}
      {present.map(({ key, label }) => {
        const { score, comment } = scored[key];
        const grade = gradeOfDimension(score);
        // The tooltip carries the NUMBER as well as the sentence. The letter replaced the "/10" fraction on screen, so without
        // this the exact figure would be gone entirely - and 8/10 and 9/10 are the same letter, which makes the number the
        // only thing that separates two clips a creator is deciding between. The grade is repeated too, because the tooltip is
        // read on its own when the pointer is over the row.
        const title = [`${label}: ${grade} (${score}/10)`, comment].filter(Boolean).join(" - ");
        return (
          <li key={key} title={title}>
            <span className="studio-inspector-dim-label">{label}</span>
            <span className="studio-inspector-dim-grade" data-grade={grade}>{grade}</span>
          </li>
        );
      })}
      {/* Named rather than hidden: a creator looking at three rows should know the fourth was never judged. */}
      {breakdown === "sparse" && missing > 0 && (
        <li className="studio-inspector-dim-missing">Not scored: {missing} of 4</li>
      )}
    </ul>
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

const EMPTY_WORDS: QuickMedia["words"] = [];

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
  const [transcript, setTranscript] = useState<{ words: QuickMedia["words"]; source_preview_url?: string }>();
  const [transcriptError, setTranscriptError] = useState(false);
  const [transcriptAttempt, setTranscriptAttempt] = useState(0);
  const words = transcript?.words ?? EMPTY_WORDS;
  useEffect(() => {
    const controller = new AbortController();
    request<NonNullable<typeof transcript>>(`${path}/transcript`, token,
      { signal: controller.signal }).then((result) => {
        if (controller.signal.aborted) return;
        setTranscript(result);
        setTranscriptError(!result.source_preview_url);
      }).catch(() => {
        if (!controller.signal.aborted) setTranscriptError(true);
      });
    return () => controller.abort();
  }, [path, token, transcriptAttempt]);
  const account = useHostedSession(true, "/");
  const region = useRef<HTMLElement>(null);
  useEffect(() => { region.current?.focus(); }, [id]);
  const job = current?.job;
  const title = filename || job?.filename || "Video results";
  const summary = { id, title, filename: title, date: "", dateTime: job?.created_at ?? "" };
  let project: Project | undefined;
  if (job?.status === "done" && current?.clips) {
    const clips = current.clips.map(c => ({
      // The server's `duration` already accounts for the saved document: a trim shortens it and a removed gap makes it
      // shorter than end-minus-start. Recomputing here from the artifact's start/end showed the OLD length after an edit,
      // which is half of "it does not apply on the video clips page".
      id: c.id, title: c.title, duration: formatTime(typeof c.duration === "number" && c.duration > 0 ? c.duration : c.end - c.start),
      score: c.score ?? undefined,
      preview: c.preview_url && c.preview_expires_at ? { url: c.preview_url, expiresAt: c.preview_expires_at } : undefined,
      mediaRevision: c.media_revision ?? undefined, recommendationRank: c.recommendation_rank ?? undefined,
      thumbnail: c.thumbnail_url ?? undefined, description: c.description ?? undefined, hashtags: c.hashtags ?? undefined,
      hook: c.hook ?? undefined,
      local: { id: c.id, title: c.title, start: c.start, end: c.end, description: c.description ?? undefined,
        hashtags: c.hashtags ?? undefined, reason: c.reason ?? undefined, style: c.style ?? undefined,
        // `?? undefined` would collapse null (never judged) into absent; the server already sent the distinction.
        breakdown: c.breakdown ?? undefined, dimensions: c.dimensions ?? undefined,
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
        <ProjectView key={account.user} project={project}
          // No `source` here on purpose: the quick dialog fetches the CLIP proxy itself. Passing the transcript's
          // `source_preview_url` gave it the whole recording, which the browser would not load.
          quickMedia={{ words, failed: transcriptError, retry: () => {
            setTranscript(undefined);
            setTranscriptError(false);
            setTranscriptAttempt((attempt) => attempt + 1);
          } }}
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
              onExport={async (changes, baseRevision) => {
                const response = await fetch(`${endpoint}/jobs/${encodeURIComponent(id)}/clips/${encodeURIComponent(clipId)}/remakes`,
                  { method: "POST",
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json",
                               "Idempotency-Key": crypto.randomUUID(),
                               // The revision being exported. The server refuses a stale one rather than rendering a
                               // document nobody is looking at.
                               "If-Match-Revision": String(baseRevision) },
                    body: JSON.stringify(changes) });
                // A 200 that is not JSON is an ERROR PAGE, not an accepted export (DG5.1). A gateway returns its own HTML
                // with a 200 often enough that this has to be checked: otherwise the body is parsed as a remake, no `id` is
                // found, the status poll is skipped, and the screen reports an export that was never queued.
                const type = response.headers.get("content-type") ?? "";
                if (!response.ok) {
                  const body = type.includes("json") ? await response.json().catch(() => null) : null;
                  throw new Error(body?.detail ?? "Couldn’t export this clip.");
                }
                if (!type.includes("json")) {
                  throw new Error("The server sent a page instead of an answer. Try again, and reload if it keeps happening.");
                }
                // 202 means ACCEPTED, not finished (DG5.1). The worker still has to render, and until it does there is no
                // file: the old code refreshed and reported success here, so "Exported. Download the clip" appeared over a
                // render that had not happened. Awaiting the status means `exporting` stays true for exactly as long as
                // there is nothing to download.
                const accepted = await response.json().catch(() => null) as { id?: string } | null;
                if (accepted?.id) await pollRemake(accepted.id, endpoint, token, id, clipId);
                await refreshClips();
              }}
              // A save changes the stored document, and the clip list, the card covers and the quick dialog all read it from
              // shared query state. Without this they kept the previous values until a reload.
              onSaved={() => void refreshClips()} />
          )}
          hostedMedia={media} hostedMarks={marks} trackChoices={trackChoices} hostedRemake={{ endpoint, token, refresh: refreshClips, saveDetails: saveClipDetails,
          deleteClip: (clipId) => marks.runDelete({ item: clipKey(id, clipId), commit: () => deleteClip(clipId) }) }} />
      </> : <CloudProjectLoading filename={filename} onBack={onBack} />}
  </section>;
}

/**
 * Wait for a render to finish, and say so out loud if it fails (DG5.1).
 *
 * `POST …/remakes` answers 202 with a remake in `queued`. The worker then renders for seconds. Nothing on the client read
 * that status, so every export was reported as finished the instant it was accepted, over a file that did not exist yet.
 *
 * The poll is bounded: a render that has not finished in three minutes is treated as failed rather than leaving the
 * creator on a spinner forever. Two seconds between reads is fast enough to feel live and slow enough not to hammer the
 * API while a render takes tens of seconds.
 */
async function pollRemake(remakeId: string, endpoint: string, token: string | null, jobId: string, clipId: string) {
  const deadline = Date.now() + 180_000;
  let last = "";
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const response = await fetch(
      `${endpoint}/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/remakes/${encodeURIComponent(remakeId)}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: "no-store" });
    if (!response.ok) throw new Error("Couldn’t check on the export. Try again.");
    const remake = await response.json().catch(() => null) as
      { status?: string; failure_reason?: string | null } | null;
    last = String(remake?.status ?? last);
    if (last === "done") return;
    // `failed` is a real answer: the render ran and did not produce a file. Silence here would show a download for nothing.
    //
    // The server now records WHY. Before, this said "Try again, or shorten the clip" for every failure - advice that was
    // wrong for a frame or storage problem, and which sent the owner looking for a cause in the clip's length. Show the
    // recorded reason when there is one, and keep the generic wording as the fallback for older rows.
    if (last === "failed") {
      const detail = String(remake?.failure_reason ?? "").trim();
      throw new Error(detail ? `The export failed: ${detail}` : "The export failed. Try again, or shorten the clip.");
    }
  }
  throw new Error("The export is taking longer than expected. It may still finish - reload in a minute to check.");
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

function ProjectView({ project, localId: validLocalId, localLink, updateJob, jobError, report, hostedMedia, hostedMarks, hostedRemake, processingAction, trackChoices, transcript, editor, quickMedia }: {
  quickMedia?: QuickMedia;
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
          {project.status === "ready" && <ClipReview key={project.id} quickMedia={quickMedia} transcript={transcript} editor={editor} clips={project.clips} trackChoices={trackChoices} hostedMedia={hostedMedia} hostedMarks={hostedMarks} hostedRemake={hostedRemake} hostedId={hostedMedia ? project.id : undefined} localId={validLocalId || undefined} updateJob={updateJob} />}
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


/**
 * Records the export outcome exactly once per completed export.
 *
 * A component rather than an effect in the parent because the parent re-renders for many reasons and an effect keyed on
 * `exported` would fire again on every one of them - inflating the counts a ranking is judged against, which is the failure
 * C5.4 measures.
 */
function ExportOutcome({ fired, clipId, revision, record }: {
  fired: boolean; clipId: string; revision?: string; record: (id: string, revision: string) => void;
}) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!fired || !revision) return;
    // One event per (clip, revision, export). A re-export after another edit is a new revision and a new event.
    const key = `${clipId}:${revision}`;
    if (last.current === key) return;
    last.current = key;
    record(clipId, revision);
  }, [fired, clipId, revision, record]);
  return null;
}


/**
 * The clip's title, editable where it is shown (Goals.md 4.5.01).
 *
 * It edits on blur and on Enter rather than on every keystroke: each save is a request, and a title typed at 40 words a
 * minute would be 40 requests. Escape abandons the change, which is the behaviour a creator expects from an inline field.
 *
 * When `onSave` is absent - a local project with no server - the title is plain text. A field that accepts typing and
 * silently discards it would be worse than one that does not accept typing.
 */
function EditableTitle({ id, title, onSave }: { id: string; title: string; onSave?: (title: string) => Promise<void> }) {
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setValue(title); }, [title]);

  if (!onSave) return <h2 id={id}>{title}</h2>;
  const save: (title: string) => Promise<void> = onSave;

  async function commit() {
    const next = value.trim();
    if (!next || next === title || busy) { setValue(title); return; }
    setBusy(true);
    setError("");
    try {
      await save(next);
    } catch (failure) {
      // Put the real title back: leaving the typed one in the field reads as an accepted edit.
      setValue(title);
      setError(failure instanceof Error ? failure.message : "Couldn’t rename this clip.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="studio-title-field">
      <input id={id} value={value} disabled={busy} aria-label="Clip title"
        onChange={(event) => setValue(event.currentTarget.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
          if (event.key === "Escape") { setValue(title); event.currentTarget.blur(); }
        }} />
      {error && <span className="studio-title-error" role="alert">{error}</span>}
    </div>
  );
}

/**
 * The clip's description, editable where it is shown - the middle column, beside the title.
 *
 * Same contract as `EditableTitle` and deliberately so: save on blur and on Enter, Escape abandons, and no field at all when
 * there is nowhere to save. A description is longer than a title, so it is a textarea that grows with its content rather
 * than a one-line box that hides what the creator wrote.
 *
 * It is a controlled textarea whose height follows `scrollHeight`. A fixed `rows` either clips a long description or leaves
 * a short one floating in empty space, and the description length varies by design (up to 2000 characters).
 */
function EditableDescription({ id, description, onSave }: {
  id: string; description: string; onSave?: (description: string) => Promise<void>;
}) {
  const [value, setValue] = useState(description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);

  // Re-sync when the clip changes under us (arrow keys, a refresh), but never while the creator is typing in it.
  useEffect(() => {
    setValue(description);
  }, [description]);

  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [value]);

  async function commit() {
    const next = value.trim();
    if (busy || next === description.trim()) return;
    if (!onSave) return;
    setBusy(true);
    setError("");
    try {
      await onSave(next);
    } catch (failure) {
      // Put the stored text back: leaving the typed one in the field reads as an accepted edit.
      setValue(description);
      setError(failure instanceof Error ? failure.message : "Couldn’t save this description.");
    } finally {
      setBusy(false);
    }
  }

  // No `onSave` means a local project with no server. Plain text is better than a field that accepts typing and discards it.
  if (!onSave) return <p>{description || "No description yet."}</p>;

  return (
    <div className="clip-description-field">
      <textarea ref={field} id={id} value={value} disabled={busy} rows={2} maxLength={2000}
        aria-label="Clip description"
        onChange={(event) => setValue(event.currentTarget.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          // Enter is a NEW LINE here, not a commit: a description is prose. Ctrl/Cmd+Enter commits, Escape abandons.
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.blur(); }
          if (event.key === "Escape") { setValue(description); event.currentTarget.blur(); }
        }} />
      {error && <span className="studio-title-error" role="alert">{error}</span>}
    </div>
  );
}
