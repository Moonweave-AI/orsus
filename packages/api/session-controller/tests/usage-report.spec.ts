import { describe, expect, it } from 'vitest'
import type { MessageId, TokenUsage } from '@moonweaveai/orsus-llm'
import { SESSION_FORMAT_VERSION, SessionLogOffset, type SessionHeader, type SessionEvent, type SessionId, type SessionSeq } from '@moonweaveai/orsus-session'
import type { ToolCallId } from '@moonweaveai/orsus-llm'
import { collectUsage, emptyUsageReport, foldUsage, type FoldedSession } from '../src/usage-report.ts'

const seq = (value: number): SessionSeq => value as SessionSeq
const id = 'session-1' as SessionId

function assistant(time: number, model: string, usage?: Partial<TokenUsage>): SessionEvent<'assistant/message'> {
  return {
    type: 'assistant/message', seq: seq(time), time, surfaceOp: 'append',
    data: {
      turn: 1, step: 1, stream: [],
      message: {
        id: 'm' as MessageId, role: 'assistant', content: [],
        source: { kind: 'model', provider: 'p', model },
      },
      ...(usage === undefined ? {} : { usage: { inputTokens: 0, outputTokens: 0, ...usage } }),
    },
  }
}

function titled_(title: string): SessionEvent<'session/title'> {
  return { type: 'session/title', seq: seq(1), time: 1, data: { title, messageSeqs: [], source: { kind: 'user' } } }
}

function tool(time: number, name: string): SessionEvent<'tool/call'> {
  return {
    type: 'tool/call', seq: seq(time), time,
    data: { turn: 1, step: 1, callId: 'c' as ToolCallId, name, arguments: '{}' },
  }
}

function user(time: number): SessionEvent<'user/message'> {
  return {
    type: 'user/message', seq: seq(time), time, surfaceOp: 'append',
    data: { id: 'u' as MessageId, role: 'user', content: [], source: { kind: 'model', provider: 'p', model: 'm' } },
  }
}

