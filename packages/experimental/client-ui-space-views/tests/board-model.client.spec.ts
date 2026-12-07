import { describe, expect, it } from 'vitest'
import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/cantilune-client-ui-space/client'
import { databaseSystemFields, type SpaceMemberRef, type SpaceResidentId } from '@moonweaveai/cantilune-space/types'
import {
  boardSettings, buildBoard, cardAssignedMember, cellKey, filterRows,
  formatAssignmentValue, resolveColumnProperty, resolveColumns, rowSwimlane,
  type BoardBuildInput, type BoardMemberOption, type BoardProperty, type BoardSourceView,
} from '../src/board/model.ts'
import {
  BOARD_CARD_HEIGHT, BOARD_COLUMN_OVERSCAN, BOARD_COLUMN_WIDTH,
  boardCardWindow, boardColumnWindow,
} from '../src/board/window.ts'

function makeView(patch: Partial<BoardSourceView> = {}): BoardSourceView {
  return {
    id: 'v1', spaceId: 's', databasePageId: 'db', name: 'Board', kind: 'board', config: null,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null, ...patch,
  }
}

function makeRow(id: string, patch: Partial<Omit<SpaceViewRow, 'status'>> & { readonly status?: string | null } = {}): SpaceViewRow {
  return {
    id, spaceId: 's', parentId: 'db', title: `Task ${id}`, status: null, assigneeAgentId: null, createdBy: null,
    createdAt: '', updatedAt: '', lifecycle: 'active', ...patch,
  } as SpaceViewRow
}

const properties: readonly BoardProperty[] = [
  { id: 'stage', name: 'Stage', type: 'status' },
  { id: 'priority', name: 'Priority', type: 'select' },
  { id: 'lead', name: 'Lead', type: 'member' },
  { id: 'owner', name: 'Owner', type: 'person' },
  { id: 'notes', name: 'Notes', type: 'text' },
]

const humanRef: SpaceMemberRef = { kind: 'human', principal: 'user-1' }
const agentRef: SpaceMemberRef = { kind: 'agent', resident: 'agent-1' as SpaceResidentId }
const members: readonly BoardMemberOption[] = [
  { ref: humanRef, name: 'Alice' },
  { ref: agentRef, name: 'Bob Agent' },
]

describe('boardSettings', () => {
  it('reads flat filter and group fields when config is null', () => {
    const view = makeView({
      groupPropertyId: 'stage',
      filterPropertyId: 'stage',
      filterEquals: 'Doing',
    })
    const settings = boardSettings(view)
    expect(settings).toEqual({
      columnBy: 'stage',
      swimlaneBy: null,
      wipLimits: {},
      filter: [{ property: 'stage', equals: 'Doing' }],
    })
  })

  it('reads typed config with wipLimits and filter', () => {
    const view = makeView({
      config: {
        columnBy: 'stage',
        swimlaneBy: 'lead',
        wipLimits: { Doing: 3, InReview: 2, BadLimit: -1, Zero: 0, StringVal: 'two' },
        filter: [{ property: 'priority', equals: 'High' }, null, { bad: true }],
      },
    })
    const settings = boardSettings(view)
    expect(settings).toEqual({
      columnBy: 'stage',
      swimlaneBy: 'lead',
      wipLimits: { Doing: 3, InReview: 2 },
      filter: [{ property: 'priority', equals: 'High' }],
    })
  })

  it('handles empty or malformed config fields safely', () => {
    const view = makeView({
      config: {
        columnBy: '',
        swimlaneBy: '',
        wipLimits: null,
        filter: 'not-an-array',
      },
    })
    const settings = boardSettings(view)
    expect(settings).toEqual({
      columnBy: null,
      swimlaneBy: null,
      wipLimits: {},
      filter: [],
    })
  })
})

