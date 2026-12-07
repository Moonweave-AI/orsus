import type { Context } from '@moonweaveai/cordis'
import { SESSION_FORMAT_VERSION, SessionId } from '@moonweaveai/cantilune-session'
import { SessionAlreadyOwnedError, SessionPersistenceRevision } from '@moonweaveai/cantilune-session-persistence'
import type { SessionPersistenceSnapshot } from '@moonweaveai/cantilune-session-persistence'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionStorage } from '../src/storage.ts'
import type { SessionSummary } from '../src/types.ts'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 5, 1)
const id = (value: string): SessionId => SessionId(value)
const signal = (): AbortSignal => new AbortController().signal

const snapshot = (name: string, extra: Partial<SessionPersistenceSnapshot> = {}, createdAt = 1000): SessionPersistenceSnapshot => ({
  header: { version: SESSION_FORMAT_VERSION, id: id(name), createdAt, isSeeded: false, delegationDepth: 0 },
  revision: SessionPersistenceRevision(`rev:${name}`),
  ...extra,
})

const summary = (name: string, days: number, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId: id(name), updatedAt: NOW - days * DAY, agentAvailable: false, running: false, blank: false, formatStatus: 'current', ...extra,
})

interface Fixture {
  readonly storage: SessionStorage
  readonly discard: ReturnType<typeof vi.fn>
  readonly unarchive: ReturnType<typeof vi.fn>
  readonly live: Set<string>
  readonly pinned: string[]
}

function fixture(options: {
  items?: SessionSummary[]
  stored?: SessionPersistenceSnapshot[]
  hidden?: string[]
  persistence?: boolean
  discard?: (sessionId: SessionId) => Promise<boolean>
} = {}): Fixture {
  const discard = vi.fn(options.discard ?? (() => Promise.resolve(true)))
  const unarchive = vi.fn(() => Promise.resolve())
  const live = new Set<string>()
  const pinned: string[] = []
  const hidden = new Set(options.hidden ?? [])
  const persistence = { list: () => Promise.resolve(options.stored ?? []), discard }
  const ctx = {
    get: (name: string) => name === 'sessionPersistence' && options.persistence !== false ? persistence : undefined,
    sessions: { get: (sessionId: string) => live.has(sessionId) ? {} : undefined },
    workspaceRegistry: { get pinnedSessionIds() { return pinned }, unarchiveSession: unarchive },
  } as never as Context
  const storage = new SessionStorage(
    ctx,
    () => Promise.resolve(options.items ?? []),
    ids => Promise.resolve(new Set(ids.filter(value => !hidden.has(value)))),
  )
  return { storage, discard, unarchive, live, pinned }
}

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers() })

describe('SessionStorage.usage', () => {
  it('totals visible stored sessions and reports the oldest creation time', async () => {
    const { storage } = fixture({
      stored: [
        snapshot('a', { sizeBytes: 100, eventCount: 4 }, 500),
        snapshot('b', { sizeBytes: 50 }, 900),
        snapshot('c', { sizeBytes: 999 }, 100),
        snapshot('d'),
      ],
      hidden: ['c'],
    })
    expect(await storage.usage(signal())).toEqual({ sessions: 3, events: 4, bytes: 150, oldestCreatedAt: 500 })
  })

  it('reports zero without a persistence backend or stored sessions', async () => {
    expect(await fixture({ persistence: false }).storage.usage(signal())).toEqual({ sessions: 0, events: 0, bytes: 0 })
    expect(await fixture().storage.usage(signal())).toEqual({ sessions: 0, events: 0, bytes: 0 })
  })
})

