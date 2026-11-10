/** Pure board model: settings, column/swimlane derivation, WIP limits, card distribution, and member mapping. */

import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/dsh-client-ui-space/client'
import { databaseSystemFields, formatMemberValue, memberRefKey, parseMemberValue, UNASSIGNED_MEMBER_KEY, type SpaceMemberRef } from '@moonweaveai/dsh-space/types'

/** Saved view passed to the board renderer. */
export type BoardSourceView = SpaceViewOwnerProps['view']

/** Property definition of the database. */
export type BoardProperty = SpaceViewOwnerProps['properties'][number]

/** Member option available for assignment and lookups. */
export interface BoardMemberOption {
  readonly ref: SpaceMemberRef
  readonly name: string
}

/** Equality filter clause. */
export interface BoardFilterClause {
  readonly property: string
  readonly equals: string
}

/** Initial presentation settings of a board view. */
export interface BoardSettings {
  readonly columnBy: string | null
  readonly swimlaneBy: string | null
  readonly wipLimits: Readonly<Record<string, number>>
  readonly filter: readonly BoardFilterClause[]
}

/** One column of the board. */
export interface BoardColumn {
  readonly id: string
  readonly key: string
  readonly name: string
  readonly isSystem: boolean
}

/** One card on the board. */
export interface BoardCard {
  readonly row: SpaceViewRow
  readonly columnKey: string
  readonly swimlaneKey: string
  readonly isAgentAssigned: boolean
  readonly assignedMember: SpaceMemberRef | null
}

/** A column partition within one swimlane. */
export interface BoardSwimlaneColumn {
  readonly column: BoardColumn
  readonly cards: readonly BoardCard[]
  readonly count: number
  readonly totalCount: number
  readonly limit?: number | undefined
  readonly isOverflow: boolean
}

/** One horizontal swimlane of the board. */
export interface BoardSwimlane {
  readonly key: string
  readonly name: string
  readonly count: number
  readonly collapsed: boolean
  readonly columns: readonly BoardSwimlaneColumn[]
}

/** Inputs of {@link buildBoard}. */
export interface BoardBuildInput {
  readonly rows: readonly SpaceViewRow[]
  readonly properties: readonly BoardProperty[]
  readonly values: SpaceViewOwnerProps['values']
  readonly members: readonly BoardMemberOption[]
  readonly columnBy: string
  readonly swimlaneBy: string | null
  readonly collapsedSwimlanes: ReadonlySet<string>
  readonly wipLimits: Readonly<Record<string, number>>
  readonly filter: readonly BoardFilterClause[]
}

/** Result of {@link buildBoard}. */
export interface BoardBuild {
  readonly columns: readonly BoardColumn[]
  readonly swimlanes: readonly BoardSwimlane[]
  readonly total: number
  readonly columnCounts: ReadonlyMap<string, number>
  readonly columnOverflows: ReadonlyMap<string, boolean>
}

const SEPARATOR = '\u0000'

/**
 * Address a cell by page and property id.
 * @param pageId - page identifier.
 * @param propertyId - property identifier.
 * @returns composite key.
 */
export function cellKey(pageId: string, propertyId: string): string {
  return `${pageId}${SEPARATOR}${propertyId}`
}

/**
 * Index stored cell values for constant-time lookup.
 * @param values - stored cell values.
 * @returns map of composite cell key to cell text.
 */
export function indexValues(values: SpaceViewOwnerProps['values']): ReadonlyMap<string, string> {
  return new Map(values.map(value => [cellKey(value.pageId, value.propertyId), value.text]))
}

/**
 * Read presentation settings from the saved view.
 * @param view - the saved view.
 * @returns board settings with defaults for missing or invalid fields.
 */