describe('usage report', () => {
  it('attributes output to the tools used in the step and ignores non-positive counts', () => {
    const into = emptyUsageReport()
    const bucket = { points: [...into.points], calls: [...into.calls], messages: [...into.messages] }
    foldUsage('s', 'Chat', [
      tool(10, 'read'),
      assistant(20, 'orsus', { outputTokens: 4, reasoningTokens: 2, cacheReadTokens: 8, inputTokens: 0 }),
      tool(30, 'skill'),
      assistant(40, 'orsus', { outputTokens: Number.NaN, reasoningTokens: -1, cacheReadTokens: 1, inputTokens: 3 }),
      user(50),
      { type: 'turn/start', seq: seq(60), time: 5, data: { turn: 1 } },
    ], bucket, 0, '')
    expect(bucket.calls.map(call => call.kind)).toEqual(['plugin', 'skill'])
    expect(bucket.points[0]).toMatchObject({ plugin: 4, skill: 0, output: 0, reasoning: 2, cacheRead: 8, cacheMiss: 0, model: 'orsus' })
    expect(bucket.points[1]).toMatchObject({ skill: 0, output: 0, reasoning: 0, cacheRead: 1, cacheMiss: 3 })
    expect(bucket.messages.map(message => message.role)).toEqual(['assistant', 'assistant', 'user'])
    expect(bucket.messages[0]?.cache).toBe('hit')
    expect(bucket.messages[1]?.cache).toBe('hit')
    const timed = foldUsage('s', 'Chat', [user(1_000), assistant(1_000 + 30 * 60_000, 'orsus', { outputTokens: 2 })], { points: [], calls: [], messages: [] }, 0, '')
    expect(timed.longestTaskMs).toBe(30 * 60_000)
    expect([...timed.days.values()][0]).toBe(2)
  })

  it('keeps plain output when a step calls no tool and drops events before the window', () => {
    const bucket = { points: [], calls: [], messages: [] }
    foldUsage('s', 'Chat', [assistant(10, 'old', { outputTokens: 9 }), assistant(100, 'new', { outputTokens: 2 })], bucket, 50, '')
    expect(bucket.points).toEqual([expect.objectContaining({ model: 'new', output: 2 })])
  })

  it('reads recent sessions and skips a log that cannot be opened', async () => {
    const signal = new AbortController().signal
    const report = await collectUsage({
      listSessions: async () => [
        { header: { version: SESSION_FORMAT_VERSION, id, createdAt: 5, isSeeded: false }, live: true, persisted: true, formatStatus: 'migration-required' },
        { header: { version: SESSION_FORMAT_VERSION, id: 'gone' as SessionId, createdAt: 4, isSeeded: false }, live: false, persisted: true },
        { header: { version: SESSION_FORMAT_VERSION, id: 'kept' as SessionId, createdAt: 3, isSeeded: false }, live: true, persisted: true },
      ],
      readSession: async (sessionId) => {
        if (sessionId === 'gone') throw new Error('missing')
        return {
          session: { version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 3, isSeeded: false },
          inheritedEventCount: SessionLogOffset(0),
          events: [assistant(80, 'orsus', { outputTokens: 6 })],
        }
      },
    }, 100, signal)
    expect(report.points).toEqual([expect.objectContaining({ sessionId: 'kept', output: 6 })])
    expect(report.points[0]?.title).toBeUndefined()
  })

  it('never leaks raw UUIDs or resident-* ids as titles and resolves readable resident metadata', async () => {
    const signal = new AbortController().signal
    const uuidId = '550e8400-e29b-41d4-a716-446655440000' as SessionId
    const residentNamed = 'resident-11111111-1111-4111-8111-111111111111' as SessionId
    const residentAnonymous = 'resident-22222222-2222-4222-8222-222222222222' as SessionId
    const report = await collectUsage({
      listSessions: async () => [
        { header: { version: SESSION_FORMAT_VERSION, id: uuidId, createdAt: 3, isSeeded: false }, live: true, persisted: true },
        { header: { version: SESSION_FORMAT_VERSION, id: residentNamed, createdAt: 2, isSeeded: false }, live: true, persisted: true },
        { header: { version: SESSION_FORMAT_VERSION, id: residentAnonymous, createdAt: 1, isSeeded: false }, live: true, persisted: true },
      ],
      readSession: async sessionId => ({
        session: { version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 1, isSeeded: false },
        inheritedEventCount: SessionLogOffset(0),
        events: [...sessionId === uuidId ? [titled_(uuidId)] : [], assistant(80, 'orsus', { outputTokens: 5 })],
      }),
    }, 100, signal, {
      resolveTitle: (sessionId) => {
        if (sessionId === residentNamed) return 'Nova · Release Ops'
        if (sessionId === residentAnonymous) return residentAnonymous
        return undefined
      },
    })
    const byId = new Map(report.points.map(point => [point.sessionId, point]))
    expect(byId.get(uuidId)?.title).toBeUndefined()
    expect(byId.get(residentNamed)?.title).toBe('Nova · Release Ops')
    expect(byId.get(residentAnonymous)?.title).toBeUndefined()
  })

  it('rethrows an aborted log or title read', async () => {
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false as const }
    const record = { header, live: true, persisted: true }
    const reading = new AbortController()
    await expect(collectUsage({
      listSessions: async () => [record],
      readSession: async () => { reading.abort(); throw new Error('read aborted') },
    }, 100, reading.signal)).rejects.toThrow('read aborted')
    const titling = new AbortController()
    await expect(collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events: [] }),
    }, 100, titling.signal, { resolveTitle: () => { titling.abort(); throw new Error('title aborted') } })).rejects.toThrow('title aborted')
    const named = await collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events: [] }),
    }, 100, new AbortController().signal)
    expect(named).toEqual({ points: [], calls: [], messages: [], longestTaskMs: 0, days: [] })
    const titled = await collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events: [titled_('Named'), assistant(80, 'orsus', { outputTokens: 1 })] }),
    }, 100, new AbortController().signal)
    expect(titled.points[0]?.title).toBe('Named')
    expect(titled.points[0]?.parentId).toBe('')
    const events = [assistant(80, 'orsus', { outputTokens: 1 })]
    const child = await collectUsage({
      listSessions: async () => [{ header: { ...header, origin: 'subagent', parentSession: 'parent' as SessionId }, live: true, persisted: true }],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events }),
    }, 100, new AbortController().signal)
    expect(child.points[0]?.parentId).toBe('parent')
    const orphan = await collectUsage({
      listSessions: async () => [{ header: { ...header, origin: 'subagent' }, live: true, persisted: true }],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events }),
    }, 100, new AbortController().signal)
    expect(orphan.points[0]?.parentId).toBe('')
    const hidden = await collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events }),
    }, 100, new AbortController().signal, async () => false)
    expect(hidden.points).toEqual([])
    const shown = await collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events }),
    }, 100, new AbortController().signal, async () => true)
    expect(shown.points).toHaveLength(1)
  })

  it('reads a stored Session again only after its log changes, and keeps the window current', async () => {
    const signal = new AbortController().signal
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false as const }
    const day = 24 * 60 * 60 * 1000
    const reads: string[] = []
    let events = [assistant(2 * day, 'orsus', { outputTokens: 1 }), assistant(20 * day, 'orsus', { outputTokens: 2 })]
    let live = false
    const query = {
      listSessions: async () => [{ header, live, persisted: true }],
      readSession: async () => { reads.push('read'); return { session: header, inheritedEventCount: SessionLogOffset(0), events } },
    }
    const folded = new Map<string, FoldedSession>()
    const report = (now: number, revision: string) => collectUsage(query, now, signal, { folded, revisions: new Map([[id, revision]]) })
    expect((await report(25 * day, 'a')).points).toHaveLength(2)
    // Unchanged log: the kept fold answers, and rows that left the window are dropped from it.
    expect((await report(40 * day, 'a')).points.map(point => point.output)).toEqual([2])
    expect(reads).toHaveLength(1)
    events = [...events, assistant(39 * day, 'orsus', { outputTokens: 3 })]
    expect((await report(40 * day, 'b')).points.map(point => point.output)).toEqual([2, 3])
    expect(reads).toHaveLength(2)
    // A live log can be ahead of its stored revision, so it is always read.
    live = true
    await report(40 * day, 'b')
    expect(reads).toHaveLength(3)
    // Sessions that left the report are forgotten.
    await collectUsage({ ...query, listSessions: async () => [] }, 40 * day, signal, { folded })
    expect(folded.size).toBe(0)
  })

  it('answers after its time is used up and continues with the missing Sessions', async () => {
    const headers = ['a', 'b', 'c'].map((name, index): SessionHeader =>
      ({ version: SESSION_FORMAT_VERSION, id: name as SessionId, createdAt: 9 - index, isSeeded: false as const }))
    const reads: string[] = []
    const query = {
      listSessions: async () => headers.map(header => ({ header, live: false, persisted: true })),
      readSession: async (sessionId: SessionId) => {
        reads.push(sessionId)
        // A damaged log must not use up the one read that every call makes.
        if (sessionId === 'a') throw new Error('damaged')
        return { session: headers[1]!, inheritedEventCount: SessionLogOffset(0), events: [assistant(80, 'orsus', { outputTokens: 1 })] }
      },
    }
    const options = { folded: new Map<string, FoldedSession>(), revisions: new Map(headers.map(header => [header.id, 'r'])), budgetMs: 0 }
    const signal = new AbortController().signal
    const first = await collectUsage(query, 100, signal, options)
    expect(first.points.map(point => point.sessionId)).toEqual(['b'])
    expect(first.pending).toBe(1)
    const second = await collectUsage(query, 100, signal, options)
    expect(second.points.map(point => point.sessionId)).toEqual(['b', 'c'])
    expect(second.pending).toBeUndefined()
    expect(reads).toEqual(['a', 'b', 'a', 'c'])
  })

  it('uses a stored title and stops when the read is aborted', async () => {
    const controller = new AbortController()
    await expect(collectUsage({
      listSessions: async () => {
        controller.abort()
        return [{ header: { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false }, live: true, persisted: true }]
      },
      readSession: async () => { throw new Error('should not read') },
    }, 100, controller.signal)).rejects.toThrow(/aborted|Abort/u)
  })
})
