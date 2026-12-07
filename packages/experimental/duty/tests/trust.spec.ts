import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import AgentRegistry, { type Agent } from '@moonweaveai/cantilune-agent'
import type { UserMessage } from '@moonweaveai/cantilune-llm'
import SessionStore, { SessionId } from '@moonweaveai/cantilune-session'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { DutyId, ResidentId, type Charter, type ResidentView } from '@moonweaveai/cantilune-experimental-resident/types'
import {
  Config,
  TriggerEventId,
  TriggerPrincipalId,
  admissionTrustFor,
  createDutyPlugin,
  triggerSourceKindOf,
  withAdmissionTrust,
  type TriggerEvent,
  type TriggerTrust,
} from '../src/index.ts'

const ownerId = TriggerPrincipalId('owner-1')
const viewerId = TriggerPrincipalId('viewer-bob')
const peerResident = ResidentId('res-peer')
const archivedResident = ResidentId('res-archived')

const isOwner = (principal: TriggerPrincipalId) => principal === ownerId
const isResident = (resident: ResidentId) => resident === peerResident

const event = (
  kind: string,
  trust: TriggerTrust,
  extra: Partial<Pick<TriggerEvent, 'principal' | 'authorResident' | 'targets'>> = {},
): TriggerEvent => ({
  id: TriggerEventId(`ev-${kind}`),
  kind,
  origin: { source: kind },
  trust,
  dedupeKey: kind,
  occurredAt: new Date(0),
  payload: [],
  ...extra,
})

describe('admission trust by source kind', () => {
  it.each(['webhook', 'feed', 'channel', 'connector', 'page'] as const)('labels %s content untrusted whatever the producer claims', (kind) => {
    for (const claimed of ['verified', 'internal', 'untrusted'] as const) {
      expect(admissionTrustFor(kind, claimed, ownerId, { isOwner })).toBe('untrusted')
    }
  })

  it.each(['heartbeat', 'schedule', 'space-event', 'automation'] as const)(
    'caps %s events at internal and never raises an untrusted claim',
    (kind) => {
      expect(admissionTrustFor(kind, 'verified', undefined)).toBe('internal')
      expect(admissionTrustFor(kind, 'internal', undefined)).toBe('internal')
      expect(admissionTrustFor(kind, 'untrusted', undefined)).toBe('untrusted')
    },
  )

  it('requires an admission-verified owner principal for owner triggers', () => {
    expect(admissionTrustFor('owner', 'verified', ownerId, { isOwner })).toBe('verified')
    expect(admissionTrustFor('owner', 'internal', ownerId, { isOwner })).toBe('internal')
    expect(admissionTrustFor('owner', 'untrusted', ownerId, { isOwner })).toBe('untrusted')
    expect(admissionTrustFor('owner', 'verified', viewerId, { isOwner })).toBe('untrusted')
    expect(admissionTrustFor('owner', 'verified', ownerId)).toBe('untrusted')
    expect(admissionTrustFor('owner', 'verified', undefined, { isOwner })).toBe('untrusted')
    expect(admissionTrustFor('owner', 'internal', undefined, { isOwner, isResident, authorResident: peerResident })).toBe('untrusted')
    expect(admissionTrustFor('owner', 'verified', TriggerPrincipalId('  '), { isOwner })).toBe('untrusted')
  })

  it('verifies owner principals and peer residents on chat triggers and caps non-owners at untrusted', () => {
    expect(admissionTrustFor('chat', 'verified', ownerId, { isOwner })).toBe('verified')
    expect(admissionTrustFor('chat', 'internal', ownerId, { isOwner })).toBe('internal')
    expect(admissionTrustFor('chat', 'untrusted', ownerId, { isOwner })).toBe('untrusted')
    expect(admissionTrustFor('chat', 'verified', viewerId, { isOwner })).toBe('untrusted')
    expect(admissionTrustFor('chat', 'internal', viewerId, { isOwner })).toBe('untrusted')
    expect(admissionTrustFor('chat', 'verified', ownerId)).toBe('untrusted')
    expect(admissionTrustFor('chat', 'internal', undefined, { isOwner, isResident, authorResident: peerResident })).toBe('internal')
    expect(admissionTrustFor('chat', 'verified', undefined, { isOwner, isResident, authorResident: peerResident })).toBe('internal')
    expect(admissionTrustFor('chat', 'untrusted', undefined, { isOwner, isResident, authorResident: peerResident })).toBe('untrusted')
    expect(admissionTrustFor('chat', 'internal', undefined, { isOwner, isResident, authorResident: archivedResident })).toBe('untrusted')
    expect(admissionTrustFor('chat', 'internal', viewerId, { isOwner, isResident, authorResident: peerResident })).toBe('untrusted')
    expect(admissionTrustFor('chat', 'verified', undefined, { isOwner })).toBe('untrusted')
    expect(admissionTrustFor('chat', 'internal', undefined, { isOwner })).toBe('untrusted')
  })

  it('treats a kind without a rule as untrusted', () => {
    expect(triggerSourceKindOf('signal')).toBeUndefined()
    expect(admissionTrustFor(triggerSourceKindOf('signal'), 'verified', ownerId, { isOwner })).toBe('untrusted')
  })

  it('returns the same event when the trust already matches and a relabelled copy otherwise', () => {
    const matching = event('feed', 'untrusted')
    expect(withAdmissionTrust(matching)).toBe(matching)
    const claimed = event('webhook', 'verified')
    expect(withAdmissionTrust(claimed)).toEqual({ ...claimed, trust: 'untrusted' })
    expect(claimed.trust).toBe('verified')
    const ownerChat = event('chat', 'verified', { principal: ownerId })
    expect(withAdmissionTrust(ownerChat, { isOwner })).toBe(ownerChat)
    expect(withAdmissionTrust(ownerChat)).toEqual({ ...ownerChat, trust: 'untrusted' })
    const peerChat = event('chat', 'internal', { authorResident: peerResident })
    expect(withAdmissionTrust(peerChat, { isResident })).toBe(peerChat)
  })
})

