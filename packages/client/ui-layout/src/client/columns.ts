/**
 * Normal column geometry: the right column shrinks, then loses its track,
 * before the center drops below its minimum. The sidebar never concedes here;
 * AppFrame supplies its effective preference after responsive collapse.
 */

/** Resolved widths for one frame. */
export interface Columns { sidebar: number; center: number; rightbar: number }

/** Center width protected while the normal right column is open. */
export const CENTER_MIN = 400
/** Sidebar drag clamp floor. */
export const SIDEBAR_MIN = 248
/** Sidebar drag clamp ceiling. */
export const SIDEBAR_MAX = 420
/** Sidebar width before any user drag (matches Design Lab v7 AppShell.tsx initial 284). */
export const SIDEBAR_DEFAULT = 284
/** Closed-sidebar rail: 40px controls between 8px horizontal paddings. */
export const SIDEBAR_COLLAPSED = 56
/** Lower inclusive viewport width for the Web icon rail; narrower frames use an overlay drawer. */
export const RAIL_MIN = 860
/** Viewport width below which the expanded sidebar auto-collapses (to the rail on Web 860-1023px, drawer below 860px). */
export const SIDEBAR_AUTO_COLLAPSE = 1024
/** Web switches from a narrow header to bottom tabs at this inclusive width. */
export const MOBILE_NAVIGATION_MAX = 760
/** Right column drag clamp floor. */
export const RIGHTBAR_MIN = 300
/** Maximum normal right panel width as a fraction of the frame. */
export const RIGHTBAR_MAX_RATIO = 0.7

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
 * Measure the unset right dock against the inset content area.
 * @param contentWidth - frame width after the left track and panel insets.
 * @returns default dock width before the center's minimum is enforced.
 */
export function defaultRightbarWidth(contentWidth: number): number {
  return clampWidth(contentWidth * 0.36, 360, 520)
}

/**
 * Solve the three column widths for one viewport frame.
 * @param viewport - available frame width in px.
 * @param sidebar - sidebar width preference in px (0 = closed).
 * @param rightbar - requested right panel width in px (0 = no track).
 * @param collapsedWidth - track width of the closed sidebar; the default keeps
 *   the icon rail, 0 hides the column entirely (macOS desktop).
 * @returns actual widths after shrinking or removing the right track; only
 *   without that track may the center fall below its minimum, down to zero.
 */
export function computeColumns(viewport: number, sidebar: number, rightbar: number, collapsedWidth = SIDEBAR_COLLAPSED): Columns {
  const s = sidebar === 0 ? collapsedWidth : clampWidth(sidebar, SIDEBAR_MIN, SIDEBAR_MAX)
  const available = viewport - s - CENTER_MIN
  const r = rightbar === 0 || available < RIGHTBAR_MIN
    ? 0
    : Math.min(available, clampWidth(rightbar, RIGHTBAR_MIN, viewport * RIGHTBAR_MAX_RATIO))
  return { sidebar: s, center: Math.max(0, viewport - s - r), rightbar: r }
}
