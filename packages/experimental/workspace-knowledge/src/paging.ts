/** Cursor paging shared by the kind adapters that list their rows in id order. */

import { pageAfterCursor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { EntityFilter, EntityPage, WorkspaceEntity } from '@moonweaveai/orsus-experimental-workspace-domain/types'

/**
 * One page of rows in id order, after the filter's cursor.
 * @param rows - every row the actor may read.
 * @param filter - cursor and limit; without a limit the page holds the rest.
 * @param entity - projects a row that made the page.
 * @returns the page, with a cursor while rows remain.
 */
export function pageById<Row extends { readonly id: string }>(
  rows: readonly Row[], filter: EntityFilter, entity: (row: Row) => WorkspaceEntity,
): EntityPage {
  const sorted = rows.toSorted((a, b) => a.id.localeCompare(b.id))
  return pageAfterCursor(sorted, filter, { cursorOf: row => row.id, isAfter: (row, cursor) => row.id > cursor }, entity)
}
