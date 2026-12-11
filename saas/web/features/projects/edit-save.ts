/**
 * The save client, conflict reconciliation and draft storage (Goals.md G2.4.5, G2.4.7).
 *
 * The interesting cases are the three that are not "201":
 *
 * - **409** is not an error. It means someone else saved first, and the creator must be shown both documents so they can
 *   choose. Surfacing it as a toast loses their work with no way back.
 * - **422** means the document itself was refused. That is a bug in the editor, so the message is passed through rather
 *   than replaced with something generic.
 * - **anything else**, including a dropped connection, is retryable and must not be reported as a refusal.
 *
 * Drafts live in storage keyed by account and clip, because two accounts sharing a browser must not see each other's
 * unreleased work.
 */
import type { EditDocument } from "./edit-document.ts";

export type SaveOutcome =
  | { kind: "saved"; revision: number; document: EditDocument }
  | { kind: "conflict"; head: { revision: number; document: EditDocument } | null }
  | { kind: "refused"; message: string }
  | { kind: "failed"; message: string };

/** Classify a response. Pure, so the whole matrix is testable without a server. */
export function saveResult(status: number, body: unknown): SaveOutcome {
  const payload = (body ?? {}) as Record<string, unknown>;
  if (status === 201 || status === 200) {
    return { kind: "saved", revision: Number(payload.revision), document: payload.document as EditDocument };
  }
  if (status === 409) {
    const head = (payload.head ?? null) as { revision: number; document: EditDocument } | null;
    return { kind: "conflict", head };
  }
  if (status === 422) {
    // `detail` is sometimes a string and sometimes an object (the 409 path nests one); only a string is shown verbatim.
    const detail = typeof payload.detail === "string" ? payload.detail : "This edit could not be saved.";
    return { kind: "refused", message: detail };
  }
  return { kind: "failed", message: "Couldn't save. Check your connection and try again." };
}

type RevisionPayload = { base_revision: number; document: EditDocument };
export type RevisionWrite = { payload: string; mutationId: string };

export function prepareRevisionWrite(payload: RevisionPayload, pending?: RevisionWrite): RevisionWrite {
  const serialized = JSON.stringify(payload);
  return pending?.payload === serialized ? pending : { payload: serialized, mutationId: crypto.randomUUID() };
}

export async function putRevision(path: string, token: string, write: RevisionWrite): Promise<SaveOutcome> {
  const response = await fetch(path, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...JSON.parse(write.payload), mutation_id: write.mutationId }),
  });
  const result = saveResult(response.status, await response.json().catch(() => null));
  if (result.kind === "saved" && (!result.document?.geometry || !Number.isInteger(result.revision))) {
    return saveResult(0, null);
  }
  return result;
}

type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void;
                 removeItem(key: string): void };

export function draftKey(userId: string, clipId: string): string {
  return `xoclip.edit.draft:${userId}:${clipId}`;
}

export function writeDraft(storage: Storage, key: string, document: EditDocument, baseRevision: number): void {
  try {
    storage.setItem(key, JSON.stringify({ document, baseRevision, at: Date.now() }));
  } catch {
    // A full or blocked storage must not break editing; the draft is a convenience, not the source of truth.
  }
}

export function readDraft(storage: Storage, key: string): { document: EditDocument; baseRevision: number } | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { document?: EditDocument; baseRevision?: number };
    if (!parsed?.document || typeof parsed.baseRevision !== "number") return null;
    return { document: parsed.document, baseRevision: parsed.baseRevision };
  } catch {
    // A corrupt draft is discarded rather than crashing the editor on load.
    return null;
  }
}

export function clearDraft(storage: Storage, key: string): void {
  try { storage.removeItem(key); } catch { /* nothing to lose */ }
}
