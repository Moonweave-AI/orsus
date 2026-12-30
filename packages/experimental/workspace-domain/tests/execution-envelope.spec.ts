/** Unit tests for ExecutionEnvelopeService (`ctx.executionEnvelope`), `$local` Resident resolution, and subagent lineage inheritance. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import type { Session } from '@moonweaveai/orsus-session'
import * as domainPlugin from '../src/index.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

function fakeSession(id: string, opts: {
  readonly parentSession?: string
  readonly origin?: string
  readonly delegationDepth?: number
  readonly cwd?: string
  readonly spaceId?: string
} = {}): Session {
  const events = opts.spaceId === undefined ? [] : [{ type: 'space/context', data: { spaceId: opts.spaceId } }]
  return {
    id,
    header: {
      id,
      cwd: opts.cwd ?? '/tmp/demo',
      ...(opts.parentSession === undefined ? {} : { parentSession: opts.parentSession }),
      ...(opts.origin === undefined ? {} : { origin: opts.origin }),
      ...(opts.delegationDepth === undefined ? {} : { delegationDepth: opts.delegationDepth }),
    },
    snapshotEvents: () => events,
  } as never
}

describe('ExecutionEnvelopeService and $local Resident authority', () => {
  it('normalizes $local personaPage.spaceId to the real active Space UUID and allows the Resident to act without act.unknown-actor', async () => {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    const space = await ctx.spaceRegistry.createSpace('本地空间')
    const owner = (await ctx.spaceRegistry.inviteMember(space.id, null, 'Ada', 'owner', 'secret-1234')).principalId

    const residents = new Map<string, unknown>([
      ['res-local', {
        id: 'res-local',
        state: 'active',
        charter: { personaPage: { spaceId: '$local' }, autonomy: { 'write-domain': 3 } },
      }],
    ])
    ctx.provide('humanInbox' as never, { post: async () => ({ id: 'item-1' }), onChange: () => () => {}, registerApproverPolicy: () => () => {} } as never)
    ctx.provide('residents' as never, {
      get: (id: string) => residents.get(id),
      list: () => [...residents.values()],
      threads: () => [],
    } as never)
    ctx.provide('residentBindings' as never, {
      boundResidentId: (sid: string) => sid === 'ses-parent' ? 'res-local' : undefined,
    } as never)

    await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))

    const parentSession = fakeSession('ses-parent', { spaceId: '$local' })
    const childSession = fakeSession('ses-child', {
      parentSession: 'ses-parent',
      origin: 'subagent',
      delegationDepth: 1,
    })
    ctx.provide('sessions' as never, {
      get: (id: string) => id === 'ses-parent' ? parentSession : id === 'ses-child' ? childSession : undefined,
    } as never)

    const parentEnv = ctx.executionEnvelope.resolve({
      agent: { id: 'ses-parent', session: parentSession } as never,
    })
    expect(parentEnv.spaceId).toBe(space.id)
    expect(parentEnv.actor).toEqual({ kind: 'agent', id: 'res-local', spaceId: space.id, forMember: owner })
    expect(parentEnv.origin).toBe('main')
    expect(parentEnv.authority).toBe('full')

    const childEnv = ctx.executionEnvelope.resolve({
      agent: { id: 'ses-child', session: childSession } as never,
    })
    expect(childEnv.spaceId).toBe(space.id)
    expect(childEnv.actor).toEqual({ kind: 'agent', id: 'res-local', spaceId: space.id, forMember: owner })
    expect(childEnv.origin).toBe('subagent')
    expect(childEnv.delegationDepth).toBe(1)
    expect(childEnv.parentSessionId).toBe('ses-parent')

    const anchor = ctx.executionEnvelope.formatSubagentAnchor(childEnv)
    expect(anchor).toContain('Delegated Space execution anchor:')
    expect(anchor).toContain(space.id)

    const created = await ctx.workspaceDomain.act('createLabel', { name: 'P0', color: '#ef4444' }, childEnv.actor)
    expect(created.ok).toBe(true)
    expect(owner).toBeTruthy()
  })

  it('resolves Resident authorship and forMember when bound through workspaceComms', async () => {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    const space = await ctx.spaceRegistry.createSpace('Acme')
    const member = (await ctx.spaceRegistry.inviteMember(space.id, null, 'Chika', 'owner', 'secret-1234')).principalId

    const residents = new Map<string, unknown>([
      ['atlas', {
        id: 'atlas',
        state: 'active',
        charter: { personaPage: { spaceId: space.id }, autonomy: { 'write-domain': 3 } },
      }],
    ])
    ctx.provide('humanInbox' as never, { post: async () => ({ id: 'item-2' }), onChange: () => () => {}, registerApproverPolicy: () => () => {} } as never)
    ctx.provide('residents' as never, {
      get: (id: string) => residents.get(id),
      list: () => [...residents.values()],
      threads: () => [],
    } as never)
    ctx.provide('workspaceComms' as never, {
      boundResidentId: (sid: string) => (sid === 'ses-comms-1' ? 'atlas' : undefined),
    } as never)

    await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))

    const commsSession = fakeSession('ses-comms-1', { spaceId: space.id })
    ctx.provide('sessions' as never, {
      get: (id: string) => (id === 'ses-comms-1' ? commsSession : undefined),
    } as never)

    const env = ctx.executionEnvelope.resolve({
      agent: { id: 'ses-comms-1', session: commsSession } as never,
    })
    expect(env.actor).toEqual({ kind: 'agent', id: 'atlas', spaceId: space.id, forMember: member })

    const created = await ctx.workspaceDomain.act('createLabel', { name: 'AgentTag', color: '#3b82f6' }, env.actor)
    expect(created.ok).toBe(true)
    const activity = ctx.workspaceDomain.activity({}, { kind: 'human', id: member, spaceId: space.id })
    expect(activity.items[0]?.actor).toMatchObject({ kind: 'agent', id: 'atlas', forMember: member })
  })
})

describe('who a Session without a Resident acts as', () => {
  async function host() {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    await ctx.spaceRegistry.createSpace('Team')
    ctx.provide('humanInbox' as never, { onChange: () => () => {}, registerApproverPolicy: () => () => {} } as never)
    ctx.provide('residents' as never, { get: () => undefined, list: () => [], threads: () => [] } as never)
    await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))
    const members = (...roles: string[]) => vi.spyOn(ctx.spaceRegistry, 'listMembers')
      .mockReturnValue(roles.map(role => ({ principalId: `the-${role}`, role, status: 'active' })) as never)
    return { ctx, members, actorId: () => ctx.executionEnvelope.resolve().actor.id }
  }

  it('takes the owner, else an admin, else a member, else any active member', async () => {
    const { members, actorId } = await host()
    for (const [roles, expected] of [
      [['member', 'owner'], 'the-owner'], [['member', 'admin'], 'the-admin'], [['guest', 'member'], 'the-member'], [['guest'], 'the-guest'],
    ] as const) {
      members(...roles)
      expect(actorId()).toBe(expected)
    }
    members()
    expect(actorId).toThrow('No active member found')
  })

  it('takes the signed-in account and never lets the owner stand in for it', async () => {
    const { ctx, members, actorId } = await host()
    members('owner', 'member')
    const scope = vi.spyOn(ctx.spaceRegistry, 'getAccountScope').mockReturnValue({ mode: 'account', principalId: 'the-member' } as never)
    expect(actorId()).toBe('the-member')
    scope.mockReturnValue({ mode: 'account', principalId: 'somebody-else' } as never)
    expect(actorId).toThrow('No active member found')
  })

  it('takes the member who started the Session or its parent, not the owner or the account at this computer', async () => {
    const { ctx, members } = await host()
    const starters: Record<string, string> = { 'ses-guest': 'the-guest' }
    vi.spyOn(ctx.get('spaceRoot')!, 'starterOfSession').mockImplementation((id: string) => starters[id])
    members('owner', 'guest')
    const actorOf = (id: string, parentSession?: string) => ctx.executionEnvelope.resolve({
      agent: { id, session: fakeSession(id, parentSession === undefined ? {} : { parentSession }) } as never,
    }).actor
    expect(actorOf('ses-guest')).toMatchObject({ kind: 'human', id: 'the-guest' })
    expect(actorOf('ses-child', 'ses-guest').id).toBe('the-guest')
    vi.spyOn(ctx.spaceRegistry, 'getAccountScope').mockReturnValue({ mode: 'account', principalId: 'the-owner' } as never)
    expect(actorOf('ses-guest').id).toBe('the-guest')
    expect(actorOf('ses-other').id).toBe('the-owner')
    starters['ses-other'] = 'an-id-from-before-the-account'
    expect(actorOf('ses-other').id).toBe('the-owner')
  })

  it('gives nobody else\'s rights to the Session of a member who left or who is no member of the asked Space', async () => {
    const { ctx } = await host()
    vi.spyOn(ctx.get('spaceRoot')!, 'starterOfSession').mockReturnValue('ben')
    const lists: Record<string, readonly { principalId: string; role: string; status: string }[]> = {
      here: [{ principalId: 'ada', role: 'owner', status: 'active' }, { principalId: 'ben', role: 'member', status: 'removed' }],
      home: [{ principalId: 'ben', role: 'member', status: 'active' }],
      there: [{ principalId: 'ada', role: 'owner', status: 'active' }],
    }
    vi.spyOn(ctx.spaceRegistry, 'listMembers').mockImplementation(id => (lists[id] ?? []) as never)
    const resolve = (space: string, requestedSpaceId?: string) => () => ctx.executionEnvelope.resolve({
      agent: { id: `ses-${space}`, session: fakeSession(`ses-${space}`, { spaceId: space }) } as never,
      requestedSpaceId,
    })
    expect(resolve('here')).toThrow('not an active member')
    expect(resolve('home')().actor.id).toBe('ben')
    expect(resolve('home', 'there')).toThrow('not an active member')
  })

  it('prefers a Space where the authenticated account or peer principal is an active member before falling back to listSpaces()[0]', async () => {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    const oldSpace = await ctx.spaceRegistry.createSpace('Pre-Sign-In Local Space')
    await ctx.spaceRegistry.provisionLocalOwner(oldSpace.id, 'Local')
    const personalSpace = await ctx.spaceRegistry.createSpace('Alice Personal Space')
    const alice = (await ctx.spaceRegistry.inviteMember(personalSpace.id, null, 'Alice', 'owner', 'secret-1234')).principalId
    const teamSpace = await ctx.spaceRegistry.createSpace('Team Space')
    const bob = (await ctx.spaceRegistry.inviteMember(teamSpace.id, null, 'Bob', 'member', 'secret-5678')).principalId

    ctx.provide('humanInbox' as never, { onChange: () => () => {}, registerApproverPolicy: () => () => {} } as never)
    ctx.provide('residents' as never, { get: () => undefined, list: () => [], threads: () => [] } as never)
    await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))

    // 1. Signed-in account principal resolves to personalSpace instead of oldSpace (`listSpaces()[0]`).
    vi.spyOn(ctx.spaceRegistry, 'getAccountScope').mockReturnValue({ mode: 'account', principalId: alice } as never)
    const acctEnv = ctx.executionEnvelope.resolve({
      agent: { id: 'ses-unmounted-acct', session: fakeSession('ses-unmounted-acct') } as never,
    })
    expect(acctEnv.spaceId).toBe(personalSpace.id)
    expect(acctEnv.actor).toEqual({ kind: 'human', id: alice, spaceId: personalSpace.id })

    // 2. Authenticated peer principal on ctx.invocation prefers the Space where that peer is an active member.
    let activeInvocation: { peer: { principal: { kind: string; principalId?: string } } } | undefined
    ctx.root.accessor('invocation', { get: () => activeInvocation as never })
    ctx.provide('verifiedSpaceMember' as never, ((peer: { principal?: { principalId?: string } }) =>
      peer.principal?.principalId === bob ? { kind: 'space-member', spaceId: teamSpace.id, principalId: bob } : undefined) as never)
    activeInvocation = { peer: { principal: { kind: 'account', principalId: bob } } }

    const peerEnv = ctx.executionEnvelope.resolve({
      agent: { id: 'ses-unmounted-peer', session: fakeSession('ses-unmounted-peer') } as never,
    })
    expect(peerEnv.spaceId).toBe(teamSpace.id)
    expect(peerEnv.actor).toEqual({ kind: 'human', id: bob, spaceId: teamSpace.id })

    // 3. Session recorded in spaceRoot.spaceOfSession resolves to its recorded Space.
    activeInvocation = undefined
    await ctx.get('spaceRoot')!.noteSessionStarter(teamSpace.id, 'ses-recorded-team', bob)
    const recordedEnv = ctx.executionEnvelope.resolve({
      agent: { id: 'ses-recorded-team', session: fakeSession('ses-recorded-team') } as never,
    })
    expect(recordedEnv.spaceId).toBe(teamSpace.id)
    expect(recordedEnv.actor).toEqual({ kind: 'human', id: bob, spaceId: teamSpace.id })
  })
})

describe('whom an agent write is for', () => {
  async function shared(starters: Record<string, string> = {}) {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    const space = await ctx.spaceRegistry.createSpace('Shared')
    const owner = (await ctx.spaceRegistry.inviteMember(space.id, null, 'Ada', 'owner', 'secret-1234')).principalId
    ctx.provide('humanInbox' as never, { post: async () => ({ id: 'item-3' }), onChange: () => () => {}, registerApproverPolicy: () => () => {} } as never)
    ctx.provide('residents' as never, { get: () => undefined, list: () => [], threads: () => [] } as never)
    vi.spyOn(ctx.get('spaceRoot')!, 'starterOfSession').mockImplementation((id: string) => starters[id])
    await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))
    const agent = { id: 'ses-x', session: fakeSession('ses-x', { spaceId: space.id }) } as never
    return { ctx, space, owner, agent }
  }

  it('names the only person of a one-person Space, and nobody without a record in a shared one', async () => {
    const { ctx, space, owner, agent } = await shared()
    expect(ctx.executionEnvelope.memberBehind(space.id, agent)).toBe(owner)
    await ctx.spaceRegistry.inviteMember(space.id, owner, 'Ben', 'member', 'secret-5678')
    expect(ctx.executionEnvelope.memberBehind(space.id, agent)).toBeUndefined()
    expect(ctx.executionEnvelope.memberBehind(space.id, undefined)).toBeUndefined()
  })

  it('names the recorded starter of the Session', async () => {
    const starters: Record<string, string> = {}
    const { ctx, space, owner, agent } = await shared(starters)
    const ben = (await ctx.spaceRegistry.inviteMember(space.id, owner, 'Ben', 'member', 'secret-5678')).principalId
    starters['ses-x'] = ben
    expect(ctx.executionEnvelope.memberBehind(space.id, agent)).toBe(ben)
  })

  it('keeps a comment mention to the rights of the guest or removed member who wrote it', async () => {
    const { ctx, space, owner, agent } = await shared()
    const gia = (await ctx.spaceRegistry.inviteMember(space.id, owner, 'Gia', 'guest', 'secret-5678')).principalId
    vi.spyOn(ctx.spaceRegistry, 'getSessionWorkSet').mockImplementation(id => (id === 'ses-x'
      ? { id: 'ws', spaceId: space.id, authorizedBy: gia } : undefined) as never)
    expect(ctx.executionEnvelope.resolve({ agent }).actor).toMatchObject({ kind: 'human', id: gia })
    expect(ctx.executionEnvelope.memberBehind(space.id, agent)).toBe(gia)
    await ctx.spaceRegistry.removeMember(space.id, owner, gia)
    expect(() => ctx.executionEnvelope.resolve({ agent })).toThrow('not an active member')
    expect(ctx.executionEnvelope.memberBehind(space.id, agent)).toBe(gia)
  })

  it('lets the person at this computer act in another of their Spaces from a Session they started', async () => {
    const starters: Record<string, string> = {}
    const { ctx, space, agent } = await shared(starters)
    const second = await ctx.spaceRegistry.createSpace('Second')
    const here = (await ctx.spaceRegistry.provisionLocalOwner(second.id, 'Ada'))!.principalId
    const solo = await ctx.spaceRegistry.createSpace('Third')
    const there = (await ctx.spaceRegistry.provisionLocalOwner(solo.id, 'Ada'))!.principalId
    starters['ses-x'] = here
    expect(ctx.executionEnvelope.resolve({ agent, requestedSpaceId: solo.id }).actor.id).toBe(there)
    expect(space.id).not.toBe(solo.id)
  })

  it('keeps the member of an activity row in the stored record', async () => {
    const { ctx, space, owner } = await shared()
    const actor = { kind: 'human', id: owner, spaceId: space.id, agentAuthored: true, forMember: owner } as const
    expect((await ctx.workspaceDomain.act('createLabel', { name: 'Kept', color: '#3b82f6' }, actor)).ok).toBe(true)
    const rows = ctx.spaceRegistry.teamActivity({ spaceId: space.id, actorId: owner, limit: 10, cursor: null })
    expect(rows.items[0]).toMatchObject({ source: 'agent', forMember: owner })
  })
})