export function boardSettings(view: BoardSourceView): BoardSettings {
  const config = view.config
  const flatFilter = view.filterPropertyId !== null && view.filterEquals !== null
    ? [{ property: view.filterPropertyId, equals: view.filterEquals }]
    : []
  if (config === null) {
    return {
      columnBy: view.groupPropertyId,
      swimlaneBy: null,
      wipLimits: {},
      filter: flatFilter,
    }
  }

  const { columnBy, swimlaneBy, wipLimits, filter } = config
  const limits: Record<string, number> = {}
  if (typeof wipLimits === 'object' && wipLimits !== null) {
    for (const [key, val] of Object.entries(wipLimits)) {
      if (typeof val === 'number' && Number.isInteger(val) && val > 0) {
        limits[key] = val
      }
    }
  }

  return {
    columnBy: typeof columnBy === 'string' && columnBy !== '' ? columnBy : null,
    swimlaneBy: typeof swimlaneBy === 'string' && swimlaneBy !== '' ? swimlaneBy : null,
    wipLimits: limits,
    filter: Array.isArray(filter) ? filter.flatMap(clause => clauseOf(clause)) : flatFilter,
  }
}

function clauseOf(clause: unknown): BoardFilterClause[] {
  if (typeof clause !== 'object' || clause === null) return []
  const { property, equals } = clause as Record<string, unknown>
  return typeof property === 'string' && typeof equals === 'string' ? [{ property, equals }] : []
}

/**
 * Resolve the property used for board columns.
 * Falls back to first status/select property, or `$status`.
 * @param settings - view settings.
 * @param properties - property definitions.
 * @returns property id or `$status`.
 */
export function resolveColumnProperty(settings: BoardSettings, properties: readonly BoardProperty[]): string {
  if (settings.columnBy === databaseSystemFields.status) return databaseSystemFields.status
  if (settings.columnBy !== null && properties.some(p => p.id === settings.columnBy && (p.type === 'status' || p.type === 'select'))) {
    return settings.columnBy
  }
  const firstChoice = properties.find(p => p.type === 'status' || p.type === 'select')
  if (firstChoice !== undefined) return firstChoice.id
  return databaseSystemFields.status
}

const DEFAULT_STATUS_COLUMNS: readonly [string, ...string[]] = [
  'draft', 'queued', 'running', 'waiting', 'paused', 'failed', 'rework', 'review', 'done', 'cancelled',
]

/**
 * Resolve columns for the board based on the selected column property.
 * @param columnPropertyId - property id or `$status`.
 * @param properties - database properties.
 * @param rows - view rows.
 * @param valueIndex - indexed cell values.
 * @returns columns in order.
 */
export function resolveColumns(
  columnPropertyId: string,
  properties: readonly BoardProperty[],
  rows: readonly SpaceViewRow[],
  valueIndex: ReadonlyMap<string, string>,
): readonly [BoardColumn, ...BoardColumn[]] {
  if (columnPropertyId === databaseSystemFields.status) {
    const rowStatuses = rows.flatMap((row) => {
      // Wire rows may carry an empty status string outside the typed union.
      const status: string | null = row.status
      return status !== null && status !== '' ? [status] : []
    })
    const [firstDefault, ...otherDefaults] = DEFAULT_STATUS_COLUMNS
    const others = [...new Set([...otherDefaults, ...rowStatuses])].filter(status => status !== firstDefault)
    const toColumn = (status: string): BoardColumn => ({ id: status, key: status, name: status, isSystem: true })
    return [toColumn(firstDefault), ...others.map(toColumn)]
  }

  const prop = properties.find(p => p.id === columnPropertyId)
  const propName = prop !== undefined ? prop.name : columnPropertyId
  const storedValues = new Set<string>()
  let hasEmpty = false

  for (const row of rows) {
    const val = valueIndex.get(cellKey(row.id, columnPropertyId)) ?? ''
    if (val === '') hasEmpty = true
    else storedValues.add(val)
  }

  const [firstValue, ...otherValues] = [...storedValues].sort((left, right) => left.localeCompare(right))
  const toColumn = (val: string): BoardColumn => ({ id: val, key: val, name: val, isSystem: false })
  if (hasEmpty || firstValue === undefined) {
    const emptyColumn: BoardColumn = { id: '', key: '', name: propName, isSystem: false }
    return [emptyColumn, ...[firstValue, ...otherValues].filter(val => val !== undefined).map(toColumn)]
  }
  return [toColumn(firstValue), ...otherValues.map(toColumn)]
}

