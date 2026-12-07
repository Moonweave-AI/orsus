/** Pure list model: settings, cells, filtering, sorting, grouping, subtasks, and windowing. */
import { describe, expect, it } from 'vitest'
import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/cantilune-client-ui-space/client'
import {
  availableColumns, buildList, cellContext, cellText, fieldValue, indexValues, initialColumns, isField, listSettings,
  type ListBuildInput, type ListProperty, type ListSourceView,
} from '../src/list/model.ts'
import { LIST_DEFAULT_VIEWPORT, LIST_OVERSCAN, LIST_ROW_HEIGHT, listWindow } from '../src/list/window.ts'

function view(patch: Partial<ListSourceView> = {}): ListSourceView {
  return {
    id: 'v', spaceId: 's', databasePageId: 'db', name: 'List', kind: 'list', config: null,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null, ...patch,
  }
}

function row(id: string, patch: Partial<SpaceViewRow> = {}): SpaceViewRow {
  return {
    id, spaceId: 's', parentId: 'db', title: id, status: null, assigneeAgentId: null, createdBy: null,
    createdAt: `created-${id}`, updatedAt: `edited-${id}`, lifecycle: 'active', ...patch,
  } as SpaceViewRow
}

const properties: ListProperty[] = [
  { id: 'stage', name: 'Stage', type: 'status' },
  { id: 'points', name: 'Points', type: 'number' },
  { id: 'owner', name: 'Owner', type: 'person' },
  { id: 'parent', name: 'Parent', type: 'relation' },
  { id: 'roll', name: 'Roll', type: 'rollup' },
  { id: 'who', name: 'Who', type: 'created-by' },
  { id: 'at', name: 'At', type: 'created-time' },
  { id: 'edit', name: 'Edit', type: 'last-edited' },
  { id: 'uid', name: 'Id', type: 'unique-id' },
]

function stored(entries: [string, string, string][]): SpaceViewOwnerProps['values'] {
  return entries.map(([pageId, propertyId, text], index) => ({ id: `p${index}`, pageId, propertyId, text }))
}

function input(patch: Partial<ListBuildInput> & { rows: SpaceViewRow[] }, entries: [string, string, string][] = []): ListBuildInput {
  const values = indexValues(stored(entries))
  return {
    view: view(), context: cellContext(properties, values, patch.rows, []), filter: [], groupBy: null,
    collapsedGroups: new Set(), expandByDefault: false, toggledRows: new Set(), ...patch,
  }
}

describe('listSettings', () => {
  it('uses the flat group and filter fields without a stored configuration', () => {
    expect(listSettings(view({ groupPropertyId: 'stage', filterPropertyId: 'stage', filterEquals: 'done' }))).toEqual({
      groupBy: 'stage', columns: null, expandSubtasks: false, filter: [{ property: 'stage', equals: 'done' }],
    })
    expect(listSettings(view()).filter).toEqual([])
    expect(listSettings(view({ filterPropertyId: 'stage' })).filter).toEqual([])
  })

  it('reads a stored configuration and ignores malformed fields', () => {
    const config = { groupBy: 'stage', columns: ['points'], expandSubtasks: true, filter: [{ property: 'stage', equals: 'a' }, 3, null, { property: 1, equals: 'x' }] }
    expect(listSettings(view({ config }))).toEqual({ groupBy: 'stage', columns: ['points'], expandSubtasks: true, filter: [{ property: 'stage', equals: 'a' }] })
    expect(listSettings(view({ config: { groupBy: '', columns: [1], expandSubtasks: 'yes', filter: 'x' } }))).toEqual({
      groupBy: null, columns: null, expandSubtasks: false, filter: [],
    })
  })
})

describe('columns', () => {
  it('shows the status, every property, and the assignee only when the view shows it', () => {
    const settings = listSettings(view())
    expect(initialColumns(settings, view(), properties)[0]).toBe('$status')
    expect(initialColumns(settings, view(), properties)).not.toContain('$assigneeAgentId')
    expect(initialColumns(settings, view({ showAssignee: true }), properties).at(-1)).toBe('$assigneeAgentId')
    expect(availableColumns(properties).map(column => column.id).slice(0, 3)).toEqual(['$status', '$assigneeAgentId', 'stage'])
    expect(availableColumns(properties)[0]?.property).toBeNull()
  })

  it('drops references to removed properties and duplicates', () => {
    const settings = listSettings(view({ config: { groupBy: 'x', columns: ['points', 'gone', 'points', '$status'], expandSubtasks: false, filter: [] } }))
    expect(initialColumns(settings, view(), properties)).toEqual(['points', '$status'])
  })

  it('recognizes system fields and defined properties', () => {
    expect(isField('$status', properties)).toBe(true)
    expect(isField('points', properties)).toBe(true)
    expect(isField('gone', properties)).toBe(false)
  })
})

