/** Pure helpers of the Space work surface: task keys, status mapping, filters, options, activity paging, and outcome counts. */
import { expect, it } from 'vitest'
import { DISPLAY_STATUSES, TASK_STATUSES, displayStatus, statusTargets, transitionTask } from '../src/tasks.ts'
import { TASK_KEY_PREFIX, deriveTaskKeyPrefix, formatTaskKey } from '../src/task-key.ts'
import { matchesFilter, parseFilterSpec } from '../src/view-config.ts'
import { formatOptionIds, optionIdsOf, remapFilterOptions, remapOptionValue, remapViewOptions } from '../src/property-options.ts'
import { pageTaskActivity, type TaskActivityItem } from '../src/task-activity.ts'
import { countLineChanges, summarizeChecks } from '../src/task-outcome.ts'
import { viewRecord } from '../src/spec.ts'

it('derives and formats task keys', () => {
  expect(deriveTaskKeyPrefix('Cantilune Core')).toBe('CAN')
  expect(deriveTaskKeyPrefix('a b')).toBe('AB')
  expect(deriveTaskKeyPrefix('日本語')).toBe('TSK')
  expect(deriveTaskKeyPrefix('7')).toBe('TSK')
  expect(TASK_KEY_PREFIX.test('CAN')).toBe(true)
  expect(TASK_KEY_PREFIX.test('can')).toBe(false)
  expect(formatTaskKey('CAN', 142)).toBe('CAN-142')
})

it('maps every status to a display status and offers exactly the legal targets', () => {
  for (const status of TASK_STATUSES) expect(DISPLAY_STATUSES).toContain(displayStatus(status))
  expect(displayStatus('rework')).toBe('todo')
  expect(displayStatus('failed')).toBe('progress')
  expect(displayStatus('cancelled')).toBe('canceled')
  for (const from of TASK_STATUSES) {
    const targets = statusTargets(from).map(target => target.status)
    for (const to of TASK_STATUSES) expect(targets.includes(to)).toBe(transitionTask(from, to, false) === 'ok')
  }
  expect(statusTargets('review').map(target => [target.status, target.route])).toEqual([
    ['done', 'accept'], ['rework', 'run-control'], ['cancelled', 'cancel-reason']])
  expect(statusTargets('draft').map(target => [target.display, target.route])).toEqual([['todo', 'transition'], ['canceled', 'cancel-reason']])
  expect(statusTargets('running').map(target => target.route)).toEqual(['transition', 'transition', 'run-control', 'run-control', 'cancel-reason'])
  expect(statusTargets('done')).toEqual([])
})

it('filters rows by equality and by any-of', () => {
  const row: Record<string, string> = { a: 'x', b: '' }
  const valueOf = (property: string) => row[property] ?? ''
  expect(matchesFilter([], valueOf)).toBe(true)
  expect(matchesFilter([{ property: 'a', equals: 'x' }], valueOf)).toBe(true)
  expect(matchesFilter([{ property: 'a', in: ['y', 'x'] }], valueOf)).toBe(true)
  expect(matchesFilter([{ property: 'a', in: ['y'] }, { property: 'b', equals: '' }], valueOf)).toBe(false)
  expect(parseFilterSpec([{ property: 'a', in: ['x'] }])).toEqual([{ property: 'a', in: ['x'] }])
  expect(parseFilterSpec([{ property: 'a', in: [] }])).toBeNull()
  expect(parseFilterSpec('nope')).toBeNull()
})

it('reads, writes, and remaps select values', () => {
  expect(optionIdsOf('select', '')).toEqual([])
  expect(optionIdsOf('select', 'a')).toEqual(['a'])
  expect(optionIdsOf('multi-select', '["a","b"]')).toEqual(['a', 'b'])
  expect(optionIdsOf('multi-select', '{')).toEqual([])
  expect(optionIdsOf('multi-select', '{"a":1}')).toEqual([])
  expect(formatOptionIds('select', [])).toBe('')
  expect(formatOptionIds('select', ['a', 'b'])).toBe('a')
  expect(formatOptionIds('multi-select', ['a', 'a', 'b'])).toBe('["a","b"]')
  const merge = new Map<string, string | null>([['a', 'b']])
  const drop = new Map<string, string | null>([['a', null]])
  expect(remapOptionValue('select', 'a', merge)).toBe('b')
  expect(remapOptionValue('select', 'c', merge)).toBeNull()
  expect(remapOptionValue('select', 'a', drop)).toBe('')
  expect(remapOptionValue('multi-select', '["a","b"]', merge)).toBe('["b"]')
  expect(remapOptionValue('multi-select', '["a","c"]', merge)).toBe('["b","c"]')
  expect(remapOptionValue('multi-select', '["a"]', drop)).toBe('')
})

