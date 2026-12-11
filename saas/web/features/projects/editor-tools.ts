/**
 * The inspector's tabs (Goals.md 4.5.01).
 *
 * The rail used to show every control at once: captions, layout, text, audio, in one column above the transcript. The owner's
 * report was that "not all the things are visible, not all the options are visible, and the options are like some are very
 * big and it doesn't make sense" - which is what a single undivided column does once it holds five unrelated tools.
 *
 * This is the model, not the markup: which tools exist, what each is called, and which one is open. Keeping it here means the
 * tab list can be tested without a browser, and the panel can be checked to render exactly one tool.
 */
export type ToolKey = "captions" | "text" | "layout" | "audio";

export type Tool = {
  key: ToolKey;
  label: string;
  /** What the tab does, for a screen reader and a tooltip. */
  hint: string;
};

/**
 * Every tool the editor actually has.
 *
 * There is deliberately no "Brand", "B-roll", "Transitions" or "Graphics" tab. The reference has all four; we have none of
 * them, and a tab that opens onto nothing is worse than a tab that is absent, because it promises a feature and then wastes
 * the click.
 */
export const TOOLS: readonly Tool[] = [
  { key: "captions", label: "Captions", hint: "Style and per-word edits" },
  { key: "text", label: "Text", hint: "The title card on the video" },
  { key: "layout", label: "Layout", hint: "Fill, fit and crop" },
  { key: "audio", label: "Audio", hint: "Fades and level" },
] as const;

export const DEFAULT_TOOL: ToolKey = "captions";

/** Which tool a tab key selects, falling back rather than rendering nothing when a stored value is stale. */
export function toolOf(key: string | null | undefined): Tool {
  return TOOLS.find((tool) => tool.key === key) ?? TOOLS.find((tool) => tool.key === DEFAULT_TOOL)!;
}
