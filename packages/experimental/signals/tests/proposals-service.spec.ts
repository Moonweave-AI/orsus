import { afterEach, describe, expect, it, vi } from 'vitest'
import { contexts, openDomain } from './harness.ts'
import {
  ProposalId, ReplanApplierMissing, ReplanClosed, ReplanExpired, ReplanInboxUndelivered, ReplanInvalid,
  ReplanLimitExceeded, ReplanNotFound, ReplanNotPermitted, ReplanNotProposed, StoryId, KeyResultId,
  type ReplanProposal,
} from '../src/index.ts'
import {
  AUTHOR, CIRCLE, COORDINATOR, HOUR, OWNER, bootReplans, proposalFor, withAutonomy, type ReplanHarness,
} from './proposals-harness.ts'
import { START } from './harness.ts'
import { CircleId } from '../src/index.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const coordinatorActor = { kind: 'agent', resident: COORDINATOR } as const

async function signalId(h: ReplanHarness, id = 'a'): Promise<string> {
  const result = await h.space(id)
  if (result.signal === undefined) throw new Error('no signal')
  return result.signal.id
}

async function submitted(h: ReplanHarness, extra = {}): Promise<ReplanProposal> {
  return h.replans.submit(proposalFor(await signalId(h), extra))
}

function expectCode(promise: Promise<unknown>, type: new (...args: never[]) => Error): Promise<void> {
  return expect(promise).rejects.toBeInstanceOf(type)
}

describe('routing', () => {
  it('keeps a low-impact proposal on the coordinator route without an inbox item', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h)
    expect(proposal).toMatchObject({
      state: 'proposed', route: 'coordinator', routeReason: 'low-impact', author: AUTHOR, circleId: CIRCLE,
      createdAt: START.getTime(), expiresAt: START.getTime() + 168 * HOUR, latencyMs: 0,
    })
    expect(proposal.inboxItemId).toBeUndefined()
    expect(h.inbox.posted).toHaveLength(0)
  })

  it.each([
    ['a key result', { impact: { keyResults: [KeyResultId('kr')], projects: ['p'], scheduleDeltaDays: 0 } }, 'key-result'],
    ['a milestone', { changes: [{ op: 'update', target: { kind: 'milestone', id: 'm' }, patch: { due: 1 } }] }, 'milestone'],
    ['a long delay', { impact: { keyResults: [], projects: ['p'], scheduleDeltaDays: 3 } }, 'schedule'],
  ] as const)('posts %s to the owner inbox', async (_name, extra, reason) => {
    const h = await bootReplans()
    const proposal = await submitted(h, extra)
    expect(proposal).toMatchObject({ route: 'owner', routeReason: reason, inboxItemId: 'item-1' })
    const [item] = h.inbox.posted
    expect(item).toMatchObject({
      kind: 'proposal', to: [OWNER], from: { kind: 'agent', resident: AUTHOR }, body: 'A vendor shipped a change.',
      expiresAt: proposal.expiresAt,
    })
    expect(item?.title).toContain('circle-a')
    expect(item?.basis?.diff).toMatch(/^update (task task-1|milestone m) \{/)
    expect(item?.basis?.triage).toContain(`route ${reason}`)
  })

  it('names the story in the item basis and truncates a long diff', async () => {
    const h = await bootReplans({ config: { maxDiffChars: 30, maxPatchChars: 2000 } })
    const first = await h.space('a')
    const story = first.story
    const proposal = await h.replans.submit(proposalFor(first.signal?.id ?? '', {
      storyId: story.id,
      impact: { keyResults: [KeyResultId('kr')], projects: ['p'], scheduleDeltaDays: 0 },
      changes: [{ op: 'update', target: { kind: 'task', id: 't' }, patch: { note: 'x'.repeat(200) } }],
    }))
    expect(proposal.storyId).toBe(story.id)
    expect(h.inbox.posted[0]?.basis?.trigger).toBe(story.id)
    expect(h.inbox.posted[0]?.basis?.diff?.endsWith('\n(truncated)')).toBe(true)
  })

  it('sends untrusted evidence to the owner, and trusted evidence to the coordinator', async () => {
    const h = await bootReplans()
    const feed = await h.signals.ingestFeed({ sourceId: 's', id: 'f', title: 'Feed', summary: 'body #x #y', publishedAt: START.getTime() })
    const untrusted = await h.replans.submit(proposalFor(feed.signal?.id ?? ''))
    expect(untrusted).toMatchObject({ route: 'owner', routeReason: 'untrusted' })
    const relaxed = await bootReplans({ config: { untrustedRequiresOwner: false } })
    const feed2 = await relaxed.signals.ingestFeed({
      sourceId: 's', id: 'f', title: 'Feed', summary: 'body #x #y', publishedAt: START.getTime(),
    })
    expect((await relaxed.replans.submit(proposalFor(feed2.signal?.id ?? ''))).route).toBe('coordinator')
  })

  it('sends more changes than the coordinator limit to the owner', async () => {
    const h = await bootReplans({ config: { lowImpactMaxChanges: 1 } })
    const proposal = await submitted(h, {
      changes: ['a', 'b'].map(id => ({ op: 'cancel' as const, target: { kind: 'task' as const, id }, patch: {} })),
    })
    expect(proposal).toMatchObject({ route: 'owner', routeReason: 'size' })
  })

  it('sends the proposal to the owner when the circle has no usable coordinator, and reports why', async () => {
    const h = await bootReplans()
    h.coordinator.throws = true
    const proposal = await submitted(h)
    expect(proposal).toMatchObject({ route: 'owner', routeReason: 'no-coordinator' })
    expect(h.reported).toHaveLength(1)
    expect(h.inbox.posted[0]?.title).toContain('no independent coordinator')
  })

  it('sends the proposal to the owner when the author is the coordinator', async () => {
    const h = await bootReplans()
    h.coordinator.current = { kind: 'agent', resident: AUTHOR }
    expect((await submitted(h)).routeReason).toBe('no-coordinator')
  })

  it('keeps the proposal when the coordinator is a human', async () => {
    const h = await bootReplans()
    h.coordinator.current = { kind: 'human', principal: 'lead' }
    expect((await submitted(h)).route).toBe('coordinator')
  })

  it('names every owner reason in the item title', async () => {
    const h = await bootReplans({ config: { lowImpactMaxChanges: 1 } })
    await submitted(h, { changes: ['a', 'b'].map(id => ({ op: 'cancel' as const, target: { kind: 'task' as const, id }, patch: {} })) })
    await submitted(h, { impact: { keyResults: [], projects: ['p'], scheduleDeltaDays: 9 } })
    await submitted(h, { impact: { keyResults: [KeyResultId('k')], projects: ['p'], scheduleDeltaDays: 0 } })
    await submitted(h, { changes: [{ op: 'update', target: { kind: 'milestone', id: 'm' }, patch: { a: 1 } }] })
    expect(h.inbox.posted.map(item => item.title.split(': ')[1])).toEqual([
      'has more changes than the coordinator limit',
      'moves the schedule past the coordinator limit',
      'affects a key result',
      'changes a milestone',
    ])
  })
})