describe('resolveColumnProperty', () => {
  it('returns $status when configured', () => {
    const settings = { columnBy: databaseSystemFields.status, swimlaneBy: null, wipLimits: {}, filter: [] }
    expect(resolveColumnProperty(settings, properties)).toBe(databaseSystemFields.status)
  })

  it('returns valid status or select property', () => {
    const settings = { columnBy: 'priority', swimlaneBy: null, wipLimits: {}, filter: [] }
    expect(resolveColumnProperty(settings, properties)).toBe('priority')
  })

  it('falls back to first status/select property when columnBy is null or invalid', () => {
    const settings = { columnBy: 'nonexistent', swimlaneBy: null, wipLimits: {}, filter: [] }
    expect(resolveColumnProperty(settings, properties)).toBe('stage')
  })

  it('falls back to $status when no status or select properties exist', () => {
    const textOnly: readonly BoardProperty[] = [{ id: 'notes', name: 'Notes', type: 'text' }]
    const settings = { columnBy: null, swimlaneBy: null, wipLimits: {}, filter: [] }
    expect(resolveColumnProperty(settings, textOnly)).toBe(databaseSystemFields.status)
  })
})

describe('resolveColumns', () => {
  it('resolves system status columns with default and extra row statuses', () => {
    const rows = [makeRow('1', { status: 'custom_status' })]
    const columns = resolveColumns(databaseSystemFields.status, properties, rows, new Map())
    expect(columns.some(c => c.key === 'custom_status')).toBe(true)
    expect(columns.some(c => c.key === 'queued')).toBe(true)
    expect(columns[0]?.isSystem).toBe(true)
  })

  it('resolves custom property columns including unassigned empty column', () => {
    const rows = [makeRow('1'), makeRow('2'), makeRow('3')]
    const values = new Map([
      [cellKey('1', 'stage'), 'Done'],
      [cellKey('2', 'stage'), 'In Progress'],
    ])
    const columns = resolveColumns('stage', properties, rows, values)
    expect(columns.map(c => c.key)).toEqual(['', 'Done', 'In Progress'])

    const noEmptyRows = [makeRow('1'), makeRow('2')]
    expect(resolveColumns('stage', properties, noEmptyRows, values).map(c => c.key)).toEqual(['Done', 'In Progress'])
  })

  it('provides single empty column when database has no values', () => {
    const columns = resolveColumns('stage', properties, [], new Map())
    expect(columns).toEqual([{ id: '', key: '', name: 'Stage', isSystem: false }])
  })
})

describe('resolveColumns edge cases', () => {
  it('handles empty row status and custom non-property column reference', () => {
    const rows = [makeRow('1', { status: '' }), makeRow('2', { status: null })]
    const columns = resolveColumns(databaseSystemFields.status, properties, rows, new Map())
    expect(columns.some(c => c.key === '')).toBe(false)

    // Property not found in properties list
    const unlistedColumns = resolveColumns('custom_id', [], [], new Map())
    expect(unlistedColumns[0]?.name).toBe('custom_id')
  })
})

