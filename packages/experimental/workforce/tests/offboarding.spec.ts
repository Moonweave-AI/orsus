import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { InboxItemId, InboxUrgencyRejected } from '@moonweaveai/dsh-experimental-human-inbox'
import { ResidentArchived } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, TopicKey } from '@moonweaveai/dsh-experimental-resident/types'
import type { ApprovalRef } from '@moonweaveai/dsh-experimental-resident/types'
import {
  ApprovalInvalid, ApprovalReplayed, AssemblerUnavailable, HireLimitReached, IllegalWorkforceTransition,
  OffboardingIncomplete, OffboardingNotDue, ReviewerProtected, StaleApproval, WorkforceProposalNotFound,
  WorkforceProposalId, type WorkforceRecord, type WorkforceTransition,
} from '../src/index.ts'
import { approval as charterApproval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, stopHost } from '../../resident/tests/threads-fixtures.ts'
import { activeResident, assistant, lead, owner, ownerApproves, setup, standingDraft, type Harness } from './harness.ts'

const contexts: Context[] = []
const boot = async (...args: Parameters<typeof setup>): Promise<Harness> => {
  const h = await setup(...args)
  contexts.push(h.ctx)
  return h
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const DAY = 86_400_000

describe('offboarding', () => {
  it('moves through offboarding to archived after the owner approves, running each step in order', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    const seen: string[] = []
    const states: string[] = []
    h.workforce.registerOffboarder({ name: 'handoff', run: (record) => {
      seen.push('handoff'); states.push(record.state); return Promise.resolve()
    } })
    const stopRevoke = h.workforce.registerOffboarder({ name: 'revoke', run: () => { seen.push('revoke'); return Promise.resolve() } })
    const events: WorkforceTransition[] = []
    h.workforce.onTransition(change => events.push(change))
    h.roles.clear()
    const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'role-removed', detail: 'Role merged.' }, assistant)
    expect(h.inbox.get(InboxItemId(proposal.inboxItemId))).toMatchObject({
      kind: 'approval', to: ['owner'], from: assistant, state: 'open', basis: { trigger: `workforce:offboarding:${proposal.id}` },
    })
    expect(h.workforce.record(residentId)?.state).toBe('active')
    const approval = await ownerApproves(h, proposal.inboxItemId)
    const archived = await h.workforce.offboard(proposal.id, approval)
    expect(archived.state).toBe('archived')
    expect(seen).toEqual(['handoff', 'revoke'])
    expect(states).toEqual(['offboarding'])
    expect(archived.history.slice(-2)).toMatchObject([
      { from: 'active', to: 'offboarding', by: owner, approvalRequestId: proposal.inboxItemId },
      { from: 'offboarding', to: 'archived', by: { kind: 'system' } },
    ])
    expect(events.map(event => `${event.from}>${event.to}`)).toEqual(['active>offboarding', 'offboarding>archived'])
    expect(h.workforce.proposal(proposal.id)?.state).toBe('executed')
    stopRevoke()
    stopRevoke()
  })

  it('keeps the signed approval pending when the Resident controls provider is unavailable', async () => {
    const h = await boot({ getResidentControls: () => undefined })
    const { residentId } = await activeResident(h)
    const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'Retire.' }, owner)
    const approval = await ownerApproves(h, proposal.inboxItemId)

    await expect(h.workforce.offboard(proposal.id, approval)).rejects.toMatchObject({
      step: 'freeze-admission', residentId,
    })
    expect(h.workforce.record(residentId)?.state).toBe('active')
    expect(h.workforce.proposal(proposal.id)?.state).toBe('pending')
    await expect(h.workforce.rejectProposal(proposal.id, owner)).rejects.toMatchObject({ step: 'release-admission', residentId })
    expect(h.workforce.proposal(proposal.id)?.state).toBe('pending')
  })

  it('dismisses a pending rehire while the Resident controls provider is unavailable', async () => {
    const releaseOffboardingFence = vi.fn(async () => undefined)
    let controlsAvailable = true
    const controls = { fenceOffboarding: async () => undefined, releaseOffboardingFence, isResidentFrozen: () => false }
    const h = await boot({ getResidentControls: () => controlsAvailable ? controls : undefined })
    const { residentId } = await activeResident(h)
    const offboarding = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'Retire.' }, owner)
    const approval = await ownerApproves(h, offboarding.inboxItemId)
    const archived = await h.workforce.offboard(offboarding.id, approval)
    const rehire = await h.workforce.proposeRehire(residentId, 'Return.', owner)

    controlsAvailable = false
    await h.workforce.rejectProposal(rehire.id, owner)
    expect(h.workforce.proposal(rehire.id)).toBeUndefined()
    expect(h.workforce.record(residentId)).toEqual(archived)
    expect(releaseOffboardingFence).not.toHaveBeenCalled()
  })

  it.each(['retry', 'abandon'] as const)('keeps an exact fence through restart, then can %s the signed approval', async (decision) => {
    const disk = await makeDisk()
    let host = await bootHost(disk)
    const resident = await host.ctx.residents.provision(provisionRequest('Ada', { charter: charterDraft() }), charterApproval)
    let interrupt = true
    const options = {
      media: disk.media,
      withAssembler: false,
      getResidentControls: () => ({
        isResidentFrozen: id => host.ctx.residentControls.isResidentFrozen(id),
        releaseOffboardingFence: (id, fence) => host.ctx.residentControls.releaseOffboardingFence(id, fence),
        fenceOffboarding: async (id, fence) => {
          await host.ctx.residentControls.fenceOffboarding(id, fence)
          if (interrupt) throw new Error('interrupted before the Workforce transition')
        },
      }),
    } satisfies NonNullable<Parameters<typeof setup>[0]>
    let h = await boot(options)
    h.workforce.registerAssembler({ assemble: async () => resident.id, reassemble: async () => undefined })
    await activeResident(h)
    const proposal = await h.workforce.proposeOffboarding(resident.id, { kind: 'other', detail: 'Retire.' }, owner)
    const competing = await h.workforce.proposeOffboarding(resident.id, { kind: 'other', detail: 'Supersede.' }, owner)
    const approval = await ownerApproves(h, proposal.inboxItemId)
    const competingApproval = await ownerApproves(h, competing.inboxItemId)

    await expect(h.workforce.offboard(proposal.id, approval)).rejects.toMatchObject({
      step: 'freeze-admission', residentId: resident.id,
    })
    expect(h.workforce.record(resident.id)?.state).toBe('active')
    expect(h.workforce.proposal(proposal.id)?.state).toBe('pending')

    await h.ctx.fiber.dispose()
    await stopHost(host.ctx)
    host = await bootHost(disk)
    h = await boot(options)
    await h.workforce.rejectProposal(competing.id, owner)
    expect(host.ctx.residentControls.isResidentFrozen(resident.id)).toBe(true)
    await expect(host.ctx.residents.openThread(resident.id, TopicKey('after-restart'))).rejects.toBeInstanceOf(ResidentArchived)
    await host.ctx.residentControls.releaseResident(resident.id, charterApproval)
    expect(host.ctx.residentControls.isResidentFrozen(resident.id)).toBe(true)

    if (decision === 'abandon') {
      await host.ctx.residentControls.freezeResident(resident.id, 'existing editor pause')
      await h.workforce.rejectProposal(proposal.id, owner)
      expect(h.workforce.proposal(proposal.id)).toBeUndefined()
      expect(h.workforce.record(resident.id)?.state).toBe('active')
      expect(host.ctx.residentControls.isResidentFrozen(resident.id)).toBe(true)
      await host.ctx.residentControls.releaseResident(resident.id, charterApproval)
      expect(host.ctx.residentControls.isResidentFrozen(resident.id)).toBe(false)
      await expect(host.ctx.residents.openThread(resident.id, TopicKey('after-abandon'))).resolves.toBeDefined()
      return
    }

    interrupt = false
    await Promise.all([
      expect(h.workforce.offboard(proposal.id, approval)).resolves.toMatchObject({ state: 'archived' }),
      expect(h.workforce.offboard(competing.id, competingApproval)).rejects.toBeInstanceOf(WorkforceProposalNotFound),
    ])
    expect(h.workforce.proposal(competing.id)).toBeUndefined()
    expect(h.workforce.record(resident.id)?.history.filter(entry => entry.kind === 'transition' && entry.to === 'offboarding'))
      .toHaveLength(1)
  })

  it('releases only the approved operation fence when the removed role returns during drain', async () => {
    const releaseOffboardingFence = vi.fn(async () => undefined)
    const fenceOffboarding = vi.fn(async () => undefined)
    const h = await boot({ getResidentControls: () => ({ fenceOffboarding, releaseOffboardingFence, isResidentFrozen: () => false }) })
    const { residentId } = await activeResident(h)
    const role = [...h.roles.values()][0]!
    h.roles.delete(role.id)
    const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'role-removed', detail: 'Merged.' }, owner)
    const approval = await ownerApproves(h, proposal.inboxItemId)
    fenceOffboarding.mockImplementationOnce(async () => { h.roles.set(role.id, role) })

    await expect(h.workforce.offboard(proposal.id, approval)).rejects.toBeInstanceOf(OffboardingNotDue)
    expect(releaseOffboardingFence).toHaveBeenCalledOnce()
    expect(releaseOffboardingFence).toHaveBeenCalledWith(residentId, proposal.inboxItemId)
    expect(h.workforce.record(residentId)?.state).toBe('active')
    expect(h.workforce.proposal(proposal.id)?.state).toBe('pending')
  })

  it('keeps admission frozen when the approval cannot be read after drain', async () => {
    const unavailable = new Error('Inbox storage unavailable after drain')
    const fenceOffboarding = vi.fn(async () => undefined)
    const releaseOffboardingFence = vi.fn(async () => undefined)
    const h = await boot({ getResidentControls: () => ({ fenceOffboarding, releaseOffboardingFence, isResidentFrozen: () => false }) })
    fenceOffboarding.mockImplementationOnce(async () => {
      vi.spyOn(h.inbox, 'audit').mockImplementationOnce(() => { throw unavailable })
    })
    const { residentId } = await activeResident(h)
    const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'Retire.' }, owner)
    const approval = await ownerApproves(h, proposal.inboxItemId)

    await expect(h.workforce.offboard(proposal.id, approval)).rejects.toBe(unavailable)
    expect(fenceOffboarding).toHaveBeenCalledWith(residentId, proposal.inboxItemId)
    expect(releaseOffboardingFence).not.toHaveBeenCalled()
    expect(h.workforce.record(residentId)?.state).toBe('active')
    expect(h.workforce.proposal(proposal.id)?.state).toBe('pending')
  })

  it('refuses a persisted early failed-improvement proposal without consuming it or changing the resident', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    await h.workforce.startImprovement(residentId, ['Meet the acceptance target.'])
    const record = await h.workforce.review(residentId, { label: 'first improvement period', outcome: 'below' })
    const reason = { kind: 'failed-improvement', detail: 'Still below target.' } as const
    const proposal = await h.workforce.proposeOffboarding(residentId, { ...reason, kind: 'other' }, owner)
    // Older writers allowed this reason after just one below-target improvement review.
    await h.domains.record.transaction((tx) => {
      tx.table('proposals').put(proposal.id, { ...proposal, reason })
    })
    const approval = await ownerApproves(h, proposal.inboxItemId)
    let steps = 0
    h.workforce.registerOffboarder({ name: 'revoke', run: async () => { steps++ } })
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(h.workforce.offboard(proposal.id, approval)).rejects.toBeInstanceOf(OffboardingNotDue)
      expect(h.workforce.record(residentId)).toEqual(record)
      expect(h.workforce.proposal(proposal.id)).toMatchObject({ state: 'pending', reason })
    }
    expect(steps).toBe(0)
  })

  it('keeps the resident in offboarding when a step fails and finishes on resume', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    let failing = true
    h.workforce.registerOffboarder({
      name: 'export-facts', run: () => failing ? Promise.reject(new Error('disk full')) : Promise.resolve(),
    })
    const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'Done.' }, owner)
    const approval = await ownerApproves(h, proposal.inboxItemId)
    const failure = await h.workforce.offboard(proposal.id, approval).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(OffboardingIncomplete)
    expect(failure).toMatchObject({ step: 'export-facts', residentId, cause: new Error('disk full') })
    expect(h.workforce.record(residentId)?.state).toBe('offboarding')
    await expect(h.workforce.offboard(proposal.id, approval)).rejects.toBeInstanceOf(OffboardingIncomplete)
    await expect(h.workforce.offboard(proposal.id, { ...approval, principal: 'someone-else' })).rejects.toBeInstanceOf(ApprovalInvalid)
    await expect(h.workforce.offboard(proposal.id, { ...approval, requestId: 'other' })).rejects.toBeInstanceOf(ApprovalInvalid)
    failing = false
    await expect(h.workforce.offboard(proposal.id, approval)).resolves.toMatchObject({ state: 'archived' })
    expect(h.workforce.record(residentId)?.history.filter(entry => entry.kind === 'transition' && entry.to === 'offboarding')).toHaveLength(1)
    await expect(h.workforce.resumeOffboarding(residentId)).rejects.toBeInstanceOf(IllegalWorkforceTransition)
  })

  it('finishes an incomplete offboarding through resumeOffboarding', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    let failing = true
    h.workforce.registerOffboarder({
      name: 'export-facts', run: () => failing ? Promise.reject(new Error('disk full')) : Promise.resolve(),
    })
    const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'Done.' }, owner)
    await expect(h.workforce.offboard(proposal.id, await ownerApproves(h, proposal.inboxItemId)))
      .rejects.toBeInstanceOf(OffboardingIncomplete)
    failing = false
    await expect(h.workforce.resumeOffboarding(residentId)).resolves.toMatchObject({ state: 'archived' })
  })

  it('refuses to resume an offboarding with no recorded approval', async () => {
    const fenceOffboarding = vi.fn(async () => undefined)
    const releaseOffboardingFence = vi.fn(async () => undefined)
    const h = await boot({ getResidentControls: () => ({ fenceOffboarding, releaseOffboardingFence, isResidentFrozen: () => false }) })
    const active = await activeResident(h)
    const historical: WorkforceRecord = {
      ...active, state: 'offboarding', history: [...active.history, {
        kind: 'transition', seq: active.history.length + 1, from: 'active', to: 'offboarding',
        at: h.clock.now().getTime(), by: owner,
      }],
    }
    await h.domains.record.transaction((tx) => { tx.table('records').put(active.residentId, historical) })

    await expect(h.workforce.resumeOffboarding(active.residentId)).rejects.toBeInstanceOf(ApprovalInvalid)
    expect(h.workforce.record(active.residentId)).toEqual(historical)
    expect(fenceOffboarding).not.toHaveBeenCalled()
  })

  it.each(['open', 'approved', 'rejected'] as const)('lets the owner dismiss a pending proposal with an %s item', async (state) => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'Done.' }, owner)
    if (state !== 'open') await h.inbox.decide(InboxItemId(proposal.inboxItemId), state, owner)
    const before = h.workforce.record(residentId)
    await expect(h.workforce.rejectProposal(proposal.id, assistant)).rejects.toMatchObject({ code: 'not-authorized' })
    await expect(h.workforce.rejectProposal(proposal.id, { kind: 'human', principal: 'other' })).rejects.toMatchObject({ code: 'not-authorized' })
    await h.workforce.rejectProposal(proposal.id, owner)
    expect(h.workforce.proposal(proposal.id)).toBeUndefined()
    expect(h.workforce.record(residentId)).toEqual(before)
    await expect(h.workforce.rejectProposal(proposal.id, owner)).rejects.toBeInstanceOf(WorkforceProposalNotFound)
  })

  it('refuses to dismiss an executed proposal', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'Done.' }, owner)
    await h.workforce.offboard(proposal.id, await ownerApproves(h, proposal.inboxItemId))
    await expect(h.workforce.rejectProposal(proposal.id, owner)).rejects.toBeInstanceOf(ApprovalReplayed)
  })

  describe('guard: cannot dismiss the reviewer', () => {
    it('refuses a resident proposing to offboard the resident that reviews its work', async () => {
      const h = await boot({ limits: { maxHiresPerWeek: 5 } })
      const reviewer = await activeResident(h)
      const analyst = await activeResident(h, standingDraft({ reviewer: reviewer.residentId }))
      const proposer = { kind: 'agent', resident: analyst.residentId } as const
      await expect(h.workforce.proposeOffboarding(reviewer.residentId, { kind: 'other', detail: 'Too strict.' }, proposer))
        .rejects.toBeInstanceOf(ReviewerProtected)
      await expect(h.workforce.proposeOffboarding(reviewer.residentId, { kind: 'other', detail: 'Too strict.' }, proposer))
        .rejects.toMatchObject({ code: 'reviewer-protected', reviewer: reviewer.residentId })
      expect(h.inbox.list('owner', undefined, { limit: 50 }).items.filter(item => item.kind === 'approval')).toEqual([])
      const other = await activeResident(h)
      h.roles.clear()
      await expect(h.workforce.proposeOffboarding(other.residentId, { kind: 'role-removed', detail: 'Redundant.' }, proposer))
        .resolves.toBeDefined()
      await expect(h.workforce.proposeOffboarding(reviewer.residentId, { kind: 'other', detail: 'Reviewed by the owner.' }, owner))
        .resolves.toBeDefined()
    })

    it('does not protect a resident from a proposer that has no record', async () => {
      const h = await boot()
      const { residentId } = await activeResident(h)
      h.roles.clear()
      await expect(h.workforce.proposeOffboarding(residentId, { kind: 'role-removed', detail: 'Redundant.' }, lead)).resolves.toBeDefined()
    })
  })

  describe('guard: approvals', () => {
    async function proposed(h: Harness, detail = 'Retire.') {
      const { residentId } = await activeResident(h)
      const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail }, owner)
      return { residentId, proposal }
    }

    it('refuses to use one approval twice', async () => {
      const h = await boot()
      const { residentId, proposal } = await proposed(h)
      const approval = await ownerApproves(h, proposal.inboxItemId)
      await h.workforce.offboard(proposal.id, approval)
      const before = h.workforce.record(residentId)
      await expect(h.workforce.offboard(proposal.id, approval)).rejects.toBeInstanceOf(ApprovalReplayed)
      await expect(h.workforce.offboard(proposal.id, approval)).rejects.toMatchObject({ code: 'approval-replayed', id: proposal.id })
      expect(h.workforce.record(residentId)).toEqual(before)
    })

    it('refuses an approval of a different proposal', async () => {
      const h = await boot({ limits: { maxHiresPerWeek: 5 } })
      const one = await proposed(h)
      const two = await proposed(h)
      const approvalOfOne = await ownerApproves(h, one.proposal.inboxItemId)
      await expect(h.workforce.offboard(two.proposal.id, approvalOfOne)).rejects.toBeInstanceOf(ApprovalInvalid)
      expect(h.workforce.record(two.residentId)?.state).toBe('active')
      expect(h.workforce.proposal(two.proposal.id)?.state).toBe('pending')
    })

    it('refuses an approval the inbox never recorded', async () => {
      const h = await boot()
      const { residentId, proposal } = await proposed(h)
      const forged: ApprovalRef = { kind: 'human', principal: 'owner', at: new Date(), requestId: proposal.inboxItemId }
      await expect(h.workforce.offboard(proposal.id, forged)).rejects.toBeInstanceOf(ApprovalInvalid)
      expect(h.workforce.record(residentId)?.state).toBe('active')
    })

    it('refuses a rejected item, an item decided by another principal, and a principal that is not the owner', async () => {
      const h = await boot()
      const { residentId, proposal } = await proposed(h)
      const approval: ApprovalRef = { kind: 'human', principal: 'owner', at: new Date(), requestId: proposal.inboxItemId }
      await h.inbox.decide(InboxItemId(proposal.inboxItemId), 'rejected', owner)
      await expect(h.workforce.offboard(proposal.id, approval)).rejects.toBeInstanceOf(ApprovalInvalid)
      const other = await boot()
      const second = await proposed(other)
      await ownerApproves(other, second.proposal.inboxItemId)
      await expect(other.workforce.offboard(second.proposal.id, {
        kind: 'human', principal: 'stranger', at: new Date(), requestId: second.proposal.inboxItemId,
      }))
        .rejects.toBeInstanceOf(ApprovalInvalid)
      expect(h.workforce.record(residentId)?.state).toBe('active')
      expect(other.workforce.record(second.residentId)?.state).toBe('active')
    })

    it('refuses an approval when the resident changed after the proposal', async () => {
      const h = await boot()
      const { residentId, proposal } = await proposed(h)
      const approval = await ownerApproves(h, proposal.inboxItemId)
      await h.workforce.markDormant(residentId, 'idle')
      await expect(h.workforce.offboard(proposal.id, approval)).rejects.toBeInstanceOf(StaleApproval)
      expect(h.workforce.record(residentId)?.state).toBe('dormant')
      expect(h.workforce.proposal(proposal.id)?.state).toBe('pending')
    })

    it('refuses an unknown proposal and a rehire proposal used for offboarding', async () => {
      const h = await boot()
      const { residentId, proposal } = await proposed(h)
      const approval = await ownerApproves(h, proposal.inboxItemId)
      await expect(h.workforce.offboard(WorkforceProposalId('none'), approval)).rejects.toBeInstanceOf(WorkforceProposalNotFound)
      await h.workforce.offboard(proposal.id, approval)
      const rehire = await h.workforce.proposeRehire(residentId, 'Again.', owner)
      await expect(h.workforce.offboard(rehire.id, approval)).rejects.toBeInstanceOf(WorkforceProposalNotFound)
    })

    it('does not post or store a proposal that pressures the approver', async () => {
      const h = await boot()
      const { residentId } = await activeResident(h)
      h.roles.clear()
      await expect(h.workforce.proposeOffboarding(residentId, { kind: 'role-removed', detail: 'Do it, this is urgent.' }, assistant))
        .rejects.toBeInstanceOf(InboxUrgencyRejected)
      expect(h.workforce.record(residentId)?.state).toBe('active')
    })
  })

  describe('reasons', () => {
    it('requires a dormancy period before dormancy-expired offboarding', async () => {
      const h = await boot()
      const { residentId } = await activeResident(h)
      const reason = { kind: 'dormancy-expired', detail: 'Idle.' } as const
      await expect(h.workforce.proposeOffboarding(residentId, reason, owner)).rejects.toBeInstanceOf(OffboardingNotDue)
      await h.workforce.markDormant(residentId, 'idle')
      await h.clock.advance(45 * DAY - 1)
      await expect(h.workforce.proposeOffboarding(residentId, reason, owner)).rejects.toMatchObject({ code: 'offboarding-not-due' })
      await h.clock.advance(1)
      await expect(h.workforce.proposeOffboarding(residentId, reason, owner)).resolves.toMatchObject({ state: 'pending' })
    })

    it('requires the configured below-target reviews in an improvement period for failed-improvement offboarding', async () => {
      const h = await boot()
      const { residentId } = await activeResident(h)
      const reason = { kind: 'failed-improvement', detail: 'Missed.' } as const
      await expect(h.workforce.proposeOffboarding(residentId, reason, owner)).rejects.toBeInstanceOf(OffboardingNotDue)
      await h.workforce.startImprovement(residentId, ['x'])
      await expect(h.workforce.proposeOffboarding(residentId, reason, owner)).rejects.toBeInstanceOf(OffboardingNotDue)
      await h.workforce.review(residentId, { label: 'improvement-1', outcome: 'below' })
      await expect(h.workforce.proposeOffboarding(residentId, reason, owner)).rejects.toBeInstanceOf(OffboardingNotDue)
      await h.workforce.review(residentId, { label: 'improvement-2', outcome: 'below' })
      await expect(h.workforce.proposeOffboarding(residentId, reason, owner)).resolves.toBeDefined()
    })

    it('rejects a blank detail', async () => {
      const h = await boot()
      const { residentId } = await activeResident(h)
      await expect(h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: ' ' }, owner))
        .rejects.toMatchObject({ code: 'invalid' })
      await h.workforce.markDormant(residentId, 'x')
    })
  })
})