describe('cellText', () => {
  const rows = [row('r1', { createdBy: 'm1' }), row('r2', { title: 'Second', createdBy: 'zz' }), row('r3', { createdBy: null })]
  const context = cellContext(properties, indexValues(stored([
    ['r1', 'owner', 'm1'], ['r1', 'owner', 'm1'], ['r2', 'owner', 'unknown'], ['r1', 'parent', 'r2'], ['r1', 'points', '5'],
    ['r1', 'roll', 'count:points'], ['r2', 'points', '7'], ['r3', 'roll', 'sum:points'], ['r3', 'parent', 'r1'], ['r2', 'roll', 'avg:points'],
    ['r2', 'parent', 'r1'],
  ])), rows, [{ id: 'm1', name: 'Mia' }])
  const text = (rowId: number, id: string): string =>
    cellText(rows[rowId] as SpaceViewRow, properties.find(p => p.id === id) as ListProperty, context)

  it('computes system-backed property types', () => {
    expect(text(0, 'at')).toBe('created-r1')
    expect(text(0, 'edit')).toBe('edited-r1')
    expect(text(0, 'uid')).toBe('r1')
    expect(text(0, 'who')).toBe('Mia')
    expect(text(1, 'who')).toBe('zz')
    expect(text(2, 'who')).toBe('')
  })

  it('resolves people and relations', () => {
    expect(text(0, 'owner')).toBe('Mia')
    expect(text(1, 'owner')).toBe('unknown')
    expect(text(0, 'parent')).toBe('Second')
    expect(text(1, 'parent')).toBe('r1')
    expect(text(2, 'parent')).toBe('r1')
    expect(cellText(row('lone'), properties[3] as ListProperty, context)).toBe('')
  })

  it('computes rollups over related rows and keeps unknown operations as stored', () => {
    expect(text(0, 'roll')).toBe('1')
    expect(text(2, 'roll')).toBe('5')
    expect(cellText(row('lone'), { id: 'roll', name: 'Roll', type: 'rollup' }, context)).toBe('')
    expect(text(1, 'roll')).toBe('avg:points')
    expect(text(0, 'points')).toBe('5')
    expect(text(2, 'points')).toBe('')
  })

  it('sums related values and treats missing ones as zero', () => {
    const sum = cellContext(properties, indexValues(stored([['r1', 'roll', 'sum:points'], ['r1', 'parent', 'r2'], ['r2', 'points', '7']])), rows, [])
    expect(cellText(rows[0] as SpaceViewRow, properties[4] as ListProperty, sum)).toBe('7')
    const missing = cellContext(properties, indexValues(stored([['r1', 'roll', 'sum:points'], ['r1', 'parent', 'r3']])), rows, [])
    expect(cellText(rows[0] as SpaceViewRow, properties[4] as ListProperty, missing)).toBe('0')
  })

  it('reads page state for system fields', () => {
    const page = row('x', { status: 'done', assigneeAgentId: 'a1' })
    expect(fieldValue(page, '$status', context)).toBe('done')
    expect(fieldValue(page, '$assigneeAgentId', context)).toBe('a1')
    expect(fieldValue(row('y'), '$status', context)).toBe('')
    expect(fieldValue(row('y'), '$assigneeAgentId', context)).toBe('')
    expect(fieldValue(row('y'), 'gone', context)).toBe('')
  })
})

