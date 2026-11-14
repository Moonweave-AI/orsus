import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import type { OrgService } from '@moonweaveai/dsh-experimental-org/types'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox/types'
import {
  CircleId, KeyResultId, ProposalId, ReplanConfig, ReplanInvalid, applyReplans, assertReplanConfig, createReplanPlugin,
  proposalDomainSpec, proposalSchema, replanInject, replanPlugin, replanPluginName,
  type ReplanConfig as ReplanConfigValues, type ReplanProposal,
} from '../src/index.ts'
import { START, contexts, movableClock } from './harness.ts'
import { AUTHOR, CIRCLE, OWNER, bootReplans, fakeInbox, proposalFor, withAutonomy } from './proposals-harness.ts'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

function plainConfig(over: Record<string, unknown> = {}): ReplanConfigValues {
  return {
    ownerPrincipal: OWNER,
    lowImpactMaxScheduleDeltaDays: 2,
    lowImpactMaxChanges: 5,
    untrustedRequiresOwner: true,
    maxChanges: 50,
    maxPatchChars: 8192,
    maxSummaryChars: 2000,
    maxEvidenceSignals: 32,
    maxImpactEntries: 64,
    maxIdChars: 200,
    proposalTtlHours: 168,
    maxOpenProposals: 200,
    maxDiffChars: 20000,
    ...over,
  }
}

describe('config', () => {
  it('publishes the name, injected services, and package-owned defaults', () => {
    expect(replanPluginName).toBe('signals-replans')
    expect(replanPlugin.name).toBe(replanPluginName)
    expect(replanInject).toEqual(['storageDomain', 'signals', 'residents', 'org', 'humanInbox'])
    expect(ReplanConfig({ ownerPrincipal: OWNER })).toEqual({
      ownerPrincipal: OWNER,
      lowImpactMaxScheduleDeltaDays: 2,
      lowImpactMaxChanges: 5,
      untrustedRequiresOwner: true,
      maxChanges: 50,
      maxPatchChars: 8192,
      maxSummaryChars: 2000,
      maxEvidenceSignals: 32,
      maxImpactEntries: 64,
      maxIdChars: 200,
      proposalTtlHours: 168,
      maxOpenProposals: 200,
      maxDiffChars: 20000,
    })
  })

  it.each([
    [{}],
    [{ ownerPrincipal: '' }],
    [{ ownerPrincipal: OWNER, lowImpactMaxScheduleDeltaDays: -1 }],
    [{ ownerPrincipal: OWNER, lowImpactMaxChanges: 0 }],
    [{ ownerPrincipal: OWNER, proposalTtlHours: 0.5 }],
    [{ ownerPrincipal: OWNER, maxOpenProposals: 0 }],
  ])('rejects invalid config %#', (value) => {
    expect(() => ReplanConfig(value as never)).toThrow()
  })

  it('refuses unknown keys, a blank owner, and a coordinator limit above the general limit', () => {
    expect(() => { assertReplanConfig(plainConfig({ extra: 1 })) }).toThrow(ReplanInvalid)
    expect(() => { assertReplanConfig(plainConfig({ ownerPrincipal: '  ' })) }).toThrow('ownerPrincipal is blank')
    expect(() => { assertReplanConfig(plainConfig({ lowImpactMaxChanges: 9, maxChanges: 8 })) }).toThrow('exceeds maxChanges')
    expect(() => { assertReplanConfig(plainConfig()) }).not.toThrow()
  })
})