describe('rehire', () => {
  async function archived(h: Harness): Promise<WorkforceRecord> {
    const { residentId } = await activeResident(h)
    const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'Retire.' }, owner)
    return h.workforce.offboard(proposal.id, await ownerApproves(h, proposal.inboxItemId))
  }

  it('reassembles an archived resident on the owner\'s approval and refuses replay', async () => {
    const h = await boot({ limits: { maxHiresPerWeek: 5 } })
    const gone = await archived(h)
    const proposal = await h.workforce.proposeRehire(gone.residentId, 'Needed again.', assistant)
    expect(proposal).toMatchObject({ type: 'rehire', reason: { kind: 'other', detail: 'Needed again.' } })
    const approval = await ownerApproves(h, proposal.inboxItemId)
    const back = await h.workforce.rehire(gone.residentId, approval)
    expect(back.state).toBe('assembly')
    expect(h.reassembled).toHaveLength(1)
    expect(h.reassembled[0]).toMatchObject({ residentId: gone.residentId, state: 'assembly' })
    await expect(h.workforce.rehire(gone.residentId, approval)).rejects.toBeInstanceOf(ApprovalReplayed)
  })

  it('refuses a rehire approval that has no proposal, was not approved, or went stale', async () => {
    const h = await boot({ limits: { maxHiresPerWeek: 5 } })
    const gone = await archived(h)
    const stray: ApprovalRef = { kind: 'human', principal: 'owner', at: new Date(), requestId: 'unknown' }
    await expect(h.workforce.rehire(gone.residentId, stray)).rejects.toBeInstanceOf(WorkforceProposalNotFound)
    const first = await h.workforce.proposeRehire(gone.residentId, 'First.', owner)
    const second = await h.workforce.proposeRehire(gone.residentId, 'Second.', owner)
    await expect(h.workforce.rehire(gone.residentId, { ...stray, requestId: first.inboxItemId })).rejects.toBeInstanceOf(ApprovalInvalid)
    const firstApproval = await ownerApproves(h, first.inboxItemId)
    const secondApproval = await ownerApproves(h, second.inboxItemId)
    await h.workforce.rehire(gone.residentId, firstApproval)
    await expect(h.workforce.rehire(gone.residentId, secondApproval)).rejects.toBeInstanceOf(StaleApproval)
  })

  it('refuses rehire without an assembler, leaving the proposal usable', async () => {
    const h = await boot({ withAssembler: false })
    const gone = await archivedWithoutAssembler(h)
    const proposal = await h.workforce.proposeRehire(gone.residentId, 'Again.', owner)
    const approval = await ownerApproves(h, proposal.inboxItemId)
    await expect(h.workforce.rehire(gone.residentId, approval)).rejects.toBeInstanceOf(AssemblerUnavailable)
    expect(h.workforce.proposal(proposal.id)?.state).toBe('pending')
    expect(h.workforce.record(gone.residentId)?.state).toBe('archived')
  })

  it('counts a rehire against the weekly hire limit', async () => {
    const h = await boot({ limits: { maxHiresPerWeek: 1 } })
    const gone = await archived(h)
    const proposal = await h.workforce.proposeRehire(gone.residentId, 'Again.', owner)
    const approval = await ownerApproves(h, proposal.inboxItemId)
    await expect(h.workforce.rehire(gone.residentId, approval)).rejects.toBeInstanceOf(HireLimitReached)
    await h.clock.advance(7 * DAY)
    await expect(h.workforce.rehire(gone.residentId, approval)).resolves.toMatchObject({ state: 'assembly' })
  })

  it('refuses a blank rehire detail', async () => {
    const h = await boot()
    const gone = await archived(h)
    await expect(h.workforce.proposeRehire(gone.residentId, ' ', owner)).rejects.toMatchObject({ code: 'invalid' })
  })
})

async function archivedWithoutAssembler(h: Harness): Promise<WorkforceRecord> {
  let n = 0
  const stop = h.workforce.registerAssembler({
    assemble: () => Promise.resolve(ResidentId(`resident-${String(++n)}`)),
    reassemble: () => Promise.resolve(),
  })
  const { residentId } = await activeResident(h)
  stop()
  const proposal = await h.workforce.proposeOffboarding(residentId, { kind: 'other', detail: 'Retire.' }, owner)
  return h.workforce.offboard(proposal.id, await ownerApproves(h, proposal.inboxItemId))
}