describe('submit refusals', () => {
  it('rejects an unknown, archived, or observe-only author', async () => {
    const h = await bootReplans({ residents: [withAutonomy('author', 0), withAutonomy('gone', 3, 'archived'), withAutonomy('coord', 3)] })
    const id = await signalId(h)
    await expectCode(h.replans.submit(proposalFor(id)), ReplanNotPermitted)
    await expectCode(h.replans.submit(proposalFor(id, { author: ('gone' as typeof AUTHOR) })), ReplanNotPermitted)
    await expectCode(h.replans.submit(proposalFor(id, { author: ('nobody' as typeof AUTHOR) })), ReplanNotPermitted)
    expect(h.replans.proposals()).toEqual([])
  })

  it('rejects a missing circle, story, signal, or a signal outside the story', async () => {
    const h = await bootReplans()
    const a = await h.space('a')
    const b = await h.space('b')
    h.circles.delete(CIRCLE)
    await expectCode(h.replans.submit(proposalFor(a.signal?.id ?? '')), ReplanInvalid)
    h.circles.add(CIRCLE)
    await expectCode(h.replans.submit(proposalFor(a.signal?.id ?? '', { storyId: StoryId('missing') })), ReplanInvalid)
    await expectCode(h.replans.submit(proposalFor('missing')), ReplanInvalid)
    await expectCode(h.replans.submit(proposalFor(b.signal?.id ?? '', { storyId: a.story.id })), ReplanInvalid)
    expect(h.replans.proposals()).toEqual([])
  })

  it('rejects a field violation before touching ports', async () => {
    const h = await bootReplans()
    await expectCode(h.replans.submit(proposalFor('x', { changes: [] })), ReplanInvalid)
  })

  it('enforces the open proposal limit and counts only waiting proposals', async () => {
    const h = await bootReplans({ config: { maxOpenProposals: 1 } })
    const first = await submitted(h)
    await expectCode(submitted(h), ReplanLimitExceeded)
    await h.replans.reject(first.id, coordinatorActor)
    expect((await submitted(h)).state).toBe('proposed')
  })

  it('rejects a duplicate or blank id from the id source', async () => {
    const h = await bootReplans({ ids: () => 'same' })
    await submitted(h)
    await expectCode(submitted(h), ReplanInvalid)
    const blank = await bootReplans({ ids: () => '  ' })
    await expectCode(submitted(blank), ReplanInvalid)
  })

  it('rejects when the clock cannot be stored', async () => {
    const h = await bootReplans()
    const id = await signalId(h)
    h.clock.set(-1)
    await expectCode(h.replans.submit(proposalFor(id)), ReplanInvalid)
  })
})

