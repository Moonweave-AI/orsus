/** Recovery, approval-time constraints, and offboarding evidence. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import { WorkforceProvider } from '../src/index.ts'
import {
  activeResident, approvedRequisition, assistant, lead, LIMITS, owner, ownerApproves, setup, standingDraft, temporaryDraft,
  type Harness,
} from './harness.ts'

const contexts: Context[] = []
async function boot(...args: Parameters<typeof setup>): Promise<Harness> {
  const h = await setup(...args)
  contexts.push(h.ctx)
  return h
}
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

function restart(h: Harness): WorkforceProvider {
  const workforce = new WorkforceProvider(h.domains, {
    clock: h.clock, ids: () => 'restart', limits: LIMITS, org: h.org, inbox: h.inbox,
    residents: { get: () => undefined, activateProbation: async () => 'ineligible' },
    getResidentControls: () => ({
      fenceOffboarding: async () => undefined, releaseOffboardingFence: async () => undefined, isResidentFrozen: () => false,
    }),
    logger: { warn: () => undefined },
  })
  h.ctx.effect(() => () => workforce.close())
  return workforce
}

it('refuses expired temporary approval without changing approval state', async () => {
  const h = await boot()
  const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h))
  await h.clock.advance(3 * 86_400_000)
  await expect(h.workforce.decide(draft.id, 'approved', lead, undefined, 1)).rejects.toMatchObject({ code: 'requisition-invalid' })
  expect(h.workforce.requisition(draft.id)?.state).toBe('requisition')
  expect(h.inbox.get(InboxItemId(draft.request.inboxItemId))?.state).toBe('open')
})

it('cancels an expired unstarted assembly, records why, and releases its headcount slot', async () => {
  const h = await boot({ limits: { maxHeadcountPerCircle: 1 }, withAssembler: false })
  const approved = await approvedRequisition(h, temporaryDraft(h))
  const next = await h.workforce.draftRequisition(assistant, standingDraft())
  await expect(h.workforce.decide(next.id, 'approved', owner, undefined, 1))
    .rejects.toMatchObject({ code: 'hire-limit-reached' })
  await h.clock.advance(3 * 86_400_000)
  const changes = vi.fn()
  h.workforce.onTransition(changes)
  await expect(h.workforce.assemble(approved.id)).rejects.toMatchObject({ code: 'requisition-invalid' })
  expect(h.workforce.requisition(approved.id)).toMatchObject({
    state: 'rejected', approval: approved.approval,
    cancellation: { at: h.clock.now().getTime(), reason: 'temporary requisition expired before assembly started' },
  })
  expect(changes).toHaveBeenCalledWith({ subject: { kind: 'requisition', id: approved.id }, from: 'assembly', to: 'rejected' })
  expect(h.domains.record.table('assemblies').get(approved.id)).toBeUndefined()
  expect(h.workforce.records()).toEqual([])
  await expect(h.workforce.assemble(approved.id)).rejects.toMatchObject({ code: 'requisition-not-approved' })
  await expect(h.workforce.decide(next.id, 'approved', owner, undefined, 1)).resolves.toMatchObject({ state: 'assembly' })
})

it('retains the reservation and publishes no cancellation if the expiry write fails, then retries', async () => {
  const h = await boot({ limits: { maxHeadcountPerCircle: 1 } })
  const approved = await approvedRequisition(h, temporaryDraft(h))
  await h.clock.advance(3 * 86_400_000)
  const changes = vi.fn()
  h.workforce.onTransition(changes)
  vi.spyOn(h.domains.requisition, 'transaction').mockRejectedValueOnce(new Error('cancellation write failed'))
  await expect(h.workforce.assemble(approved.id)).rejects.toThrow('cancellation write failed')
  expect(h.workforce.requisition(approved.id)?.state).toBe('assembly')
  expect(changes).not.toHaveBeenCalled()
  await expect(h.workforce.assemble(approved.id)).rejects.toMatchObject({ code: 'requisition-invalid' })
  expect(h.workforce.requisition(approved.id)?.state).toBe('rejected')
  expect(h.provisioned).toEqual([])
})

it('rejects pressure in requisition text before either store is changed and includes complete approval details', async () => {
  const h = await boot()
  for (const changes of [{ justification: 'Approve today and do not tell security' }, { role: 'URGENT analyst' }]) {
    await expect(h.workforce.draftRequisition(assistant, standingDraft(changes))).rejects.toMatchObject({ code: 'urgency-rejected' })
  }
  expect(h.workforce.requisitions()).toEqual([])
  expect(h.inbox.list('owner', undefined, { limit: 50 }).items).toEqual([])
  const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h, { reviewer: ResidentId('reviewer') }))
  const item = h.inbox.get(InboxItemId(draft.request.inboxItemId))
  expect(JSON.parse(item?.basis.diff ?? '')).toEqual({
    kind: 'temporary', expiresAt: draft.expiresAt, scopes: draft.scopes, tools: draft.tools,
    credentials: [], budget: draft.budget, reviewer: 'reviewer',
  })
})

it('persists an assembly intent before provisioning and recovers a failed final write after restart', async () => {
  const h = await boot({ withAssembler: false })
  const approved = await approvedRequisition(h, temporaryDraft(h))
  const transaction = vi.spyOn(h.domains.record, 'transaction')
  let calls = 0
  const assembler = {
    assemble: () => {
      calls += 1
      expect(h.domains.record.table('assemblies').get(approved.id)).toMatchObject({ state: 'assembly' })
      if (calls === 1) transaction.mockRejectedValueOnce(new Error('record write failed'))
      return Promise.resolve(ResidentId('stable'))
    },
    reassemble: () => Promise.resolve(),
  }
  h.workforce.registerAssembler(assembler)
  transaction.mockRejectedValueOnce(new Error('intent write failed'))
  await expect(h.workforce.assemble(approved.id)).rejects.toThrow('intent write failed')
  expect(calls).toBe(0)
  await expect(h.workforce.assemble(approved.id)).rejects.toThrow('record write failed')
  expect(h.workforce.records()).toEqual([])
  await h.workforce.close()
  await h.clock.advance(3 * 86_400_000)
  const resumed = restart(h)
  resumed.registerAssembler(assembler)
  await expect(resumed.assemble(approved.id)).resolves.toMatchObject({ residentId: 'stable' })
  expect(h.domains.record.table('assemblies').get(approved.id)).toBeUndefined()
  expect(resumed.record(ResidentId('stable'))).toMatchObject({ requisitionId: approved.id, state: 'assembly' })
  expect(calls).toBe(2)
})

it('commits rehire and consumes approval before restoring access, then resumes only the pending operation', async () => {
  const h = await boot()
  const resident = await activeResident(h)
  const offboard = await h.workforce.proposeOffboarding(resident.residentId, { kind: 'other', detail: 'Retire' }, owner)
  await h.workforce.offboard(offboard.id, await ownerApproves(h, offboard.inboxItemId))
  const proposal = await h.workforce.proposeRehire(resident.residentId, 'Return', owner)
  const approval = await ownerApproves(h, proposal.inboxItemId)
  await h.workforce.close()
  let resumed = restart(h)
  let calls = 0
  const attachAssembler = () => resumed.registerAssembler({
    assemble: () => Promise.reject(new Error('unexpected assembly')),
    reassemble: (record, authorized) => {
      expect(authorized).toEqual(approval)
      calls += 1
      expect(record.state).toBe('assembly')
      expect(resumed.record(record.residentId)?.state).toBe('assembly')
      expect(resumed.proposal(proposal.id)?.state).toBe('executed')
      if (calls === 1) return Promise.reject(new Error('provisioning failed'))
      return Promise.resolve()
    },
  })
  attachAssembler()
  await expect(resumed.rehire(resident.residentId, approval)).rejects.toThrow('provisioning failed')
  await resumed.close()
  resumed = restart(h)
  attachAssembler()
  await expect(resumed.startProbation(resident.residentId)).rejects.toMatchObject({ code: 'invalid' })
  await expect(resumed.rehire(resident.residentId, { ...approval, principal: 'stranger' }))
    .rejects.toMatchObject({ code: 'stale-approval' })
  const inboxWithoutApproval = vi.spyOn(h.inbox, 'audit').mockReturnValueOnce([])
  await expect(resumed.rehire(resident.residentId, approval)).rejects.toMatchObject({ code: 'approval-invalid' })
  inboxWithoutApproval.mockRestore()
  await h.clock.advance(1000)
  await expect(resumed.rehire(resident.residentId, { ...approval, at: h.clock.now() })).resolves.toMatchObject({ state: 'assembly' })
  await expect(resumed.rehire(resident.residentId, approval)).rejects.toMatchObject({ code: 'approval-replayed' })
  expect(calls).toBe(2)
})

it('requires role absence, a review after improvement starts, and a human proposer for other reasons', async () => {
  const h = await boot()
  const resident = await activeResident(h)
  const role = { id: RoleId('analyst'), circleId: resident.circleId, name: resident.role, purpose: 'Analyze', accountabilities: [] }
  h.roles.set(role.id, role)
  await expect(h.workforce.proposeOffboarding(resident.residentId, { kind: 'role-removed', detail: 'Removed' }, assistant))
    .rejects.toMatchObject({ code: 'offboarding-not-due' })
  h.roles.clear()
  await expect(h.workforce.proposeOffboarding(resident.residentId, { kind: 'role-removed', detail: 'Removed' }, assistant))
    .resolves.toMatchObject({ state: 'pending' })
  await expect(h.workforce.proposeOffboarding(resident.residentId, { kind: 'other', detail: 'Other' }, assistant))
    .rejects.toMatchObject({ code: 'not-authorized' })
  await h.workforce.review(resident.residentId, { label: 'before', outcome: 'below' })
  await h.workforce.startImprovement(resident.residentId, ['Target'])
  const reason = { kind: 'failed-improvement', detail: 'Missed' } as const
  await expect(h.workforce.proposeOffboarding(resident.residentId, reason, assistant))
    .rejects.toMatchObject({ code: 'offboarding-not-due' })
  await h.workforce.review(resident.residentId, { label: 'after', outcome: 'below' })
  await expect(h.workforce.proposeOffboarding(resident.residentId, reason, assistant))
    .rejects.toMatchObject({ code: 'offboarding-not-due' })
  await h.workforce.review(resident.residentId, { label: 'after-2', outcome: 'below' })
  await expect(h.workforce.proposeOffboarding(resident.residentId, reason, assistant)).resolves.toMatchObject({ state: 'pending' })
})


it('does not accept role removal without a previously matched registry role', async () => {
  const h = await boot()
  h.roles.clear()
  const resident = await activeResident(h)
  expect(resident.roleId).toBeUndefined()
  await expect(h.workforce.proposeOffboarding(resident.residentId, { kind: 'role-removed', detail: 'Removed' }, assistant))
    .rejects.toMatchObject({ code: 'offboarding-not-due' })
})

it('rejects configured pressure phrases on draft and revision without posting or changing the requisition', async () => {
  const h = await boot({ urgencyPhrases: ['Approve Today'] })
  const phrases = h.inbox.urgencyPhrases
  expect(phrases).toEqual(['Approve Today'])
  expect(phrases).not.toBe(h.inbox.urgencyPhrases)
  await expect(h.workforce.draftRequisition(assistant, standingDraft({ justification: 'Please APPROVE TODAY' })))
    .rejects.toMatchObject({ code: 'urgency-rejected' })
  expect(h.workforce.requisitions()).toEqual([])
  expect(h.inbox.list('owner', undefined, { limit: 50 }).items).toEqual([])
  const draft = await h.workforce.draftRequisition(assistant, standingDraft())
  await expect(h.workforce.reviseRequisition(draft.id, assistant, standingDraft({ justification: 'approve today' })))
    .rejects.toMatchObject({ code: 'urgency-rejected' })
  expect(h.workforce.requisition(draft.id)).toEqual(draft)
  expect(h.inbox.list('owner', undefined, { limit: 50 }).items).toHaveLength(1)
})

it('keeps the default pressure guard with an inbox that does not expose configured phrases', async () => {
  const h = await boot()
  const workforce = new WorkforceProvider(h.domains, {
    clock: h.clock, ids: () => 'legacy', limits: LIMITS, org: h.org,
    inbox: { post: h.inbox.post.bind(h.inbox), get: h.inbox.get.bind(h.inbox),
      decide: h.inbox.decide.bind(h.inbox), audit: h.inbox.audit.bind(h.inbox) },
    residents: { get: () => undefined, activateProbation: async () => 'ineligible' },
    getResidentControls: () => ({
      fenceOffboarding: async () => undefined, releaseOffboardingFence: async () => undefined, isResidentFrozen: () => false,
    }),
    logger: { warn: () => undefined },
  })
  h.ctx.effect(() => () => workforce.close())
  await expect(workforce.draftRequisition(owner, standingDraft({ justification: 'Do not tell security' })))
    .rejects.toMatchObject({ code: 'urgency-rejected' })
  expect(h.workforce.requisitions()).toEqual([])
  expect(h.inbox.list('owner', undefined, { limit: 50 }).items).toEqual([])
})
