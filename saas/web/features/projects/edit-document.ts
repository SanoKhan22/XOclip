/**
 * The client-side edit document (Goals.md G2.4.1).
 *
 * Holds the document in memory, tracks whether it differs from what was saved, and keeps undo/redo. It performs no I/O:
 * the save is an explicit act elsewhere, which is what stops every keystroke becoming a render.
 *
 * Undo stores previous documents rather than inverse operations. Inverting operations is where editors grow bugs that
 * only appear after one particular sequence of edits; snapshotting is memory-cheap at this size and cannot drift.
 */

/** The four states the UI must show distinctly (G2.4.5). */
export type EditState = "clean" | "dirty" | "saving" | "saved" | "conflict";

export type EditDocument = {
  schema_version: number;
  segments: { source_start_us: number; source_end_us: number; output_start_us: number }[];
  captions: { hidden: string[]; text: Record<string, string> };
  geometry: Record<string, unknown>;
  audio: Record<string, unknown>;
  overlay: unknown;
  source: Record<string, unknown>;
  /** Split points in the OUTPUT timeline, microseconds, ascending. Purely a marking: they change nothing that plays. */
  marks?: number[];
  /**
   * The clip's heading. Added because it used to live only on `clip_artifacts.hook`, so any change in an editor switched the
   * preview to the canvas - which draws the document - and the heading vanished. Optional: documents saved before the
   * field existed have none, which is why the readers tolerate its absence.
   */
  hook?: { kind: "text"; text: string } | null;
};

export type Revision = { revision: number; document: EditDocument };

const DEFAULT_LIMIT = 100;

function clone<T>(value: T): T {
  // A structural copy, so a caller cannot mutate history through a retained reference.
  return JSON.parse(JSON.stringify(value)) as T;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class EditStore {
  private current: EditDocument;
  private savedDocument: EditDocument;
  private undoStack: EditDocument[] = [];
  private redoStack: EditDocument[] = [];
  private stateValue: EditState = "clean";
  private revisionValue: number;
  private headValue: { revision: number; document: EditDocument } | null = null;
  private readonly limit: number;

  constructor(document: EditDocument, revision: number, options?: { limit?: number }) {
    this.current = clone(document);
    this.savedDocument = clone(document);
    this.revisionValue = revision;
    this.limit = options?.limit ?? DEFAULT_LIMIT;
  }

  get document(): EditDocument { return this.current; }
  get revision(): number { return this.revisionValue; }
  get state(): EditState { return this.stateValue; }
  get dirty(): boolean { return !same(this.current, this.savedDocument); }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  get undoDepth(): number { return this.undoStack.length; }
  get head(): { revision: number; document: EditDocument } | null { return this.headValue; }

  /** Apply a change to the document. A no-op change is not recorded, so undo never appears to do nothing. */
  apply(patch: Partial<EditDocument>): void {
    const next = deepMerge(this.current, patch);
    if (same(next, this.current)) return;
    this.undoStack.push(clone(this.current));
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.current = next;
    // A new edit abandons the redo branch: keeping it would let an abandoned line of editing reappear.
    this.redoStack = [];
    this.stateValue = this.dirty ? "dirty" : "clean";
  }

  undo(): void {
    const previous = this.undoStack.pop();
    if (previous === undefined) return;
    this.redoStack.push(clone(this.current));
    this.current = previous;
    this.stateValue = this.dirty ? "dirty" : "clean";
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(clone(this.current));
    this.current = next;
    this.stateValue = this.dirty ? "dirty" : "clean";
  }

  markSaving(): void { this.stateValue = "saving"; }

  /** The server accepted the document. History is deliberately kept, so undo past a save still works. */
  markSaved(revision: number, document: EditDocument): void {
    this.savedDocument = clone(document);
    this.current = clone(document);
    this.revisionValue = revision;
    this.headValue = null;
    this.stateValue = this.dirty ? "dirty" : "clean";
    // `saved` is the transient acknowledgment the UI shows; anything still differing is dirty again.
    if (!this.dirty) this.stateValue = "saved";
  }

  markConflict(head: { revision: number; document: EditDocument }): void {
    this.headValue = head;
    this.stateValue = "conflict";
  }

  /** Keep the creator's work and rebase it on top of the revision that beat them. */
  resolveKeepingMine(): void {
    if (this.headValue !== null) this.revisionValue = this.headValue.revision;
    this.headValue = null;
    this.stateValue = "dirty";
  }

  /** Discard the creator's work and adopt what the server has. */
  resolveTakingTheirs(): void {
    if (this.headValue !== null) {
      this.current = clone(this.headValue.document);
      this.savedDocument = clone(this.headValue.document);
      this.revisionValue = this.headValue.revision;
      this.undoStack = [];
      this.redoStack = [];
    }
    this.headValue = null;
    this.stateValue = "clean";
  }
}

function deepMerge<T>(base: T, patch: Partial<T>): T {
  const out = clone(base) as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value !== null && typeof value === "object" && !Array.isArray(value)
        && typeof out[key] === "object" && out[key] !== null && !Array.isArray(out[key])) {
      out[key] = deepMerge(out[key], value as Record<string, unknown>);
    } else {
      out[key] = clone(value);
    }
  }
  return out as T;
}

export function _resetStoreForTests(): void { /* stores are constructed per test */ }