describe('coordinator decisions', () => {
  it('applies through the applier with the coordinator as approver', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h)
    h.clock.set(START.getTime() + 1000)
    const result = await h.replans.apply(proposal.id, coordinatorActor)
    expect(result).toMatchObject({
      state: 'applied', decidedBy: coordinatorActor, decidedAt: START.getTime() + 1000, receipt: { revisions: [`rev-${proposal.id}`] },
    })
    expect(h.applied).toEqual([{ proposalId: proposal.id, changes: proposal.changes, approvedBy: coordinatorActor, route: 'coordinator' }])
    await expectCode(h.replans.apply(proposal.id, coordinatorActor), ReplanNotProposed)
    expect(h.applied).toHaveLength(1)
  })

  it('lets a human coordinator apply and reject', async () => {
    const h = await bootReplans()
    h.coordinator.current = { kind: 'human', principal: 'lead' }
    const one = await submitted(h)
    const human = { kind: 'human', principal: 'lead' } as const
    expect((await h.replans.apply(one.id, human)).state).toBe('applied')
    const two = await submitted(h)
    expect(await h.replans.reject(two.id, human)).toMatchObject({ state: 'rejected', decidedBy: human })
  })

  it('refuses an actor who is not the coordinator, including a human and the owner', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h)
    await expectCode(h.replans.apply(proposal.id, { kind: 'agent', resident: AUTHOR }), ReplanNotPermitted)
    await expectCode(h.replans.apply(proposal.id, { kind: 'human', principal: OWNER }), ReplanNotPermitted)
    await expectCode(h.replans.reject(proposal.id, { kind: 'human', principal: 'lead' }), ReplanNotPermitted)
    expect(h.replans.proposal(proposal.id)?.state).toBe('proposed')
    expect(h.applied).toHaveLength(0)
  })

  it('refuses a resident who became coordinator after proposing, as self-approval', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h)
    h.coordinator.current = { kind: 'agent', resident: AUTHOR }
    await expectCode(h.replans.apply(proposal.id, { kind: 'agent', resident: AUTHOR }), ReplanNotPermitted)
  })

  it('refuses an agent coordinator below autonomy 3, archived, or unknown', async () => {
    const low = await bootReplans({ residents: [withAutonomy('author', 1), withAutonomy('coord', 2)] })
    const a = await submitted(low)
    await expectCode(low.replans.apply(a.id, coordinatorActor), ReplanNotPermitted)
    const archived = await bootReplans({ residents: [withAutonomy('author', 1), withAutonomy('coord', 4, 'archived')] })
    await expectCode(archived.replans.apply((await submitted(archived)).id, coordinatorActor), ReplanNotPermitted)
    const unknown = await bootReplans({ residents: [withAutonomy('author', 1)] })
    await expectCode(unknown.replans.apply((await submitted(unknown)).id, coordinatorActor), ReplanNotPermitted)
  })

  it('refuses when the coordinator role became vacant', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h)
    h.coordinator.current = undefined
    await expectCode(h.replans.apply(proposal.id, coordinatorActor), ReplanNotPermitted)
  })

  it('refuses coordinator decisions on an owner-route proposal', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h, { impact: { keyResults: [KeyResultId('k')], projects: ['p'], scheduleDeltaDays: 0 } })
    await expectCode(h.replans.apply(proposal.id, coordinatorActor), ReplanNotPermitted)
    await expectCode(h.replans.reject(proposal.id, coordinatorActor), ReplanNotPermitted)
    expect(h.applied).toHaveLength(0)
  })

  it('reports an unknown proposal', async () => {
    const h = await bootReplans()
    await expectCode(h.replans.apply(ProposalId('nope'), coordinatorActor), ReplanNotFound)
    await expectCode(h.replans.settle(ProposalId('nope')), ReplanNotFound)
  })

  it('leaves the proposal proposed when no applier is registered, then applies after registration', async () => {
    const h = await bootReplans({ withApplier: false })
    const proposal = await submitted(h)
    await expectCode(h.replans.apply(proposal.id, coordinatorActor), ReplanApplierMissing)
    expect(h.replans.proposal(proposal.id)?.state).toBe('proposed')
    h.replans.registerApplier(h.applier)
    expect((await h.replans.apply(proposal.id, coordinatorActor)).state).toBe('applied')
  })

  it('stores failed with the unknown outcome when the applier throws', async () => {
    const h = await bootReplans({ withApplier: false })
    h.replans.registerApplier({ apply: () => Promise.reject(new Error('graph offline')) })
    const proposal = await submitted(h)
    const result = await h.replans.apply(proposal.id, coordinatorActor)
    expect(result.state).toBe('failed')
    expect(result.failure).toContain('outcome unknown')
    expect(result.failure).toContain('graph offline')
    expect(h.reported).toHaveLength(1)
    await expectCode(h.replans.apply(proposal.id, coordinatorActor), ReplanNotProposed)
  })

  it('stores failed text for a non-Error rejection', async () => {
    const h = await bootReplans({ withApplier: false })
    // oxlint-disable-next-line prefer-promise-reject-errors -- a non-Error rejection reaches the failure text
    h.replans.registerApplier({ apply: () => Promise.reject('plain') })
    const result = await h.replans.apply((await submitted(h)).id, coordinatorActor)
    expect(result.failure).toContain('unknown failure')
  })

  it('rejects a coordinator-route proposal', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h)
    expect(await h.replans.reject(proposal.id, coordinatorActor)).toMatchObject({ state: 'rejected', decidedBy: coordinatorActor })
    expect(h.applied).toHaveLength(0)
  })

  it('expires an undecided proposal at its deadline', async () => {
    const h = await bootReplans({ config: { proposalTtlHours: 1 } })
    const proposal = await submitted(h)
    h.clock.set(START.getTime() + HOUR)
    await expectCode(h.replans.apply(proposal.id, coordinatorActor), ReplanExpired)
    expect(h.replans.proposal(proposal.id)).toMatchObject({ state: 'expired', decidedAt: START.getTime() + HOUR })
    await expectCode(h.replans.reject(proposal.id, coordinatorActor), ReplanNotProposed)
  })

  it('allows one applier at a time and clears only its own registration', async () => {
    const h = await bootReplans({ withApplier: false })
    const first = { apply: () => Promise.resolve({ revisions: ['one'] }) }
    const dispose = h.replans.registerApplier(first)
    expect(() => h.replans.registerApplier(first)).toThrow(ReplanInvalid)
    dispose()
    dispose()
    const second = { apply: () => Promise.resolve({ revisions: ['two'] }) }
    const disposeSecond = h.replans.registerApplier(second)
    dispose()
    const result = await h.replans.apply((await submitted(h)).id, coordinatorActor)
    expect(result.receipt?.revisions).toEqual(['two'])
    disposeSecond()
    await expectCode(h.replans.apply((await submitted(h)).id, coordinatorActor), ReplanApplierMissing)
  })
})

