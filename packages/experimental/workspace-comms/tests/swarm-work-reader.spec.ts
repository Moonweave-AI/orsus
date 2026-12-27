/** The Host reader of the swarm work set: turns nobody typed still reach it, also after it has read a log once. */
import { describe, expect, it } from 'vitest'
import { SwarmWorkReader, registerSwarmWorkActions } from '../src/swarm-work.ts'

const turn = (seq: number, time: number) => [
  { type: 'turn/start', seq, time, data: {} },
  { type: 'turn/end', seq: seq + 1, time: time + 1, data: { reason: { kind: 'completed' } } },
]

function fixture() {
  const events = [...turn(1, 5_000)]
  const listeners: ((session: { id: string }) => void)[] = []
  const services: Record<string, unknown> = {
    // Created long ago and never prompted by the person, as the reused Session of an automation is.
    sessionController: { list: async () => ({ items: [{ sessionId: 's1', updatedAt: 10, running: false }] }) },
    sessionQuery: { readSession: async () => ({ events: [...events] }) },
  }
  const ctx = {
    get: (name: string) => services[name],
    logger: { warn: () => {} },
    on: (_name: string, listener: (session: { id: string }) => void) => { listeners.push(listener); return () => {} },
  }
  const c = {
    workspace: { query: () => ({ items: [], nextCursor: null }), registerAction: () => () => {} },
    registry: { getPrincipal: () => ({ kind: 'local-user' }) },
    inbox: { list: () => ({ items: [] }) },
    limits: { inboxWindow: 10 },
    residents: { get: () => undefined },
  }
  return { events, listeners, ctx, c }
}

const limits = {
  swarmWorkDays: 14, swarmWorkSessions: 500, swarmWorkRefreshMs: 4_000, swarmWorkReadBatch: 40, swarmWorkReadMs: 60_000,
  swarmSearchLimit: 50,
}
const actor = { id: 'me', kind: 'human', spaceId: 'space' } as never

describe('swarm work reader', () => {
  it('holds a Session by its newest turn, not by the last prompt of the person', async () => {
    const { ctx, c } = fixture()
    const reader = new SwarmWorkReader(c as never, ctx as never, limits)
    const signal = new AbortController().signal
    expect((await reader.read(actor, 4_000, signal)).items).toMatchObject([{ id: 'session:s1', updatedAt: 5_001 }])
    expect((await reader.read(actor, 6_000, signal)).items).toEqual([])
  })

  it('reads a log again after it grew', async () => {
    const { events, ctx, c } = fixture()
    const reader = new SwarmWorkReader(c as never, ctx as never, limits)
    const signal = new AbortController().signal
    await reader.read(actor, 0, signal)
    events.push(...turn(3, 7_000))
    reader.forget('s1')
    expect((await reader.read(actor, 0, signal)).items[0]?.runs).toHaveLength(2)
  })

  it('watches Session events once registered', () => {
    const { listeners, ctx, c } = fixture()
    registerSwarmWorkActions(c as never, ctx as never, limits)()
    expect(listeners).toHaveLength(1)
  })

  it('keeps unrecorded plain Sessions with a signed-in Host account owner while showing members only their own recorded Sessions', async () => {
    const events = [...turn(1, 5_000)]
    const starters = new Map<string, string>([['s-member', 'acct-member'], ['s-former', 'acct-former']])
    const services: Record<string, unknown> = {
      sessionController: {
        list: async () => ({
          items: [
            { sessionId: 's-host', updatedAt: 30, running: false },
            { sessionId: 's-member', updatedAt: 20, running: false },
            { sessionId: 's-former', updatedAt: 10, running: false },
          ],
        }),
      },
      sessionQuery: { readSession: async () => ({ events: [...events] }) },
      spaceRoot: { starterOfSession: (id: string) => starters.get(id) },
    }
    const ctx = {
      get: (name: string) => services[name],
      logger: { warn: () => {} },
      on: () => () => {},
    }
    const c = {
      workspace: { query: () => ({ items: [], nextCursor: null }), registerAction: () => () => {} },
      registry: {
        getAccountScope: () => ({ mode: 'account' as const, principalId: 'acct-owner' }),
        getPrincipal: () => ({ kind: 'account' as const }),
        hasLeftSpace: (_spaceId: string, id: string) => id === 'acct-former',
        listMembers: () => [
          { principalId: 'acct-owner', role: 'owner', status: 'active' },
          { principalId: 'acct-member', role: 'member', status: 'active' },
          { principalId: 'acct-guest', role: 'guest', status: 'active' },
        ],
      },
      inbox: { list: () => ({ items: [] }) },
      limits: { inboxWindow: 10 },
      residents: { get: () => undefined },
    }
    const reader = new SwarmWorkReader(c as never, ctx as never, limits)
    const signal = new AbortController().signal
    const ownerItems = (await reader.read({ id: 'acct-owner', kind: 'human', spaceId: 'space' }, 0, signal)).items
    expect(ownerItems.map(item => item.id)).toEqual(['session:s-host'])

    const memberItems = (await reader.read({ id: 'acct-member', kind: 'human', spaceId: 'space' }, 0, signal)).items
    expect(memberItems.map(item => item.id)).toEqual(['session:s-member'])

    const guestItems = (await reader.read({ id: 'acct-guest', kind: 'human', spaceId: 'space' }, 0, signal)).items
    expect(guestItems).toEqual([])

    const formerItems = (await reader.read({ id: 'acct-former', kind: 'human', spaceId: 'space' }, 0, signal)).items
    expect(formerItems).toEqual([])
  })
})

