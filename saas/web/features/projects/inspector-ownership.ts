/**
 * Which surface owns which clip setting.
 *
 * The editor has two columns: the tool rail (a tab per tool) and the panel underneath it, which mounts the older
 * `LocalClipControls` form. Both grew controls for the same settings, and they write to DIFFERENT places:
 *
 *   rail   "Style"          -> the edit DOCUMENT (`geometry.caption_style`)
 *   panel  "Caption style"  -> the flat clip field (`clip.style`)
 *
 * The document wins on export: `saas/workers/export.py` reads
 * `geometry.caption_style ?? settings.style`. So once a clip has a saved document, the panel's dropdown is dead - the
 * creator changes it, saves, exports, and the old style comes back. That is the "caption style does not work" report, and
 * it is the same shape as the layout duplication that `layoutViaEdit` already fixed for Layout.
 *
 * The rule is therefore: when the editor's rail owns a setting, the panel must not offer a second control for it. This
 * module is the single place that rule lives, so a new tool cannot quietly reintroduce a duplicate by forgetting a flag.
 */

/** The settings that the editor's rail can edit on the document. */
export type RailedSetting = "layout" | "caption_style";

/** Settings whose editor rail is open on this clip, and which the panel must therefore not duplicate. */
export function panelMustSkip(hasEditor: boolean): ReadonlySet<RailedSetting> {
  // No document editor means no rail: the panel is the only way to set these, so it keeps them.
  if (!hasEditor) return new Set<RailedSetting>();
  return new Set<RailedSetting>(["layout", "caption_style"]);
}

/** Should the panel render its own control for this setting? */
export function panelShows(hasEditor: boolean, setting: RailedSetting): boolean {
  return !panelMustSkip(hasEditor).has(setting);
}