describe('owner decisions', () => {
  const owner = { impact: { keyResults: [KeyResultId('kr')], projects: ['p'], scheduleDeltaDays: 0 } }

  it('keeps an open item unchanged', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h, owner)
    expect(await h.replans.settle(proposal.id)).toEqual(proposal)
  })

  it('applies after the owner approves, naming the human who approved', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h, owner)
    h.inbox.settle('item-1', 'approved', { kind: 'human', principal: 'owner-2' })
    await vi.waitFor(() => { expect(h.replans.proposal(proposal.id)?.state).toBe('applied') })
    expect(h.applied[0]?.approvedBy).toEqual({ kind: 'human', principal: 'owner-2' })
    expect(h.applied[0]?.route).toBe('owner')
  })

  it('falls back to the owner principal when the audit has no human actor', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h, owner)
    h.inbox.settle('item-1', 'approved', { kind: 'system' })
    await vi.waitFor(() => { expect(h.replans.proposal(proposal.id)?.state).toBe('applied') })
    expect(h.applied[0]?.approvedBy).toEqual({ kind: 'human', principal: OWNER })
    const two = await submitted(h, owner)
    h.inbox.settle('item-2', 'rejected')
    await vi.waitFor(() => { expect(h.replans.proposal(two.id)?.state).toBe('rejected') })
    expect(h.replans.proposal(two.id)?.decidedBy).toEqual({ kind: 'human', principal: OWNER })
  })

  it('records rejection and expiry from the inbox', async () => {
    const h = await bootReplans()
    const one = await submitted(h, owner)
    const two = await submitted(h, owner)
    h.inbox.settle('item-1', 'rejected', { kind: 'human', principal: 'owner-2' })
    h.inbox.settle('item-2', 'expired')
    await vi.waitFor(() => { expect(h.replans.proposal(two.id)?.state).toBe('expired') })
    expect(h.replans.proposal(one.id)).toMatchObject({ state: 'rejected', decidedBy: { kind: 'human', principal: 'owner-2' } })
    expect(h.applied).toHaveLength(0)
  })

  it('refuses to settle a coordinator-route proposal or an undelivered item', async () => {
    const h = await bootReplans()
    const coordinator = await submitted(h)
    await expectCode(h.replans.settle(coordinator.id), ReplanNotPermitted)
    h.inbox.failPosts = true
    await expectCode(submitted(h, owner), ReplanInboxUndelivered)
    const undelivered = h.replans.proposals().find(row => row.route === 'owner')
    await expectCode(h.replans.settle(undelivered?.id ?? ProposalId('x')), ReplanNotPermitted)
  })

  it('refuses a missing or done inbox item and a proposal already decided', async () => {
    const h = await bootReplans()
    const one = await submitted(h, owner)
    h.inbox.remove('item-1')
    await expectCode(h.replans.settle(one.id), ReplanInvalid)
    const two = await submitted(h, owner)
    h.inbox.settle('item-2', 'done', undefined, false)
    await expectCode(h.replans.settle(two.id), ReplanInvalid)
    h.inbox.settle('item-2', 'rejected', undefined, false)
    expect((await h.replans.settle(two.id)).state).toBe('rejected')
    await expectCode(h.replans.settle(two.id), ReplanNotProposed)
  })

  it('stays proposed when the owner approved and no applier exists', async () => {
    const h = await bootReplans({ withApplier: false })
    const proposal = await submitted(h, owner)
    h.inbox.settle('item-1', 'approved', undefined, false)
    await expectCode(h.replans.settle(proposal.id), ReplanApplierMissing)
    expect(h.replans.proposal(proposal.id)?.state).toBe('proposed')
  })
})

