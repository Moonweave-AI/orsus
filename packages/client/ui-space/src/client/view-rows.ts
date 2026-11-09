/** Rows and cell values handed to a saved-view renderer. */

import type { SpaceViewRow } from './SpaceViewSlot.ts'

/**
 * Collect the rows of a database and all their descendants in tree order, so a renderer can show subtasks.
 * @param pages - active pages of the space.
 * @param databaseId - database page whose rows are collected.
 * @returns the database's rows, each followed by its descendants; pages outside the database are excluded.
 */
export function databaseRows(pages: readonly SpaceViewRow[], databaseId: string): SpaceViewRow[] {
  const children = new Map<string, SpaceViewRow[]>()
  for (const page of pages) {
    if (page.parentId === null) continue
    children.set(page.parentId, [...children.get(page.parentId) ?? [], page])
  }
  const rows: SpaceViewRow[] = []
  const visit = (parentId: string): void => {
    for (const child of children.get(parentId) ?? []) {
      rows.push(child)
      visit(child.id)
    }
  }
  visit(databaseId)
  return rows
}

/**
 * Whether a keyed renderer is registered for a view kind.
 * @param entries - registered entries of the keyed `space.view` slot.
 * @param kind - stored view kind.
 * @returns true when an entry's key is the kind.
 */
export function hasKindRenderer(entries: readonly { readonly options: { readonly key?: string } }[], kind: string): boolean {
  return entries.some(entry => entry.options.key === kind)
}

/**
 * Keep the cell values that belong to the given rows.
 * @param values - stored cell values of the whole space.
 * @param rows - rows handed to the renderer.
 * @returns the values whose page is one of the rows.
 */
export function rowValues<V extends { readonly pageId: string }>(values: readonly V[], rows: readonly SpaceViewRow[]): V[] {
  const ids = new Set(rows.map(row => row.id))
  return values.filter(value => ids.has(value.pageId))
}
