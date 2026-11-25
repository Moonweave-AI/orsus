import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { InboxItemId, InboxItemNotOpen, InboxUrgencyRejected, type HumanInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import {
  HireLimitReached, RequisitionAlreadyAssembled, RequisitionId, RequisitionInvalid, RequisitionNotApproved,
  RequisitionNotFound, RequisitionNotPending, SelfApproval, StaleApproval, WorkforceAuthorityWidened,
  WorkforceClosed, WorkforceNotAuthorized, type RequisitionDraft,
} from '../src/index.ts'
import {
  approvedRequisition, assistant, circle, lead, otherCircle, owner, readScope, setup, standingDraft, stranger,
  temporaryDraft, writeScope, type Harness,
} from './harness.ts'

const contexts: Context[] = []
const boot = async (...args: Parameters<typeof setup>): Promise<Harness> => {
  const h = await setup(...args)
  contexts.push(h.ctx)
  return h
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const carol: MemberRef = { kind: 'human', principal: 'carol' }

describe('drafting', () => {
  it('stores a standing requisition and posts a requisition item to the owner only', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    expect(draft).toMatchObject({ state: 'requisition', revision: 1, draftedBy: assistant, kind: 'standing' })
    const item = h.inbox.get(InboxItemId(draft.request.inboxItemId))
    expect(item).toMatchObject({ kind: 'requisition', state: 'open', to: ['owner'], from: assistant })
    expect(item?.basis.trigger).toBe(`workforce:requisition:${draft.id}:1`)
    expect(h.workforce.requisition(draft.id)).toEqual(draft)
  })

  it('reopens one native review per authorized member and rejects unrelated members', async () => {
    const h = await boot()
    const row = await h.workforce.draftRequisition(assistant, standingDraft())
    const [first, second] = await Promise.all([
      h.workforce.requisitionReviewSession(row.id, 'owner'),
      h.workforce.requisitionReviewSession(row.id, 'owner'),
    ])
    expect(first).toBe(second)
    expect(h.workforce.requisitionForReviewSession(first, 'owner')?.id).toBe(row.id)
    expect(h.workforce.requisitionForReviewSession(first, 'stranger')).toBeUndefined()
    await expect(h.workforce.requisitionReviewSession(row.id, 'stranger')).rejects.toBeInstanceOf(RequisitionNotFound)
  })

  it('addresses a temporary requisition to a human coordinator as well, but not to an agent coordinator', async () => {
    const h = await boot()
    const forAgent = await h.workforce.draftRequisition(assistant, temporaryDraft(h))
    expect(h.inbox.get(InboxItemId(forAgent.request.inboxItemId))?.to).toEqual(['owner'])
    h.coordinator.current = carol
    const forHuman = await h.workforce.draftRequisition(assistant, temporaryDraft(h))
    expect(h.inbox.get(InboxItemId(forHuman.request.inboxItemId))?.to).toEqual(['owner', 'carol'])
    h.coordinator.current = owner
    const forOwner = await h.workforce.draftRequisition(assistant, temporaryDraft(h))
    expect(h.inbox.get(InboxItemId(forOwner.request.inboxItemId))?.to).toEqual(['owner'])
  })

  it('does not keep the caller\'s draft object', async () => {
    const h = await boot()
    const draft = standingDraft({ skills: ['sql'] })
    const pending = h.workforce.draftRequisition(assistant, draft)
    Reflect.set(draft.skills, '0', 'changed')
    const stored = await pending
    expect(stored.skills).toEqual(['sql'])
    Reflect.set(stored.skills, '0', 'other')
    expect(h.workforce.requisition(stored.id)?.skills).toEqual(['sql'])
  })

  it.each<[string, (h: Harness) => RequisitionDraft, RegExp]>([
    ['a blank role', () => standingDraft({ role: '  ' }), /must not be blank/],
    ['an empty skill', () => standingDraft({ skills: [''] }), /invalid fields \(skills\.0\)/],
    ['an unknown circle', () => standingDraft({ circleId: CircleId('circle-missing') }), /does not exist/],
    ['a standing requisition with an expiry', h => standingDraft({ expiresAt: h.clock.now().getTime() + 1000 }), /no expiry/],
    ['a temporary requisition without an expiry', h => temporaryDraft(h, { expiresAt: undefined }), /within 14 days/],
    ['a temporary requisition that expired', h => temporaryDraft(h, { expiresAt: h.clock.now().getTime() }), /within 14 days/],
    ['a temporary requisition longer than the limit',
      h => temporaryDraft(h, { expiresAt: h.clock.now().getTime() + 15 * 86_400_000 }), /within 14 days/],
    ['a temporary requisition with write access', h => temporaryDraft(h, { scopes: [readScope, writeScope] }), /read access only/],
    ['a temporary requisition without a cost limit', h => temporaryDraft(h, { budget: {} }), /daily cost limit/],
    ['a temporary requisition over the cost limit', h => temporaryDraft(h, { budget: { dailyCostLimitUsd: 5.5 } }), /daily cost limit/],
  ])('rejects %s', async (_name, make, message) => {
    const h = await boot()
    h.charters.set('assistant', [readScope, writeScope])
    await expect(h.workforce.draftRequisition(assistant, make(h))).rejects.toThrow(message)
    await expect(h.workforce.draftRequisition(assistant, make(h))).rejects.toBeInstanceOf(RequisitionInvalid)
    expect(h.workforce.requisitions()).toEqual([])
  })

  it('accepts a temporary requisition at the exact limits', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h, {
      expiresAt: h.clock.now().getTime() + 14 * 86_400_000, budget: { dailyCostLimitUsd: 5 },
    }))
    expect(draft.kind).toBe('temporary')
  })

  it('does not store the requisition when the inbox refuses its item', async () => {
    const h = await boot({ inboxPatch: { post: () => Promise.reject(new InboxUrgencyRejected('urgent')) } })
    await expect(h.workforce.draftRequisition(assistant, standingDraft())).rejects.toBeInstanceOf(InboxUrgencyRejected)
    expect(h.workforce.requisitions()).toEqual([])
  })
})