describe('SessionStorage.prune selection', () => {
  const items = [
    summary('old', 120), summary('recent', 5),
    summary('parent', 200), summary('child', 200, { origin: 'subagent', parentSessionId: id('parent') }),
    summary('grand', 200, { origin: 'subagent', parentSessionId: id('child') }),
    summary('busy-parent', 200), summary('busy-child', 1, { origin: 'subagent', parentSessionId: id('busy-parent') }),
    summary('running', 300, { running: true }), summary('available', 300, { agentAvailable: true }),
    summary('pinned', 300), summary('unmigrated', 300, { formatStatus: 'migration-required' }),
    summary('hidden', 300), summary('live', 300),
    summary('orphan', 300, { origin: 'subagent', parentSessionId: id('missing') }),
    summary('forkless-child', 300, { origin: 'subagent' }),
  ]
  const stored = ['old', 'parent', 'child', 'grand', 'orphan', 'forkless-child'].map(name => snapshot(name, { sizeBytes: 10 }))

  it('previews whole idle lineages and skips live, running, pinned, hidden, unmigrated, and recently used ones', async () => {
    const fx = fixture({ items, stored: [...stored, snapshot('extra')], hidden: ['hidden'] })
    fx.pinned.push('pinned')
    fx.live.add('live')
    const result = await fx.storage.prune({ olderThanDays: 30, dryRun: true }, false, signal())
    expect(result).toEqual({ dryRun: true, cutoff: NOW - 30 * DAY, sessions: 6, bytes: 60, removed: 0 })
    expect(fx.discard).not.toHaveBeenCalled()
  })

  it('counts a selected Session without a stored log as zero bytes', async () => {
    const result = await fixture({ items, stored: stored.filter(row => row.header.id !== id('old')) }).storage.prune({ olderThanDays: 30, dryRun: true }, false, signal())
    expect(result).toMatchObject({ sessions: 9, bytes: 50 })
  })

  it('selects nothing inside the idle window', async () => {
    const result = await fixture({ items, stored }).storage.prune({ olderThanDays: 400, dryRun: true }, false, signal())
    expect(result).toMatchObject({ sessions: 0, bytes: 0 })
  })

  it('rejects days that are not a positive integer', async () => {
    const { storage } = fixture()
    for (const olderThanDays of [0, -1, 1.5, Number.NaN]) {
      await expect(storage.prune({ olderThanDays, dryRun: true }, true, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    }
  })

  it('fails when no persistence backend is mounted', async () => {
    await expect(fixture({ persistence: false }).storage.prune({ olderThanDays: 1, dryRun: true }, true, signal()))
      .rejects.toMatchObject({ code: 'gateway/internal' })
  })
})

describe('SessionStorage.prune removal', () => {
  const items = [summary('a', 90), summary('b', 90), summary('fresh', 1)]
  const stored = [snapshot('a', { sizeBytes: 7 }), snapshot('b', { sizeBytes: 3 })]

  it('removes the confirmed selection and clears stale archive entries', async () => {
    const fx = fixture({ items, stored })
    const result = await fx.storage.prune({ olderThanDays: 30, dryRun: false, expectedSessions: 2 }, true, signal())
    expect(result).toEqual({ dryRun: false, cutoff: NOW - 30 * DAY, sessions: 2, bytes: 10, removed: 2 })
    expect(fx.discard.mock.calls.map((call: unknown[]) => call[0])).toEqual([id('a'), id('b')])
    expect(fx.unarchive.mock.calls.map((call: unknown[]) => call[0])).toEqual([id('a'), id('b')])
  })

  it('refuses a removal that is not an owner call, lacks the preview count, or no longer matches it', async () => {
    const fx = fixture({ items, stored })
    await expect(fx.storage.prune({ olderThanDays: 30, dryRun: false, expectedSessions: 2 }, false, signal()))
      .rejects.toMatchObject({ code: 'session/prune-refused', details: { reason: 'owner-only' } })
    await expect(fx.storage.prune({ olderThanDays: 30, dryRun: false }, true, signal()))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(fx.storage.prune({ olderThanDays: 30, dryRun: false, expectedSessions: 5 }, true, signal()))
      .rejects.toMatchObject({ code: 'session/prune-refused', details: { reason: 'selection-changed', sessions: 2 } })
    expect(fx.discard).not.toHaveBeenCalled()
  })

  it('keeps a session a writer took after the selection and counts only real removals', async () => {
    const fx = fixture({
      items, stored,
      discard: (sessionId) => {
        if (sessionId === id('a')) return Promise.reject(new SessionAlreadyOwnedError(sessionId))
        return Promise.resolve(false)
      },
    })
    const result = await fx.storage.prune({ olderThanDays: 30, dryRun: false, expectedSessions: 2 }, true, signal())
    expect(result.removed).toBe(0)
    expect(fx.unarchive.mock.calls.map((call: unknown[]) => call[0])).toEqual([id('b')])
  })

  it('stops on an unexpected failure and reports how many were removed first', async () => {
    const fx = fixture({
      items, stored,
      discard: sessionId => sessionId === id('a') ? Promise.resolve(true) : Promise.reject(new Error('disk')),
    })
    const failure = await fx.storage.prune({ olderThanDays: 30, dryRun: false, expectedSessions: 2 }, true, signal())
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RemoteError)
    expect((failure as RemoteError).message).toContain('removed 1 of 2 sessions before "b" failed')
  })

  it('stops between sessions when cancelled', async () => {
    const fx = fixture({ items, stored })
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(fx.storage.prune({ olderThanDays: 30, dryRun: false, expectedSessions: 2 }, true, controller.signal))
      .rejects.toThrow('cancelled')
    expect(fx.discard).not.toHaveBeenCalled()
  })
})
