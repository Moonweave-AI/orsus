/** The one set of work items: what lanes, figures, queue, and graph read from it, and the placement of the graph. */
import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { scopeWork, withLiveSessions, workCounts, workName, workQueueRows, workRecords } from '../src/client/work-set.ts'
import { GRAPH_ROW, buildWorkTree, layoutWorkTree, type PlacedNode } from '../src/client/work-graph.ts'
import type { SwarmWorkItem } from '../src/client/work-types.ts'

const t = makeTranslate(en) as never

const item = (id: string, change: Partial<SwarmWorkItem> = {}): SwarmWorkItem => ({
  id, kind: 'chat', title: id, agentId: 'atlas', agentName: 'Atlas', state: 'done', updatedAt: 1, toolCalls: 0,
  runs: [{ id: 'turn:1', startMs: 1, endMs: 2, status: 'done' }], ...change,
})

const items = [
  item('session:a', { sessionId: 'a', state: 'running' }),
  item('worker:w', { kind: 'worker', parentId: 'session:a', state: 'queued', runs: [], agentId: 'codex', agentName: 'Codex' }),
  item('session:b', { sessionId: 'b', kind: 'message', title: '' }),
]

describe('the one work set', () => {
  it('counts every item once and gives every item an invocation record and a queue row', () => {
    const counts = workCounts(items)
    expect((Object.values(counts) as number[]).reduce((sum, value) => sum + value, 0)).toBe(items.length)
    expect(counts).toMatchObject({ running: 1, queued: 1, done: 1 })
    expect(workRecords(items, [], t).map(run => run.id)).toEqual(['session:a#turn:1', 'session:b#turn:1'])
    expect(workQueueRows([], items, t).map(row => row.stage)).toEqual(['in_progress', 'waiting', 'completed'])
  })

  it('gives a recorded result only to the invocation the recorded run covers', () => {
    const twice = [item('session:a', { sessionId: 'a', runs: [
      { id: 'turn:1', startMs: 10, endMs: 20, status: 'done' }, { id: 'turn:2', startMs: 100, endMs: 110, status: 'done' },
    ] })]
    const stored = [{ id: 'r', title: 'r', agent: 'atlas', session: 'a', status: 'done', startedAt: 11, endedAt: 19, result: { summary: 'Fixed' } }]
    expect(workRecords(twice, stored as never, t).map(run => [run.id, run.result?.summary]))
      .toEqual([['session:a#turn:2', undefined], ['session:a#turn:1', 'Fixed']])
  })

  it('names work without a name of its own after its kind', () => {
    expect(workName(items[2]!, t)).toBe(en['work.kind.message'])
  })

  it('shows a Session that just started before the next answer, and one that waits for the person', () => {
    const live = [
      { sessionId: 'a', agentId: 'atlas', state: 'waiting' as const, since: 5 },
      { sessionId: 'b', agentId: 'atlas', state: 'thinking' as const, since: 6 },
      { sessionId: 'new', agentId: 'scout', state: 'tool' as const, since: 7 },
    ]
    const shown = withLiveSessions(items, live, { new: 'Check the build' })
    expect(shown.map(entry => [entry.id, entry.state])).toEqual([
      ['session:new', 'running'], ['session:a', 'waiting'], ['worker:w', 'queued'], ['session:b', 'running'],
    ])
    expect(shown[0]).toMatchObject({ title: 'Check the build', agentId: 'scout', sessionId: 'new' })
    expect(shown[3]?.runs.map(run => run.status)).toEqual(['done', 'running'])
    expect(withLiveSessions(items, undefined, {})).toBe(items)
  })

  it('keeps what a chat started in the scope of that chat, without other Spaces', () => {
    expect(scopeWork(items, { foreignSessionIds: new Set(), sessionIds: new Set(['a']) }).map(entry => entry.id))
      .toEqual(['session:a', 'worker:w'])
    expect(scopeWork(items, { foreignSessionIds: new Set(['b']) })).toHaveLength(2)
  })
})

/** Whether two nodes of one column are closer than a row. */
function overlapping(placed: readonly PlacedNode[]): boolean {
  const columns = Map.groupBy(placed, entry => entry.x)
  return [...columns.values()].some((column) => {
    const rows = column.map(entry => entry.y).toSorted((a, b) => a - b)
    return rows.some((y, index) => index > 0 && y - rows[index - 1]! < GRAPH_ROW)
  })
}

describe('the graph', () => {
  const many = Array.from({ length: 2_000 }, (_, index) => item(`session:${String(index)}`, { agentId: `agent-${String(index % 20)}` }))

  it('places 2000 work items within 500 ms without overlaps', () => {
    const started = performance.now()
    const placed = layoutWorkTree(buildWorkTree('Space', many, {}, t), new Map(), 1)
    expect(performance.now() - started).toBeLessThan(500)
    expect(placed).toHaveLength(2_021)
    expect(overlapping(placed)).toBe(false)
  })

  it('unfolds a recorded trace by click, hides depth when zoomed out, and keeps the path to a search match', () => {
    const traces = { 'session:a': { itemId: 'session:a', truncated: false, nodes: [
      { id: 'turn:1', kind: 'turn' as const, label: 'Fix the build', at: 1 },
      { id: 'call:1', parentId: 'turn:1', kind: 'tool' as const, label: 'read', at: 2 },
    ] } }
    const tree = buildWorkTree('Space', items, traces, t)
    expect(layoutWorkTree(tree, new Map(), 1).map(entry => entry.node.id)).not.toContain('session:a/turn:1')
    expect(layoutWorkTree(tree, new Map([['session:a', true]]), 1).map(entry => entry.node.id)).toContain('session:a/turn:1')
    expect(layoutWorkTree(tree, new Map([['session:a', true]]), 0.3).map(entry => entry.depth)).toEqual([0, 1])
    expect(layoutWorkTree(tree, new Map(), 1, { query: 'read', kind: null }).map(entry => entry.node.id))
      .toEqual(['space', 'agent:atlas', 'session:a', 'session:a/turn:1', 'session:a/call:1'])
  })

  it('keeps a node the person unfolded open at every zoom', () => {
    const tree = buildWorkTree('Space', items, {
      'session:a': { itemId: 'session:a', truncated: false, nodes: [{ id: 'turn:1', kind: 'turn', label: 'Fix', at: 1 }] },
    }, t)
    const far = layoutWorkTree(tree, new Map([['agent:atlas', true], ['session:a', true]]), 0.3)
    expect(far.map(entry => entry.node.id)).toContain('session:a/turn:1')
    expect(layoutWorkTree(tree, new Map([['agent:atlas', false]]), 1).map(entry => entry.node.id)).not.toContain('session:a')
  })
})