describe('guard: cannot widen authority', () => {
  it('refuses scopes beyond the drafting resident\'s own charter', async () => {
    const h = await boot()
    await expect(h.workforce.draftRequisition(assistant, standingDraft({ scopes: [writeScope] })))
      .rejects.toBeInstanceOf(WorkforceAuthorityWidened)
    await expect(h.workforce.draftRequisition(assistant, standingDraft({ scopes: [readScope, writeScope] })))
      .rejects.toMatchObject({ code: 'authority-widened', scope: 'page-2' })
    expect(h.workforce.requisitions()).toEqual([])
  })

  it('refuses write access when the resident holds read access to the same scope', async () => {
    const h = await boot()
    await expect(h.workforce.draftRequisition(assistant, standingDraft({ scopes: [{ ...readScope, access: 'write' }] })))
      .rejects.toBeInstanceOf(WorkforceAuthorityWidened)
  })

  it('allows read access under write access and equal scopes', async () => {
    const h = await boot()
    h.charters.set('assistant', [{ ...readScope, access: 'write' }])
    await expect(h.workforce.draftRequisition(assistant, standingDraft({ scopes: [readScope] }))).resolves.toBeDefined()
    await expect(h.workforce.draftRequisition(assistant, standingDraft({ scopes: [{ ...readScope, access: 'write' }] })))
      .resolves.toBeDefined()
  })

  it('refuses any scope from a resident with no charter', async () => {
    const h = await boot()
    const ghost: MemberRef = { kind: 'agent', resident: ResidentId('ghost') }
    await expect(h.workforce.draftRequisition(ghost, standingDraft())).rejects.toBeInstanceOf(WorkforceAuthorityWidened)
    await expect(h.workforce.draftRequisition(ghost, standingDraft({ scopes: [] }))).resolves.toBeDefined()
  })

  it('lets a human request any scope', async () => {
    const h = await boot()
    await expect(h.workforce.draftRequisition(stranger, standingDraft({ scopes: [writeScope] }))).resolves.toBeDefined()
  })

  it('refuses widening through a revision by the drafting resident', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.reviseRequisition(draft.id, assistant, standingDraft({ scopes: [writeScope] })))
      .rejects.toBeInstanceOf(WorkforceAuthorityWidened)
    expect(h.workforce.requisition(draft.id)?.revision).toBe(1)
  })
})