describe('DutyService admission trust verification with SpaceRegistry', () => {
  interface HostOptions {
    /** Mount the SpaceRegistry (default) or leave the Host without one. */
    readonly registry?: boolean
    /** Space id the resident personas live in; defaults to the provisioned Space A. */
    readonly personaSpaceId?: string
    /** Provide extra Host services before the Duty plugin mounts. */
    readonly prepare?: (ctx: Context, spaces: { readonly a: string; readonly b: string }) => void
  }

  async function bootSpaceDutyHost(options: HostOptions = {}) {
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-10T10:00:00.000Z'))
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
    if (options.registry !== false) await ctx.plugin(SpaceRegistry)
    const registry = options.registry !== false
    const spaceA = registry ? await ctx.spaceRegistry.createSpace('Space A') : { id: 'space-a' }
    const spaceB = registry ? await ctx.spaceRegistry.createSpace('Space B') : { id: 'space-b' }
    const owner = registry ? await ctx.spaceRegistry.provisionLocalOwner(spaceA.id, 'Owner A') : { principalId: 'owner-a' }
    const otherOwner = registry ? await ctx.spaceRegistry.provisionLocalOwner(spaceB.id, 'Owner B') : { principalId: 'owner-b' }
    if (owner === undefined || otherOwner === undefined) throw new Error('expected provisioned owners')
    if (registry) await ctx.spaceRegistry.setMember(spaceA.id, otherOwner.principalId, 'member')
    const personaSpaceId = options.personaSpaceId ?? spaceA.id

    const residentId = ResidentId('res-a')
    const peerId = ResidentId('res-peer')
    const archivedId = ResidentId('res-archived')
    const charter = (id: ResidentId, spaceId: string): Charter => ({
      residentId: id,
      revision: 1,
      purpose: 'Respond',
      domains: [],
      accountabilities: [],
      duties: [{
        id: DutyId('respond-any'),
        kind: 'respond',
        triggers: [
          { kind: 'chat', config: {} },
          { kind: 'owner', config: {} },
          { kind: 'heartbeat', config: {} },
        ],
        procedure: 'reply',
        output: 'message',
        autonomy: 4,
        topicKey: { template: 'work:{dedupeKey}' },
        cooldownMs: 0,
        maxActivationsPerDay: 100,
      }],
      autonomy: {
        read: 4, 'write-domain': 4, task: 4, 'message-agent': 4, 'message-human': 4,
        'external-send': 4, 'merge-deploy': 4, spend: 4, workforce: 4,
      },
      budget: {},
      scopes: [],
      escalation: [],
      quietHours: [],
      presetId: 'default',
      personaPage: { spaceId, pageId: 'persona-1' },
      kpis: [],
    })
    const residents = new Map<ResidentId, ResidentView>([
      [residentId, { id: residentId, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 0, charter: charter(residentId, personaSpaceId) }],
      [peerId, { id: peerId, name: 'Bea', state: 'active', charterRevision: 1, createdAt: 0, charter: charter(peerId, personaSpaceId) }],
      [archivedId, { id: archivedId, name: 'Old', state: 'archived', charterRevision: 1, createdAt: 0, charter: charter(archivedId, personaSpaceId) }],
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

    options.prepare?.(ctx, { a: spaceA.id, b: spaceB.id })
    await ctx.plugin(createDutyPlugin({ clock }), Config({ triageModel: 'fixture/triage' }))
    ctx.duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event: item, dutyId }) => ({
      eventId: item.id, dutyId, act: true,
    }))))

    return {
      ctx,
      clock,
      spaceA,
      spaceB,
      ownerPrincipal: TriggerPrincipalId(owner.principalId),
      nonOwnerPrincipal: TriggerPrincipalId(otherOwner.principalId),
      residentId,
      peerId,
      archivedId,
      followups,
    }
  }

  it('verifies Space owner standing per resident Space and rejects spoofed non-owner claims', async () => {
    const h = await bootSpaceDutyHost()
    let seq = 0
    const deliver = (partial: Pick<TriggerEvent, 'kind' | 'trust' | 'principal' | 'authorResident'>) =>
      h.ctx.duties.deliver({
        id: TriggerEventId(`ev-${++seq}`),
        origin: { source: partial.kind === 'chat' ? 'space-chat' : partial.kind, ref: 'c1' },
        dedupeKey: `k-${seq}`,
        occurredAt: h.clock.now(),
        payload: [{ type: 'text', text: 'hello' }],
        targets: [h.residentId],
        ...partial,
      })

    // 1. Authenticated owner of Space A keeps verified trust on chat and owner kinds.
    expect((await deliver({ kind: 'chat', trust: 'verified', principal: h.ownerPrincipal })).decision).toBe('activated')
    expect((await deliver({ kind: 'owner', trust: 'verified', principal: h.ownerPrincipal })).decision).toBe('activated')
    // 2. Member of Space A who owns a different Space B cannot spoof verified trust in Space A.
    expect((await deliver({ kind: 'chat', trust: 'verified', principal: h.nonOwnerPrincipal })).decision).toBe('activated')
    expect((await deliver({ kind: 'chat', trust: 'internal', principal: h.nonOwnerPrincipal })).decision).toBe('activated')
    // 3. Peer active resident keeps internal (and cannot escalate to verified); archived resident drops to untrusted.
    expect((await deliver({ kind: 'chat', trust: 'internal', authorResident: h.peerId })).decision).toBe('activated')
    expect((await deliver({ kind: 'chat', trust: 'verified', authorResident: h.peerId })).decision).toBe('activated')
    expect((await deliver({ kind: 'chat', trust: 'internal', authorResident: h.archivedId })).decision).toBe('activated')
    // 4. Untrusted heartbeat is never elevated to internal.
    expect((await deliver({ kind: 'heartbeat', trust: 'untrusted' })).decision).toBe('activated')

    expect(h.followups.map(message => message.source.kind === 'duty-trigger' ? message.source.trust : undefined)).toEqual([
      'verified',
      'verified',
      'untrusted',
      'untrusted',
      'internal',
      'internal',
      'untrusted',
      'untrusted',
    ])
  })

  it('downgrades to untrusted when owner standing is revoked while triage runs', async () => {
    const h = await bootSpaceDutyHost()
    h.ctx.duties.setTriageHandler(async (candidates) => {
      await h.ctx.spaceRegistry.setMember(h.spaceA.id, h.ownerPrincipal, 'member')
      return candidates.map(({ event: item, dutyId }) => ({ eventId: item.id, dutyId, act: true }))
    })
    const decision = await h.ctx.duties.deliver({
      id: TriggerEventId('ev-revoked'),
      kind: 'chat',
      origin: { source: 'space-chat', ref: 'c1' },
      trust: 'verified',
      principal: h.ownerPrincipal,
      dedupeKey: 'k-revoked',
      occurredAt: h.clock.now(),
      payload: [{ type: 'text', text: 'do work' }],
      targets: [h.residentId],
    })
    expect(decision.decision).toBe('activated')
    expect(h.followups[0]?.source).toMatchObject({ kind: 'duty-trigger', trust: 'untrusted' })
  })

  describe('owner lookup from mounted Host services', () => {
    type Host = Awaited<ReturnType<typeof bootSpaceDutyHost>>
    let seq = 0
    const trustFor = async (h: Host, principal: string): Promise<string | undefined> => {
      const before = h.followups.length
      await h.ctx.duties.deliver({
        id: TriggerEventId(`ev-lookup-${++seq}`),
        kind: 'chat',
        origin: { source: 'space-chat', ref: 'c1' },
        trust: 'verified',
        principal: TriggerPrincipalId(principal),
        dedupeKey: `lookup-${seq}`,
        occurredAt: h.clock.now(),
        payload: [{ type: 'text', text: 'hello' }],
        targets: [h.residentId],
      })
      const source = h.followups[before]?.source
      return source?.kind === 'duty-trigger' ? source.trust : undefined
    }
    const provide = (ctx: Context, name: string, value: unknown): void => { ctx.provide(name as never, value as never) }

    it('refuses owners of archived or deleted Spaces and principals that are not human', async () => {
      const h = await bootSpaceDutyHost()
      expect(await trustFor(h, h.ownerPrincipal)).toBe('verified')
      expect(await trustFor(h, 'unregistered-principal')).toBe('untrusted')
      await h.ctx.spaceRegistry.setArchived(h.spaceA.id, true)
      expect(await trustFor(h, h.ownerPrincipal)).toBe('untrusted')
      await h.ctx.spaceRegistry.setArchived(h.spaceA.id, false)
      await h.ctx.spaceRegistry.setDeleted(h.spaceA.id, true)
      expect(await trustFor(h, h.ownerPrincipal)).toBe('untrusted')
    })

    it('accepts an owner of the organization pages Space alongside the persona Space', async () => {
      const h = await bootSpaceDutyHost({ prepare: (ctx, spaces) => { provide(ctx, 'organizationPagesSpace', spaces.b) } })
      expect(await trustFor(h, h.nonOwnerPrincipal)).toBe('verified')
      expect(await trustFor(h, h.ownerPrincipal)).toBe('verified')
    })

    it('verifies against the organization pages Space when the persona Space is unknown', async () => {
      const h = await bootSpaceDutyHost({
        personaSpaceId: 'missing-space',
        prepare: (ctx, spaces) => { provide(ctx, 'organizationPagesSpace', spaces.b) },
      })
      expect(await trustFor(h, h.nonOwnerPrincipal)).toBe('verified')
      expect(await trustFor(h, h.ownerPrincipal)).toBe('untrusted')
    })

    it('ignores a blank organization pages Space setting', async () => {
      const h = await bootSpaceDutyHost({ prepare: (ctx) => { provide(ctx, 'organizationPagesSpace', '  ') } })
      expect(await trustFor(h, h.nonOwnerPrincipal)).toBe('untrusted')
    })

    it('falls through the lookups when no registry Space matches and the resolver has no owner', async () => {
      const h = await bootSpaceDutyHost({
        personaSpaceId: 'missing-space',
        prepare: (ctx) => {
          provide(ctx, 'resolveLocalSpaceOwner', () => undefined)
          provide(ctx, 'org', { isOwner: (principal: string) => principal === 'org-owner' })
        },
      })
      expect(await trustFor(h, 'org-owner')).toBe('verified')
      expect(await trustFor(h, h.ownerPrincipal)).toBe('untrusted')
    })

    it('uses the local Space owner resolver when no registry Space matches', async () => {
      const h = await bootSpaceDutyHost({
        registry: false,
        prepare: (ctx) => {
          provide(ctx, 'resolveLocalSpaceOwner', (spaceId?: string) => (spaceId === 'space-a' ? { spaceId, principalId: 'owner-a' } : undefined))
        },
      })
      expect(await trustFor(h, 'owner-a')).toBe('verified')
      expect(await trustFor(h, 'owner-b')).toBe('untrusted')
    })

    it('falls back to the organization owner check and fails closed when it throws', async () => {
      const lookup = { isOwner: (principal: string) => principal === 'owner-a' }
      const h = await bootSpaceDutyHost({ registry: false, prepare: (ctx) => { provide(ctx, 'org', lookup) } })
      expect(await trustFor(h, 'owner-a')).toBe('verified')
      expect(await trustFor(h, 'owner-b')).toBe('untrusted')
      const closed = await bootSpaceDutyHost({
        registry: false,
        prepare: (ctx) => { provide(ctx, 'org', { isOwner: () => { throw new Error('registry closed') } }) },
      })
      expect(await trustFor(closed, 'owner-a')).toBe('untrusted')
    })

    it('fails closed without any owner lookup service', async () => {
      const h = await bootSpaceDutyHost({ registry: false })
      expect(await trustFor(h, 'owner-a')).toBe('untrusted')
    })
  })
})