describe('recovery', () => {
  it('records a non-Error inbox failure without a cause', async () => {
    const h = await bootReplans()
    // oxlint-disable-next-line prefer-promise-reject-errors -- a non-Error rejection has no cause to keep
    h.inbox.post = () => Promise.reject('plain')
    const failure = await submitted(h, { impact: { keyResults: [KeyResultId('kr')], projects: ['p'], scheduleDeltaDays: 0 } })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ReplanInboxUndelivered)
    expect((failure as ReplanInboxUndelivered).cause).toBeUndefined()
    expect((failure as ReplanInboxUndelivered).detail).toBe('unknown failure')
  })


  it('retries an undelivered owner item and settles decisions made while the host was down', async () => {
    const h = await bootReplans()
    h.inbox.failPosts = true
    const owner = { impact: { keyResults: [KeyResultId('kr')], projects: ['p'], scheduleDeltaDays: 0 } }
    const stuck = await signalId(h, 'u')
    await expectCode(h.replans.submit(proposalFor(stuck, owner)), ReplanInboxUndelivered)
    h.inbox.failPosts = false
    const decided = await submitted(h, owner)
    h.inbox.settle('item-1', 'approved', undefined, false)
    const plain = await submitted(h)
    expect(await h.replans.recover()).toBe(2)
    const [first] = h.replans.proposals()
    expect(first?.inboxItemId).toBe('item-2')
    expect(h.replans.proposal(decided.id)?.state).toBe('applied')
    expect(h.replans.proposal(plain.id)?.state).toBe('proposed')
    expect(await h.replans.recover()).toBe(0)
  })

  it('expires waiting proposals and keeps going when the inbox is still down', async () => {
    const h = await bootReplans({ config: { proposalTtlHours: 1 } })
    h.inbox.failPosts = true
    const owner = { impact: { keyResults: [KeyResultId('kr')], projects: ['p'], scheduleDeltaDays: 0 } }
    const id = await signalId(h)
    await expectCode(h.replans.submit(proposalFor(id, owner)), ReplanInboxUndelivered)
    const coordinator = await submitted(h)
    expect(await h.replans.recover()).toBe(0)
    expect(h.reported.length).toBeGreaterThan(0)
    h.clock.set(START.getTime() + HOUR)
    expect(await h.replans.recover()).toBe(2)
    expect(h.replans.proposal(coordinator.id)?.state).toBe('expired')
  })

  it('reports a settlement that cannot complete and leaves the proposal unchanged', async () => {
    const h = await bootReplans()
    const owner = { impact: { keyResults: [KeyResultId('kr')], projects: ['p'], scheduleDeltaDays: 0 } }
    const proposal = await submitted(h, owner)
    h.inbox.remove('item-1')
    expect(await h.replans.recover()).toBe(0)
    expect(h.reported.at(-1)).toBeInstanceOf(ReplanInvalid)
    expect(h.replans.proposal(proposal.id)?.state).toBe('proposed')
  })

  it('marks an interrupted apply failed and reports it', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h)
    openDomain(h.ctx, 'replan_proposal')
    await openDomain(h.ctx, 'replan_proposal').transaction((tx) => {
      tx.table('records').put(proposal.id, { ...proposal, state: 'applying', decidedBy: coordinatorActor, decidedAt: 1 })
    })
    expect(await h.replans.recover()).toBe(1)
    expect(h.replans.proposal(proposal.id)).toMatchObject({ state: 'failed' })
    expect(h.replans.proposal(proposal.id)?.failure).toContain('interrupted')
    expect(h.reported).toHaveLength(1)
  })
})

