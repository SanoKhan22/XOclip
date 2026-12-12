/**
 * Which surface owns which clip setting.
 *
 * The editor has two columns: the tool rail (a tab per tool) and the panel underneath it, which mounts the older
 * `LocalClipControls` form. Both grew controls for the same settings, writing to DIFFERENT places:
 *
 *   rail / quick layout   -> the edit DOCUMENT (`geometry.caption_style`, `geometry.layout`)
 *   panel                 -> the flat clip fields (`clip.style`, `clip.layout`)
 *
 * The document wins on export (`saas/workers/export.py` reads `geometry.caption_style ?? settings.style`), so once a clip
 * has a saved document the panel's copy is silently overruled - the creator changes it, saves, exports, and the old value
 * comes back.
 *
 * THE IMPORTANT PART IS THAT THE TWO VIEWS DO NOT OWN THE SAME SETTINGS:
 *
 *   quick edit dialog   `QuickLayout` renders a Layout control and NO caption-style control.
 *   full editor         the Captions tab owns style; the Layout tab owns Fill.
 *
 * So "hide the panel's control" is a per-setting question per view. My first attempt collapsed it into one boolean
 * ("is an editor open") and hid the panel's caption-style control in the quick dialog too, where nothing replaced it.
 * The owner caught that, and this module exists so the rule is expressed once and correctly.
 */

/** The settings a view can own on the document. */
export type OwnedSetting = "layout" | "caption_style";

/** What a particular view provides a replacement control for. */
export type SurfaceOwnership = Partial<Record<OwnedSetting, boolean>>;

/** The quick edit dialog: `QuickLayout` supplies Layout, and nothing supplies caption style. */
export const QUICK_DIALOG: SurfaceOwnership = { layout: true, caption_style: false };

/** The full editor: the Captions tab owns style, the Layout tab owns Fill. */
export const FULL_EDITOR: SurfaceOwnership = { layout: true, caption_style: true };

/**
 * Should the panel render its own control for this setting?
 *
 * True unless the surrounding view provides a replacement. A view that owns nothing (no document, no quick layout) keeps
 * both panel controls, because the panel is then the only way to set them.
 */
export function panelShows(owned: SurfaceOwnership | undefined, setting: OwnedSetting): boolean {
  return !(owned?.[setting] === true);
}
