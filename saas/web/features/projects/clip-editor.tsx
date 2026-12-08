"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Redo2, Save, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditStore, type EditDocument, type EditState } from "./edit-document";
import { readDraft, writeDraft, clearDraft, draftKey, saveResult } from "./edit-save";
import { trim, setHidden, correctWord, setCaptionStyle, setCrop } from "./edit-operations";

/**
 * The clip editor (Goals.md G2.4).
 *
 * Saving here renders nothing. That is the whole point: before this, any change to a clip went through the remake
 * endpoint and cost a Modal render. Export is the only thing that should ever render, and it lives in G3.
 */

type Word = { id: string; w: string; s: number; e: number };

const STATE_LABEL: Record<EditState, string> = {
  clean: "Saved",
  dirty: "Unsaved changes",
  saving: "Saving…",
  saved: "Saved",
  conflict: "Someone else saved this clip",
};

export function ClipEditor({ endpoint, token, jobId, clipId, userId, words }: {
  endpoint: string; token: string; jobId: string; clipId: string; userId: string; words: Word[];
}) {
  const [store, setStore] = useState<EditStore | null>(null);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [hiddenOnly, setHiddenOnly] = useState(false);
  const draft = useRef(draftKey(userId, clipId));

  const path = `/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/edit`;

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const response = await fetch(`${endpoint}${path}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      if (!response.ok) throw new Error("load");
      const head = await response.json();
      // A draft is only offered when it was made against the revision we just loaded; otherwise it would silently
      // overwrite someone else's save the moment it is restored.
      const saved = readDraft(window.sessionStorage, draft.current);
      const base = saved && saved.baseRevision === head.revision ? saved : null;
      const next = new EditStore((base?.document ?? head.document) as EditDocument, head.revision);
      setStore(next);
      setError("");
    } catch {
      setLoadError(true);
    }
  }, [endpoint, path, token]);

  useEffect(() => { void load(); }, [load]);

  // Changes are mirrored to the draft so a closed tab does not discard work (G2.4.7).
  useEffect(() => {
    if (!store) return;
    if (store.dirty) writeDraft(window.sessionStorage, draft.current, store.document, store.revision);
  }, [store]);

  if (loadError) {
    return <div><p role="alert">Couldn’t load this clip’s edit.</p>
      <Button type="button" className="mt-2" onClick={() => void load()}>Try again</Button></div>;
  }
  if (!store) return <p role="status">Loading the edit…</p>;

  function update(change: (document: EditDocument) => EditDocument) {
    const next = change(store!.document);
    const copy = new EditStore(next, store!.revision);
    // Rebuild through the store so history stays authoritative rather than being edited around.
    store!.apply(next);
    setStore(Object.assign(copy, store));
  }

  async function save() {
    const current = store!;
    current.markSaving();
    setStore(current);
    setError("");
    try {
      const response = await fetch(`${endpoint}${path}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ base_revision: current.revision, mutation_id: crypto.randomUUID(),
          document: current.document }),
      });
      const body = await response.json().catch(() => null);
      const outcome = saveResult(response.status, body);
      if (outcome.kind === "saved") {
        current.markSaved(outcome.revision, outcome.document);
        clearDraft(window.sessionStorage, draft.current);
      } else if (outcome.kind === "conflict") {
        current.markConflict(outcome.head ?? { revision: current.revision, document: current.document });
      } else {
        setError(outcome.message);
      }
    } catch {
      setError("Couldn’t save. Check your connection and try again.");
    }
    setStore(current);
  }

  async function reloadHead() {
    clearDraft(window.sessionStorage, draft.current);
    await load();
  }

  const segment = store.document.segments[0];
  const visible = words.filter((word) => !hiddenOnly || store.document.captions.hidden.includes(word.id));

  return (
    <section className="clip-editor" aria-label="Edit clip">
      <div className="clip-editor-bar">
        <span role="status" className={`clip-editor-state clip-editor-state--${store.state}`}>
          {store.state === "saving" && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
          {STATE_LABEL[store.state]}
        </span>
        <Button type="button" variant="quiet" className="px-2" disabled={!store.canUndo}
          onClick={() => { store.undo(); setStore(Object.assign(new EditStore(store.document, store.revision), store)); }}
          aria-label="Undo"><Undo2 size={15} aria-hidden="true" /></Button>
        <Button type="button" variant="quiet" className="px-2" disabled={!store.canRedo}
          onClick={() => { store.redo(); setStore(Object.assign(new EditStore(store.document, store.revision), store)); }}
          aria-label="Redo"><Redo2 size={15} aria-hidden="true" /></Button>
        <Button type="button" className="px-2" disabled={store.state === "saving" || !store.dirty}
          onClick={() => void save()}><Save size={15} aria-hidden="true" /> Save</Button>
      </div>

      {store.state === "conflict" && (
        <div className="storage-note" role="alert">
          <p>Another tab or person saved this clip first. Nothing has been overwritten.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" onClick={() => { store.resolveKeepingMine(); setStore(Object.assign(new EditStore(store.document, store.revision), store)); }}>
              Keep my changes
            </Button>
            <Button type="button" variant="secondary" onClick={() => void reloadHead()}>Use theirs</Button>
          </div>
        </div>
      )}

      {error && <p role="alert">{error}</p>}

      {segment && (
        <div className="clip-edit-pair">
          <label>Start (seconds)
            <input type="number" step="0.01" min="0" value={(segment.source_start_us / 1_000_000).toFixed(2)}
              onChange={(event) => {
                const start = Math.round(event.currentTarget.valueAsNumber * 1_000_000);
                try { update((document) => trim(document, start, segment.source_end_us)); setError(""); }
                catch (failure) { setError(failure instanceof Error ? failure.message : "That trim isn’t valid."); }
              }} />
          </label>
          <label>End (seconds)
            <input type="number" step="0.01" min="0" value={(segment.source_end_us / 1_000_000).toFixed(2)}
              onChange={(event) => {
                const end = Math.round(event.currentTarget.valueAsNumber * 1_000_000);
                try { update((document) => trim(document, segment.source_start_us, end)); setError(""); }
                catch (failure) { setError(failure instanceof Error ? failure.message : "That trim isn’t valid."); }
              }} />
          </label>
        </div>
      )}

      <label className="clip-option-check">
        <input type="checkbox" checked={hiddenOnly} onChange={(event) => setHiddenOnly(event.target.checked)} />
        Filter hidden words
      </label>

      <ul className="clip-editor-words">
        {visible.map((word) => {
          const hidden = store.document.captions.hidden.includes(word.id);
          const text = store.document.captions.text[word.id] ?? word.w;
          return (
            <li key={word.id} className={hidden ? "clip-editor-word is-hidden" : "clip-editor-word"}>
              <button type="button" aria-pressed={hidden} title={hidden ? "Show in captions" : "Hide from captions"}
                onClick={() => update((document) => setHidden(document, word.id, !hidden))}>{text}</button>
              <input aria-label={`Correct “${word.w}”`} defaultValue={text} key={text}
                onBlur={(event) => update((document) => correctWord(document, word.id, event.currentTarget.value))} />
              <span className="sub">{word.s.toFixed(2)}s</span>
            </li>
          );
        })}
      </ul>

      <div className="clip-edit-pair">
        <label>Caption style
          <input defaultValue={(store.document.geometry.caption_style as string) ?? ""} key={String(store.document.geometry.caption_style)}
            onBlur={(event) => update((document) => setCaptionStyle(document, event.currentTarget.value))} />
        </label>
        <Button type="button" variant="secondary" className="px-2" onClick={() => {
          try { update((document) => setCrop(document, { x: 0, y: 0, w: 0.8, h: 1 })); setError(""); }
          catch (failure) { setError(failure instanceof Error ? failure.message : "That crop isn’t valid."); }
        }}>Crop to 80%</Button>
      </div>
    </section>
  );
}
