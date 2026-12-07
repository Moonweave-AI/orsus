import { describe, expect, it } from 'vitest'
import type { MessageId, TokenUsage } from '@moonweaveai/orsus-llm'
import { SESSION_FORMAT_VERSION, SessionLogOffset, type SessionHeader, type SessionEvent, type SessionId, type SessionSeq } from '@moonweaveai/orsus-session'
import type { ToolCallId } from '@moonweaveai/orsus-llm'
import { collectUsage, emptyUsageReport, foldUsage } from '../src/usage-report.ts'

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
      readTitle: async () => { throw new Error('title') },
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
        events: [assistant(80, 'orsus', { outputTokens: 5 })],
      }),
      readTitle: async sessionId => sessionId === uuidId
        ? { title: uuidId, messageSeqs: [], source: { kind: 'user' }, eventSeq: seq(1), updatedAt: 1 }
        : undefined,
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
      readTitle: async () => undefined,
    }, 100, reading.signal)).rejects.toThrow('read aborted')
    const titling = new AbortController()
    await expect(collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events: [] }),
      readTitle: async () => { titling.abort(); throw new Error('title aborted') },
    }, 100, titling.signal)).rejects.toThrow('title aborted')
    const named = await collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events: [] }),
      readTitle: async () => undefined,
    }, 100, new AbortController().signal)
    expect(named).toEqual({ points: [], calls: [], messages: [], longestTaskMs: 0, days: [] })
    const titled = await collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events: [assistant(80, 'orsus', { outputTokens: 1 })] }),
      readTitle: async () => ({ title: 'Named', messageSeqs: [], source: { kind: 'user' }, eventSeq: seq(1), updatedAt: 1 }),
    }, 100, new AbortController().signal)
    expect(titled.points[0]?.title).toBe('Named')
    expect(titled.points[0]?.parentId).toBe('')
    const events = [assistant(80, 'orsus', { outputTokens: 1 })]
    const child = await collectUsage({
      listSessions: async () => [{ header: { ...header, origin: 'subagent', parentSession: 'parent' as SessionId }, live: true, persisted: true }],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events }),
      readTitle: async () => undefined,
    }, 100, new AbortController().signal)
    expect(child.points[0]?.parentId).toBe('parent')
    const orphan = await collectUsage({
      listSessions: async () => [{ header: { ...header, origin: 'subagent' }, live: true, persisted: true }],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events }),
      readTitle: async () => undefined,
    }, 100, new AbortController().signal)
    expect(orphan.points[0]?.parentId).toBe('')
    const hidden = await collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events }),
      readTitle: async () => undefined,
    }, 100, new AbortController().signal, async () => false)
    expect(hidden.points).toEqual([])
    const shown = await collectUsage({
      listSessions: async () => [record],
      readSession: async () => ({ session: header, inheritedEventCount: SessionLogOffset(0), events }),
      readTitle: async () => undefined,
    }, 100, new AbortController().signal, async () => true)
    expect(shown.points).toHaveLength(1)
  })

  it('uses a stored title and stops when the read is aborted', async () => {
    const controller = new AbortController()
    await expect(collectUsage({
      listSessions: async () => {
        controller.abort()
        return [{ header: { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false }, live: true, persisted: true }]
      },
      readSession: async () => { throw new Error('should not read') },
      readTitle: async () => undefined,
    }, 100, controller.signal)).rejects.toThrow(/aborted|Abort/u)
  })
})
