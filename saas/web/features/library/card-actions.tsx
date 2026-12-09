"use client";

import { Copy, Download, Film, Folder, Heart, MoreHorizontal, Scissors, Send, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

// The controls the built-in page draws on every card, copied from `clipHtml` and `markBtns` in
// web/dashboard.js: strip and marks are separate because a clip card shows both, a video card only the marks.
export type Collection = { id: string; name: string; clips: string[] };

/**
 * The marks that float over a clip's picture (the shape OpusClip uses).
 *
 * They used to sit under the video in the same row as download and delete, which buried the two actions a creator reaches
 * for most while scanning a grid. Lifting them onto the picture means the video itself is the place to like or file a clip,
 * and the row underneath is free for the actions that open something.
 *
 * The owner asked for three: like, dislike and add-to-collection. Two exist - favourite and collection. **A dislike is
 * deliberately not drawn**: nothing in the document, the API or the database records one, so a thumb that lit up and
 * changed nothing would be a lie. It belongs with the ranking work, where a rejection has somewhere to go.
 */
export function ClipOverlayMarks({ clipKey, favourites, collections, onFavourite, onCollect, cloudPending = false, marksDisabled = cloudPending }: {
  clipKey: string;
  favourites: string[];
  collections: Collection[];
  onFavourite: (add: boolean) => void;
  onCollect: (collectionId: string, add: boolean) => void;
  cloudPending?: boolean;
  marksDisabled?: boolean;
}) {
  const kept = favourites.includes(clipKey);
  const [picking, setPicking] = useState(false);
  const blocked = marksDisabled && cloudPending;
  return (
    <div className="clip-marks" onClick={(event) => event.stopPropagation()}>
      <button type="button" className="clip-mark" aria-pressed={kept} disabled={marksDisabled}
        aria-label={kept ? "Remove from favourites" : "Add to favourites"} title={blocked ? "Connecting to cloud" : kept ? "Remove from favourites" : "Add to favourites"}
        onClick={() => onFavourite(!kept)}>
        <Heart size={16} fill={kept ? "currentColor" : "none"} aria-hidden="true" />
      </button>
      <div className="card-collect">
        <button type="button" className="clip-mark" aria-label="Add to a collection"
          title={blocked ? "Connecting to cloud" : "Add to a collection"} disabled={marksDisabled}
          aria-expanded={picking} onClick={() => setPicking(!picking)}>
          <Folder size={16} aria-hidden="true" />
        </button>
        {picking && (
          <div className="card-collect-menu" role="menu">
            {collections.length ? collections.map((collection) => {
              const inside = collection.clips.includes(clipKey);
              return (
                <button key={collection.id} type="button" role="menuitem" onClick={() => { onCollect(collection.id, !inside); setPicking(false); }}>
                  {inside ? "Remove from" : "Add to"} {collection.name}
                </button>
              );
            }) : <p>No collections yet. Create one in All videos.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The row under a clip: its score, then the three things you can do with it - as icons, not words.
 *
 * The owner's reference is OpusClip, whose row is `94  [post] [download] [edit]`. Words made the row wide enough to wrap
 * on a 176px card, which is why the old "Post" button was the only one with a label and the rest were icons: a mix nobody
 * asked for. Everything is an icon now, and each one keeps its accessible name.
 */
export function ClipCardActions({ onDelete, onPost, onEdit, onDownload, onCopy, cloudPending = false, deleteDisabled = cloudPending, inCollection, onUncollect }: {
  cloudPending?: boolean;
  deleteDisabled?: boolean;
  onDelete: () => void;
  /** Share or copy the post text: what "post" means for a clip that is not connected to a social account yet. */
  onPost: () => void;
  /** Open the clip editor. */
  onEdit?: () => void;
  onDownload?: () => void;
  onCopy?: () => void;
  inCollection?: boolean;
  onUncollect?: () => void;
}) {
  const blocked = cloudPending ? "Connecting to cloud" : undefined;
  return (
    <div className="clip-actions">
      <button type="button" className="clip-action" onClick={onPost} disabled={cloudPending} title={blocked ?? "Post"}
        aria-label="Post"><Send size={16} aria-hidden="true" /></button>
      {onDownload && <button type="button" className="clip-action" onClick={onDownload} title="Download"
        aria-label="Download"><Download size={16} aria-hidden="true" /></button>}
      {onEdit && <button type="button" className="clip-action" onClick={onEdit} title="Edit this clip"
        aria-label="Edit this clip"><Scissors size={16} aria-hidden="true" /></button>}
      {onCopy && <button type="button" className="clip-action" onClick={onCopy} title="Copy post text"
        aria-label="Copy post text"><Copy size={16} aria-hidden="true" /></button>}
      {inCollection && onUncollect && (
        <button type="button" className="clip-action" onClick={onUncollect} title="Take out of this collection"
          aria-label="Take out of this collection"><X size={16} aria-hidden="true" /></button>
      )}
      <button type="button" className="clip-action clip-action-danger" onClick={onDelete} disabled={deleteDisabled}
        title={blocked ?? "Delete this clip"} aria-label="Delete this clip"><Trash2 size={16} aria-hidden="true" /></button>
    </div>
  );
}

// A video card carries the two marks and its own delete, which is what `markBtns` plus `vmenu` give it.
export function VideoCardMarks({ videoKey, favourites, collections, busy, cloudPending, canDownload, inCollection, onFavourite, onCollect, onDownloadAll, onOpen, onUncollect, onDelete }: {
  videoKey: string;
  favourites: string[];
  collections: Collection[];
  busy?: boolean;
  cloudPending?: boolean;
  // The built-in card only offers this when the video has at least one finished clip.
  canDownload?: boolean;
  // Inside a collection the menu gains "Take out of this collection", as in `vmenu` in the built-in page.
  inCollection?: boolean;
  onFavourite?: (add: boolean) => void;
  onCollect?: (collectionId: string, add: boolean) => void;
  onDownloadAll?: () => void;
  onOpen: () => void;
  onUncollect?: () => void;
  onDelete?: () => void;
}) {
  const kept = favourites.includes(videoKey);
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuBox = useRef<HTMLDivElement>(null);

  // `if (S.vmenu && !e.target.closest(".vmenu, [data-act=vmenu]"))` in the built-in page.
  useEffect(() => {
    if (!menu) return;
    function onPointer(event: MouseEvent) {
      if (!menuBox.current?.contains(event.target as Node)) setMenu(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setMenu(false);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);
  return (
    <div className="library-save-actions">
      <Button type="button" variant="quiet" className="px-2" aria-pressed={kept} disabled={busy || cloudPending}
        aria-label={kept ? "Remove from favourites" : "Add to favourites"} title={cloudPending ? "Connecting to cloud" : kept ? "Remove from favourites" : "Add to favourites"}
        onClick={() => onFavourite?.(!kept)}>
        <Heart size={16} fill={kept ? "currentColor" : "none"} aria-hidden="true" />
      </Button>
      <div className="card-collect">
        <Button type="button" variant="quiet" className="px-2" aria-label="Add to a collection" title={cloudPending ? "Connecting to cloud" : "Add to a collection"} disabled={busy || cloudPending}
          aria-expanded={picking} onClick={() => setPicking(!picking)}>
          <Folder size={16} aria-hidden="true" />
        </Button>
        {picking && (
          <div className="card-collect-menu" role="menu">
            {collections.length ? collections.map((collection) => {
              const inside = collection.clips.includes(videoKey);
              return (
                <button key={collection.id} type="button" role="menuitem" onClick={() => { onCollect?.(collection.id, !inside); setPicking(false); }}>
                  {inside ? "Remove from" : "Add to"} {collection.name}
                </button>
              );
            }) : <p>No collections yet. Create one below.</p>}
          </div>
        )}
      </div>
      {canDownload && onDownloadAll && (
        <Button type="button" variant="quiet" className="px-2" aria-label="Download clips" title="Download clips" disabled={busy || cloudPending} onClick={onDownloadAll}>
          <Download size={16} aria-hidden="true" />
        </Button>
      )}
      <Button type="button" variant="quiet" className="px-2" aria-label="Delete this video" title={cloudPending ? "Connecting to cloud" : "Delete this video"} disabled={busy || cloudPending || !onDelete} onClick={onDelete}>
        <Trash2 size={16} aria-hidden="true" />
      </Button>
      <div className="colcard-menu" ref={menuBox}>
        <button type="button" className="vmore" aria-label="More for this video" title="More for this video"
          aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <MoreHorizontal size={16} aria-hidden="true" />
        </button>
        {menu && (
          <div className="vmenu vmenu-card" role="menu">
            <button type="button" role="menuitem" onClick={() => { setMenu(false); onOpen(); }}>
              <Film size={14} aria-hidden="true" /> Open
            </button>
            {canDownload && onDownloadAll && (
              <button type="button" role="menuitem" onClick={() => { setMenu(false); onDownloadAll(); }}>
                <Download size={14} aria-hidden="true" /> Download clips
              </button>
            )}
            {inCollection && onUncollect && (
              <button type="button" role="menuitem" onClick={() => { setMenu(false); onUncollect(); }}>
                <X size={14} aria-hidden="true" /> Take out of this collection
              </button>
            )}
            <button type="button" role="menuitem" disabled={cloudPending} title={cloudPending ? "Connecting to cloud" : undefined} onClick={() => { setMenu(false); onDelete?.(); }}>
              <Trash2 size={14} aria-hidden="true" /> Delete
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