describe('rowSwimlane & cardAssignedMember', () => {
  it('resolves empty swimlane when swimlaneBy is null', () => {
    const row = makeRow('1')
    expect(rowSwimlane(row, null, properties, new Map(), members)).toEqual({ key: '', name: '' })
  })

  it('resolves assignee agent swimlane', () => {
    const row = makeRow('1', { assigneeAgentId: 'agent-1' })
    expect(rowSwimlane(row, databaseSystemFields.assignee, properties, new Map(), members)).toEqual({
      key: 'agent:agent-1',
      name: 'Bob Agent',
    })

    const unassigned = makeRow('2')
    expect(rowSwimlane(unassigned, databaseSystemFields.assignee, properties, new Map(), members)).toEqual({
      key: 'unassigned',
      name: '',
    })
  })

  it('resolves member property swimlane with missing/empty value or unknown member', () => {
    const row = makeRow('1')
    expect(rowSwimlane(row, 'lead', properties, new Map(), members)).toEqual({
      key: 'unassigned',
      name: '',
    })

    const valuesUnknown = new Map([[cellKey('1', 'lead'), JSON.stringify([{ kind: 'human', principal: 'other-user' }])]])
    expect(rowSwimlane(row, 'lead', properties, valuesUnknown, members)).toEqual({
      key: 'human:other-user',
      name: 'human:other-user',
    })

    const valuesKnown = new Map([[cellKey('1', 'lead'), JSON.stringify([humanRef])]])
    expect(rowSwimlane(row, 'lead', properties, valuesKnown, members)).toEqual({
      key: 'human:user-1',
      name: 'Alice',
    })
  })

  it('resolves person property swimlane with unknown person id', () => {
    const row = makeRow('1')
    const values = new Map([[cellKey('1', 'owner'), 'unknown-person']])
    expect(rowSwimlane(row, 'owner', properties, values, members)).toEqual({
      key: 'unknown-person',
      name: 'unknown-person',
    })

    const emptyPerson = makeRow('2')
    expect(rowSwimlane(emptyPerson, 'owner', properties, new Map(), members)).toEqual({
      key: 'unassigned',
      name: '',
    })
  })

  it('resolves generic property swimlane when property is not in properties list', () => {
    const row = makeRow('1')
    expect(rowSwimlane(row, 'unregistered_prop', properties, new Map(), members)).toEqual({
      key: '',
      name: '',
    })
  })

  it('resolves person property swimlane', () => {
    const row = makeRow('1')
    const values = new Map([[cellKey('1', 'owner'), 'user-1']])
    expect(rowSwimlane(row, 'owner', properties, values, members)).toEqual({
      key: 'user-1',
      name: 'Alice',
    })
  })

  it('resolves generic property swimlane', () => {
    const row = makeRow('1')
    const values = new Map([[cellKey('1', 'priority'), 'High']])
    expect(rowSwimlane(row, 'priority', properties, values, members)).toEqual({
      key: 'High',
      name: 'High',
    })
    // When cell value is missing in valueIndex
    expect(rowSwimlane(row, 'priority', properties, new Map(), members)).toEqual({
      key: '',
      name: '',
    })
  })

  it('resolves member property swimlane when member is not in options', () => {
    const row = makeRow('1')
    const unknownRef: SpaceMemberRef = { kind: 'human', principal: 'unknown-principal' }
    const values = new Map([[cellKey('1', 'lead'), JSON.stringify([unknownRef])]])
    expect(rowSwimlane(row, 'lead', properties, values, members)).toEqual({
      key: 'human:unknown-principal',
      name: 'human:unknown-principal',
    })
  })

  it('extracts card assigned member from member property, person property, or agent id', () => {
    const rowWithMember = makeRow('1')
    const values1 = new Map([[cellKey('1', 'lead'), JSON.stringify([agentRef])]])
    expect(cardAssignedMember(rowWithMember, properties, values1)).toEqual(agentRef)

    const rowWithPerson = makeRow('2')
    const values2 = new Map([[cellKey('2', 'owner'), 'user-1']])
    expect(cardAssignedMember(rowWithPerson, [{ id: 'owner', name: 'Owner', type: 'person' }], values2)).toEqual(humanRef)

    const rowWithAgent = makeRow('3', { assigneeAgentId: 'agent-1' })
    expect(cardAssignedMember(rowWithAgent, [], new Map())).toEqual(agentRef)

    const rowUnassigned = makeRow('4')
    expect(cardAssignedMember(rowUnassigned, [], new Map())).toBeNull()
  })
})

