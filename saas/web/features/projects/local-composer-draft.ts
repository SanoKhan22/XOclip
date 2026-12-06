import type { LinkPreview } from "./local-link-preview";

// `reason` is the server's typed refusal code (Goals.md G1.1). The sentence is still shown, but a caller
// can now choose a different remedy for "connect a channel" than for "that range is too long".
export type LinkAttachment = { url: string; preview?: LinkPreview; error?: string; reason?: string; sending?: boolean };
// `rejected` marks a file that cannot be used at all (too short, unreadable). It stays visible so the person can
// see what was refused and why, but it never counts toward the batch and cannot be submitted.
export type Attachment = { file: File; progress?: number; error?: string; rejected?: boolean };

type Note = { text: string; error: boolean };
type Draft = {
  files: Attachment[];
  links: LinkAttachment[];
  sending: boolean;
  queueing: boolean;
  feedback?: Note;
};

// Home, All videos and every creator keep their own attachments, so a link typed for one creator never
// shows up under another. Same rule as the built-in composer, which keys its drafts by creator.
export type ComposerScope = "home" | "videos" | `creator:${string}` | `hosted:${string}`;

const empty: Draft = { files: [], links: [], sending: false, queueing: false };

function createDraft() {
  let snapshot = empty;
  const listeners = new Set<() => void>();
  function update<K extends keyof Draft>(key: K, value: Draft[K] | ((old: Draft[K]) => Draft[K])) {
    snapshot = { ...snapshot, [key]: typeof value === "function" ? value(snapshot[key]) : value };
    for (const listener of listeners) listener();
  }

  return {
    tasks: new Map<string, Promise<LinkAttachment>>(),
    busy: false,
    snapshot: () => snapshot,
    serverSnapshot: () => empty,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setFiles: (value: Attachment[] | ((old: Attachment[]) => Attachment[])) => update("files", value),
    setLinks: (value: LinkAttachment[] | ((old: LinkAttachment[]) => LinkAttachment[])) => update("links", value),
    setSending: (value: boolean) => update("sending", value),
    setQueueing: (value: boolean) => update("queueing", value),
    setFeedback: (value: Note | undefined) => update("feedback", value),
  };
}

export type ComposerDraft = ReturnType<typeof createDraft>;

// A draft stays in this browser tab as the creator moves between pages. Drafts are created on first use and
// then kept, so navigating away and back finds the same attachments still attached.
const drafts = new Map<ComposerScope, ComposerDraft>();

export function draftFor(scope: ComposerScope): ComposerDraft {
  let draft = drafts.get(scope);
  if (!draft) { draft = createDraft(); drafts.set(scope, draft); }
  return draft;
}

export function creatorScope(id: string): ComposerScope {
  return `creator:${id}`;
}