/**
 * Extract the member reference for a card if assigned.
 * @param row - row data.
 * @param properties - database properties.
 * @param valueIndex - indexed cell values.
 * @returns assigned member reference or null.
 */
export function cardAssignedMember(
  row: SpaceViewRow,
  properties: readonly BoardProperty[],
  valueIndex: ReadonlyMap<string, string>,
): SpaceMemberRef | null {
  const memberProp = properties.find(p => p.type === 'member')
  if (memberProp !== undefined) {
    const text = valueIndex.get(cellKey(row.id, memberProp.id)) ?? null
    const members = parseMemberValue(text)
    const first = members[0]
    if (first !== undefined) return first
  }

  const personProp = properties.find(p => p.type === 'person')
  if (personProp !== undefined) {
    const text = valueIndex.get(cellKey(row.id, personProp.id)) ?? null
    if (text !== null && text !== '') return { kind: 'human', principal: text }
  }

  if (row.assigneeAgentId !== null && row.assigneeAgentId !== '') {
    return { kind: 'agent', resident: row.assigneeAgentId as SpaceMemberRef extends { kind: 'agent'; resident: infer R } ? R : never }
  }

  return null
}

/**
 * Determine the swimlane key and display name for a row.
 * @param row - row data.
 * @param swimlanePropertyId - property reference or null.
 * @param properties - database properties.
 * @param valueIndex - indexed cell values.
 * @param members - available members list.
 * @returns swimlane key and display name.
 */
export function rowSwimlane(
  row: SpaceViewRow,
  swimlanePropertyId: string | null,
  properties: readonly BoardProperty[],
  valueIndex: ReadonlyMap<string, string>,
  members: readonly BoardMemberOption[],
): { readonly key: string; readonly name: string } {
  if (swimlanePropertyId === null) return { key: '', name: '' }

  if (swimlanePropertyId === databaseSystemFields.assignee) {
    if (row.assigneeAgentId !== null && row.assigneeAgentId !== '') {
      const match = members.find(m => m.ref.kind === 'agent' && m.ref.resident === row.assigneeAgentId)
      return { key: `agent:${row.assigneeAgentId}`, name: match !== undefined ? match.name : row.assigneeAgentId }
    }
    return { key: UNASSIGNED_MEMBER_KEY, name: '' }
  }

  const prop = properties.find(p => p.id === swimlanePropertyId)
  if (prop !== undefined && prop.type === 'member') {
    const text = valueIndex.get(cellKey(row.id, prop.id)) ?? null
    const parsed = parseMemberValue(text)
    const first = parsed[0]
    if (first !== undefined) {
      const key = memberRefKey(first)
      const match = members.find(m => memberRefKey(m.ref) === key)
      return { key, name: match !== undefined ? match.name : key }
    }
    return { key: UNASSIGNED_MEMBER_KEY, name: '' }
  }

  if (prop !== undefined && prop.type === 'person') {
    const val = valueIndex.get(cellKey(row.id, prop.id)) ?? ''
    if (val !== '') {
      const match = members.find(m => m.ref.kind === 'human' && m.ref.principal === val)
      return { key: val, name: match !== undefined ? match.name : val }
    }
    return { key: UNASSIGNED_MEMBER_KEY, name: '' }
  }

  const val = prop !== undefined ? (valueIndex.get(cellKey(row.id, prop.id)) ?? '') : ''
  return { key: val, name: val }
}

/**
 * Filter rows matching all configured filter clauses.
 * @param rows - rows to filter.
 * @param filter - equality filter clauses.
 * @param valueIndex - indexed cell values.
 * @returns filtered rows.
 */
export function filterRows(
  rows: readonly SpaceViewRow[],
  filter: readonly BoardFilterClause[],
  valueIndex: ReadonlyMap<string, string>,
): SpaceViewRow[] {
  if (filter.length === 0) return [...rows]
  return rows.filter((row) => {
    for (const clause of filter) {
      let actual = ''
      if (clause.property === databaseSystemFields.status) actual = row.status ?? ''
      else if (clause.property === databaseSystemFields.assignee) actual = row.assigneeAgentId ?? ''
      else actual = valueIndex.get(cellKey(row.id, clause.property)) ?? ''
      if (actual !== clause.equals) return false
    }
    return true
  })
}

