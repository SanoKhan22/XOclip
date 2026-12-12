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
export type OwnedSetting = "layout" | "caption_style" | "hook" | "facecam";

/** What a particular view provides a replacement control for. */
export type SurfaceOwnership = Partial<Record<OwnedSetting, boolean>>;

/**
 * The quick edit dialog: `QuickLayout` supplies BOTH.
 *
 * Caption style was missing from this map at first, because `QuickLayout` really did not have one - and the panel's
 * control, the only one, wrote the flat remake field that the render ignores. The fix was to move the control into
 * `QuickLayout` (which owns the document) rather than to keep a second writer. Now both settings are owned here.
 */
export const QUICK_DIALOG: SurfaceOwnership = {
  layout: true, caption_style: true, hook: true,
  // NOT owned anywhere else. The panel is the only place that offers the webcam arrangement, corner, panel side and ratio,
  // and it was hidden because this map decided "the surface owns the layout" also meant "the surface owns the webcam" -
  // so with the gameplay layout selected there were six facecam controls in the DOM and none of them visible.
  facecam: false,
};

/**
 * Both surfaces now own caption style, so the panel never renders it.
 *
 * It kept one in the quick dialog after the previous change, because nothing else offered the control - but that control
 * wrote the flat remake field, which the render ignores. Owning the setting in `QuickLayout` fixed the writer; the
 * panel's copy has no legitimate view left to appear in.
 */
export const PANEL_NEVER_OWNS: OwnedSetting = "caption_style";

/**
 * The same rule now applies to the hook.
 *
 * The panel's "Big text" input posted the FLAT remake payload, which the renderer uses only as a fallback - and the
 * DOCUMENT now wins. Two writers for one setting is how the caption-style duplicate drifted, and leaving this one in place
 * gave the dialog two `input[name="hook"]` elements whose values could disagree.
 */

/** The full editor: the Captions tab owns style, the Layout tab owns Fill. */
export const FULL_EDITOR: SurfaceOwnership = {
  layout: true, caption_style: true, hook: true,
  // The editor rail has no facecam control (verified live: it offers Aspect, Quality and Fill only), so the panel keeps it.
  facecam: false,
};

/**
 * Should the panel render its own control for this setting?
 *
 * True unless the surrounding view provides a replacement. A view that owns nothing (no document, no quick layout) keeps
 * both panel controls, because the panel is then the only way to set them.
 */
export function panelShows(owned: SurfaceOwnership | undefined, setting: OwnedSetting): boolean {
  return !(owned?.[setting] === true);
}