describe('guard: requester cannot approve', () => {
  it('refuses the agent coordinator who drafted a temporary requisition', async () => {
    const h = await boot()
    h.coordinator.current = assistant
    const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h))
    await expect(h.workforce.decide(draft.id, 'approved', assistant, undefined, 1)).rejects.toBeInstanceOf(SelfApproval)
    expect(h.workforce.requisition(draft.id)?.state).toBe('requisition')
  })

  it('refuses the human coordinator who drafted a temporary requisition, even through their inbox item', async () => {
    const h = await boot()
    h.coordinator.current = carol
    const draft = await h.workforce.draftRequisition(carol, temporaryDraft(h))
    await expect(h.workforce.decide(draft.id, 'approved', carol, undefined, 1)).rejects.toBeInstanceOf(SelfApproval)
    expect(h.inbox.get(InboxItemId(draft.request.inboxItemId))?.state).toBe('open')
  })

  it('lets the drafter withdraw by rejecting, without an inbox decision', async () => {
    const h = await boot()
    const agentDraft = await h.workforce.draftRequisition(assistant, standingDraft())
    const withdrawn = await h.workforce.decide(agentDraft.id, 'rejected', assistant, 'changed my mind', 1)
    expect(withdrawn).toMatchObject({ state: 'rejected', approval: { decision: 'rejected', by: assistant } })
    expect(withdrawn.approval?.inboxItemId).toBeUndefined()
    const humanDraft = await h.workforce.draftRequisition(stranger, standingDraft())
    await expect(h.workforce.decide(humanDraft.id, 'rejected', stranger, undefined, 1)).resolves.toMatchObject({ state: 'rejected' })
  })

  it('lets the owner approve a requisition the owner drafted', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(owner, standingDraft())
    await expect(h.workforce.decide(draft.id, 'approved', owner, undefined, 1)).resolves.toMatchObject({ state: 'assembly' })
  })
})