/**
 * Build the full board representation: columns, cards, swimlanes, and WIP limits.
 * @param input - build parameters.
 * @returns structured board representation.
 */
export function buildBoard(input: BoardBuildInput): BoardBuild {
  const {
    rows, properties, values, members, columnBy, swimlaneBy,
    collapsedSwimlanes, wipLimits, filter,
  } = input

  const valueIndex = indexValues(values)
  const activeRows = rows.filter(r => r.lifecycle === 'active')
  const matchedRows = filterRows(activeRows, filter, valueIndex)

  const columns = resolveColumns(columnBy, properties, matchedRows, valueIndex)
  const colKeys = new Set(columns.map(c => c.key))

  const cards: BoardCard[] = matchedRows.map((row) => {
    let colVal = ''
    if (columnBy === databaseSystemFields.status) colVal = row.status ?? ''
    else colVal = valueIndex.get(cellKey(row.id, columnBy)) ?? ''

    // If card's column value is not among resolved columns, fall back to empty column or first column
    const effectiveColKey = colKeys.has(colVal) ? colVal : columns[0].key

    const swim = rowSwimlane(row, swimlaneBy, properties, valueIndex, members)
    const assigned = cardAssignedMember(row, properties, valueIndex)
    const isAgent = assigned !== null && assigned.kind === 'agent'

    return {
      row,
      columnKey: effectiveColKey,
      swimlaneKey: swim.key,
      isAgentAssigned: isAgent,
      assignedMember: assigned,
    }
  })

  // Global column counts across all swimlanes
  const colCounts = new Map<string, number>()
  for (const card of cards) {
    const prev = colCounts.get(card.columnKey) ?? 0
    colCounts.set(card.columnKey, prev + 1)
  }

  // Column overflows against WIP limits
  const colOverflows = new Map<string, boolean>()
  for (const c of columns) {
    const limit = wipLimits[c.key]
    const count = colCounts.get(c.key) ?? 0
    colOverflows.set(c.key, limit !== undefined && limit > 0 && count > limit)
  }

  // Swimlanes
  const swimMap = new Map<string, { name: string; cards: BoardCard[] }>()
  if (swimlaneBy === null) {
    swimMap.set('', { name: '', cards })
  } else {
    for (const card of cards) {
      let bucket = swimMap.get(card.swimlaneKey)
      if (bucket === undefined) {
        const swimInfo = rowSwimlane(card.row, swimlaneBy, properties, valueIndex, members)
        bucket = { name: swimInfo.name, cards: [] }
        swimMap.set(card.swimlaneKey, bucket)
      }
      bucket.cards.push(card)
    }
    // If no cards, at least provide an empty unassigned swimlane
    if (swimMap.size === 0) {
      swimMap.set(UNASSIGNED_MEMBER_KEY, { name: '', cards: [] })
    }
  }

  const swimlanes: BoardSwimlane[] = [...swimMap.entries()].map(([sKey, sData]) => {
    const swimCards = sData.cards
    const swimColumns: BoardSwimlaneColumn[] = columns.map((col) => {
      const colCards = swimCards.filter(card => card.columnKey === col.key)
      const limit = wipLimits[col.key]
      const totalColCount = colCounts.get(col.key) ?? 0
      return {
        column: col,
        cards: colCards,
        count: colCards.length,
        totalCount: totalColCount,
        limit,
        isOverflow: limit !== undefined && limit > 0 && totalColCount > limit,
      }
    })

    return {
      key: sKey,
      name: sData.name,
      count: swimCards.length,
      collapsed: collapsedSwimlanes.has(sKey),
      columns: swimColumns,
    }
  })

  return {
    columns,
    swimlanes,
    total: matchedRows.length,
    columnCounts: colCounts,
    columnOverflows: colOverflows,
  }
}

/**
 * Format a member reference value for writing to a member property.
 * @param ref - member reference to assign.
 * @returns formatted json text.
 */
export function formatAssignmentValue(ref: SpaceMemberRef): string {
  return formatMemberValue([ref])
}
