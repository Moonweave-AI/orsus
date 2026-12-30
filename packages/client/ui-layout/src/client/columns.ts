/**
 * Normal column geometry: the right column shrinks, then loses its track,
 * before the center drops below its minimum. The sidebar never concedes here;
 * AppFrame supplies its effective preference after responsive collapse.
 */

/** Resolved widths for one frame. `rightbar` is the panel's own width, without the frame inset beside it. */
export interface Columns { sidebar: number; center: number; rightbar: number }

/** Session width protected while the right panel is open beside it. */
export const CENTER_MIN = 388
/** Sidebar drag clamp floor. */
export const SIDEBAR_MIN = 248
/** Sidebar drag clamp ceiling. */
export const SIDEBAR_MAX = 420
/** Sidebar width before any user drag. */
export const SIDEBAR_DEFAULT = 284
/** Closed-sidebar rail: 40px controls between 8px horizontal paddings. */
export const SIDEBAR_COLLAPSED = 56
/** Overlay drawer width cap. */
export const DRAWER_WIDTH = 320
/** Viewport width the overlay drawer always leaves uncovered. */
export const DRAWER_GUTTER = 40
/** Lower inclusive viewport width for the Web icon rail; narrower frames use an overlay drawer. */
export const RAIL_MIN = 860
/**
 * Viewport width below which the expanded sidebar auto-collapses (to the rail on Web 860-1023px, where expanding
 * opens the drawer; drawer below 860px).
 */
export const SIDEBAR_AUTO_COLLAPSE = 1024
/** Frame inset beside the Session column and the right panel. */
export const SESSION_INSET = 8
/** Right panel width fallback when viewport width is unavailable. */
export const RIGHTBAR_DEFAULT = 408
/** Right panel drag clamp floor. */
export const RIGHTBAR_MIN = 320
/** Right panel drag clamp ceiling floor. */
export const RIGHTBAR_MAX = 1200

/**
 * Compute the dynamic right panel width ceiling for a viewport.
 * @param viewport - available frame width in px.
 * @returns the upper clamp bound, at least {@link RIGHTBAR_MAX} and 60% of the viewport.
 */
export function rightbarMax(viewport: number): number {
  return Math.max(RIGHTBAR_MAX, Math.round(viewport * 0.6))
}

/**
 * Compute the default right panel width (3/7 of the viewport) clamped to the valid range.
 * @param viewport - available frame width in px.
 * @returns the default right panel width in px.
 */
export function defaultRightbarWidth(viewport: number): number {
  return clampWidth((viewport * 3) / 7, RIGHTBAR_MIN, rightbarMax(viewport))
}

/**
 * Clamp a panel width into its contract range.
 * @param px - requested width.
 * @param min - range lower bound.
 * @param max - range upper bound.
 * @returns the clamped width.
 */
export function clampWidth(px: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(px)))
}

/**
 * Solve the three column widths for one viewport frame.
 * @param viewport - available frame width in px.
 * @param sidebar - sidebar width preference in px (0 = closed).
 * @param rightbar - requested right panel width in px (0 = no track).
 * @param collapsedWidth - track width of the closed sidebar; the default keeps
 *   the icon rail, 0 hides the column entirely (macOS desktop).
 * @param leadingInset - space between the left track and the Session column.
 * @param trailingInset - space between the final visible column and the window edge.
 * @returns actual widths after shrinking or removing the right track; only
 *   without that track may the center fall below its minimum, down to zero.
 */
export function computeColumns(
  viewport: number,
  sidebar: number,
  rightbar: number,
  collapsedWidth = SIDEBAR_COLLAPSED,
  leadingInset = 0,
  trailingInset = SESSION_INSET,
): Columns {
  const s = sidebar === 0 ? collapsedWidth : clampWidth(sidebar, SIDEBAR_MIN, SIDEBAR_MAX)
  const available = viewport - s - leadingInset - CENTER_MIN - trailingInset
  const r = rightbar === 0 || available < RIGHTBAR_MIN
    ? 0
    : Math.min(available, clampWidth(rightbar, RIGHTBAR_MIN, rightbarMax(viewport)))
  return { sidebar: s, center: Math.max(0, viewport - s - (r === 0 ? 0 : r + trailingInset)), rightbar: r }
}
