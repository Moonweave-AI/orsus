/** Pure list model: settings, cell text, filtering, sorting, grouping, and subtask flattening of a saved list view. */

import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/dsh-client-ui-space/client'
import { databaseSystemFields } from '@moonweaveai/dsh-space/types'

/** Saved view passed to the renderer. */
export type ListSourceView = SpaceViewOwnerProps['view']
/** One database column definition. */
export type ListProperty = SpaceViewOwnerProps['properties'][number]
/** A person a `person` or `created-by` cell can name. */
export interface ListMember {
  readonly id: string
  readonly name: string
}
/** One equality clause of the list filter. */
export interface ListFilterClause {
  readonly property: string
  readonly equals: string
}
/** Initial presentation settings of a list view. */
export interface ListSettings {
  /** Property reference to group by, or null for one ungrouped list. */
  readonly groupBy: string | null
  /** Property references to show in order, or null for every property. */
  readonly columns: readonly string[] | null
  /** Whether rows with subtasks start expanded. */
  readonly expandSubtasks: boolean
  /** Equality clauses that every top-level row must satisfy. */
  readonly filter: readonly ListFilterClause[]
}
/** Cell values of the rows, addressed by page and property. */
export type ListValueIndex = ReadonlyMap<string, string>
/** Everything a cell or group value is computed from. */
export interface ListCellContext {
  readonly properties: readonly ListProperty[]
  readonly values: ListValueIndex
  /** Every row of the view by id. */
  readonly rows: ReadonlyMap<string, SpaceViewRow>
  readonly members: readonly ListMember[]
}

/** One flattened, ordered line of the list. */
export type ListItem =
  | {
    readonly kind: 'group'
    /** Reference the rows are grouped by. */
    readonly reference: string
    /** Group value; the empty string collects rows without a value. */
    readonly key: string
    readonly count: number
    readonly collapsed: boolean
  }
  | {
    readonly kind: 'row'
    readonly row: SpaceViewRow
    /** Zero for a database row, one more per subtask level. */
    readonly depth: number
    readonly hasChildren: boolean
    readonly expanded: boolean
  }

/** Inputs of {@link buildList}. */
export interface ListBuildInput {
  readonly rows: readonly SpaceViewRow[]
  readonly view: ListSourceView
  readonly context: ListCellContext
  readonly filter: readonly ListFilterClause[]
  /** Resolved group reference, or null for no grouping. */
  readonly groupBy: string | null
  readonly collapsedGroups: ReadonlySet<string>
  /** Whether rows with subtasks are expanded unless toggled. */
  readonly expandByDefault: boolean
  /** Row ids whose expansion differs from `expandByDefault`. */
  readonly toggledRows: ReadonlySet<string>
}

/** Result of {@link buildList}. */
export interface ListBuild {
  readonly items: readonly ListItem[]
  /** Top-level rows left after filtering, the count the table view shows. */
  readonly total: number
}

const SEPARATOR = '\u0000'

/**
 * Index stored cell values for constant-time lookup.
 * @param values - stored cell values of the view's rows.
 * @returns the text of each cell addressed by page and property id.
 */
export function indexValues(values: SpaceViewOwnerProps['values']): ListValueIndex {
  return new Map(values.map(value => [`${value.pageId}${SEPARATOR}${value.propertyId}`, value.text]))
}

/**
 * Read presentation settings from the saved view. A stored configuration that does not parse as list settings falls
 * back to the flat group and filter fields of the view, the fields the table view uses.
 * @param view - the saved view.
 * @returns settings with every missing or malformed field replaced by its default.
 */
