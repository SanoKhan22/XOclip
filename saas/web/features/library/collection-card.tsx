"use client";

import { Folder, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

// `colCard` in web/dashboard.js:1620. The card opens on its picture and carries the same three-item menu:
// Open, Rename and Delete.
export function CollectionCard({ name, saved, pictures, onOpen, onRename, onDelete }: {
  name: string;
  saved: string;
  pictures: string[];
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  // The built-in closes its menu on a click anywhere else and on Escape.
  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <article className="colcard">
      <button className="colshot" type="button" aria-label={`Open ${name}`} onClick={onOpen}>
        {pictures.length
          ? pictures.map((src) => <img key={src} src={src} alt="" loading="lazy" />)
          : <span className="noimg"><Folder size={22} aria-hidden="true" /></span>}
      </button>
      <div className="vfoot">
        <div className="vtx">
          <b>{name}</b>
          <span>{saved}</span>
        </div>
        <div className="colcard-menu" ref={menu}>
          <Button type="button" variant="quiet" className="px-2" aria-label="More for this collection"
            aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
            <MoreHorizontal size={16} aria-hidden="true" />
          </Button>
          {open && (
            <div className="vmenu vmenu-card" role="menu">
              <button type="button" role="menuitem" onClick={() => { setOpen(false); onOpen(); }}>
                <Folder size={14} aria-hidden="true" /> Open
              </button>
              <button type="button" role="menuitem" onClick={() => { setOpen(false); onRename(); }}>
                <Pencil size={14} aria-hidden="true" /> Rename
              </button>
              <button type="button" role="menuitem" onClick={() => { setOpen(false); onDelete(); }}>
                <Trash2 size={14} aria-hidden="true" /> Delete
              </button>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

// The built-in's rename dialog: a single name field, pre-filled and selected, saving only a real change.
export function RenameCollectionDialog({ name, onSave, onClose }: {
  name: string;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(name);
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
    // `setTimeout(() => $("#colname")?.select(), 50)` in the built-in: the whole name is ready to replace.
    const timer = window.setTimeout(() => field.current?.select(), 50);
    return () => window.clearTimeout(timer);
  }, []);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const next = value.trim();
    // Nothing typed, or the same name, closes without a request — the built-in returns early here.
    if (!next || next === name) { onClose(); return; }
    onSave(next);
  }

  return (
    <dialog ref={dialog} className="collection-dialog" aria-labelledby="rename-collection-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <form onSubmit={submit}>
        <h2 id="rename-collection-title">Rename collection</h2>
        <label>Name<input ref={field} maxLength={60} value={value} onChange={(event) => setValue(event.target.value)} /></label>
        <div className="dialog-foot">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit">Save</Button>
        </div>
      </form>
    </dialog>
  );
}

// The built-in's delete confirmation, with its exact wording: the contents are not deleted.
export function DeleteCollectionDialog({ name, onConfirm, onClose }: {
  name: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="collection-dialog" aria-labelledby="delete-collection-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <form onSubmit={(event) => { event.preventDefault(); onConfirm(); }}>
        <h2 id="delete-collection-title">Delete this collection?</h2>
        <p>“{name}” is removed. The videos and clips in it are not deleted.</p>
        <div className="dialog-foot">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" className="account-danger">Delete</Button>
        </div>
      </form>
    </dialog>
  );
}
