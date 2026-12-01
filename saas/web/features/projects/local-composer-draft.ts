import type { LinkPreview } from "./local-link-preview";

export type LinkAttachment = { url: string; preview?: LinkPreview; error?: string; sending?: boolean };
export type Attachment = { file: File; progress?: number; error?: string };

type Note = { text: string; error: boolean };
type Draft = {
  files: Attachment[];
  links: LinkAttachment[];
  sending: boolean;
  queueing: boolean;
  feedback?: Note;
};
export type ComposerScope = "home" | "videos";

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

// A draft stays in this browser tab as the creator moves between pages.
export const composerDrafts = { home: createDraft(), videos: createDraft() };