export function listSettings(view: ListSourceView): ListSettings {
  const config = view.config
  const flatFilter = view.filterPropertyId !== null && view.filterEquals !== null
    ? [{ property: view.filterPropertyId, equals: view.filterEquals }]
    : []
  if (config === null) return { groupBy: view.groupPropertyId, columns: null, expandSubtasks: false, filter: flatFilter }
  const { groupBy, columns, expandSubtasks, filter } = config
  return {
    groupBy: typeof groupBy === 'string' && groupBy !== '' ? groupBy : null,
    columns: Array.isArray(columns) && columns.every(column => typeof column === 'string') ? columns : null,
    expandSubtasks: expandSubtasks === true,
    filter: Array.isArray(filter) ? filter.flatMap(clause => clauseOf(clause)) : [],
  }
}

function clauseOf(clause: unknown): ListFilterClause[] {
  if (typeof clause !== 'object' || clause === null) return []
  const { property, equals } = clause as Record<string, unknown>
  return typeof property === 'string' && typeof equals === 'string' ? [{ property, equals }] : []
}

/** One column the list can show: a system field or a database property. */
export interface ListColumn {
  /** Property id or `$`-prefixed system field. */
  readonly id: string
  /** Definition of a property column; null for a system field. */
  readonly property: ListProperty | null
}

/**
 * Every column the list can show: the page status, the assignee, then the database properties.
 * @param properties - property definitions of the database.
 * @returns columns in chooser order.
 */
export function availableColumns(properties: readonly ListProperty[]): ListColumn[] {
  return [
    { id: databaseSystemFields.status, property: null },
    { id: databaseSystemFields.assignee, property: null },
    ...properties.map(property => ({ id: property.id, property })),
  ]
}

/**
 * Resolve the columns to show first. References that match no definition are dropped, because removing a property
 * leaves the stored configuration unchanged. Without a configured list the page status, every property, and the
 * assignee when the view shows it are shown, the columns of the table view.
 * @param settings - presentation settings of the view.
 * @param view - the saved view.
 * @param properties - property definitions of the database.
 * @returns distinct column references in display order.
 */
export function initialColumns(settings: ListSettings, view: ListSourceView, properties: readonly ListProperty[]): string[] {
  const known = new Set(availableColumns(properties).map(column => column.id))
  const wanted = settings.columns ?? [
    databaseSystemFields.status,
    ...properties.map(property => property.id),
    ...(view.showAssignee ? [databaseSystemFields.assignee] : []),
  ]
  return [...new Set(wanted.filter(reference => known.has(reference)))]
}

/**
 * Collect what cells are computed from.
 * @param properties - property definitions of the database.
 * @param values - indexed stored values.
 * @param rows - every row of the view.
 * @param members - people that `person` and `created-by` cells can name.
 * @returns the cell context.
 */
export function cellContext(
  properties: readonly ListProperty[],
  values: ListValueIndex,
  rows: readonly SpaceViewRow[],
  members: readonly ListMember[],
): ListCellContext {
  return { properties, values, rows: new Map(rows.map(row => [row.id, row])), members }
}

/**
 * Text of one cell, computed the way the table view computes it. A formula shows its stored expression.
 * @param row - the row.
 * @param property - the column definition.
 * @param context - what cells are computed from.
 * @returns the display text; empty when the row has no value.
 */
export function cellText(row: SpaceViewRow, property: ListProperty, context: ListCellContext): string {
  const { values, rows, members } = context
  const stored = values.get(`${row.id}${SEPARATOR}${property.id}`) ?? ''
  switch (property.type) {
    case 'created-time': return row.createdAt
    case 'last-edited': return row.updatedAt
    case 'unique-id': return row.id.slice(0, 8)
    case 'created-by': return members.find(member => member.id === row.createdBy)?.name ?? row.createdBy ?? ''
    case 'person': return members.find(member => member.id === stored)?.name ?? stored
    case 'relation': return rows.get(stored)?.title ?? ''
    case 'rollup': return rollupText(row, stored, context)
    default: return stored
  }
}