it('rewrites filter clauses that name a merged or removed option', () => {
  const merge = new Map<string, string | null>([['a', 'b']])
  const drop = new Map<string, string | null>([['a', null]])
  expect(remapFilterOptions([{ property: 'p', equals: 'z' }, { property: 'q', equals: 'a' }], 'p', merge)).toBeNull()
  expect(remapFilterOptions([{ property: 'p', in: ['z'] }], 'p', merge)).toBeNull()
  expect(remapFilterOptions([{ property: 'p', equals: 'a' }], 'p', merge)).toEqual([{ property: 'p', equals: 'b' }])
  expect(remapFilterOptions([{ property: 'p', equals: 'a' }], 'p', drop)).toEqual([])
  expect(remapFilterOptions([{ property: 'p', in: ['a', 'b'] }], 'p', merge)).toEqual([{ property: 'p', in: ['b'] }])
  expect(remapFilterOptions([{ property: 'p', in: ['a'] }], 'p', drop)).toEqual([])
  expect(remapFilterOptions([{ property: 'p', in: ['a', 'c'] }], 'p', drop)).toEqual([{ property: 'p', in: ['c'] }])
})

it('rewrites the flat and configured filters of a saved view', () => {
  const base = viewRecord.parse({ spaceId: 's', databasePageId: 'd', name: 'View', kind: 'table', filterPropertyId: 'p', filterEquals: 'a',
    sortPropertyId: null, config: { columns: [], sort: [], filter: [{ property: 'p', in: ['a', 'c'] }, { property: 'q', equals: 'a' }] } })
  const merge = new Map<string, string | null>([['a', 'b']])
  const merged = remapViewOptions(base, 'p', merge)
  expect(merged).toMatchObject({ filterPropertyId: 'p', filterEquals: 'b',
    config: { filter: [{ property: 'p', in: ['b', 'c'] }, { property: 'q', equals: 'a' }] } })
  const dropped = remapViewOptions(base, 'p', new Map([['a', null]]))
  expect(dropped).toMatchObject({ filterPropertyId: null, filterEquals: null, config: { filter: [{ property: 'p', in: ['c'] }, { property: 'q', equals: 'a' }] } })
  expect(remapViewOptions(base, 'other', merge)).toBeNull()
  const equalsClause = viewRecord.parse({ ...base, filterPropertyId: null, filterEquals: null, config: { columns: [], sort: [], filter: [{ property: 'p', equals: 'a' }] } })
  expect(remapViewOptions(equalsClause, 'p', merge)).toMatchObject({ config: { filter: [{ property: 'p', equals: 'b' }] } })
  const bare = viewRecord.parse({ ...base, config: null })
  expect(remapViewOptions(bare, 'p', merge)).toMatchObject({ filterEquals: 'b', config: null })
  expect(remapViewOptions({ ...bare, filterPropertyId: null, filterEquals: null }, 'p', merge)).toBeNull()
})

it('pages merged task activity newest first', () => {
  const comment = (id: string, at: string): TaskActivityItem => ({ kind: 'comment', id, at, authorId: 'a', body: id, resolved: false })
  const items = [comment('c1', '2026-01-01'), comment('c3', '2026-01-03'), comment('c2', '2026-01-02'), comment('d2', '2026-01-02')]
  const first = pageTaskActivity(items, 2, null)
  expect(first.items.map(item => item.id)).toEqual(['c3', 'd2'])
  const second = pageTaskActivity(items, 2, first.nextCursor)
  expect(second.items.map(item => item.id)).toEqual(['c2', 'c1'])
  expect(second.nextCursor).toBeNull()
  expect(pageTaskActivity(items, 1, 'missing').items.map(item => item.id)).toEqual(['c3'])
})

it('counts changed lines and summarizes check reports', () => {
  expect(countLineChanges(null, 'a\nb\n')).toEqual({ added: 2, removed: 0 })
  expect(countLineChanges('a\nb\n', 'a\nc\nd\n')).toEqual({ added: 2, removed: 1 })
  expect(countLineChanges('a\n', null)).toEqual({ added: 0, removed: 0 })
  expect(countLineChanges('a\n', 'a\n')).toEqual({ added: 0, removed: 0 })
  expect(summarizeChecks([])).toEqual({ total: 0, byCode: [], latest: null })
  const reports = [{ code: 'lint', message: 'one', createdAt: '2026-01-01' }, { code: 'test', message: 'two', createdAt: '2026-01-03' },
    { code: 'lint', message: 'three', createdAt: '2026-01-02' }]
  expect(summarizeChecks(reports)).toEqual({ total: 3, byCode: [{ code: 'lint', count: 2 }, { code: 'test', count: 1 }],
    latest: { code: 'test', message: 'two', createdAt: '2026-01-03' } })
  expect(summarizeChecks([{ code: 'a', message: '', createdAt: '1' }, { code: 'b', message: '', createdAt: '2' }]).byCode.map(row => row.code)).toEqual(['a', 'b'])
})
