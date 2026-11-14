import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReplanEngine } from '../src/proposals-service.ts'
import type { ProposalDomain } from '../src/proposals-service.ts'
import { classify } from '../src/proposals-impact.ts'
import { KeyResultId, ReplanClosed, ReplanInvalid, type ReplanChange } from '../src/index.ts'
import { contexts } from './harness.ts'
import { bootReplans, proposalFor, COORDINATOR, OWNER } from './proposals-harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const ownerImpact = { keyResults: [KeyResultId('kr')], projects: ['p'], scheduleDeltaDays: 0 }
const policy = { lowImpactMaxScheduleDeltaDays: 2, lowImpactMaxChanges: 5, untrustedRequiresOwner: true }
const none = { keyResults: [], scheduleDeltaDays: 0 }

describe('change-derived routing', () => {
  it.each<[Readonly<Record<string, JsonValue>>, string]>([
    [{ scheduleDeltaDays: 40 }, 'schedule'],
    [{ scheduleDeltaDays: -40 }, 'schedule'],
    [{ dueAt: '2030-01-01' }, 'schedule'],
    [{ keyResults: [] }, 'key-result'],
    [{ keyResultId: 'kr' }, 'key-result'],
    [{ milestoneId: 'm' }, 'milestone'],
    [{ arbitrary: { dueAt: '2030-01-01' } }, 'unverifiable'],
    [{ scheduleDeltaDays: '0' }, 'unverifiable'],
    [{ expectedRevision: 0 }, 'unverifiable'],
    [{ expectedRevision: 1.5 }, 'unverifiable'],
    [{ expectedRevision: '1' }, 'unverifiable'],
    [{ title: 1 }, 'unverifiable'],
  ])('does not allow declared zero impact to hide %j', (patch, reason) => {
    const changes: ReplanChange[] = [{ op: 'update', target: { kind: 'task', id: 't' }, patch }]
    expect(classify(none, changes, 'internal', policy)).toEqual({ route: 'owner', reason })
  })

  it('admits only understood low-impact updates', () => {
    const changes: ReplanChange[] = [{ op: 'update', target: { kind: 'task', id: 't' },
      patch: { title: 'new', description: 'text', ownerPrincipalId: 'person', expectedRevision: 1, scheduleDeltaDays: 2 } }]
    expect(classify(none, changes, 'internal', policy).route).toBe('coordinator')
    expect(classify(none, [{ ...changes[0]!, target: { kind: 'project', id: 'p' } }], 'internal', policy).reason).toBe('unverifiable')
    expect(classify(none, [{ op: 'cancel', target: { kind: 'task', id: 't' }, patch: {} }], 'internal', policy).reason)
      .toBe('unverifiable')
  })
})

describe('owned proposal data', () => {
  it('captures before queuing and isolates submitted and read values from callers', async () => {
    const h = await bootReplans()
    const patch = { title: 'original' }
    const changes: ReplanChange[] = [{ op: 'update', target: { kind: 'task', id: 't' }, patch }]
    const input = proposalFor((await h.space('a')).signal!.id, { changes })
    const pending = h.replans.submit(input)
    changes.push({ op: 'cancel', target: { kind: 'milestone', id: 'm' }, patch: {} })
    patch.title = 'changed before validation'
    const proposal = await pending
    patch.title = 'changed after submission'
    changes[0] = { op: 'cancel', target: { kind: 'task', id: 't' }, patch: {} }
    expect(proposal.changes).toHaveLength(1)
    expect(() => { Object.assign(proposal.changes[0]!.patch, { title: 'mutated' }) }).toThrow()
    const row = h.replans.proposal(proposal.id)!
    expect(row).not.toBe(proposal)
    expect(Object.isFrozen(row.changes[0]!.patch)).toBe(true)
    const all = h.replans.proposals()
    expect(Object.isFrozen(all)).toBe(true)
    expect(all[0]).not.toBe(row)
    expect(h.replans.proposal('missing' as typeof proposal.id)).toBeUndefined()
    await h.replans.apply(proposal.id, { kind: 'agent', resident: COORDINATOR })
    expect(h.applied[0]!.changes).toEqual([{ op: 'update', target: { kind: 'task', id: 't' }, patch: { title: 'original' } }])
    const nested = await h.replans.submit(proposalFor(input.evidence.signals[0]!, {
      changes: [{ op: 'update', target: { kind: 'task', id: 'nested' }, patch: { data: [null, { x: 1 }] } }],
    }))
    expect(Object.isFrozen(nested.changes[0]!.patch.data)).toBe(true)
    expect(h.inbox.posted.at(-1)!.title).toContain('cannot be verified')
  })
})

describe('decision delivery and recovery', () => {
  it.each(['approved', 'rejected'] as const)('reconciles an item %s before its association is persisted', async (state) => {
    const h = await bootReplans()
    const post = h.inbox.post.bind(h.inbox)
    h.inbox.post = async (input) => {
      const item = await post(input)
      h.inbox.settle(item.id, state, { kind: 'human', principal: OWNER })
      return item
    }
    const proposal = await h.replans.submit(proposalFor((await h.space('a')).signal!.id, { impact: ownerImpact }))
    expect(proposal.state).toBe(state === 'approved' ? 'applied' : 'rejected')
    expect(h.applied).toHaveLength(state === 'approved' ? 1 : 0)
  })

  it('retries an approval after restart when an applier registers', async () => {
    let domain: ProposalDomain | undefined
    const h = await bootReplans({
      withApplier: false,
      prepare: async (ctx) => {
        const open = ctx.storageDomain.open.bind(ctx.storageDomain)
        vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec, migration) => {
          const opened = await open(spec, migration)
          if (spec.name === 'replan_proposal') domain = opened as ProposalDomain
          return opened
        })
      },
    })
    const proposal = await h.replans.submit(proposalFor((await h.space('a')).signal!.id, { impact: ownerImpact }))
    h.inbox.settle(proposal.inboxItemId!, 'approved', { kind: 'human', principal: OWNER }, false)
    const original = h.replans as ReplanEngine
    await original.close()
    const restarted = new ReplanEngine(domain!, {
      clock: h.clock, ids: () => 'restart', signals: h.signals, residents: h.ctx.residents, org: h.ctx.org,
      inbox: h.inbox, ownerPrincipal: OWNER, policy,
      limits: { maxChanges: 50, maxPatchChars: 8192, maxSummaryChars: 2000, maxEvidenceSignals: 32, maxImpactEntries: 64, maxIdChars: 200 },
      proposalTtlMs: 168 * 3_600_000, maxOpenProposals: 200, maxDiffChars: 20000,
      report: error => h.reported.push(error),
    })
    await restarted.recover()
    expect(restarted.proposal(proposal.id)!.state).toBe('proposed')
    restarted.registerApplier(h.applier)
    await vi.waitFor(() => { expect(restarted.proposal(proposal.id)!.state).toBe('applied') })
    expect(h.applied).toHaveLength(1)
    await restarted.close()
    expect(() => restarted.registerApplier(h.applier)).toThrow(ReplanClosed)
  })

  it('reports registration-triggered recovery failures', async () => {
    const h = await bootReplans({ withApplier: false })
    await h.replans.submit(proposalFor((await h.space('a')).signal!.id))
    h.clock.set(-1)
    h.replans.registerApplier(h.applier)
    await vi.waitFor(() => { expect(h.reported.at(-1)).toBeInstanceOf(ReplanInvalid) })
  })
})