describe('buildList', () => {
  const rows = [
    row('a', { status: 'done' }), row('a1', { parentId: 'a' }), row('a2', { parentId: 'a' }), row('a1x', { parentId: 'a1' }),
    row('b', { status: 'draft' }), row('c', { status: 'done' }), row('orphan', { parentId: null }),
  ]
  const entries: [string, string, string][] = [['a', 'stage', 'open'], ['b', 'stage', 'closed'], ['c', 'stage', 'open'], ['a', 'points', '10'], ['b', 'points', '2'], ['c', 'points', '3']]
  const ids = (build: ReturnType<typeof buildList>): string[] =>
    build.items.map(item => item.kind === 'group' ? `g:${item.key}:${item.count}:${item.collapsed}` : `${item.depth}:${item.row.id}`)

  it('lists the database rows and hides subtasks until expanded', () => {
    const build = buildList(input({ rows }, entries))
    expect(ids(build)).toEqual(['0:a', '0:b', '0:c'])
    expect(build.total).toBe(3)
    expect(build.items[0]).toMatchObject({ hasChildren: true, expanded: false })
    expect(build.items[1]).toMatchObject({ hasChildren: false, expanded: false })
  })

  it('expands every row by default or toggles one row', () => {
    expect(ids(buildList(input({ rows, expandByDefault: true }, entries)))).toEqual(['0:a', '1:a1', '2:a1x', '1:a2', '0:b', '0:c'])
    expect(ids(buildList(input({ rows, toggledRows: new Set(['a']) }, entries)))).toEqual(['0:a', '1:a1', '1:a2', '0:b', '0:c'])
    expect(ids(buildList(input({ rows, expandByDefault: true, toggledRows: new Set(['a']) }, entries)))).toEqual(['0:a', '0:b', '0:c'])
  })

  it('groups by a property, status, or assignee and collapses groups', () => {
    expect(ids(buildList(input({ rows, groupBy: 'stage' }, entries)))).toEqual(['g:open:2:false', '0:a', '0:c', 'g:closed:1:false', '0:b'])
    expect(ids(buildList(input({ rows, groupBy: 'stage', collapsedGroups: new Set(['open']) }, entries)))).toEqual(['g:open:2:true', 'g:closed:1:false', '0:b'])
    expect(ids(buildList(input({ rows, groupBy: '$status' }, entries)))).toEqual(['g:done:2:false', '0:a', '0:c', 'g:draft:1:false', '0:b'])
    expect(ids(buildList(input({ rows, groupBy: '$assigneeAgentId' }, entries)))[0]).toBe('g::3:false')
  })

  it('filters top-level rows by every known clause and ignores stale clauses', () => {
    expect(ids(buildList(input({ rows, filter: [{ property: 'stage', equals: 'open' }] }, entries)))).toEqual(['0:a', '0:c'])
    expect(ids(buildList(input({ rows, filter: [{ property: 'stage', in: ['open', 'nothing'] }] }, entries)))).toEqual(['0:a', '0:c'])
    expect(listSettings(view({ config: { filter: [{ property: 'stage', in: ['open'] }] } })).filter).toEqual([{ property: 'stage', in: ['open'] }])
    expect(ids(buildList(input({ rows, filter: [{ property: 'stage', equals: 'open' }, { property: '$status', equals: 'done' }, { property: 'gone', equals: 'x' }] }, entries)))).toEqual(['0:a', '0:c'])
    expect(buildList(input({ rows, filter: [{ property: 'stage', equals: 'none' }] }, entries)).total).toBe(0)
  })

  it('sorts like the table: text, numbers, and system fields', () => {
    expect(ids(buildList(input({ rows, view: view({ sortPropertyId: 'stage' }) }, entries)))).toEqual(['0:b', '0:a', '0:c'])
    expect(ids(buildList(input({ rows, view: view({ sortPropertyId: 'points' }) }, entries)))).toEqual(['0:b', '0:c', '0:a'])
    expect(ids(buildList(input({ rows, view: view({ sortPropertyId: '$status' }) }, entries)))).toEqual(['0:a', '0:c', '0:b'])
    expect(ids(buildList(input({ rows, view: view({ sortPropertyId: 'gone' }) }, entries)))).toEqual(['0:a', '0:b', '0:c'])
  })

  it('shows an empty list for a database without rows', () => {
    expect(buildList(input({ rows: [] }))).toEqual({ items: [], total: 0 })
  })
})

describe('listWindow', () => {
  it('renders the viewport plus overscan and clamps to the list', () => {
    expect(listWindow(1000, 0, 400)).toEqual({ start: 0, end: Math.ceil(400 / LIST_ROW_HEIGHT) + LIST_OVERSCAN })
    expect(listWindow(1000, 4000, 400)).toEqual({
      start: 4000 / LIST_ROW_HEIGHT - LIST_OVERSCAN, end: 4400 / LIST_ROW_HEIGHT + LIST_OVERSCAN,
    })
    expect(listWindow(5, 0, 400).end).toBe(5)
  })

  it('assumes a default viewport before the first measurement', () => {
    expect(listWindow(1000, 0, 0).end).toBe(Math.ceil(LIST_DEFAULT_VIEWPORT / LIST_ROW_HEIGHT) + LIST_OVERSCAN)
  })
})