describe('approval authority', () => {
  it('lets the owner approve a standing requisition through the inbox and records the settlement', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    const events: unknown[] = []
    h.workforce.onTransition(change => events.push(change))
    const settled = await h.workforce.decide(draft.id, 'approved', owner, 'looks right', 1)
    expect(settled).toMatchObject({
      state: 'assembly',
      approval: { decision: 'approved', by: owner, note: 'looks right', revision: 1, inboxItemId: draft.request.inboxItemId },
    })
    expect(h.inbox.get(InboxItemId(draft.request.inboxItemId))?.state).toBe('approved')
    expect(h.inbox.audit(InboxItemId(draft.request.inboxItemId)).at(-1))
      .toMatchObject({ action: 'approved', actor: owner, note: 'looks right' })
    expect(events).toEqual([{ subject: { kind: 'requisition', id: draft.id }, from: 'requisition', to: 'assembly' }])
  })

  it('lets the owner reject and keeps the requisition out of assembly', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    const rejected = await h.workforce.decide(draft.id, 'rejected', owner, undefined, 1)
    expect(rejected.state).toBe('rejected')
    await expect(h.workforce.assemble(draft.id)).rejects.toBeInstanceOf(RequisitionNotApproved)
  })

  it.each<[string, MemberRef]>([
    ['an agent', lead],
    ['another human', stranger],
    ['the agent that is not the coordinator', { kind: 'agent', resident: ResidentId('other') }],
  ])('refuses %s approving a standing requisition and leaves it pending', async (_name, by) => {
    const h = await boot()
    h.coordinator.current = lead
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.decide(draft.id, 'approved', by, undefined, 1)).rejects.toBeInstanceOf(WorkforceNotAuthorized)
    await expect(h.workforce.decide(draft.id, 'rejected', by, undefined, 1)).rejects.toBeInstanceOf(WorkforceNotAuthorized)
    expect(h.workforce.requisition(draft.id)?.state).toBe('requisition')
    expect(h.inbox.get(InboxItemId(draft.request.inboxItemId))?.state).toBe('open')
  })

  it('lets an agent coordinator approve a temporary requisition directly', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h))
    const settled = await h.workforce.decide(draft.id, 'approved', lead, undefined, 1)
    expect(settled).toMatchObject({ state: 'assembly', approval: { by: lead } })
    expect(settled.approval?.inboxItemId).toBeUndefined()
    expect(h.inbox.get(InboxItemId(draft.request.inboxItemId))?.state).toBe('open')
    await expect(h.workforce.decide(draft.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(RequisitionNotPending)
  })

  it('lets a human coordinator approve a temporary requisition through their inbox item', async () => {
    const h = await boot()
    h.coordinator.current = carol
    const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h))
    const settled = await h.workforce.decide(draft.id, 'approved', carol, undefined, 1)
    expect(settled.approval).toMatchObject({ by: carol, inboxItemId: draft.request.inboxItemId })
  })

  it('refuses a human coordinator approving a standing requisition', async () => {
    const h = await boot()
    h.coordinator.current = carol
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.decide(draft.id, 'approved', carol, undefined, 1)).rejects.toBeInstanceOf(WorkforceNotAuthorized)
  })

  it('refuses the coordinator of another circle', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h, { circleId: otherCircle }))
    h.coordinator.current = lead
    await expect(h.workforce.decide(draft.id, 'approved', lead, undefined, 1))
      .rejects.toBeInstanceOf(WorkforceNotAuthorized)
    expect(h.workforce.requisition(draft.id)?.state).toBe('requisition')
    expect(h.inbox.get(InboxItemId(draft.request.inboxItemId))?.state).toBe('open')
  })

  it('reports an unknown requisition', async () => {
    const h = await boot()
    await expect(h.workforce.decide(RequisitionId('nope'), 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(RequisitionNotFound)
    await expect(h.workforce.assemble(RequisitionId('nope'))).rejects.toBeInstanceOf(RequisitionNotFound)
    await expect(h.workforce.reviseRequisition(RequisitionId('nope'), owner, standingDraft())).rejects.toBeInstanceOf(RequisitionNotFound)
    expect(h.workforce.requisition(RequisitionId('nope'))).toBeUndefined()
  })
})

