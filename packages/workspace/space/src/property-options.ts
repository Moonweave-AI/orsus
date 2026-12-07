/**
 * Select-property options such as task labels. A `select` value is an option id and a `multi-select` value is a JSON
 * list of option ids, so renaming an option never rewrites rows while merging or deleting one does.
 * @module @moonweaveai/cantilune-space/src/property-options
 */

import { z } from 'zod'
import { parseFilterSpec, type FilterSpec } from './view-config.ts'
import type { ViewRecord } from './spec.ts'

const idList = z.array(z.string().min(1))

/**
 * Read the option ids a stored select value names.
 * @param type - `select` or `multi-select`.
 * @param text - stored value; empty means no option.
 * @returns ids in stored order; a `multi-select` value that is not a JSON list of ids reads as empty.
 */
export function optionIdsOf(type: 'select' | 'multi-select', text: string): readonly string[] {
  if (text === '') return []
  if (type === 'select') return [text]
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (_notJson) {
    // JSON.parse fails only with SyntaxError: a hand-edited value names no option and the next write replaces it.
    return []
  }
  const parsed = idList.safeParse(json)
  return parsed.success ? parsed.data : []
}

/**
 * Produce the canonical stored value for option ids.
 * @param type - `select` or `multi-select`.
 * @param ids - option ids; a `select` keeps the first.
 * @returns an empty string for none, the id for `select`, or compact JSON for `multi-select`.
 */
export function formatOptionIds(type: 'select' | 'multi-select', ids: readonly string[]): string {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return ''
  return type === 'select' ? unique.slice(0, 1).join('') : JSON.stringify(unique)
}

/**
 * Replace or remove option ids inside one stored value.
 * @param type - `select` or `multi-select`.
 * @param text - stored value.
 * @param remap - option id to its replacement id, or null to remove it; unlisted ids stay.
 * @returns the new stored value, or null when the value does not change.
 */
export function remapOptionValue(type: 'select' | 'multi-select', text: string,
  remap: ReadonlyMap<string, string | null>): string | null {
  const ids = optionIdsOf(type, text)
  if (!ids.some(id => remap.has(id))) return null
  const next = ids.flatMap(id => remap.has(id) ? [remap.get(id) ?? null] : [id]).filter(id => id !== null)
  return formatOptionIds(type, next)
}

/**
 * Rewrite the clauses of a filter that name a removed or merged option.
 * @param filter - configured view filter.
 * @param property - property whose options changed.
 * @param remap - option id to its replacement id, or null to remove it.
 * @returns the rewritten filter, or null when no clause changes. A clause left without an option is dropped.
 */
export function remapFilterOptions(filter: FilterSpec, property: string,
  remap: ReadonlyMap<string, string | null>): FilterSpec | null {
  const edit = { changed: false }
  const next = filter.flatMap((clause) => {
    if (clause.property !== property) return [clause]
    if ('in' in clause) {
      const values = clause.in.flatMap(id => remap.has(id) ? [remap.get(id) ?? null] : [id]).filter(id => id !== null)
      const unique = [...new Set(values)]
      if (unique.length === clause.in.length && unique.every((id, index) => id === clause.in[index])) return [clause]
      edit.changed = true
      return unique.length === 0 ? [] : [{ property, in: unique }]
    }
    if (!remap.has(clause.equals)) return [clause]
    edit.changed = true
    const replacement = remap.get(clause.equals) ?? null
    return replacement === null ? [] : [{ property, equals: replacement }]
  })
  return edit.changed ? next : null
}

/**
 * Rewrite a saved view of a database whose column lost or merged options.
 * The flat filter is cleared when its option was removed. A configured filter drops or renames its clauses.
 * @param view - stored view.
 * @param property - column whose options changed.
 * @param remap - option id to its replacement id, or null to remove it.
 * @returns the rewritten view, or null when the view does not name a changed option.
 */
export function remapViewOptions(view: ViewRecord, property: string, remap: ReadonlyMap<string, string | null>): ViewRecord | null {
  let next = view
  if (view.filterPropertyId === property && view.filterEquals !== null && remap.has(view.filterEquals)) {
    const replacement = remap.get(view.filterEquals) ?? null
    next = { ...next, filterPropertyId: replacement === null ? null : property, filterEquals: replacement }
  }
  const filter = view.config === null ? null : parseFilterSpec(view.config['filter'])
  const remapped = filter === null ? null : remapFilterOptions(filter, property, remap)
  if (remapped !== null && next.config !== null) {
    const clauses = remapped.map(clause => 'in' in clause ? { property: clause.property, in: [...clause.in] }
      : { property: clause.property, equals: clause.equals })
    next = { ...next, config: { ...next.config, filter: clauses } }
  }
  return next === view ? null : next
}
