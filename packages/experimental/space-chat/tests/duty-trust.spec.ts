import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import AgentRegistry, { type Agent } from '@moonweaveai/cantilune-agent'
import { Config as BusConfig, createAgentBusPlugin } from '@moonweaveai/cantilune-experimental-agent-bus'
import { Config as DutyConfig, createDutyPlugin } from '@moonweaveai/cantilune-experimental-duty'
import { InboxItemId, type HumanInboxService, type NewInboxItem } from '@moonweaveai/cantilune-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId, type MemberRef, type ResidentView } from '@moonweaveai/cantilune-experimental-resident/types'
import type { UserMessage } from '@moonweaveai/cantilune-llm'
import SessionStore, { SessionId } from '@moonweaveai/cantilune-session'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import { Config as ChatConfig, createSpaceChatPlugin } from '../src/index.ts'
import { respondDuty, view } from './harness.ts'

interface IntegrationOptions {
  readonly chatClaimsAllOwners?: boolean
  /** Provide extra Host services before the chat plugin mounts. */
  readonly prepare?: (ctx: Context, ids: { readonly otherSpaceId: string; readonly ownerPrincipal: string }) => void
}

async function bootIntegration(options: IntegrationOptions = {}) {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  ctx.provide('sessionPersistence', {
    flush: () => Promise.resolve(),
  } as Partial<Context['sessionPersistence']> as Context['sessionPersistence'])
  ctx.provide('residentTriage', {
    resolveModel: ({ provider = 'fixture', model }) => Promise.resolve({ provider, model }),
    openThread: () => Promise.reject(new Error('Use explicit test triage.')),
  })
  await ctx.plugin(SpaceRegistry)
  const space = await ctx.spaceRegistry.createSpace('Team Space')
  const owner = await ctx.spaceRegistry.provisionLocalOwner(space.id, 'Owner Ada')
  const viewerSpace = await ctx.spaceRegistry.createSpace('Other Space')
  const member = await ctx.spaceRegistry.provisionLocalOwner(viewerSpace.id, 'Member Bob')
  if (owner === undefined || member === undefined) throw new Error('expected provisioned owners')
  await ctx.spaceRegistry.setMember(space.id, member.principalId, 'member')

  const residentA = ResidentId('resident-a')
  const residentB = ResidentId('resident-b')
  const withSpace = (resident: ResidentView): ResidentView => ({
    ...resident,
    charter: { ...resident.charter, personaPage: { spaceId: space.id, pageId: 'persona' } },
  })
  const residents = new Map<ResidentId, ResidentView>([
    [residentA, withSpace(view(residentA, 'Ada', [respondDuty('respond-chat', {})]))],
    [residentB, withSpace(view(residentB, 'Bea', []))],
  ])
  const followups: UserMessage[] = []
  ctx.provide('residents', {
    get: (id: ResidentId) => residents.get(id),
    list: () => [...residents.values()],
    threads: () => [],
    onChange: () => () => {},
    registerThreadAdmissionPrecondition: () => () => {},
    registerIdentityMessage: () => () => {},
    openThread: (id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      inject: () => {},
      followup: (message: UserMessage) => { followups.push(message) },
    } as Partial<Agent> as Agent),
  } as Partial<ResidentService> as ResidentService)

  ctx.provide('humanInbox', {
    post: (item: NewInboxItem) => Promise.resolve({
      ...item,
      id: InboxItemId('in-1'),
      state: 'open' as const,
      createdAt: clock.now().getTime(),
      basis: item.basis ?? {},
    }),
  } as Partial<HumanInboxService> as HumanInboxService)

  options.prepare?.(ctx, { otherSpaceId: viewerSpace.id, ownerPrincipal: owner.principalId })
  let next = 0
  const createId = () => `${++next}`
  await ctx.plugin(createAgentBusPlugin({ clock, createId }), BusConfig({})).await()
  await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: 'fixture/triage' })).await()
  ctx.duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
    eventId: event.id, dutyId, act: true,
  }))))
  await ctx.plugin(
    createSpaceChatPlugin({
      clock,
      createId,
      ...(options.chatClaimsAllOwners === true ? { isOwnerPrincipal: () => true } : {}),
    }),
    ChatConfig({}),
  ).await()

  const ownerRef: MemberRef = { kind: 'human', principal: owner.principalId }
  const memberRef: MemberRef = { kind: 'human', principal: member.principalId }
  const agentARef: MemberRef = { kind: 'agent', resident: residentA }
  const agentBRef: MemberRef = { kind: 'agent', resident: residentB }
  const channel = await ctx.spaceChat.createChannel({
    scope: { kind: 'space', ref: space.id },
    members: [ownerRef, memberRef, agentARef, agentBRef],
  })
  return { ctx, space, viewerSpace, channel, ownerRef, memberRef, agentARef, agentBRef, followups }
}