describe('plugin wiring', () => {
  it('provides ctx.replans and stops cleanly', async () => {
    const h = await bootReplans()
    expect(h.ctx.replans).toBe(h.replans)
    await h.ctx.fiber.dispose()
    expect(() => h.replans.proposals()).toThrow()
  })

  it('ignores inbox changes that are not decisions on a known proposal', async () => {
    const h = await bootReplans()
    const proposal = await h.replans.submit(proposalFor((await h.space('a')).signal?.id ?? '', {
      impact: { keyResults: [KeyResultId('k')], projects: ['p'], scheduleDeltaDays: 0 },
    }))
    const item = h.inbox.items[0]
    if (item === undefined) throw new Error('no item')
    const [listener] = [...h.inbox.listeners]
    listener?.({ type: 'posted', item })
    listener?.({ type: 'decided', item: { ...item, kind: 'brief' } })
    listener?.({ type: 'decided', item: { ...item, id: InboxItemId('unrelated') } })
    await Promise.resolve()
    expect(h.replans.proposal(proposal.id)?.state).toBe('proposed')
    expect(h.reported).toEqual([])
  })

  it('warns when an automatic settlement fails', async () => {
    const h = await bootReplans()
    await h.replans.submit(proposalFor((await h.space('a')).signal?.id ?? '', {
      impact: { keyResults: [KeyResultId('k')], projects: ['p'], scheduleDeltaDays: 0 },
    }))
    h.inbox.remove('item-1')
    const item = h.inbox.items[0]
    const [listener] = [...h.inbox.listeners]
    if (item === undefined) throw new Error('no item')
    listener?.({ type: 'decided', item: { ...item, state: 'approved' } })
    await vi.waitFor(() => { expect(h.reported.at(-1)).toBeInstanceOf(ReplanInvalid) })
  })

  it('starts through the exported system-clock entry points', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    const org: Pick<OrgService, 'circle' | 'coordinatorOf'> = { circle: () => undefined, coordinatorOf: () => { throw new Error('none') } }
    ctx.provide('org', org as OrgService)
    ctx.provide('humanInbox', fakeInbox())
    ctx.provide('residents', { get: () => undefined } as never)
    ctx.provide('signals', { story: () => undefined, signal: () => undefined } as never)
    await ctx.plugin({ name: 'a', inject: replanInject, apply: applyReplans }, ReplanConfig({ ownerPrincipal: OWNER }))
    expect(ctx.replans.proposals()).toEqual([])
    await expect(applyReplans(ctx, plainConfig({ extra: 1 }))).rejects.toBeInstanceOf(ReplanInvalid)
  })

  it('publishes before recovery and reports recovery failure for a later retry', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    ctx.provide('org', { circle: () => undefined, coordinatorOf: () => { throw new Error('none') } } as never)
    ctx.provide('humanInbox', fakeInbox())
    ctx.provide('residents', { get: () => undefined } as never)
    ctx.provide('signals', { story: () => undefined, signal: () => undefined } as never)
    const seeded = await ctx.storageDomain.open(proposalDomainSpec)
    await seeded.transaction((tx) => {
      tx.table('records').put(ProposalId('p'), {
        id: ProposalId('p'),
        author: ResidentId(AUTHOR),
        circleId: CircleId(CIRCLE),
        impact: { keyResults: [], projects: ['x'], scheduleDeltaDays: 0 },
        changes: [{ op: 'cancel', target: { kind: 'task', id: 't' }, patch: {} }],
        evidence: { signals: [], summary: 'why' },
        state: 'proposed',
        route: 'coordinator',
        routeReason: 'low-impact',
        createdAt: 1,
        expiresAt: 2,
        latencyMs: 0,
      })
    })
    await seeded.close()
    const config = ReplanConfig({ ownerPrincipal: OWNER })
    const clock = movableClock(-1)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await createReplanPlugin({ clock }).apply(ctx, config)
    expect(ctx.replans).toBeDefined()
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.any(ReplanInvalid)) })
    clock.set(START.getTime())
    await ctx.replans.recover()
    expect(ctx.replans.proposal(ProposalId('p'))?.state).toBe('expired')
  })
})

describe('stored row schema', () => {
  const row: ReplanProposal = {
    id: ProposalId('p'),
    author: ResidentId(AUTHOR),
    circleId: CircleId(CIRCLE),
    impact: { keyResults: [KeyResultId('k')], projects: ['x'], scheduleDeltaDays: -1.5 },
    changes: [{ op: 'update', target: { kind: 'task', id: 't' }, patch: { a: [1, { b: null }] } }],
    evidence: { signals: [], summary: 'why' },
    state: 'proposed',
    route: 'owner',
    routeReason: 'key-result',
    createdAt: 1,
    expiresAt: 2,
    latencyMs: 0,
  }

  it('round-trips a minimal row and one with every optional field', () => {
    expect(proposalSchema.parse(row)).toEqual(row)
    const full = {
      ...row,
      storyId: 'st', inboxItemId: InboxItemId('i'), decidedBy: { kind: 'agent' as const, resident: ResidentId('r') },
      decidedAt: 2, receipt: { revisions: ['r1'] }, failure: 'bad',
    }
    expect(proposalSchema.parse(full)).toEqual(full)
    const human = { kind: 'human', principal: 'h' }
    expect(proposalSchema.parse({ ...full, decidedBy: human }).decidedBy).toEqual(human)
  })

  it('omits undefined optional fields', () => {
    expect(Object.keys(proposalSchema.parse({ ...row, storyId: undefined, failure: undefined }))).not.toContain('storyId')
  })

  it.each([
    ['an empty change list', { changes: [] }],
    ['no project', { impact: { keyResults: [], projects: [], scheduleDeltaDays: 0 } }],
    ['a non-finite delta', { impact: { keyResults: [], projects: ['x'], scheduleDeltaDays: Number.POSITIVE_INFINITY } }],
    ['an unknown state', { state: 'done' }],
    ['an unknown route', { route: 'everyone' }],
    ['an unknown operation', { changes: [{ op: 'delete', target: { kind: 'task', id: 't' }, patch: {} }] }],
    ['creation after expiry', { createdAt: 3, expiresAt: 2 }],
    ['a negative time', { createdAt: -1 }],
  ])('rejects %s', (_name, extra) => {
    expect(proposalSchema.safeParse({ ...row, ...extra }).success).toBe(false)
  })

  it('stays aligned with the proposal built by the service', async () => {
    const h = await bootReplans({ residents: [withAutonomy('author', 1), withAutonomy('coord', 3)] })
    const proposal = await h.replans.submit(proposalFor((await h.space('a')).signal?.id ?? ''))
    expect(proposalSchema.parse(proposal)).toEqual(proposal)
  })
})