describe('guard: replayed and stale approvals', () => {
  it('refuses a second decision on a settled requisition', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await h.workforce.decide(draft.id, 'approved', owner, undefined, 1)
    await expect(h.workforce.decide(draft.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(RequisitionNotPending)
    await expect(h.workforce.decide(draft.id, 'rejected', owner, undefined, 1))
      .rejects.toMatchObject({ code: 'requisition-not-pending', state: 'assembly' })
    expect(h.workforce.requisition(draft.id)?.state).toBe('assembly')
  })

  it('refuses a decision on a revision the decider did not review', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    const revised = await h.workforce.reviseRequisition(draft.id, assistant, standingDraft({ skills: ['sql', 'python'] }))
    expect(revised).toMatchObject({ revision: 2, skills: ['sql', 'python'], state: 'requisition' })
    expect(revised.request.inboxItemId).not.toBe(draft.request.inboxItemId)
    await expect(h.workforce.decide(draft.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(StaleApproval)
    expect(h.workforce.requisition(draft.id)?.state).toBe('requisition')
    await expect(h.workforce.decide(draft.id, 'approved', owner, undefined, 2)).resolves.toMatchObject({
      state: 'assembly', approval: { revision: 2, inboxItemId: revised.request.inboxItemId },
    })
    expect(h.inbox.get(InboxItemId(draft.request.inboxItemId))?.state).toBe('open')
  })

  it('does not let an approval recorded in the inbox for the old revision approve the new one', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await h.inbox.decide(InboxItemId(draft.request.inboxItemId), 'approved', owner)
    const revised = await h.workforce.reviseRequisition(draft.id, owner, standingDraft({ tools: ['query', 'export'] }))
    expect(h.workforce.requisition(draft.id)).toMatchObject({ state: 'requisition', revision: 2 })
    await expect(h.workforce.decide(draft.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(StaleApproval)
    expect(h.inbox.get(InboxItemId(revised.request.inboxItemId))?.state).toBe('open')
  })

  it('adopts the owner\'s decision already recorded in the inbox for the current revision', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await h.inbox.decide(InboxItemId(draft.request.inboxItemId), 'approved', owner, 'direct')
    await expect(h.workforce.decide(draft.id, 'approved', owner, undefined, 1)).resolves.toMatchObject({ state: 'assembly' })
  })

  it('refuses to adopt an inbox decision that differs or was made by someone else', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await h.inbox.decide(InboxItemId(draft.request.inboxItemId), 'approved', owner)
    await expect(h.workforce.decide(draft.id, 'rejected', owner, undefined, 1)).rejects.toBeInstanceOf(StaleApproval)
    const other = await boot()
    other.coordinator.current = carol
    const temp = await other.workforce.draftRequisition(assistant, temporaryDraft(other))
    await other.inbox.decide(InboxItemId(temp.request.inboxItemId), 'approved', carol)
    await expect(other.workforce.decide(temp.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(StaleApproval)
  })

  it('refuses a decision when the inbox lost the item', async () => {
    const lost = await boot({ inboxPatch: { get: () => undefined, audit: () => [] } })
    const draft = await lost.workforce.draftRequisition(assistant, standingDraft())
    await expect(lost.workforce.decide(draft.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(StaleApproval)
  })

  it('refuses to adopt an inbox decision that the inbox itself made', async () => {
    const settled = { state: 'approved' } as HumanInboxItem
    const h = await boot({ inboxPatch: {
      get: () => settled,
      audit: () => [{ seq: 2, itemId: InboxItemId('x'), action: 'approved', actor: { kind: 'system' }, at: 0 }],
    } })
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.decide(draft.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(StaleApproval)
  })

  it('shows none when a requisition names no tools', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft({ tools: [] }))
    expect(h.inbox.get(InboxItemId(draft.request.inboxItemId))?.body).toContain('Tools: none')
  })

  it('surfaces an inbox refusal without changing the requisition', async () => {
    const h = await boot({ inboxPatch: { decide: () => Promise.reject(new InboxItemNotOpen(InboxItemId('x'), 'expired')) } })
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.decide(draft.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(InboxItemNotOpen)
    expect(h.workforce.requisition(draft.id)?.state).toBe('requisition')
  })
})

describe('revision', () => {
  it('lets a human other than the drafter revise, and refuses another agent', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.reviseRequisition(draft.id, lead, standingDraft())).rejects.toBeInstanceOf(WorkforceNotAuthorized)
    const revised = await h.workforce.reviseRequisition(draft.id, stranger, standingDraft({ purpose: 'New purpose.' }))
    expect(revised).toMatchObject({ revision: 2, purpose: 'New purpose.', draftedBy: assistant, createdAt: draft.createdAt })
    await expect(h.workforce.reviseRequisition(draft.id, assistant, standingDraft({ role: '' }))).rejects.toBeInstanceOf(RequisitionInvalid)
  })

  it('refuses revising a decided requisition', async () => {
    const h = await boot()
    const approved = await approvedRequisition(h)
    await expect(h.workforce.reviseRequisition(approved.id, assistant, standingDraft())).rejects.toBeInstanceOf(RequisitionNotPending)
  })
})

describe('hire limits', () => {
  it('blocks the approval beyond the weekly limit and allows it after a week', async () => {
    const h = await boot()
    for (let i = 0; i < 2; i++) {
      const approved = await approvedRequisition(h)
      await h.workforce.assemble(approved.id)
    }
    const third = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.decide(third.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(HireLimitReached)
    expect(h.inbox.get(InboxItemId(third.request.inboxItemId))?.state).toBe('open')
    await h.clock.advance(7 * 86_400_000)
    await expect(h.workforce.decide(third.id, 'approved', owner, undefined, 1)).resolves.toMatchObject({ state: 'assembly' })
  })

  it('re-checks the weekly limit when assembling an earlier approval', async () => {
    const h = await boot({ limits: { maxHiresPerWeek: 1 } })
    const first = await approvedRequisition(h)
    const second = await approvedRequisition(h)
    await h.workforce.assemble(first.id)
    await expect(h.workforce.assemble(second.id)).rejects.toMatchObject({ code: 'hire-limit-reached' })
    expect(h.provisioned).toHaveLength(1)
  })

  it('counts approved requisitions that are not yet assembled against the circle headcount', async () => {
    const h = await boot({ limits: { maxHeadcountPerCircle: 1 } })
    await approvedRequisition(h)
    const second = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.decide(second.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(HireLimitReached)
    const elsewhere = await h.workforce.draftRequisition(assistant, standingDraft({ circleId: otherCircle }))
    await expect(h.workforce.decide(elsewhere.id, 'approved', owner, undefined, 1)).resolves.toMatchObject({ state: 'assembly' })
  })

  it('counts assembled residents against the circle headcount at assembly', async () => {
    const h = await boot({ limits: { maxHeadcountPerCircle: 1, maxHiresPerWeek: 5 } })
    const first = await approvedRequisition(h)
    const second = await h.workforce.draftRequisition(assistant, standingDraft())
    await h.workforce.decide(second.id, 'rejected', owner, undefined, 1)
    await h.workforce.assemble(first.id)
    const third = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.decide(third.id, 'approved', owner, undefined, 1)).rejects.toBeInstanceOf(HireLimitReached)
  })
})

describe('assembly', () => {
  it('opens a record from the approval and refuses a second assembly', async () => {
    const h = await boot()
    const approved = await approvedRequisition(h, standingDraft({ reviewer: ResidentId('reviewer-1') }))
    const record = await h.workforce.assemble(approved.id)
    expect(record).toMatchObject({
      state: 'assembly', residentId: 'resident-1', role: 'Analyst', circleId: circle, kind: 'standing',
      requisitionId: approved.id, reviewer: 'reviewer-1',
    })
    expect(record.history).toEqual([{
      kind: 'transition', seq: 1, from: 'requisition', to: 'assembly', at: h.clock.now().getTime(), by: owner,
      note: 'assembled from the approved requisition', approvalRequestId: approved.approval?.inboxItemId,
    }])
    await expect(h.workforce.assemble(approved.id)).rejects.toBeInstanceOf(RequisitionAlreadyAssembled)
    expect(h.provisioned).toHaveLength(1)
  })

  it('carries a temporary requisition\'s expiry and an agent approval without an inbox reference', async () => {
    const h = await boot()
    const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h))
    await h.workforce.decide(draft.id, 'approved', lead, undefined, 1)
    const record = await h.workforce.assemble(draft.id)
    expect(record).toMatchObject({ kind: 'temporary', expiresAt: draft.expiresAt })
    expect(record.history[0]).not.toHaveProperty('approvalRequestId')
  })

  it('refuses to assemble before approval, and without an assembler', async () => {
    const h = await boot({ withAssembler: false })
    const draft = await h.workforce.draftRequisition(assistant, standingDraft())
    await expect(h.workforce.assemble(draft.id)).rejects.toMatchObject({ code: 'requisition-not-approved', state: 'requisition' })
    await h.workforce.decide(draft.id, 'approved', owner, undefined, 1)
    await expect(h.workforce.assemble(draft.id)).rejects.toMatchObject({ code: 'assembler-unavailable' })
    expect(h.workforce.records()).toEqual([])
  })

  it('refuses an assembler that returns a resident that already has a record', async () => {
    const h = await boot({ withAssembler: false })
    h.workforce.registerAssembler({ assemble: () => Promise.resolve(ResidentId('resident-1')), reassemble: () => Promise.resolve() })
    const first = await approvedRequisition(h)
    await h.workforce.assemble(first.id)
    const second = await approvedRequisition(h)
    await expect(h.workforce.assemble(second.id)).rejects.toMatchObject({ code: 'invalid' })
  })

  it('allows only one assembler at a time and a disposer that removes only its own', async () => {
    const h = await boot({ withAssembler: false })
    const a = { assemble: () => Promise.resolve(ResidentId('a')), reassemble: () => Promise.resolve() }
    const b = { assemble: () => Promise.resolve(ResidentId('b')), reassemble: () => Promise.resolve() }
    const stopA = h.workforce.registerAssembler(a)
    expect(() => h.workforce.registerAssembler(b)).toThrow(/already registered/)
    stopA()
    stopA()
    const stopB = h.workforce.registerAssembler(b)
    stopA()
    const approved = await approvedRequisition(h)
    await expect(h.workforce.assemble(approved.id)).resolves.toMatchObject({ residentId: 'b' })
    stopB()
  })
})

describe('listing and shutdown', () => {
  it('lists requisitions newest first with filters', async () => {
    const h = await boot()
    const first = await h.workforce.draftRequisition(assistant, standingDraft())
    await h.clock.advance(1000)
    const second = await h.workforce.draftRequisition(assistant, standingDraft({ circleId: otherCircle }))
    await h.workforce.decide(second.id, 'rejected', owner, undefined, 1)
    expect(h.workforce.requisitions().map(row => row.id)).toEqual([second.id, first.id])
    expect(h.workforce.requisitions({ state: 'rejected' }).map(row => row.id)).toEqual([second.id])
    expect(h.workforce.requisitions({ circleId: circle }).map(row => row.id)).toEqual([first.id])
    expect(h.workforce.requisitions({ state: 'requisition', circleId: otherCircle })).toEqual([])
  })

  it('orders requisitions created at the same instant by id', async () => {
    const h = await boot()
    const first = await h.workforce.draftRequisition(assistant, standingDraft())
    const second = await h.workforce.draftRequisition(assistant, standingDraft())
    expect(h.workforce.requisitions().map(row => row.id)).toEqual([first.id, second.id].sort())
  })

  it('refuses work after close and leaves queued work to finish', async () => {
    const h = await boot()
    const pending = h.workforce.draftRequisition(assistant, standingDraft())
    const closing = h.workforce.close()
    await expect(pending).resolves.toBeDefined()
    await closing
    await expect(h.workforce.draftRequisition(assistant, standingDraft())).rejects.toBeInstanceOf(WorkforceClosed)
  })

  it('logs and survives a transition listener that throws, and stops notifying a removed listener', async () => {
    const h = await boot()
    const calls: number[] = []
    const stop = h.workforce.onTransition(() => { calls.push(1) })
    h.workforce.onTransition(() => { throw new Error('listener broke') })
    const first = await h.workforce.draftRequisition(assistant, standingDraft())
    await h.workforce.decide(first.id, 'approved', owner, undefined, 1)
    expect(calls).toHaveLength(1)
    expect(h.warnings).toEqual(['workforce: transition listener failed: Error: listener broke'])
    stop()
    const second = await h.workforce.draftRequisition(assistant, standingDraft())
    await h.workforce.decide(second.id, 'rejected', owner, undefined, 1)
    expect(calls).toHaveLength(1)
  })
})
