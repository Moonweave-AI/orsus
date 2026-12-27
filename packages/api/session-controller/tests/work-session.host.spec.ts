import type { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session'
import { describe, expect, it, vi } from 'vitest'
import type { SessionCommandController } from '../src/commands.ts'
import { SessionWorkSessions, workSessionId } from '../src/work-session.ts'

function world(deleted: SessionId[] = [], archived: SessionId[] = []) {
  const live = new Map<SessionId, { append: ReturnType<typeof vi.fn> }>()
  const create = vi.fn(async ({ sessionId }: { sessionId: SessionId }) => { live.set(sessionId, { append: vi.fn() }) })
  const unarchiveSession = vi.fn(async () => {})
  const ctx = {
    sessionProjections: { register: () => {}, stateOf: () => null },
    workspaceRegistry: { deletedSessionIds: deleted, archivedSessionIds: archived, unarchiveSession },
    sessions: { get: (id: SessionId) => live.get(id), checkUse: () => undefined },
    get: () => undefined,
  }
  const sessions = new SessionWorkSessions(Object.assign(Object.create(null) as Context, ctx),
    Object.assign(Object.create(null) as SessionCommandController, { create }))
  return { sessions, create, live, unarchiveSession }
}

describe('session for <kind, id>', () => {
  it('creates one Session for concurrent starts and continues it afterwards', async () => {
    const { sessions, create, live } = world()
    const [first, second] = await Promise.all([
      sessions.forWork({ kind: 'task', ref: 't1' }), sessions.forWork({ kind: 'task', ref: 't1' }),
    ])
    expect(second).toBe(first)
    expect(create).toHaveBeenCalledTimes(1)
    expect(live.get(first.sessionId)?.append).toHaveBeenCalledWith('session/work', { kind: 'task', ref: 't1' }, { ignorable: true })
    expect(await sessions.forWork({ kind: 'task', ref: 't1' })).toEqual({ sessionId: first.sessionId, created: false })
  })

  it('keeps kinds apart, restores an archived Session and replaces a deleted one', async () => {
    expect(workSessionId('task', 'a')).not.toBe(workSessionId('goal', 'a'))
    const gone = workSessionId('goal', 'g')
    const replaced = await world([gone]).sessions.forWork({ kind: 'goal', ref: 'g' })
    expect(replaced.sessionId).toBe(workSessionId('goal', 'g', 1))
    const archived = world([], [gone])
    await archived.sessions.forWork({ kind: 'goal', ref: 'g' })
    await archived.sessions.forWork({ kind: 'goal', ref: 'g' })
    expect(archived.unarchiveSession).toHaveBeenCalledWith(gone)
  })

  it.each(['task', 'project', 'goal', 'automation', 'computer', 'message', 'chat', 'side-chat', 'worker'] as const)(
    'gives one %s Session for two starts',
    async (kind) => {
      const { sessions, create } = world()
      const first = await sessions.forWork({ kind, ref: 'item' })
      expect(await sessions.forWork({ kind, ref: 'item' })).toEqual({ sessionId: first.sessionId, created: false })
      expect(create).toHaveBeenCalledTimes(1)
      expect(sessions.idFor({ kind, ref: 'item' })).toBe(first.sessionId)
    },
  )

  it('continues a Session the item already linked, and replaces it once it is deleted', async () => {
    const old = 'session-from-before' as SessionId
    const kept = world()
    kept.live.set(old, { append: vi.fn() })
    expect(await kept.sessions.forWork({ kind: 'goal', ref: 'g', keep: old })).toEqual({ sessionId: old, created: false })
    expect(kept.create).not.toHaveBeenCalled()
    expect(kept.live.get(old)?.append).toHaveBeenCalledWith('session/work', { kind: 'goal', ref: 'g' }, { ignorable: true })
    const gone = world([old])
    expect(await gone.sessions.forWork({ kind: 'goal', ref: 'g', keep: old }))
      .toEqual({ sessionId: workSessionId('goal', 'g'), created: true })
  })

  it('gives a member their own Session when the item\'s Session belongs to someone else', async () => {
    const theirs = workSessionId('goal', 'g')
    const append = vi.fn()
    const live = new Set<SessionId>([theirs])
    const ctx = {
      sessionProjections: { register: () => {}, stateOf: () => null },
      workspaceRegistry: { deletedSessionIds: [], archivedSessionIds: [theirs], unarchiveSession: vi.fn() },
      sessions: { get: (id?: SessionId) => id !== undefined && live.has(id) ? { append } : undefined, checkUse: () => undefined },
      get: () => undefined,
    }
    const create = vi.fn(async ({ sessionId }: { sessionId: SessionId }) => { live.add(sessionId) })
    const sessions = new SessionWorkSessions(Object.assign(Object.create(null) as Context, ctx),
      Object.assign(Object.create(null) as SessionCommandController, { create }), undefined,
      async id => id !== theirs)
    const mine = workSessionId('goal', 'g', 1)
    expect(await sessions.forWork({ kind: 'goal', ref: 'g', keep: theirs })).toEqual({ sessionId: mine, created: true })
    expect(await sessions.forWork({ kind: 'goal', ref: 'g' })).toEqual({ sessionId: mine, created: false })
    expect(ctx.workspaceRegistry.unarchiveSession).not.toHaveBeenCalled()
  })

  it('isolates concurrent starts from different members and honors a fallback sessionId from create', async () => {
    let activePrincipal: { kind: string; id: string } | undefined
    const owners = new Map<SessionId, string>()
    const live = new Map<SessionId, { append: ReturnType<typeof vi.fn> }>()
    const ctx = {
      get invocation() {
        return activePrincipal === undefined ? undefined : { peer: { principal: activePrincipal } }
      },
      sessionProjections: { register: () => {}, stateOf: () => null },
      workspaceRegistry: { deletedSessionIds: [], archivedSessionIds: [], unarchiveSession: vi.fn() },
      sessions: { get: (id: SessionId) => live.get(id), checkUse: () => undefined },
      get: () => undefined,
    }
    const create = vi.fn(async ({ sessionId }: { sessionId: SessionId }) => {
      const who = owners.size === 0 ? 'member-a' : 'member-b'
      await Promise.resolve()
      const actualId = who === 'member-b' && sessionId === workSessionId('goal', 'shared', 1)
        ? ('session-fallback-minted' as SessionId)
        : sessionId
      owners.set(actualId, who)
      live.set(actualId, { append: vi.fn() })
      return { sessionId: actualId }
    })
    let checkingFor = 'member-a'
    const sessions = new SessionWorkSessions(
      Object.defineProperties(Object.create(null) as Context, Object.getOwnPropertyDescriptors(ctx)),
      Object.assign(Object.create(null) as SessionCommandController, { create }),
      undefined,
      async id => owners.get(id) === checkingFor,
    )
    activePrincipal = { kind: 'account', id: 'member-a' }
    const callA = sessions.forWork({ kind: 'goal', ref: 'shared' })
    activePrincipal = { kind: 'account', id: 'member-b' }
    checkingFor = 'member-b'
    const callB = sessions.forWork({ kind: 'goal', ref: 'shared' })
    const [resA, resB] = await Promise.all([callA, callB])
    expect(resA).toEqual({ sessionId: workSessionId('goal', 'shared', 0), created: true })
    expect(resB).toEqual({ sessionId: 'session-fallback-minted', created: true })
  })

  it('refuses an item without identity', async () => {
    await expect(world().sessions.forWork({ kind: 'chat', ref: ' ' })).rejects.toMatchObject({ code: 'gateway/bad-request' })
  })

  it('keeps an unrecorded Host work Session for the Host owner, starts a member their own Session, and refuses guests and departed members', async () => {
    const live = new Map<SessionId, { append: ReturnType<typeof vi.fn> }>()
    const starters = new Map<string, string>()
    const spaces = new Map<string, string>()
    const gen0 = workSessionId('task', '["s1","t-shared"]', 0)
    live.set(gen0, { append: vi.fn() })
    spaces.set(gen0, 's1')

    const services = new Map<string, unknown>([
      ['spaceRegistry', {
        getSpace: (id: string) => id === 's1' ? { id: 's1' } : undefined,
        listSpaces: () => [{ id: 's1', createdAt: '2026-01-01', archived: false, lifecycle: 'active' }],
        listMembers: () => [
          { principalId: 'local-owner-s1', role: 'owner', status: 'active' },
          { principalId: 'member-bob', role: 'member', status: 'active' },
          { principalId: 'guest-gus', role: 'guest', status: 'active' },
        ],
        hasLeftSpace: (_spaceId: string, principalId: string) => principalId === 'member-left',
        isLocalOwnerPrincipal: (id: string) => id.startsWith('local-owner-'),
        getAccountScope: () => ({ mode: 'unrestricted' as const }),
      }],
      ['spaceRoot', {
        spaceOfSession: (id: string) => spaces.get(id),
        starterOfSession: (id: string) => starters.get(id),
        noteSessionStarter: async (spaceId: string, sessionId: string, principalId: string) => {
          spaces.set(sessionId, spaceId)
          starters.set(sessionId, principalId)
        },
      }],
      ['verifiedSpaceMember', (peer: { member?: { spaceId: string; principalId: string } }) => peer.member],
    ])
    const create = vi.fn(async ({ sessionId }: { sessionId: SessionId }) => {
      live.set(sessionId, { append: vi.fn() })
      return { sessionId }
    })
    const ctx = {
      sessionProjections: { register: () => {}, stateOf: () => null },
      workspaceRegistry: { deletedSessionIds: [], archivedSessionIds: [], unarchiveSession: vi.fn() },
      sessions: { get: (id: SessionId) => live.get(id), checkUse: () => undefined },
      get: (key: string) => services.get(key),
    }
    const sessions = new SessionWorkSessions(
      Object.assign(Object.create(null) as Context, ctx),
      Object.assign(Object.create(null) as SessionCommandController, { create }),
    )
    const callAs = (principalId: string) => ({
      peer: {
        principal: { kind: 'owner' as const },
        member: { spaceId: 's1', principalId },
      },
    }) as never

    // Host local owner (including another Space's local-owner-*) keeps the unrecorded Host Session.
    expect(await sessions.forWork({ kind: 'task', ref: '["s1","t-shared"]' }, callAs('local-owner-s2')))
      .toEqual({ sessionId: gen0, created: false })

    // Another human member does not get gen0 (nor an explicit `keep: gen0`); they get their own Session with starter recorded.
    const memberFirst = await sessions.forWork(
      { kind: 'task', ref: '["s1","t-shared"]', keep: gen0 },
      callAs('member-bob'),
    )
    expect(memberFirst).toEqual({ sessionId: workSessionId('task', '["s1","t-shared"]', 1), created: true })
    expect(starters.get(memberFirst.sessionId)).toBe('member-bob')
    expect(await sessions.forWork({ kind: 'task', ref: '["s1","t-shared"]' }, callAs('member-bob')))
      .toEqual({ sessionId: memberFirst.sessionId, created: false })

    // Guest and member who left are refused with clear words.
    await expect(sessions.forWork({ kind: 'task', ref: '["s1","t-shared"]' }, callAs('guest-gus')))
      .rejects.toMatchObject({ code: 'remote-access/denied' })
    await expect(sessions.forWork({ kind: 'task', ref: '["s1","t-shared"]' }, callAs('member-left')))
      .rejects.toMatchObject({ code: 'remote-access/denied' })
  })
})
