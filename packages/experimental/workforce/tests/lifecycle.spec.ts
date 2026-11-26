import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  IllegalWorkforceTransition, WORKFORCE_STATES, WORKFORCE_TRANSITIONS, WorkforceRecordNotFound,
  WorkforceReviewNotApplicable, canTransition, RequisitionId, WorkforceProposalId, type WorkforceState, type WorkforceTransition,
} from '../src/index.ts'
import { activeResident, approvedRequisition, assistant, owner, ownerApproves, setup, standingDraft, type Harness } from './harness.ts'

const contexts: Context[] = []
const boot = async (...args: Parameters<typeof setup>): Promise<Harness> => {
  const h = await setup(...args)
  contexts.push(h.ctx)
  return h
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

describe('transition table', () => {
  const legal: readonly (readonly [WorkforceState, WorkforceState])[] = [
    ['requisition', 'rejected'], ['requisition', 'assembly'], ['assembly', 'probation'], ['probation', 'active'],
    ['probation', 'archived'], ['active', 'improvement'], ['improvement', 'active'], ['active', 'dormant'],
    ['dormant', 'active'], ['active', 'offboarding'], ['improvement', 'offboarding'], ['dormant', 'offboarding'],
    ['offboarding', 'archived'], ['archived', 'assembly'],
  ]

  it('allows exactly the listed moves between the nine states', () => {
    expect(WORKFORCE_STATES).toHaveLength(9)
    for (const from of WORKFORCE_STATES) {
      for (const to of WORKFORCE_STATES) {
        const expected = legal.some(([a, b]) => a === from && b === to)
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(expected)
      }
    }
    expect(Object.values(WORKFORCE_TRANSITIONS).flat()).toHaveLength(legal.length)
  })

  it('brands ids without changing them', () => {
    expect(RequisitionId('r')).toBe('r')
    expect(WorkforceProposalId('p')).toBe('p')
  })
})

describe('lifecycle', () => {
  it('retries runtime activation from the committed passing result without recording two settlements', async () => {
    const activateProbation = vi.fn<ResidentService['activateProbation']>()
      .mockRejectedValueOnce(new Error('Runtime storage unavailable'))
      .mockResolvedValueOnce('activated')
      .mockResolvedValue('already-active')
    const h = await boot({ activateProbation })
    const requisition = await approvedRequisition(h)
    const { residentId } = await h.workforce.assemble(requisition.id)
    await h.workforce.startProbation(residentId)
    const transitions: WorkforceTransition[] = []
    h.workforce.onTransition((change) => { transitions.push(change) })
    const result = { passRate: 1, evaluated: 4, safetyPassed: true }
    await expect(h.workforce.completeProbation(residentId, result)).rejects.toThrow('Runtime storage unavailable')
    const pending = h.workforce.record(residentId)
    expect(pending).toMatchObject({ state: 'active', probation: { ...result, passed: true } })
    expect(transitions).toHaveLength(0)
    await expect(h.workforce.completeProbation(residentId, { ...result, evaluated: 5 }))
      .rejects.toBeInstanceOf(IllegalWorkforceTransition)
    await expect(h.workforce.completeProbation(residentId, result)).resolves.toEqual(pending)
    await expect(h.workforce.completeProbation(residentId, result)).resolves.toEqual(pending)
    expect(transitions).toHaveLength(1)
    expect(activateProbation.mock.calls).toEqual([
      [residentId, pending?.since], [residentId, pending?.since], [residentId, pending?.since],
    ])
  })

  it('refuses a passing probation result while the resident is frozen, and still accepts a failing one', async () => {
    let frozen = true
    const activateProbation = vi.fn<ResidentService['activateProbation']>(async () => 'activated')
    const h = await boot({ activateProbation, getResidentControls: () => ({
      fenceOffboarding: async () => undefined, releaseOffboardingFence: async () => undefined,
      isResidentFrozen: () => frozen,
    }) })
    const { residentId } = await h.workforce.assemble((await approvedRequisition(h)).id)
    await h.workforce.startProbation(residentId)
    const result = { passRate: 1, evaluated: 4, safetyPassed: true }
    await expect(h.workforce.completeProbation(residentId, result)).rejects.toMatchObject({ code: 'invalid' })
    expect(h.workforce.record(residentId)).toMatchObject({ state: 'probation' })
    expect(activateProbation).not.toHaveBeenCalled()
    frozen = false
    await expect(h.workforce.completeProbation(residentId, result)).resolves.toMatchObject({ state: 'active' })
    const next = await h.workforce.assemble((await approvedRequisition(h)).id)
    await h.workforce.startProbation(next.residentId)
    frozen = true
    await expect(h.workforce.completeProbation(next.residentId, { ...result, safetyPassed: false }))
      .resolves.toMatchObject({ state: 'archived' })
  })

  it('treats every resident as assembling while a pending assembly cannot name its resident', async () => {
    const h = await boot({ withAssembler: false })
    const stranger = ResidentId('stranger')
    expect(h.workforce.assembling(stranger)).toBe(false)
    h.workforce.registerAssembler({
      assemble: () => Promise.reject(new Error('interrupted')),
      reassemble: () => Promise.resolve(),
    })
    const requisition = await approvedRequisition(h)
    await expect(h.workforce.assemble(requisition.id)).rejects.toThrow('interrupted')
    expect(h.workforce.assembling(stranger)).toBe(true)
  })

  it('walks requisition to archived and back to assembly with history for every transition', async () => {
    const h = await boot()
    const events: WorkforceTransition[] = []
    h.workforce.onTransition(change => events.push(change))
    const requisition = await approvedRequisition(h)
    const deny = (): never => { throw new Error('Member access was revoked') }
    await expect(h.workforce.assemble(requisition.id, deny)).rejects.toThrow('Member access was revoked')
    expect(h.workforce.records()).toHaveLength(0)
    const assembled = await h.workforce.assemble(requisition.id)
    const id = assembled.residentId
    await expect(h.workforce.startProbation(id, deny)).rejects.toThrow('Member access was revoked')
    expect(h.workforce.record(id)?.state).toBe('assembly')
    await h.clock.advance(1000)
    expect((await h.workforce.startProbation(id)).state).toBe('probation')
    const active = await h.workforce.completeProbation(id, { passRate: 0.75, evaluated: 30, safetyPassed: true, note: 'ok' })
    expect(active)
      .toMatchObject({ state: 'active', probation: { passed: true, threshold: 0.75, passRate: 0.75, evaluated: 30, safetyPassed: true, note: 'ok' } })
    expect((await h.workforce.markDormant(id, 'idle')).state).toBe('dormant')
    expect((await h.workforce.wake(id)).state).toBe('active')
    expect((await h.workforce.startImprovement(id, ['accept more first passes'])).improvement?.targets)
      .toEqual(['accept more first passes'])
    await h.workforce.review(id, { label: 'improvement-1', outcome: 'below' })
    await h.workforce.review(id, { label: 'improvement-2', outcome: 'below' })
    const proposal = await h.workforce.proposeOffboarding(id, { kind: 'failed-improvement', detail: 'targets missed' }, assistant)
    expect(proposal).toMatchObject({ type: 'offboarding', state: 'pending', residentId: id })
    const approval = await ownerApproves(h, proposal.inboxItemId)
    const archived = await h.workforce.offboard(proposal.id, approval)
    expect(archived.state).toBe('archived')
    const rehireProposal = await h.workforce.proposeRehire(id, 'needed again', owner)
    const rehireApproval = await ownerApproves(h, rehireProposal.inboxItemId)
    const back = await h.workforce.rehire(id, rehireApproval)
    expect(back).toMatchObject({ state: 'assembly', probation: undefined, improvement: undefined })
    const transitions = back.history.flatMap(entry => entry.kind === 'transition' ? [`${entry.from}>${entry.to}`] : [])
    expect(transitions).toEqual([
      'requisition>assembly', 'assembly>probation', 'probation>active', 'active>dormant', 'dormant>active',
      'active>improvement', 'improvement>offboarding', 'offboarding>archived', 'archived>assembly',
    ])
    expect(back.history.map(entry => entry.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(events.map(event => `${event.from}>${event.to}`)).toEqual([
      'requisition>assembly', 'requisition>assembly', ...transitions.slice(1),
    ])
    expect(h.workforce.record(id)).toEqual(back)
    expect(h.workforce.records()).toEqual([back])
  })

  it('extends a requested probation deadline and checks the reviewed deadline', async () => {
    const h = await boot()
    const day = 86_400_000
    const approved = await approvedRequisition(h, standingDraft({ probationDays: 30 }))
    const { residentId } = await h.workforce.assemble(approved.id)
    const initial = h.clock.now().getTime() + 30 * day
    expect((await h.workforce.startProbation(residentId)).probationDeadlineAt).toBe(initial)

    await expect(h.workforce.extendProbation(residentId, initial, initial + day, assistant)).rejects.toMatchObject({ code: 'not-authorized' })
    const updated = await h.workforce.extendProbation(residentId, initial, initial + day, owner)
    expect(updated.probationDeadlineAt).toBe(initial + day)
    expect(updated.history.at(-1)).toMatchObject({ kind: 'probation-extended', before: initial, until: initial + day, by: owner })
    await expect(h.workforce.extendProbation(residentId, initial, initial + day * 2, owner)).rejects.toMatchObject({ code: 'stale-approval' })
  })

  it('completes probation improvement without converting it into a passed probation', async () => {
    const h = await boot()
    const approved = await approvedRequisition(h)
    const { residentId } = await h.workforce.assemble(approved.id)
    const probation = await h.workforce.startProbation(residentId)
    const plan = await h.workforce.startProbationImprovement(residentId, ['Write a verified report'], owner)
    const done = await h.workforce.finishImprovement(residentId, plan.improvement!.startedAt, owner)
    expect(done).toMatchObject({ state: 'probation', improvement: undefined })
    await expect(h.workforce.endProbation(residentId, probation.since + 1, owner)).rejects.toMatchObject({ code: 'stale-approval' })
    expect((await h.workforce.endProbation(residentId, probation.since, owner)).state).toBe('archived')
  })

  it('archives a resident that fails probation and records the verdict', async () => {
    const h = await boot()
    const requisition = await approvedRequisition(h)
    const { residentId } = await h.workforce.assemble(requisition.id)
    await h.workforce.startProbation(residentId)
    const archived = await h.workforce.completeProbation(residentId, { passRate: 0.5, evaluated: 10, safetyPassed: true })
    expect(archived).toMatchObject({ state: 'archived', probation: { passed: false, passRate: 0.5, threshold: 0.75 } })
    const last = archived.history.at(-1)
    expect(last).toMatchObject({ kind: 'transition', from: 'probation', to: 'archived', note: 'probation failed' })
  })

  it.each([
    [{ passRate: -0.1, evaluated: 1, safetyPassed: true }],
    [{ passRate: 1.1, evaluated: 1, safetyPassed: true }],
    [{ passRate: Number.NaN, evaluated: 1, safetyPassed: true }],
    [{ passRate: 0.9, evaluated: 0, safetyPassed: true }],
    [{ passRate: 0.9, evaluated: 1.5, safetyPassed: true }],
  ])('rejects probation result %j and leaves the resident in probation', async (result) => {
    const h = await boot()
    const { residentId } = await h.workforce.assemble((await approvedRequisition(h)).id)
    await h.workforce.startProbation(residentId)
    await expect(h.workforce.completeProbation(residentId, result)).rejects.toMatchObject({ code: 'invalid' })
    expect(h.workforce.record(residentId)?.state).toBe('probation')
  })

  it.each([
    '{"passRate":1,"evaluated":4}',
    '{"passRate":1,"evaluated":4,"safetyPassed":"false"}',
  ])('rejects an untyped probation result %s before writing a verdict', async (json) => {
    const h = await boot()
    const { residentId } = await h.workforce.assemble((await approvedRequisition(h)).id)
    const initial = await h.workforce.startProbation(residentId)

    await expect(Reflect.apply(h.workforce.completeProbation, h.workforce, [residentId, JSON.parse(json)]))
      .rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('safetyPassed') })
    expect(h.workforce.record(residentId)).toEqual(initial)
  })

  it('reviews active and improving residents; meeting targets ends improvement', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    const reviewed = await h.workforce.review(residentId, { label: '2026-W46', outcome: 'below', note: 'slow' })
    expect(reviewed.state).toBe('active')
    expect(reviewed.history.at(-1)).toMatchObject({ kind: 'review', period: '2026-W46', outcome: 'below', note: 'slow' })
    await h.workforce.startImprovement(residentId, ['speed'])
    expect((await h.workforce.review(residentId, { label: '2026-W48', outcome: 'below' })).state).toBe('improvement')
    const recovered = await h.workforce.review(residentId, { label: '2026-W50', outcome: 'meets' })
    expect(recovered).toMatchObject({ state: 'active', improvement: undefined })
    expect(recovered.history.slice(-2).map(entry => entry.kind)).toEqual(['review', 'transition'])
    expect(recovered.history.at(-1)).toMatchObject({ from: 'improvement', to: 'active', note: 'improvement targets met' })
    await expect(h.workforce.review(residentId, { label: ' ', outcome: 'meets' })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('refuses a review outside active and improvement', async () => {
    const h = await boot()
    const { residentId } = await h.workforce.assemble((await approvedRequisition(h)).id)
    await expect(h.workforce.review(residentId, { label: 'x', outcome: 'meets' })).rejects.toBeInstanceOf(WorkforceReviewNotApplicable)
  })

  it('refuses improvement without targets', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    await expect(h.workforce.startImprovement(residentId, [])).rejects.toMatchObject({ code: 'invalid' })
    await expect(h.workforce.startImprovement(residentId, ['ok', ' '])).rejects.toMatchObject({ code: 'invalid' })
    expect(h.workforce.record(residentId)?.state).toBe('active')
  })
})

describe('illegal transitions are refused and change nothing', () => {
  async function fresh(): Promise<{ h: Harness; id: ReturnType<typeof ResidentId> }> {
    const h = await boot()
    const { residentId } = await activeResident(h)
    return { h, id: residentId }
  }

  it.each<[string, (h: Harness, id: ReturnType<typeof ResidentId>) => Promise<unknown>, WorkforceState, WorkforceState]>([
    ['startProbation from active', (h, id) => h.workforce.startProbation(id), 'active', 'probation'],
    ['completeProbation from active', (h, id) => h.workforce.completeProbation(id, { passRate: 1, evaluated: 1, safetyPassed: true }), 'active', 'active'],
    ['wake from active', (h, id) => h.workforce.wake(id), 'active', 'active'],
    ['resumeOffboarding from active', (h, id) => h.workforce.resumeOffboarding(id), 'active', 'archived'],
    ['proposeRehire from active', (h, id) => h.workforce.proposeRehire(id, 'why', owner), 'active', 'assembly'],
  ])('%s', async (_name, act, from, to) => {
    const { h, id } = await fresh()
    const before = h.workforce.record(id)
    await expect(act(h, id)).rejects.toBeInstanceOf(IllegalWorkforceTransition)
    await expect(act(h, id)).rejects.toMatchObject({ from, to })
    expect(h.workforce.record(id)).toEqual(before)
  })

  it('refuses dormancy, improvement, and offboarding proposals from the wrong states', async () => {
    const { h, id } = await fresh()
    await h.workforce.markDormant(id, 'idle')
    await expect(h.workforce.markDormant(id, 'again')).rejects.toMatchObject({ from: 'dormant', to: 'dormant' })
    await expect(h.workforce.startImprovement(id, ['x'])).rejects.toMatchObject({ from: 'dormant', to: 'improvement' })
    const requisition = await approvedRequisition(h)
    const assembling = await h.workforce.assemble(requisition.id)
    await expect(h.workforce.proposeOffboarding(assembling.residentId, { kind: 'other', detail: 'x' }, owner))
      .rejects.toMatchObject({ from: 'assembly', to: 'offboarding' })
    await expect(h.workforce.completeProbation(assembling.residentId, { passRate: 1, evaluated: 1, safetyPassed: true }))
      .rejects.toMatchObject({ from: 'assembly', to: 'active' })
  })

  it('refuses every operation on a resident with no record', async () => {
    const h = await boot()
    const ghost = ResidentId('ghost')
    const calls = [
      () => h.workforce.startProbation(ghost),
      () => h.workforce.completeProbation(ghost, { passRate: 1, evaluated: 1, safetyPassed: true }),
      () => h.workforce.review(ghost, { label: 'x', outcome: 'meets' }),
      () => h.workforce.startImprovement(ghost, ['x']),
      () => h.workforce.markDormant(ghost, 'x'),
      () => h.workforce.wake(ghost),
      () => h.workforce.proposeOffboarding(ghost, { kind: 'other', detail: 'x' }, owner),
      () => h.workforce.resumeOffboarding(ghost),
      () => h.workforce.proposeRehire(ghost, 'x', owner),
      () => h.workforce.rehire(ghost, { kind: 'human', principal: 'owner', at: new Date(), requestId: 'x' }),
    ]
    for (const call of calls) await expect(call()).rejects.toBeInstanceOf(WorkforceRecordNotFound)
    expect(h.workforce.record(ghost)).toBeUndefined()
    expect(h.workforce.proposal(WorkforceProposalId('none'))).toBeUndefined()
  })
})

describe('record order', () => {
  it('lists records in hire order', async () => {
    const h = await boot()
    const first = await approvedRequisition(h, standingDraft())
    const a = await h.workforce.assemble(first.id)
    await h.clock.advance(1000)
    const second = await approvedRequisition(h, standingDraft())
    const b = await h.workforce.assemble(second.id)
    expect(h.workforce.records().map(record => record.residentId)).toEqual([a.residentId, b.residentId])
  })
})
