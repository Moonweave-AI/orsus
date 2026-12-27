import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mayStopSession } from '@moonweaveai/orsus-space'
import type { RemoteCallAdmission, RemoteCallVerdict } from '@moonweaveai/orsus-typert-protocol'
import { guardSessionCalls, type SessionCaller } from '../src/session-guard.ts'

const MEMBERS = [
  { principalId: 'account-owner', role: 'owner', status: 'active' },
  { principalId: 'account-member', role: 'member', status: 'active' },
  { principalId: 'account-guest', role: 'guest', status: 'active' },
]

interface Host {
  readonly ownsSession?: boolean
  /** Receives who answered which approval. */
  readonly answered?: string[]
  readonly spaces?: readonly { id: string; createdAt: string; archived: boolean; lifecycle: string }[]
}

const SPACES = [
  { id: 's2', createdAt: '2026-02-01', archived: false, lifecycle: 'active' },
  { id: 's1', createdAt: '2026-01-01', archived: false, lifecycle: 'active' },
  { id: 's0', createdAt: '2025-01-01', archived: true, lifecycle: 'active' },
]

async function admit(
  caller: SessionCaller, endpoint: string, args: Record<string, unknown>, host: Host = {},
): Promise<RemoteCallVerdict> {
  const ctx = new Context()
  const spaces = new Map([['in-space', 's1'], ['members-own', 's1'], ['pending', 's1']])
  ctx.provide('spaceRegistry', {
    registerAccessTarget: () => () => {},
    listSpaces: () => host.spaces ?? SPACES,
    accessRequests: () => [],
    hasAccessGrant: (space: string, _kind: string, id: string) => space === 's1' && id === 'elsewhere-granted',
    listMembers: () => MEMBERS,
    hasLeftSpace: () => false,
    isLocalOwnerPrincipal: () => false,
    getPrincipal: (id: string) => ({ kind: id.startsWith('agent') ? 'agent' : 'account' }),
    getPage: (id: string) => id === 'page-1' ? { spaceId: 's1' } : undefined,
  })
  ctx.provide('spaceRoot', {
    spaceOfSession: (id: string) => spaces.get(id),
    starterOfSession: (id: string) => id === 'members-own' ? 'account-member' : undefined,
  })
  ctx.provide('approval', {
    listPending: () => [{ requestId: 'r1', sessionId: 'pending' }],
    noteAnsweringPerson: (requestId: string, by: string) => { host.answered?.push(`${requestId} by ${by}`); return true },
  })
  guardSessionCalls(ctx, { caller: () => caller, ownsSession: () => Promise.resolve(host.ownsSession === true) })
  const call: RemoteCallAdmission = { endpoint, args, peer: undefined as never }
  const verdict = await ctx.waterfall('remote/admit-call', call, () => Promise.resolve({}))
  await ctx.fiber.dispose()
  return verdict
}

const person = (principalId: string, local = false): SessionCaller => ({ kind: 'person', principalId, local })