/** A Host with many stored Sessions and one record of each kind of work nothing has run. */
function filled(entities: Record<string, readonly object[]> = {}) {
  const rows = ['s1', 's2', 's3'].map((sessionId, index) => ({ sessionId, updatedAt: 9_000 - index, running: false }))
  const read: string[] = []
  const logs: Record<string, object[]> = {
    s1: turn(1, 8_000), s2: turn(1, 7_000),
    s3: [
      ...turn(1, 6_000),
      { type: 'turn/start', seq: 3, time: 6_100, data: {} },
      { type: 'tool/call', seq: 4, time: 6_101, data: { callId: 'c1', name: 'write_file', arguments: '{"path":"/w/report.md"}' } },
    ],
  }
  const services: Record<string, unknown> = {
    sessionController: { list: async () => ({ items: rows }) },
    sessionQuery: { readSession: async (id: string) => { read.push(id); return { events: logs[id] } } },
  }
  const ctx = { get: (name: string) => services[name], logger: { warn: () => {} }, on: () => () => {} }
  const c = {
    workspace: { query: (kind: string) => ({ items: entities[kind] ?? [], nextCursor: null }), registerAction: () => () => {} },
    registry: { getPrincipal: () => ({ kind: 'local-user' }) },
    inbox: { list: () => ({ items: [] }) },
    limits: { inboxWindow: 10 },
    residents: { get: (id: string) => id === 'res-a' ? { name: 'Nova' } : undefined },
  }
  return { rows, read, reader: (batch: number, search = 50, readMs = 60_000) => new SwarmWorkReader(c as never, ctx as never, {
    // The fixture's logs are dated at the start of the epoch.
    ...limits, swarmWorkDays: 100_000, swarmWorkReadBatch: batch, swarmWorkReadMs: readMs, swarmSearchLimit: search,
  }) }
}

describe('reading a set step by step', () => {
  it('shows the newest first, says more is coming, and fills the rest in later reads', async () => {
    const host = filled()
    const reader = host.reader(2)
    const signal = new AbortController().signal
    const first = await reader.read(actor, 0, signal)
    expect(first.items.map(item => item.id)).toEqual(['session:s1', 'session:s2'])
    expect(first).toMatchObject({ pending: true, refreshMs: 4_000 })
    const second = await reader.read(actor, 0, signal)
    expect(second.items).toHaveLength(3)
    expect(second.pending).toBe(false)
    expect(host.read).toEqual(['s1', 's2', 's3'])
  })

  it('answers when its time is up although more logs would fit, one log at least', async () => {
    const host = filled()
    const reader = host.reader(40, 50, 0)
    const signal = new AbortController().signal
    const first = await reader.read(actor, 0, signal)
    expect(first.items.map(item => item.id)).toEqual(['session:s1'])
    expect(first.pending).toBe(true)
    await reader.read(actor, 0, signal)
    expect((await reader.read(actor, 0, signal)).pending).toBe(false)
    expect(host.read).toEqual(['s1', 's2', 's3'])
  })

  it('lists active goals, projects and automations nothing has run, with their state', async () => {
    const host = filled({
      goal: [{ id: 'g1', title: 'Ship it', state: 'active', owner: 'res-a' }, { id: 'g2', title: 'Old', state: 'achieved' }],
      project: [{ id: 'p1', name: 'Site', status: 'active', lead: null }, { id: 'p2', name: 'Gone', status: 'trashed' }],
      schedule: [{ id: 'r1', title: 'Morning digest', paused: false }, { id: 'r2', title: 'Night sweep', paused: true }],
      automation: [{ id: 'r3', title: 'On new mail', on: true }],
      task: [{ id: 't1', title: 'Write notes', status: 'todo' }],
    })
    const { items } = await host.reader(40).read(actor, 0, new AbortController().signal)
    const plans = items.filter(item => item.sessionId === undefined).map(item => [item.id, item.state, item.agentName])
    expect(plans.sort()).toEqual([
      ['automation:r1', 'scheduled', ''], ['automation:r2', 'paused', ''], ['automation:r3', 'planned', ''],
      ['goal:g1', 'planned', 'Nova'], ['project:p1', 'planned', ''], ['task:t1', 'queued', ''],
    ])
  })
})

describe('searching the set', () => {
  it('finds a tool call and a file in a trace nobody unfolded', async () => {
    const found = await filled().reader(1).search(actor, { query: 'report.md' }, new AbortController().signal)
    expect(found.itemIds).toEqual(['session:s3'])
    expect(found.traces['session:s3']?.nodes.map(node => node.kind)).toEqual(['turn', 'tool', 'file'])
    expect(found.more).toBe(false)
  })

  it('stops at the limit and continues with another page', async () => {
    const reader = filled().reader(40, 1)
    const signal = new AbortController().signal
    const first = await reader.search(actor, { query: '', kind: 'turn' }, signal)
    expect(first.more).toBe(true)
    const all = await reader.search(actor, { query: '', kind: 'turn', pages: 10 }, signal)
    expect(all.itemIds.length).toBeGreaterThan(first.itemIds.length)
    expect(all.more).toBe(false)
  })
})