function rollupText(row: SpaceViewRow, stored: string, { properties, values }: ListCellContext): string {
  const separator = stored.indexOf(':')
  const operation = stored.slice(0, separator)
  const target = stored.slice(separator + 1)
  const linked = new Set(properties.flatMap(property =>
    property.type === 'relation' ? [values.get(`${row.id}${SEPARATOR}${property.id}`) ?? ''] : []))
  const texts = [...linked].map(pageId => values.get(`${pageId}${SEPARATOR}${target}`) ?? '')
  if (operation === 'count') return String(texts.filter(text => text !== '').length)
  if (operation === 'sum') return String(texts.reduce((sum, text) => sum + Number(text || 0), 0))
  return stored
}

/**
 * Whether a reference names something a row has a value for.
 * @param reference - property or system field reference.
 * @param properties - property definitions of the database.
 * @returns true for a system field or a defined property.
 */
export function isField(reference: string, properties: readonly ListProperty[]): boolean {
  const system: readonly string[] = Object.values(databaseSystemFields)
  return system.includes(reference) || properties.some(property => property.id === reference)
}

/**
 * Value of a row for a property or system field, used for filtering, sorting, and grouping.
 * @param row - the row.
 * @param reference - a reference that {@link isField} accepts.
 * @param context - what cells are computed from.
 * @returns the value text; the empty string when the row has none.
 */
export function fieldValue(row: SpaceViewRow, reference: string, context: ListCellContext): string {
  if (reference === databaseSystemFields.status) return row.status ?? ''
  if (reference === databaseSystemFields.assignee) return row.assigneeAgentId ?? ''
  const property = context.properties.find(item => item.id === reference)
  return property === undefined ? '' : cellText(row, property, context)
}

function sortedRows(view: ListSourceView, context: ListCellContext, rows: SpaceViewRow[]): SpaceViewRow[] {
  const reference = view.sortPropertyId
  if (reference === null || !isField(reference, context.properties)) return rows
  const type = context.properties.find(item => item.id === reference)?.type
  const numeric = type === 'number' || type === 'formula'
  return rows.map(row => ({ row, key: fieldValue(row, reference, context) }))
    .sort((left, right) => numeric ? Number(left.key) - Number(right.key) : left.key.localeCompare(right.key))
    .map(keyed => keyed.row)
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list === undefined) map.set(key, [value])
  else list.push(value)
}

/**
 * Filter, sort, group, and flatten the rows of a list view. The database's rows are the top-level lines, exactly the
 * rows the table view shows; descendants appear beneath an expanded row.
 * @param input - rows, settings, and the current collapse and expansion state.
 * @returns the ordered lines and the number of top-level rows.
 */
export function buildList(input: ListBuildInput): ListBuild {
  const { rows, view, context, filter, groupBy, collapsedGroups, expandByDefault, toggledRows } = input
  const children = new Map<string, SpaceViewRow[]>()
  for (const row of rows) if (row.parentId !== null) append(children, row.parentId, row)
  let top = rows.filter(row => row.parentId === view.databasePageId)
  for (const clause of filter) {
    if (isField(clause.property, context.properties)) {
      top = top.filter(row => fieldValue(row, clause.property, context) === clause.equals)
    }
  }
  top = sortedRows(view, context, top)
  const items: ListItem[] = []
  const push = (row: SpaceViewRow, depth: number): void => {
    const subtasks = children.get(row.id) ?? []
    const expanded = subtasks.length > 0 && expandByDefault !== toggledRows.has(row.id)
    items.push({ kind: 'row', row, depth, hasChildren: subtasks.length > 0, expanded })
    if (expanded) for (const subtask of subtasks) push(subtask, depth + 1)
  }
  if (groupBy === null) {
    for (const row of top) push(row, 0)
    return { items, total: top.length }
  }
  const groups = new Map<string, SpaceViewRow[]>()
  for (const row of top) append(groups, fieldValue(row, groupBy, context), row)
  for (const [key, grouped] of groups) {
    const collapsed = collapsedGroups.has(key)
    items.push({ kind: 'group', reference: groupBy, key, count: grouped.length, collapsed })
    if (!collapsed) for (const row of grouped) push(row, 0)
  }
  return { items, total: top.length }
}