describe('Session action admission', () => {
  it('ties a mounted project to the caller, its current host writer, exact directory and Space', async () => {
    const ctx = new Context()
    let caller: SessionCaller = person('account-owner')
    let writable = true
    let owner = 's1'
    const started: string[] = []
    ctx.provide('spaceRegistry', {
      registerAccessTarget: () => () => {},
      listSpaces: () => [],
      authorizeProject(space: string, id: string, actor: string) {
        if (space !== 's1' || id !== 'm1' || actor !== 'account-owner') throw new Error('not authorized')
        return { id, directoryWorkspaceId: 'ws' }
      },
      assertMountWriter(id: string, host: string) {
        if (!writable || id !== 'm1' || !host) throw new Error('no writer')
      },
    })
    ctx.provide('spaceRoot', {
      locatePath: () => ({ spaceId: owner }),
      spaceOfSession: () => owner,
      noteSessionStarter: (space: string, id: string, actor: string) => { started.push(space, id, actor) },
    })
    ctx.provide('verifiedSpaceMember' as never, (() => caller.kind === 'unknown' ? undefined
      : { spaceId: 's1', principalId: caller.principalId, kind: 'space-member' }) as never)
    guardSessionCalls(ctx, { caller: () => caller, ownsSession: async () => true })
    const access = (id = 'ws') => ctx.mountedProjectSessions.authorize(
      { endpoint: 'session/create', args: {}, peer: undefined as never },
      { spaceId: 's1', mountId: 'm1' }, { id, path: '/project' },
    )
    expect(() => access('other')).toThrow()
    const pending = access()
    owner = 's2'
    expect(() => access()).toThrow()
    owner = 's1'
    writable = false
    await expect(pending.bind('denied')).rejects.toThrow()
    expect(() => access()).toThrow()
    writable = true
    caller = person('account-guest')
    expect(() => access()).toThrow()
    expect(() => { pending.verify() }).toThrow()
    caller = { kind: 'unknown' }
    expect(() => access()).toThrow()
    caller = person('account-owner')
    await access().bind('new')
    expect(started).toEqual(['s1', 'new', 'account-owner'])
    await ctx.fiber.dispose()
  })

  it.each([
    ['session/prompt', { request: { sessionId: 'in-space' } }],
    ['session/cancel', { request: { sessionId: 'in-space' } }],
    ['session/allowFolder', { request: { sessionId: 'in-space', path: '/work' } }],
    ['schedule/createFromForm', { request: { sessionId: 'in-space', schedule: {} } }],
    ['environmentView/setTakeoverBrowsing', { agentId: 'in-space' }],
    ['environmentView/startTakeover', { agentId: 'in-space' }],
    ['permissionPresets/resolvePendingApproval', { requestId: 'r1' }],
    ['userQuestions/answer', { agentId: 'in-space' }],
    ['event:approval/request', { sessionId: 'in-space' }],
  ])('refuses a guest, a stranger, and an unknown caller at %s', async (endpoint, args) => {
    await expect(admit(person('account-guest'), endpoint, args)).resolves.toEqual({ refused: 'space-guest' })
    await expect(admit(person('account-stranger'), endpoint, args)).resolves.toEqual({ refused: 'space-not-a-member' })
    await expect(admit({ kind: 'unknown' }, endpoint, args)).resolves.toEqual({ refused: 'space-not-a-member' })
    await expect(admit(person('account-member'), endpoint, args)).resolves.toEqual({})
  })

  it('names the person who answers an approval, and names nobody for a refused or anonymous answer', async () => {
    const answered: string[] = []
    const answer = (caller: SessionCaller) => admit(caller, 'permissionPresets/resolvePendingApproval', { requestId: 'r1' }, { answered })
    await answer(person('account-member'))
    await answer({ kind: 'host', principalId: 'account-owner' })
    await answer(person('account-guest'))
    await answer({ kind: 'host' })
    expect(answered).toEqual(['r1 by account-member', 'r1 by account-owner'])
    await admit(person('account-member'), 'event:approval/request', { sessionId: 'pending', requestId: 'r1' }, { answered })
    await admit(person('account-member'), 'event:user-questions/request', { sessionId: 'pending', requestId: 'r1' }, { answered })
    expect(answered).toEqual(['r1 by account-member', 'r1 by account-owner', 'r1 by account-member'])
  })

  it('lets a guest only read a Session outside every Space, which the earliest Space shows, until a request is approved', async () => {
    const call = (endpoint: string, sessionId: string) => admit(person('account-guest'), endpoint, { request: { sessionId } })
    await expect(call('session/prompt', 'elsewhere')).resolves.toEqual({ refused: 'space-guest' })
    await expect(call('session/prompt', 'elsewhere-granted')).resolves.toEqual({})
    await expect(call('environmentView/setTakeoverBrowsing', 'elsewhere-granted')).resolves.toEqual({ refused: 'space-guest' })
    await expect(call('session/restore', 'elsewhere-granted')).resolves.toEqual({ refused: 'space-guest' })
  })

  it('leaves a Session outside every Space to everyone else, and the unsigned Host person unrestricted', async () => {
    for (const caller of [person('account-member'), person('account-stranger'), { kind: 'unknown' } as const]) {
      await expect(admit(caller, 'session/prompt', { request: { sessionId: 'elsewhere' } })).resolves.toEqual({})
    }
    await expect(admit({ kind: 'host' }, 'session/prompt', { request: { sessionId: 'in-space' } })).resolves.toEqual({})
  })

  it('stops a Session from elsewhere by the same rule as session/cancel', async () => {
    const spaces = {
      listSpaces: () => SPACES,
      listMembers: () => MEMBERS,
      hasLeftSpace: () => false,
      isLocalOwnerPrincipal: () => false,
      hasAccessGrant: (space: string, _kind: string, id: string) => space === 's1' && id === 'elsewhere-granted',
    } as never
    for (const [sessionId, spaceId] of [['in-space', 's1'], ['elsewhere', undefined], ['elsewhere-granted', undefined]] as const) {
      for (const principalId of ['account-owner', 'account-member', 'account-guest', 'account-stranger']) {
        const verdict = await admit(person(principalId), 'session/cancel', { request: { sessionId } })
        expect([sessionId, principalId, mayStopSession(spaces, spaceId, sessionId, principalId)])
          .toEqual([sessionId, principalId, verdict.refused === undefined])
      }
    }
  })

  it('lets only a manager restore the Session of another person', async () => {
    const restore = (id: string) => ({ request: { sessionId: id } })
    await expect(admit(person('account-member'), 'session/restore', restore('in-space')))
      .resolves.toEqual({ refused: 'space-managers-only' })
    await expect(admit(person('account-member'), 'session/restore', restore('members-own'))).resolves.toEqual({})
    await expect(admit(person('account-owner'), 'session/restore', restore('members-own'))).resolves.toEqual({})
  })

  it('makes a signed-in member act as themself, not as the owner', async () => {
    await expect(admit(person('account-member', true), 'spaceController/createPage', { request: { spaceId: 's1', actorId: 'owner' } }))
      .resolves.toEqual({ args: { request: { spaceId: 's1', actorId: 'account-member' } } })
    await expect(admit(person('account-member', true), 'spaceController/createPage', { request: { spaceId: 's1', actorId: 'account-owner' } }))
      .resolves.toEqual({ refused: 'signed-in-as-another-person' })
    await expect(admit(person('account-owner', true), 'spaceController/createPage', { request: { spaceId: 's1', actorId: 'owner' } }))
      .resolves.toEqual({})
  })

  it('answers a call that names no Session by refusing it, except an approval request that is already gone', async () => {
    await expect(admit(person('account-member'), 'session/prompt', { request: {} }))
      .resolves.toEqual({ refused: 'space-session-unknown' })
    await expect(admit(person('account-member'), 'permissionPresets/resolvePendingApproval', { requestId: 'gone' })).resolves.toEqual({})
  })

  it('takes the Space with the lower id as the earliest of two created at the same time', async () => {
    const spaces = ['s9', 's1'].map(id => ({ id, createdAt: '2026-01-01', archived: false, lifecycle: 'active' }))
    await expect(admit(person('account-guest'), 'session/prompt', { sessionId: 'elsewhere-granted' }, { spaces })).resolves.toEqual({})
  })

  it('lets a member at this computer restore a Session without a starter only when their account holds it', async () => {
    const restore = { request: { sessionId: 'in-space' } }
    await expect(admit(person('account-member', true), 'session/restore', restore, { ownsSession: true })).resolves.toEqual({})
    await expect(admit(person('account-member', true), 'session/restore', restore))
      .resolves.toEqual({ refused: 'space-managers-only' })
    await expect(admit(person('account-member'), 'session/restore', restore, { ownsSession: true }))
      .resolves.toEqual({ refused: 'space-managers-only' })
  })

  it('reads the Space from the addressed page and replaces the owner in arguments without a request object', async () => {
    const member = person('account-member', true)
    for (const key of ['pageId', 'projectId', 'taskPageId']) {
      await expect(admit(member, 'spaceController/editPage', { [key]: 'page-1', authorId: 'owner' }))
        .resolves.toEqual({ args: { [key]: 'page-1', authorId: 'account-member' } })
    }
    await expect(admit(member, 'spaceController/editPage', { pageId: 'unknown-page', authorId: 'owner' })).resolves.toEqual({})
    await expect(admit(member, 'spaceController/editPage', { authorId: 'owner' })).resolves.toEqual({})
  })

  it('records the visit of the signed-in member under their own name, and leaves an agent actor as it is', async () => {
    const member = person('account-member', true)
    await expect(admit(member, 'spaceController/visitPage', { request: { pageId: 'page-1', principalId: 'owner' } }))
      .resolves.toEqual({ args: { request: { pageId: 'page-1', principalId: 'account-member' } } })
    await expect(admit(member, 'spaceController/editPage', { request: { spaceId: 's1', actorId: 'agent-1' } })).resolves.toEqual({})
  })

  it('refuses another member, guest, or departed member prompting an unrecorded Host work Session while keeping Host owners and shared group chats usable', async () => {
    const runAdmit = async (caller: SessionCaller, endpoint: string, sessionId: string) => {
      const ctx = new Context()
      ctx.provide('spaceRegistry', {
        registerAccessTarget: () => () => {},
        listSpaces: () => SPACES,
        accessRequests: () => [],
        hasAccessGrant: () => false,
        listMembers: () => MEMBERS,
        hasLeftSpace: (_space: string, id: string) => id === 'account-left',
        isLocalOwnerPrincipal: (id: string) => id.startsWith('local-owner-'),
        getPrincipal: (id: string) => ({ kind: id.startsWith('local-owner-') ? 'local-user' : 'account' }),
        getSessionWorkSet: (id: string) => id === 'host-work' || id === 'member-work'
          ? { spaceId: 's1', authorizedBy: id === 'member-work' ? 'account-member' : 'owner' }
          : undefined,
      } as never)
      ctx.provide('spaceRoot', {
        spaceOfSession: (id: string) => id === 'elsewhere-work' ? undefined : 's1',
        starterOfSession: (id: string) => id === 'member-work' ? 'account-member' : undefined,
      } as never)
      ctx.provide('workspaceComms' as never, {
        boundResidentId: (id: string) => id === 'group-chat' || id === 'elsewhere-work' ? 'scout' : undefined,
      } as never)
      ctx.provide('spaceChat' as never, {
        groupHoldsSession: (id: string, member: { principal: string }) => id === 'group-chat' && ['account-owner', 'account-member'].includes(member.principal),
      } as never)
      guardSessionCalls(ctx, { caller: () => caller, ownsSession: () => Promise.resolve(false) })
      const call: RemoteCallAdmission = { endpoint, args: { request: { sessionId } }, peer: undefined as never }
      const verdict = await ctx.waterfall('remote/admit-call', call, () => Promise.resolve({}))
      await ctx.fiber.dispose()
      return verdict
    }

    // Unrecorded Host work Session: Host owner and local-owner-* keep access; another member, guest, and departed member are refused.
    await expect(runAdmit(person('account-owner'), 'session/prompt', 'host-work')).resolves.toEqual({})
    await expect(runAdmit(person('local-owner-s2'), 'session/prompt', 'host-work')).resolves.toEqual({})
    await expect(runAdmit(person('account-member'), 'session/prompt', 'host-work'))
      .resolves.toEqual({ refused: 'This conversation belongs to another member.' })
    await expect(runAdmit(person('account-member'), 'session/prompt', 'elsewhere-work'))
      .resolves.toEqual({ refused: 'This conversation belongs to another member.' })
    await expect(runAdmit(person('account-guest'), 'session/prompt', 'host-work'))
      .resolves.toEqual({ refused: 'space-guest' })
    await expect(runAdmit(person('account-left'), 'session/prompt', 'host-work'))
      .resolves.toEqual({ refused: 'space-not-a-member' })

    // Recorded starter keeps their own work Session; owner does not stand in or hijack it.
    await expect(runAdmit(person('account-member'), 'session/prompt', 'member-work')).resolves.toEqual({})
    await expect(runAdmit(person('account-owner'), 'session/prompt', 'member-work'))
      .resolves.toEqual({ refused: 'This conversation belongs to another member.' })

    // Shared group conversation stays usable for active group members, but not guests or departed members.
    await expect(runAdmit(person('account-member'), 'session/prompt', 'group-chat')).resolves.toEqual({})
    await expect(runAdmit(person('account-guest'), 'session/prompt', 'group-chat'))
      .resolves.toEqual({ refused: 'space-guest' })
    await expect(runAdmit(person('account-left'), 'session/prompt', 'group-chat'))
      .resolves.toEqual({ refused: 'space-not-a-member' })

    // session/fork and session/forWork refuse guests and departed members while allowing active members.
    await expect(runAdmit(person('account-member'), 'session/fork', 'host-work')).resolves.toEqual({})
    await expect(runAdmit(person('account-guest'), 'session/fork', 'host-work'))
      .resolves.toEqual({ refused: 'space-guest' })
    await expect(runAdmit(person('account-left'), 'session/fork', 'host-work'))
      .resolves.toEqual({ refused: 'space-not-a-member' })
    await expect(runAdmit(person('account-guest'), 'session/forWork', 'host-work'))
      .resolves.toEqual({ refused: 'space-guest' })
    await expect(runAdmit(person('account-left'), 'session/forWork', 'host-work'))
      .resolves.toEqual({ refused: 'space-not-a-member' })
  })
})