describe('filterRows', () => {
  it('filters rows matching all clauses', () => {
    const rows = [
      makeRow('1', { status: 'running', assigneeAgentId: 'agent-1' }),
      makeRow('2', { status: 'done', assigneeAgentId: 'agent-1' }),
      makeRow('3', { status: 'running', assigneeAgentId: 'agent-2' }),
      makeRow('4', { status: 'running', assigneeAgentId: null }),
    ]
    const values = new Map([[cellKey('1', 'priority'), 'High'], [cellKey('2', 'priority'), 'High'], [cellKey('3', 'priority'), 'Low']])
    const filter = [
      { property: databaseSystemFields.status, equals: 'running' },
      { property: 'priority', equals: 'High' },
    ]
    const filtered = filterRows(rows, filter, values)
    expect(filtered.map(r => r.id)).toEqual(['1'])

    // Filter on unassigned assignee
    const unassignedFilter = [{ property: databaseSystemFields.assignee, equals: '' }]
    expect(filterRows(rows, unassignedFilter, values).map(r => r.id)).toEqual(['4'])
  })
})

describe('any-of filter clauses', () => {
  it('keeps rows whose value is one of the listed values and reads stored in clauses', () => {
    const rows = [makeRow('1', { status: 'running' }), makeRow('2', { status: 'done' }), makeRow('3', { status: 'idle' })]
    const filter = [{ property: databaseSystemFields.status, in: ['running', 'done'] }]
    expect(filterRows(rows, filter, new Map()).map(r => r.id)).toEqual(['1', '2'])
    const config = { filter: [{ property: 'priority', in: ['High', 'Low'] }, { property: 'x', in: [] }, { property: 'y', in: [1] }, { property: 'z', in: 'High' }] }
    expect(boardSettings(makeView({ config })).filter).toEqual([{ property: 'priority', in: ['High', 'Low'] }])
  })
})

describe('buildBoard', () => {
  it('handles cards with unknown column values falling back to first or empty column', () => {
    const rows = [makeRow('1')]
    const values: SpaceViewOwnerProps['values'] = [
      { id: 'v1', pageId: '1', propertyId: 'stage', text: 'UnknownValue' },
    ] as SpaceViewOwnerProps['values']
    const input: BoardBuildInput = {
      rows,
      properties,
      values,
      members,
      columnBy: 'stage',
      swimlaneBy: null,
      collapsedSwimlanes: new Set(),
      wipLimits: {},
      filter: [],
    }
    const board = buildBoard(input)
    expect(board.total).toBe(1)
  })
  it('builds columns, cards, swimlanes, counts and WIP limit overflows', () => {
    const rows = [
      makeRow('1', { lifecycle: 'active' }),
      makeRow('2', { lifecycle: 'active' }),
      makeRow('3', { lifecycle: 'active' }),
      makeRow('4', { lifecycle: 'trashed' }), // should be ignored
    ]
    const values: SpaceViewOwnerProps['values'] = [
      { id: 'v1', pageId: '1', propertyId: 'stage', text: 'Doing' },
      { id: 'v2', pageId: '2', propertyId: 'stage', text: 'Doing' },
      { id: 'v3', pageId: '3', propertyId: 'stage', text: 'Done' },
      { id: 'v4', pageId: '1', propertyId: 'lead', text: JSON.stringify([agentRef]) },
    ] as SpaceViewOwnerProps['values']

    const input: BoardBuildInput = {
      rows,
      properties,
      values,
      members,
      columnBy: 'stage',
      swimlaneBy: null,
      collapsedSwimlanes: new Set(),
      wipLimits: { Doing: 1 },
      filter: [],
    }

    const board = buildBoard(input)
    expect(board.total).toBe(3)
    expect(board.columnCounts.get('Doing')).toBe(2)
    expect(board.columnOverflows.get('Doing')).toBe(true)
    expect(board.columnOverflows.get('Done')).toBe(false)
    expect(board.swimlanes).toHaveLength(1)
    expect(board.swimlanes[0]?.columns.find(c => c.column.key === 'Doing')?.isOverflow).toBe(true)

    const doingCard = board.swimlanes[0]?.columns.find(c => c.column.key === 'Doing')?.cards[0]
    expect(doingCard?.isAgentAssigned).toBe(true)
  })

  it('supports swimlane grouping and empty swimlanes', () => {
    const input: BoardBuildInput = {
      rows: [],
      properties,
      values: [],
      members,
      columnBy: 'stage',
      swimlaneBy: 'lead',
      collapsedSwimlanes: new Set(),
      wipLimits: {},
      filter: [],
    }
    const board = buildBoard(input)
    expect(board.swimlanes).toHaveLength(1)
    expect(board.swimlanes[0]?.key).toBe('unassigned')
  })
  it('resolves swimlane when member or agent has no match in members list', () => {
    const rowAgent = makeRow('1', { assigneeAgentId: 'unknown-agent' })
    expect(rowSwimlane(rowAgent, databaseSystemFields.assignee, properties, new Map(), [])).toEqual({
      key: 'agent:unknown-agent',
      name: 'unknown-agent',
    })

    const unknownMemberRef: SpaceMemberRef = { kind: 'agent', resident: 'other-bot' as SpaceResidentId }
    const rowMember = makeRow('2')
    const values = new Map([[cellKey('2', 'lead'), JSON.stringify([unknownMemberRef])]])
    expect(rowSwimlane(rowMember, 'lead', properties, values, [])).toEqual({
      key: 'agent:other-bot',
      name: 'agent:other-bot',
    })

    const rowPerson = makeRow('3')
    const valuesPerson = new Map([[cellKey('3', 'owner'), 'unknown-human']])
    expect(rowSwimlane(rowPerson, 'owner', properties, valuesPerson, [])).toEqual({
      key: 'unknown-human',
      name: 'unknown-human',
    })
  })

  it('filters rows with null status or assignee fields', () => {
    const r1 = makeRow('1', { status: null, assigneeAgentId: null })
    const filteredStatus = filterRows([r1], [{ property: databaseSystemFields.status, equals: '' }], new Map())
    expect(filteredStatus).toEqual([r1])

    const filteredAssignee = filterRows([r1], [{ property: databaseSystemFields.assignee, equals: '' }], new Map())
    expect(filteredAssignee).toEqual([r1])
  })

  it('handles buildBoard with status columnBy and null row status, and zero wip limits', () => {
    const r1 = makeRow('1', { status: null })
    const board = buildBoard({
      rows: [r1],
      properties: [{ id: 'stage', name: 'Stage', type: 'status' }],
      values: [],
      columnBy: databaseSystemFields.status,
      swimlaneBy: null,
      members: [],
      collapsedSwimlanes: new Set(),
      wipLimits: { draft: 0 },
      filter: [],
    })
    expect(board.columns.length).toBeGreaterThan(0)
    expect(board.columnOverflows.get('draft')).toBe(false)
  })
})

