"use client";

import { Download, Folder, Heart, Send, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

// The controls the built-in page draws on every card, copied from `clipHtml` and `markBtns` in
// web/dashboard.js: strip and marks are separate because a clip card shows both, a video card only the marks.
export type Collection = { id: string; name: string; clips: string[] };

export function ClipCardActions({ clipKey, favourites, collections, onDelete, onPost, onFavourite, onCollect, onUncollect, inCollection, leading }: {
  clipKey: string;
  // The download link and copy button belong in the same row as the marks, as they do in the built-in clip-foot.
  leading?: ReactNode;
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
      <Button type="button" variant="quiet" className="px-2" aria-pressed={kept}
        aria-label={kept ? "Remove from favourites" : "Add to favourites"} title={kept ? "Remove from favourites" : "Add to favourites"}
        onClick={() => onFavourite(!kept)}>
        <Heart size={15} fill={kept ? "currentColor" : "none"} aria-hidden="true" />
      </Button>
      <div className="card-collect">
        <Button type="button" variant="quiet" className="px-2" aria-label="Add to a collection" title="Add to a collection"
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
      <Button type="button" variant="quiet" className="px-2" aria-label="Delete this clip" title="Delete this clip" onClick={onDelete}>
        <Trash2 size={15} aria-hidden="true" />
      </Button>
      {inCollection && onUncollect && (
        <Button type="button" variant="quiet" className="px-2" aria-label="Take out of this collection" title="Take out of this collection" onClick={onUncollect}>
          ×
        </Button>
      )}
      <Button type="button" variant="secondary" className="px-2" onClick={onPost}>
        <Send size={14} aria-hidden="true" /> Post
      </Button>
    </div>
  );
}

// A video card carries the two marks and its own delete, which is what `markBtns` plus `vmenu` give it.
export function VideoCardMarks({ videoKey, favourites, collections, busy, canDownload, onFavourite, onCollect, onDownloadAll, onDelete }: {
  videoKey: string;
  favourites: string[];
  collections: Collection[];
  busy?: boolean;
  // The built-in card only offers this when the video has at least one finished clip.
  canDownload?: boolean;
  onFavourite: (add: boolean) => void;
  onCollect: (collectionId: string, add: boolean) => void;
  onDownloadAll?: () => void;
  onDelete: () => void;
}) {
  const kept = favourites.includes(videoKey);
  const [picking, setPicking] = useState(false);
  return (
    <div className="library-save-actions">
      <Button type="button" variant="quiet" className="px-2" aria-pressed={kept} disabled={busy}
        aria-label={kept ? "Remove from favourites" : "Add to favourites"} title={kept ? "Remove from favourites" : "Add to favourites"}
        onClick={() => onFavourite(!kept)}>
        <Heart size={16} fill={kept ? "currentColor" : "none"} aria-hidden="true" />
      </Button>
      <div className="card-collect">
        <Button type="button" variant="quiet" className="px-2" aria-label="Add to a collection" title="Add to a collection" disabled={busy}
          aria-expanded={picking} onClick={() => setPicking(!picking)}>
          <Folder size={16} aria-hidden="true" />
        </Button>
        {picking && (
          <div className="card-collect-menu" role="menu">
            {collections.length ? collections.map((collection) => {
              const inside = collection.clips.includes(videoKey);
              return (
                <button key={collection.id} type="button" role="menuitem" onClick={() => { onCollect(collection.id, !inside); setPicking(false); }}>
                  {inside ? "Remove from" : "Add to"} {collection.name}
                </button>
              );
            }) : <p>No collections yet. Create one below.</p>}
          </div>
        )}
      </div>
      {canDownload && onDownloadAll && (
        <Button type="button" variant="quiet" className="px-2" aria-label="Download clips" title="Download clips" disabled={busy} onClick={onDownloadAll}>
          <Download size={16} aria-hidden="true" />
        </Button>
      )}
      <Button type="button" variant="quiet" className="px-2" aria-label="Delete this video" title="Delete this video" disabled={busy} onClick={onDelete}>
        <Trash2 size={16} aria-hidden="true" />
      </Button>
    </div>
  );
}
