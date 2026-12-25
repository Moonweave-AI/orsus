/**
 * Cursor paging for kind adapters that hold their rows sorted.
 * @module @moonweaveai/orsus-experimental-workspace-domain/cursor-page
 */

import type { EntityFilter, EntityPage, WorkspaceEntity } from './types.ts'

/** How one kind orders its rows. */
export interface CursorOrder<Row> {
  /** The cursor naming a row's position. */
  readonly cursorOf: (row: Row) => string
  /** Whether a row follows the position a cursor names; the row at that position may be gone. */
  readonly isAfter: (row: Row, cursor: string) => boolean
}

/**
 * One page of sorted rows after the filter's cursor.
 * @param rows - every row the actor may read, in the kind's order.
 * @param filter - cursor and limit; without a limit the page holds the rest.
 * @param order - the kind's cursor of a row and its position test.
 * @param entity - projects a row that made the page.
 * @returns the page, with a cursor while rows remain.
 */
export function pageAfterCursor<Row>(
  rows: readonly Row[], filter: EntityFilter, order: CursorOrder<Row>, entity: (row: Row) => WorkspaceEntity,
): EntityPage {
  const after = filter.cursor
  const rest = after === undefined ? rows : rows.filter(row => order.isAfter(row, after))
  const page = rest.slice(0, filter.limit ?? rest.length)
  const last = page.at(-1)
  return { items: page.map(entity), nextCursor: last !== undefined && page.length < rest.length ? order.cursorOf(last) : null }
}