describe('metrics', () => {
  it('is empty before any proposal', async () => {
    const h = await bootReplans()
    expect(h.replans.metrics()).toEqual({ submitted: 0, applied: 0, rejected: 0, expired: 0, failed: 0, latencySamples: 0 })
  })

  it('computes acceptance and the lower-median latency from stored rows', async () => {
    const h = await bootReplans({ config: { proposalTtlHours: 1 } })
    const ids = ['a', 'b', 'c', 'd']
    const created: ReplanProposal[] = []
    const signals = await Promise.all(ids.map(key => signalId(h, key)))
    for (const [index, signal] of signals.entries()) {
      h.clock.set(START.getTime() + (index + 1) * 60_000)
      created.push(await h.replans.submit(proposalFor(signal)))
    }
    await h.replans.apply(created[0]?.id ?? ProposalId('x'), coordinatorActor)
    await h.replans.apply(created[1]?.id ?? ProposalId('x'), coordinatorActor)
    await h.replans.reject(created[2]?.id ?? ProposalId('x'), coordinatorActor)
    h.clock.set(START.getTime() + 2 * HOUR)
    await h.replans.recover()
    expect(h.replans.metrics()).toEqual({
      submitted: 4, applied: 2, rejected: 1, expired: 1, failed: 0, acceptanceRate: 0.5,
      latencySamples: 4, latencyP50Ms: 120_000, latencyMaxMs: 240_000,
    })
  })

  it('excludes failed proposals from the acceptance rate', async () => {
    const h = await bootReplans({ withApplier: false })
    h.replans.registerApplier({ apply: () => Promise.reject(new Error('x')) })
    await h.replans.apply((await submitted(h)).id, coordinatorActor)
    expect(h.replans.metrics()).toMatchObject({ failed: 1, submitted: 1 })
    expect(h.replans.metrics().acceptanceRate).toBeUndefined()
  })
})

describe('shutdown', () => {
  it('rejects later calls, completes queued work, and closes twice safely', async () => {
    const h = await bootReplans()
    const proposal = await submitted(h)
    const closing = h.replans.close()
    await expectCode(h.replans.submit(proposalFor('x')), ReplanClosed)
    await closing
    await h.replans.close()
    expect(() => h.replans.proposal(proposal.id)).toThrow(ReplanClosed)
    expect(() => h.replans.proposals()).toThrow(ReplanClosed)
    expect(() => h.replans.metrics()).toThrow(ReplanClosed)
    await expectCode(h.replans.apply(proposal.id, coordinatorActor), ReplanClosed)
    await expectCode(h.replans.recover(), ReplanClosed)
  })
})

void CircleId