describe('formatAssignmentValue', () => {
  it('formats member reference into JSON', () => {
    expect(formatAssignmentValue(humanRef)).toBe(JSON.stringify([humanRef]))
  })
})

describe('boardWindow', () => {
  it('calculates visible horizontal column range and overscan', () => {
    const win = boardColumnWindow(10, 0, 800)
    expect(win.start).toBe(0)
    expect(win.end).toBe(Math.min(10, Math.ceil(800 / BOARD_COLUMN_WIDTH) + BOARD_COLUMN_OVERSCAN))

    const winScrolled = boardColumnWindow(10, 1000, 600)
    expect(winScrolled.start).toBeGreaterThan(0)

    // Viewport width 0 falls back to default
    const winZero = boardColumnWindow(10, 0, 0)
    expect(winZero.end).toBeGreaterThan(0)
  })

  it('calculates vertical card range and top/bottom paddings', () => {
    const win = boardCardWindow(50, 0, 400)
    expect(win.start).toBe(0)
    expect(win.topPadding).toBe(0)
    expect(win.bottomPadding).toBeGreaterThan(0)

    const scrolled = boardCardWindow(50, 2000, 400)
    expect(scrolled.start).toBeGreaterThan(0)
    expect(scrolled.topPadding).toBe(scrolled.start * BOARD_CARD_HEIGHT)

    // Viewport height 0 falls back to default
    const winZero = boardCardWindow(50, 0, 0)
    expect(winZero.end).toBeGreaterThan(0)
  })
})