describe('space-chat and DutyService admission trust integration', () => {
  it('assigns verified to an authenticated Space owner, untrusted to a non-owner member, and internal to a peer resident', async () => {
    const h = await bootIntegration()

    const fromOwner = await h.ctx.spaceChat.postMessage(h.ownerRef, {
      channelId: h.channel.id,
      content: 'Owner instruction for @agent:resident-a',
    })
    expect(fromOwner.trigger.trust).toBe('verified')
    expect(fromOwner.trigger.principal).toBe(h.ownerRef.principal)
    expect(fromOwner.deliveries).toEqual([
      expect.objectContaining({ status: 'delivered', resident: h.agentARef.resident, via: 'duty' }),
    ])

    const fromMember = await h.ctx.spaceChat.postMessage(h.memberRef, {
      channelId: h.channel.id,
      content: 'Non-owner request for @agent:resident-a',
    })
    expect(fromMember.trigger.trust).toBe('untrusted')
    expect(fromMember.trigger.principal).toBe(h.memberRef.principal)
    expect(fromMember.deliveries).toEqual([
      expect.objectContaining({ status: 'delivered', resident: h.agentARef.resident, via: 'duty' }),
    ])

    const fromPeer = await h.ctx.spaceChat.postMessage(h.agentBRef, {
      channelId: h.channel.id,
      content: 'Peer update for @agent:resident-a',
    })
    expect(fromPeer.trigger.trust).toBe('internal')
    expect(fromPeer.trigger.principal).toBeUndefined()
    expect(fromPeer.trigger.authorResident).toBe(h.agentBRef.resident)
    expect(fromPeer.deliveries).toEqual([
      expect.objectContaining({ status: 'delivered', resident: h.agentARef.resident, via: 'duty' }),
    ])

    expect(h.followups.map(message => message.source.kind === 'duty-trigger' ? message.source.trust : undefined)).toEqual([
      'verified',
      'untrusted',
      'internal',
    ])
  })

  it('downgrades a non-owner chat trigger to untrusted at Duty admission even if the producer claims verified', async () => {
    const h = await bootIntegration({ chatClaimsAllOwners: true })

    const fromMember = await h.ctx.spaceChat.postMessage(h.memberRef, {
      channelId: h.channel.id,
      content: 'Spoofed verified claim for @agent:resident-a',
    })
    expect(fromMember.trigger.trust).toBe('verified')
    expect(fromMember.deliveries).toEqual([
      expect.objectContaining({ status: 'delivered', resident: h.agentARef.resident, via: 'duty' }),
    ])
    expect(h.followups[0]?.source).toMatchObject({ kind: 'duty-trigger', trust: 'untrusted' })
  })

  describe('owner lookup from mounted Host services', () => {
    const provide = (ctx: Context, name: string, value: unknown): void => { ctx.provide(name as never, value as never) }
    const orphanChannel = (h: Awaited<ReturnType<typeof bootIntegration>>) => h.ctx.spaceChat.createChannel({
      scope: { kind: 'space', ref: 'unregistered-space' },
      members: [h.ownerRef, h.memberRef, h.agentARef],
    })
    const trustOf = async (h: Awaited<ReturnType<typeof bootIntegration>>, channelId: typeof h.channel.id, author: MemberRef) =>
      (await h.ctx.spaceChat.postMessage(author, { channelId, content: 'Hello @agent:resident-a' })).trigger.trust

    it('also counts ownership of the organization pages Space', async () => {
      const h = await bootIntegration({ prepare: (ctx, ids) => { provide(ctx, 'organizationPagesSpace', ids.otherSpaceId) } })
      expect(await trustOf(h, h.channel.id, h.memberRef)).toBe('verified')
    })

    it('rejects a sender that is not a registered human principal', async () => {
      const h = await bootIntegration()
      const ghost: MemberRef = { kind: 'human', principal: 'unregistered-principal' }
      const channel = await h.ctx.spaceChat.createChannel({ scope: { kind: 'space', ref: h.space.id }, members: [ghost, h.agentARef] })
      expect(await trustOf(h, channel.id, ghost)).toBe('untrusted')
    })

    it('uses the local Space owner resolver when no registry Space matches the channel', async () => {
      const h = await bootIntegration({
        prepare: (ctx, ids) => { provide(ctx, 'resolveLocalSpaceOwner', () => ({ principalId: ids.ownerPrincipal })) },
      })
      const channel = await orphanChannel(h)
      expect(await trustOf(h, channel.id, h.ownerRef)).toBe('verified')
      expect(await trustOf(h, channel.id, h.memberRef)).toBe('untrusted')
    })

    it('falls back to the organization owner check and fails closed when it throws', async () => {
      const org = await bootIntegration({
        prepare: (ctx, ids) => {
          provide(ctx, 'resolveLocalSpaceOwner', () => undefined)
          provide(ctx, 'org', { isOwner: (principal: string) => principal === ids.ownerPrincipal })
        },
      })
      const orgChannel = await orphanChannel(org)
      expect(await trustOf(org, orgChannel.id, org.ownerRef)).toBe('verified')
      expect(await trustOf(org, orgChannel.id, org.memberRef)).toBe('untrusted')
      const closed = await bootIntegration({
        prepare: (ctx) => { provide(ctx, 'org', { isOwner: () => { throw new Error('registry closed') } }) },
      })
      expect(await trustOf(closed, (await orphanChannel(closed)).id, closed.ownerRef)).toBe('untrusted')
    })
  })
})
