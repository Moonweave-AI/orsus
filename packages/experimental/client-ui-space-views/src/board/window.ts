/** Virtualized windowing for board columns and cards. */

/** Fixed column width in pixels. */
export const BOARD_COLUMN_WIDTH = 280
/** Default board viewport width assumed before measurement. */
export const BOARD_DEFAULT_VIEWPORT_WIDTH = 1200
/** Estimated card height in pixels. */
export const BOARD_CARD_HEIGHT = 88
/** Default column viewport height assumed before measurement. */
export const BOARD_DEFAULT_VIEWPORT_HEIGHT = 600
/** Extra columns rendered beyond the horizontal viewport. */
export const BOARD_COLUMN_OVERSCAN = 2
/** Extra cards rendered beyond the vertical viewport. */
export const BOARD_CARD_OVERSCAN = 5

/** Half-open index range of elements to render. */
export interface BoardWindow {
  readonly start: number
  readonly end: number
}

/** Card windowing result with spacer padding heights. */
export interface BoardCardWindow extends BoardWindow {
  readonly topPadding: number
  readonly bottomPadding: number
}

/**
 * Select the column range intersecting the horizontal viewport plus overscan.
 * @param count - total number of columns.
 * @param scrollLeft - horizontal scroll offset in pixels.
 * @param viewportWidth - visible viewport width in pixels; zero before measurement.
 * @returns half-open column index range to render.
 */
export function boardColumnWindow(count: number, scrollLeft: number, viewportWidth: number): BoardWindow {
  const width = viewportWidth > 0 ? viewportWidth : BOARD_DEFAULT_VIEWPORT_WIDTH
  const first = Math.floor(scrollLeft / BOARD_COLUMN_WIDTH)
  const last = Math.ceil((scrollLeft + width) / BOARD_COLUMN_WIDTH)
  return {
    start: Math.max(0, first - BOARD_COLUMN_OVERSCAN),
    end: Math.min(count, last + BOARD_COLUMN_OVERSCAN),
  }
}

/**
 * Select the card range intersecting the vertical column viewport plus overscan.
 * @param count - total number of cards in the column.
 * @param scrollTop - vertical scroll offset in pixels.
 * @param viewportHeight - visible column height in pixels; zero before measurement.
 * @returns half-open card index range and spacer paddings.
 */
export function boardCardWindow(count: number, scrollTop: number, viewportHeight: number): BoardCardWindow {
  const height = viewportHeight > 0 ? viewportHeight : BOARD_DEFAULT_VIEWPORT_HEIGHT
  const first = Math.floor(scrollTop / BOARD_CARD_HEIGHT)
  const last = Math.ceil((scrollTop + height) / BOARD_CARD_HEIGHT)
  const start = Math.max(0, first - BOARD_CARD_OVERSCAN)
  const end = Math.min(count, last + BOARD_CARD_OVERSCAN)
  return {
    start,
    end,
    topPadding: start * BOARD_CARD_HEIGHT,
    bottomPadding: Math.max(0, (count - end) * BOARD_CARD_HEIGHT),
  }
}
