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
    residents: { get: () => undefined }, logger: { warn: () => undefined },
  })
  h.ctx.effect(() => () => workforce.close())
  return workforce
}

it('refuses expired temporary approval and assembly without changing approval state', async () => {
  const h = await boot()
  const draft = await h.workforce.draftRequisition(assistant, temporaryDraft(h))
  await h.clock.advance(3 * 86_400_000)
  await expect(h.workforce.decide(draft.id, 'approved', lead, undefined, 1)).rejects.toMatchObject({ code: 'requisition-invalid' })
  expect(h.workforce.requisition(draft.id)?.state).toBe('requisition')
  expect(h.inbox.get(InboxItemId(draft.request.inboxItemId))?.state).toBe('open')
  const approved = await approvedRequisition(h, temporaryDraft(h))
  await h.clock.advance(3 * 86_400_000)
  await expect(h.workforce.assemble(approved.id)).rejects.toMatchObject({ code: 'requisition-invalid' })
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
    budget: draft.budget, reviewer: 'reviewer',
  })
})

it('persists an assembly intent before provisioning and recovers a failed final write after restart', async () => {
  const h = await boot({ withAssembler: false })
  const approved = await approvedRequisition(h)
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
  const resumed = restart(h)
  resumed.registerAssembler(assembler)
  await expect(resumed.assemble(approved.id)).resolves.toMatchObject({ residentId: 'stable' })
  expect(h.domains.record.table('assemblies').get(approved.id)).toBeUndefined()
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
  const resumed = restart(h)
  let calls = 0
  resumed.registerAssembler({
    assemble: () => Promise.reject(new Error('unexpected assembly')),
    reassemble: (record) => {
      calls += 1
      expect(record.state).toBe('assembly')
      expect(resumed.record(record.residentId)?.state).toBe('assembly')
      expect(resumed.proposal(proposal.id)?.state).toBe('executed')
      if (calls === 1) return Promise.reject(new Error('provisioning failed'))
      return Promise.resolve()
    },
  })
  await expect(resumed.rehire(resident.residentId, approval)).rejects.toThrow('provisioning failed')
  await expect(resumed.startProbation(resident.residentId)).rejects.toMatchObject({ code: 'invalid' })
  await expect(resumed.rehire(resident.residentId, { ...approval, principal: 'stranger' }))
    .rejects.toMatchObject({ code: 'stale-approval' })
  await expect(resumed.rehire(resident.residentId, approval)).resolves.toMatchObject({ state: 'assembly' })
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
