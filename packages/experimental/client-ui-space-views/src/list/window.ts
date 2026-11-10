/** Fixed-height row windowing for the list. */

/** Height in pixels of every list line. */
export const LIST_ROW_HEIGHT = 40
/** Viewport height assumed until the scroll container reports a size. */
export const LIST_DEFAULT_VIEWPORT = 600
/** Lines rendered beyond each edge of the viewport. */
export const LIST_OVERSCAN = 8

/** Half-open index range of the lines to render. */
export interface ListWindow {
  readonly start: number
  readonly end: number
}

/**
 * Select the lines intersecting the viewport plus the overscan.
 * @param count - number of lines in the list.
 * @param scrollTop - scroll offset of the list body in pixels.
 * @param viewport - visible height in pixels; zero before the first measurement.
 * @returns the index range to render, clamped to the list.
 */
export function listWindow(count: number, scrollTop: number, viewport: number): ListWindow {
  const height = viewport > 0 ? viewport : LIST_DEFAULT_VIEWPORT
  const first = Math.floor(scrollTop / LIST_ROW_HEIGHT)
  const last = Math.ceil((scrollTop + height) / LIST_ROW_HEIGHT)
  return { start: Math.max(0, first - LIST_OVERSCAN), end: Math.min(count, last + LIST_OVERSCAN) }
}
