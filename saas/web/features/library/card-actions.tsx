"use client";

import { Download, Film, Folder, Heart, MoreHorizontal, Send, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

// The controls the built-in page draws on every card, copied from `clipHtml` and `markBtns` in
// web/dashboard.js: strip and marks are separate because a clip card shows both, a video card only the marks.
export type Collection = { id: string; name: string; clips: string[] };

export function ClipCardActions({ clipKey, favourites, collections, onDelete, onPost, onFavourite, onCollect, onUncollect, inCollection, leading, cloudPending = false, marksDisabled = cloudPending, deleteDisabled = cloudPending }: {
  clipKey: string;
  // The download link and copy button belong in the same row as the marks, as they do in the built-in clip-foot.
  leading?: ReactNode;
  cloudPending?: boolean;
  deleteDisabled?: boolean;
  marksDisabled?: boolean;
  favourites: string[];
  collections: Collection[];
  onDelete: () => void;
  onPost: () => void;
  onFavourite: (add: boolean) => void;
  onCollect: (collectionId: string, add: boolean) => void;
  onUncollect?: () => void;
  inCollection?: boolean;
}) {
  const kept = favourites.includes(clipKey);
  const [picking, setPicking] = useState(false);
  return (
    <div className="clip-actions">
      {leading}
      <fieldset className="contents" disabled={marksDisabled} title={marksDisabled && cloudPending ? "Connecting to cloud" : undefined}>
      <Button type="button" variant="quiet" className="px-2" aria-pressed={kept}
        aria-label={kept ? "Remove from favourites" : "Add to favourites"} title={marksDisabled && cloudPending ? "Connecting to cloud" : kept ? "Remove from favourites" : "Add to favourites"}
        onClick={() => onFavourite(!kept)}>
        <Heart size={15} fill={kept ? "currentColor" : "none"} aria-hidden="true" />
      </Button>
      <div className="card-collect">
        <Button type="button" variant="quiet" className="px-2" aria-label="Add to a collection" title={marksDisabled && cloudPending ? "Connecting to cloud" : "Add to a collection"}
          aria-expanded={picking} onClick={() => setPicking(!picking)}>
          <Folder size={15} aria-hidden="true" />
        </Button>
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
      </fieldset>
      <Button type="button" variant="quiet" className="px-2" disabled={deleteDisabled} aria-label="Delete this clip" title={deleteDisabled ? "Connecting to cloud" : "Delete this clip"} onClick={onDelete}>
        <Trash2 size={15} aria-hidden="true" />
      </Button>
      {inCollection && onUncollect && (
        <Button type="button" variant="quiet" className="px-2" aria-label="Take out of this collection" title="Take out of this collection" onClick={onUncollect}>
          ×
        </Button>
      )}
      <Button type="button" variant="secondary" className="px-2" disabled={cloudPending} title={cloudPending ? "Connecting to cloud" : undefined} onClick={onPost}>
        <Send size={14} aria-hidden="true" /> Post
      </Button>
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
