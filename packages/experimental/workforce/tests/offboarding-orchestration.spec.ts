import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain, MemoryStorageMedia, createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { BudgetServiceImpl, BudgetAccountId, budgetAccountDomainSpec, budgetEntryDomainSpec }
  from '@moonweaveai/dsh-experimental-budget'
import { SessionId } from '@moonweaveai/dsh-session'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import {
  registerOffboarding, WorkforceOffboarding, type OffboardingHost, type OffboardingOptions,
  type OffboardingWork, type OffboardingWorkId, type OffboardingWorkRevision,
} from '../src/offboarding.ts'
import { offboardingDomainSpec } from '../src/offboarding-schema.ts'
import { Config, createWorkforcePlugin } from '../src/index.ts'
import type { MemberRef } from '@moonweaveai/dsh-experimental-org'
import type { HumanInboxService } from '@moonweaveai/dsh-experimental-human-inbox'
import type { OrgService } from '@moonweaveai/dsh-experimental-org'
import { RequisitionId, type ApprovalRef, type WorkforceRecord } from '../src/types.ts'
import { approval as charterApproval, boot as bootResident, charterDraft, makeRoot } from '../../resident/tests/harness.ts'
import { approvedRequisition, ownerApproves, owner, setup } from './harness.ts'

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})
const resident = ResidentId('worker')
const approval: ApprovalRef = { kind: 'human', principal: 'owner', requestId: 'offboard-approved', at: new Date(1000) }
function record(): WorkforceRecord {
  return {
    residentId: resident, state: 'offboarding', kind: 'standing', role: 'worker', circleId: CircleId('circle'),
    requisitionId: RequisitionId('req'), hiredAt: 0, since: 1000,
    history: [{ kind: 'transition', seq: 1, from: 'active', to: 'offboarding', at: 1000,
      by: { kind: 'human', principal: 'owner' }, approvalRequestId: approval.requestId }],
  }
}
async function fixture(media = new MemoryStorageMedia()) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  const directory = await mkdtemp(join(tmpdir(), 'workforce-offboarding-'))
  roots.push(directory)
  const path = join(directory, 'session.v4.jsonl')
  await writeFile(path, 'immutable Session history\n')
  const current = { record: record() }
  const calls: string[] = []
  const work: OffboardingWork = { id: 'task' as OffboardingWorkId, revision: 'r1' as OffboardingWorkRevision, kind: 'task' }
  const operation = (name: string) => vi.fn(async () => { calls.push(name) })
  const host: OffboardingHost = {
    blockOffboardingAdmissions: vi.fn(async () => undefined),
    freezeAndDrain: operation('freeze'),
    sessions: vi.fn(async () => [{ sessionId: SessionId('session'), directory }]),
    successor: vi.fn(async (): Promise<MemberRef> => ({ kind: 'human', principal: 'successor' })),
    work: vi.fn(async () => [work]),
    notifyHandoff: operation('notify'), transfer: operation('transfer'), exportKnowledgeDraft: operation('draft'),
    revoke: operation('revoke'),
    approveFreshGrants: operation('fresh-grants'), unfreeze: operation('unfreeze'),
  }
  let state: ResidentView['state'] = 'active'
  const residents: OffboardingOptions['residents'] = {
    get: vi.fn(() => ({ id: resident, state }) as ResidentView),
    archive: vi.fn<ResidentService['archive']>(async () => { calls.push('archive'); state = 'archived'; return residents.get(resident)! }),
    reactivate: vi.fn<ResidentService['reactivate']>(async () => {
      calls.push('reactivate'); state = 'active'; return residents.get(resident)!
    }),
  }
  const unregister = vi.fn()
  const workforce: OffboardingOptions['workforce'] = {
    record: vi.fn(() => current.record), registerOffboarder: vi.fn(() => unregister),
  }
  const accounts = await ctx.storageDomain.open(budgetAccountDomainSpec)
  const entries = await ctx.storageDomain.open(budgetEntryDomainSpec)
  const budget = new BudgetServiceImpl(ctx, accounts, entries, { boundResidentId: () => undefined }, {
    clock: { now: () => new Date(1000) }, breakerWindowMinutes: 15, totalsOf: () => undefined,
    log: { error: () => undefined },
  })
  await budget.createAccount({ id: BudgetAccountId('account'), owner: { kind: 'resident', ref: resident },
    daily: 1000, monthly: 10000, breakerRate: 100 })
  const closeAccount = budget.closeAccount.bind(budget)
  const reopenAccount = budget.reopenAccount.bind(budget)
  vi.spyOn(budget, 'closeAccount').mockImplementation(async (id) => { calls.push('close-budget'); return closeAccount(id) })
  vi.spyOn(budget, 'reopenAccount').mockImplementation(async (id) => { calls.push('reopen-budget'); return reopenAccount(id) })
  const duties = { pause: vi.fn(async () => undefined), resume: vi.fn(async () => undefined) }
  ctx.effect(() => async () => { budget.close(); await budget.drain(); await entries.close(); await accounts.close() }, 'test.budget')
  const options = { workforce, host, residents, budget, duties }
  const domain = await ctx.storageDomain.open(offboardingDomainSpec)
  const provider = new WorkforceOffboarding(domain, options)
  return { ctx, directory, path, current, calls, work, host, residents, workforce, options, domain, provider, unregister, budget, duties }
}
function assembly(original: WorkforceRecord, approved: ApprovalRef): WorkforceRecord {
  return { ...original, state: 'assembly', history: [...original.history, {
    kind: 'transition', seq: 2, from: 'archived', to: 'assembly', at: 2000,
    by: { kind: 'human', principal: approved.principal }, approvalRequestId: approved.requestId,
  }] }
}

describe('durable offboarding orchestration', () => {
  it('registers through a Cordis effect and hands off before revoking and archiving', async () => {
    const h = await fixture()
    await h.domain.close()
    const provider = await registerOffboarding(h.ctx, h.options)
    expect(h.workforce.registerOffboarder).toHaveBeenCalledWith({ name: 'resident-offboarding', run: expect.any(Function) })
    const step = vi.mocked(h.workforce.registerOffboarder).mock.calls[0]![0]
    await step.run(h.current.record)
    expect(h.calls).toEqual(['freeze', 'notify', 'transfer', 'draft', 'revoke', 'close-budget', 'archive'])
    expect(h.host.transfer).toHaveBeenCalledWith(expect.any(String), h.work, resident, { kind: 'human', principal: 'successor' })
    expect(h.residents.archive).toHaveBeenCalledWith(resident, approval)
    expect(await readFile(h.path, 'utf8')).toBe('immutable Session history\n')
    await h.ctx.fiber.dispose()
    expect(h.unregister).toHaveBeenCalledOnce()
    await expect(provider.run(h.current.record)).rejects.toMatchObject({ stage: 'closed' })
  })

  it('retains original CAS tokens and digest baseline after a failure and provider restart', async () => {
    const h = await fixture()
    vi.mocked(h.host.transfer).mockRejectedValueOnce(new Error('CAS conflict'))
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'handoff-cas' })
    expect(h.residents.archive).not.toHaveBeenCalled()
    const interrupted = h.provider.progress(resident, approval.requestId)
    expect(interrupted).toMatchObject({
      completed: ['freeze'], failedAt: 'handoff-cas', work: { tasks: 1, commitments: 0, seats: 0 },
    })
    await h.domain.close()
    const reopened = await h.ctx.storageDomain.open(offboardingDomainSpec)
    const restarted = new WorkforceOffboarding(reopened, h.options)
    expect(restarted.progress(resident, approval.requestId)).toEqual(interrupted)
    await restarted.run(h.current.record)
    expect(restarted.progress(resident, approval.requestId)).toMatchObject({
      startedAt: interrupted?.startedAt,
      completed: ['freeze', 'handoff', 'knowledge-draft', 'revocation', 'budget-close', 'archive'],
    })
    expect(restarted.progress(resident, approval.requestId)?.failedAt).toBeUndefined()
    expect(restarted.progress(resident, 'unrelated-request')).toBeUndefined()
    expect(h.host.work).toHaveBeenCalledOnce()
    expect(h.host.successor).toHaveBeenCalledOnce()
    expect(vi.mocked(h.host.transfer).mock.calls[0]).toEqual(vi.mocked(h.host.transfer).mock.calls[1])
    await restarted.run(h.current.record)
    expect(h.residents.archive).toHaveBeenCalledOnce()
    await reopened.close()
  })

  it('never replaces the original digest after a partial revocation or an archive changed a generation', async () => {
    const h = await fixture()
    vi.mocked(h.host.revoke).mockImplementationOnce(async () => { await writeFile(h.path, 'corruption') })
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'integrity' })
    expect(h.residents.archive).not.toHaveBeenCalled()
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'integrity' })
    expect(h.host.work).toHaveBeenCalledOnce()
    await writeFile(h.path, 'immutable Session history\n')
    vi.mocked(h.residents.archive).mockImplementationOnce(async () => {
      await writeFile(h.path, 'corruption after archive')
      return { id: resident, state: 'archived' } as ResidentView
    })
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'integrity' })
  })

  it('checks current and original Session inventories and refuses self-handoffs', async () => {
    const h = await fixture()
    vi.mocked(h.host.successor).mockResolvedValueOnce({ kind: 'agent', resident })
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'baseline' })
    vi.mocked(h.host.successor).mockResolvedValueOnce({ kind: 'agent', resident: ResidentId('next') })
    vi.mocked(h.host.sessions).mockResolvedValueOnce([{ sessionId: SessionId('session'), directory: h.directory }])
      .mockResolvedValueOnce([])
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'integrity' })
    expect(h.residents.archive).not.toHaveBeenCalled()
  })

  it('rejects stale records, non-offboarding state, and absent or nonhuman approval before any effect', async () => {
    const h = await fixture()
    await expect(h.provider.run({ ...h.current.record, since: 7 })).rejects.toMatchObject({ stage: 'approval' })
    h.current.record = { ...h.current.record, state: 'active' }
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'approval' })
    for (const history of [[], [{ kind: 'transition' as const, seq: 1, from: 'active' as const, to: 'offboarding' as const,
      at: 1, by: { kind: 'system' as const } }], [{ kind: 'transition' as const, seq: 1,
      from: 'active' as const, to: 'offboarding' as const, at: 1, by: { kind: 'human' as const, principal: 'owner' } }]]) {
      h.current.record = { ...record(), history }
      await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'approval' })
    }
    expect(h.host.freezeAndDrain).not.toHaveBeenCalled()
  })

  it.each([
    ['freezeAndDrain', 'freeze'], ['sessions', 'baseline'], ['successor', 'baseline'], ['work', 'baseline'],
    ['notifyHandoff', 'handoff-notification'], ['exportKnowledgeDraft', 'knowledge-draft'],
    ['revoke', 'revocation'],
  ] as const)('keeps the record frozen when %s rejects', async (method, stage) => {
    const h = await fixture()
    vi.mocked(h.host[method]).mockRejectedValueOnce(new Error('service unavailable'))
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage, cause: { message: 'service unavailable' } })
    expect(h.residents.archive).not.toHaveBeenCalled()
    expect(h.host.unfreeze).not.toHaveBeenCalled()
  })

  it('rejects archival errors and baseline persistence failures without hiding their causes', async () => {
    const h = await fixture()
    vi.mocked(h.residents.archive).mockRejectedValueOnce(new Error('approval rejected'))
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'archive', cause: { message: 'approval rejected' } })
    await h.domain.close()
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'baseline' })
  })

  it('retains the archival cause when the progress journal also fails', async () => {
    const h = await fixture()
    const failure = new Error('approval rejected')
    vi.mocked(h.residents.archive).mockImplementationOnce(async () => {
      await h.domain.close()
      throw failure
    })
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({
      stage: 'archive', cause: failure, progressError: { code: 'closed' },
    })
  })

  it('closes and reopens the actual budget account without removing its identity or ledger', async () => {
    const h = await fixture()
    await h.provider.run(h.current.record)
    expect(h.budget.getAccount(BudgetAccountId('account'))).toMatchObject({ closed: true })
    expect(() => h.budget.assertAdmissible(BudgetAccountId('account'))).toThrow()
    h.current.record = assembly(h.current.record, approval)
    await h.provider.reassemble(h.current.record, approval)
    expect(h.budget.getAccount(BudgetAccountId('account'))).toMatchObject({ id: 'account', closed: false })
    h.budget.assertAdmissible(BudgetAccountId('account'))
  })

  it('contains missing accounts and failed budget or duty writes', async () => {
    const h = await fixture()
    vi.spyOn(h.budget, 'accountFor').mockReturnValueOnce(undefined)
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'budget-close' })
    vi.mocked(h.budget.closeAccount).mockRejectedValueOnce(new Error('budget storage unavailable'))
    await expect(h.provider.run(h.current.record)).rejects.toMatchObject({ stage: 'budget-close' })
    h.current.record = assembly(h.current.record, approval)
    vi.spyOn(h.budget, 'ensureResidentAccount').mockResolvedValueOnce(undefined)
    await expect(h.provider.reassemble(h.current.record, approval)).rejects.toMatchObject({ stage: 'budget-reopen' })
    vi.mocked(h.budget.reopenAccount).mockRejectedValueOnce(new Error('budget storage unavailable'))
    await expect(h.provider.reassemble(h.current.record, approval)).rejects.toMatchObject({ stage: 'budget-reopen' })
    vi.mocked(h.duties.resume).mockRejectedValueOnce(new Error('duty storage unavailable'))
    await expect(h.provider.reassemble(h.current.record, approval)).rejects.toMatchObject({ stage: 'unfreeze' })
    expect(h.host.unfreeze).not.toHaveBeenCalled()
  })

  it('reassembles the original identity with fresh grants before releasing the freeze', async () => {
    const h = await fixture()
    const approved = { ...approval, requestId: 'new-rehire' }
    h.current.record = assembly(h.current.record, approved)
    await h.provider.reassemble(h.current.record, approved)
    expect(h.calls).toEqual(['freeze', 'reactivate', 'reopen-budget', 'fresh-grants', 'unfreeze'])
    expect(h.residents.reactivate).toHaveBeenCalledWith(resident, { approvedBy: approved, reason: 'approved workforce rehire' })
    expect(h.host.freezeAndDrain).toHaveBeenCalledWith(resident, approval.requestId)
    expect(h.host.unfreeze).toHaveBeenCalledWith(resident, approval.requestId, approved)
  })

  it('preserves the generic pause from a v2 offboarding when rehire removes its own fence', async () => {
    const root = await makeRoot()
    const previousApproval = { ...charterApproval, at: charterApproval.at.getTime(), requestId: approval.requestId }
    await writeFile(join(root, 'resident.json'), JSON.stringify({
      unit: { name: 'resident', version: 2 },
      tables: {
        residents: {
          [resident]: { id: resident, name: 'Worker', state: 'archived', charterRevision: 1,
            createdAt: 0, archivedAt: previousApproval.at, archivedBy: previousApproval },
        },
        charter_revisions: {
          [`${resident}:1`]: { state: 'applied', residentId: resident, revision: 1,
            charter: { ...charterDraft(), residentId: resident, revision: 1 }, createdAt: 0, approvedBy: previousApproval },
        },
        admission_freezes: { [resident]: 'approved workforce offboarding' },
      },
    }))
    const { ctx } = await bootResident(root)
    const h = await fixture()
    const rehire = { ...charterApproval, requestId: 'rehire-after-v2-offboarding' }
    const archived: WorkforceRecord = { ...h.current.record, state: 'archived', history: [...h.current.record.history, {
      kind: 'transition', seq: 2, from: 'offboarding', to: 'archived', by: { kind: 'system' }, at: 1500,
    }] }
    const transition = {
      kind: 'transition', seq: 3, from: 'archived', to: 'assembly',
      by: { kind: 'human', principal: rehire.principal }, at: 2000, approvalRequestId: rehire.requestId,
    } as const
    h.current.record = { ...archived, state: 'assembly', history: [...archived.history, transition] }
    const controls = ctx.residentControls
    const provider = new WorkforceOffboarding(h.domain, {
      ...h.options,
      residents: ctx.residents,
      host: {
        ...h.host,
        freezeAndDrain: (id, owner) => controls.fenceOffboarding(id, owner),
        unfreeze: async (id, owner, approved) => {
          await controls.verifyEditor(id, approved)
          await controls.releaseOffboardingFence(id, owner)
        },
      },
    })

    expect(ctx.residents.get(resident)?.state).toBe('archived')
    await provider.reassemble(h.current.record, rehire)
    expect(ctx.residents.get(resident)?.state).toBe('active')
    expect(controls.isResidentFrozen(resident)).toBe(true)
    await controls.releaseResident(resident, rehire)
    expect(controls.isResidentFrozen(resident)).toBe(false)
  })

  it('uses the rehire approval as the fence owner for a resident archived directly from probation', async () => {
    const h = await fixture()
    const approved = { ...approval, requestId: 'new-rehire-after-probation' }
    h.current.record = assembly({ ...h.current.record, history: [{
      kind: 'transition', seq: 1, from: 'probation', to: 'archived', at: 1000, by: { kind: 'system' },
    }] }, approved)
    await h.provider.reassemble(h.current.record, approved)
    expect(h.host.freezeAndDrain).toHaveBeenCalledWith(resident, approved.requestId)
    expect(h.host.unfreeze).toHaveBeenCalledWith(resident, approved.requestId, approved)
  })

  it('rejects unconsumed, foreign, stale, and nonhuman rehire approvals before restoration', async () => {
    const h = await fixture()
    await expect(h.provider.reassemble(h.current.record, approval)).rejects.toMatchObject({ stage: 'rehire-approval' })
    h.current.record = assembly(h.current.record, approval)
    await expect(h.provider.reassemble(h.current.record, { ...approval, principal: 'other' }))
      .rejects.toMatchObject({ stage: 'rehire-approval' })
    await expect(h.provider.reassemble(h.current.record, { ...approval, requestId: 'other' }))
      .rejects.toMatchObject({ stage: 'rehire-approval' })
    await expect(h.provider.reassemble({ ...h.current.record, since: 55 }, approval))
      .rejects.toMatchObject({ stage: 'rehire-approval' })
    h.current.record = { ...h.current.record, history: [] }
    await expect(h.provider.reassemble(h.current.record, approval)).rejects.toMatchObject({ stage: 'rehire-approval' })
    h.current.record = { ...h.current.record, history: [{ kind: 'transition', seq: 1, from: 'archived', to: 'assembly',
      at: 1, by: { kind: 'system' } }] }
    await expect(h.provider.reassemble(h.current.record, approval)).rejects.toMatchObject({ stage: 'rehire-approval' })
    expect(h.residents.reactivate).not.toHaveBeenCalled()
  })

  it.each([
    ['freezeAndDrain', 'rehire-freeze'],
    ['approveFreshGrants', 'fresh-grants'], ['unfreeze', 'unfreeze'],
  ] as const)('does not proceed after a rehire failure at %s', async (method, stage) => {
    const h = await fixture()
    h.current.record = assembly(h.current.record, approval)
    vi.mocked(h.host[method]).mockRejectedValueOnce(new Error('unavailable'))
    await expect(h.provider.reassemble(h.current.record, approval)).rejects.toMatchObject({ stage })
    if (method !== 'unfreeze') expect(h.host.unfreeze).not.toHaveBeenCalled()
    await h.provider.reassemble(h.current.record, approval)
    expect(h.host.unfreeze).toHaveBeenCalled()
  })

  it('contains failed resident restoration and refuses new work after disposal', async () => {
    const h = await fixture()
    h.current.record = assembly(h.current.record, approval)
    vi.mocked(h.residents.reactivate).mockRejectedValueOnce(new Error('validation failed'))
    await expect(h.provider.reassemble(h.current.record, approval)).rejects.toMatchObject({ stage: 'reactivate' })
    expect(h.budget.reopenAccount).not.toHaveBeenCalled()
    await h.provider.drain()
    await expect(h.provider.reassemble(h.current.record, approval)).rejects.toMatchObject({ stage: 'closed' })
  })

  it('registers from the production workforce plugin when all offboarding dependencies are available', async () => {
    const h = await fixture()
    await h.domain.close()
    h.ctx.provide('org', {} as OrgService)
    h.ctx.provide('humanInbox', {} as HumanInboxService)
    h.ctx.provide('residents', Object.assign(h.residents, {
      registerAdmissionPrecondition: () => () => undefined,
    }) as Partial<ResidentService> as ResidentService)
    h.ctx.provide('budget', h.budget)
    h.ctx.provide('duties', Object.assign(Object.create(null), h.duties, {
      registerLifecycleAdmission: () => () => undefined,
    }))
    h.ctx.provide('workforceOffboardingHost', h.host)
    const mounted = await h.ctx.plugin(createWorkforcePlugin({ clock: createFakeClock(new Date(1000)) }),
      Config({ ownerPrincipal: 'owner' }))
    await expect.poll(() => h.ctx.get('workforceOffboarding')).toBeInstanceOf(WorkforceOffboarding)
    await mounted.dispose()
    expect(h.ctx.get('workforceOffboarding')).toBeUndefined()
  })

  it('refuses to archive without any cleanup provider and permits a later resume after installation', async () => {
    const h = await setup({ withOffboarder: false })
    contexts.push(h.ctx)
    const req = await approvedRequisition(h)
    const assembled = await h.workforce.assemble(req.id)
    await h.workforce.startProbation(assembled.residentId)
    await h.workforce.completeProbation(assembled.residentId, { passRate: 1, evaluated: 4, safetyPassed: true, note: 'passed' })
    const proposal = await h.workforce.proposeOffboarding(assembled.residentId, { kind: 'other', detail: 'complete' }, owner)
    await expect(h.workforce.offboard(proposal.id, await ownerApproves(h, proposal.inboxItemId)))
      .rejects.toMatchObject({ code: 'offboarding-incomplete', cause: { code: 'offboarding-provider-unavailable' } })
    expect(h.workforce.record(assembled.residentId)?.state).toBe('offboarding')
    h.workforce.registerOffboarder({ name: 'test', run: async () => undefined })
    expect((await h.workforce.resumeOffboarding(assembled.residentId)).state).toBe('archived')
  })

  it('stops an admitted operation before using withdrawn sibling dependencies', async () => {
    const h = await fixture()
    await h.domain.close()
    const provider = await registerOffboarding(h.ctx, h.options)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.mocked(h.host.notifyHandoff).mockImplementationOnce(async () => {
      entered.resolve(undefined)
      await release.promise
    })
    const running = provider.run(h.current.record)
    const outcome = running.catch(error => error)
    await entered.promise
    const disposing = h.ctx.fiber.dispose()
    release.resolve(undefined)
    await disposing
    expect(await outcome).toMatchObject({ cause: { stage: 'closed' } })
    expect(h.budget.closeAccount).not.toHaveBeenCalled()
    expect(h.residents.archive).not.toHaveBeenCalled()
  })

  it('closes the journal when registration fails', async () => {
    const h = await fixture()
    await h.domain.close()
    vi.mocked(h.workforce.registerOffboarder).mockImplementationOnce(() => { throw new Error('registration failed') })
    await expect(registerOffboarding(h.ctx, h.options)).rejects.toThrow('registration failed')
  })

  it('closes the journal when startup admission blocking fails', async () => {
    const h = await fixture()
    await h.domain.close()
    vi.mocked(h.host.blockOffboardingAdmissions).mockRejectedValueOnce(new Error('freeze failed'))
    await expect(registerOffboarding(h.ctx, h.options)).rejects.toThrow('freeze failed')
    expect(h.ctx.get('workforceOffboarding')).toBeUndefined()
    const reopened = await h.ctx.storageDomain.open(offboardingDomainSpec)
    await reopened.close()
  })

  it('uses workforce owner approvals and resumes an interrupted offboarding through the real service', async () => {
    const h = await setup()
    contexts.push(h.ctx)
    const f = await fixture()
    const req = await approvedRequisition(h)
    const assembled = await h.workforce.assemble(req.id)
    await f.budget.createAccount({ id: BudgetAccountId('assembled-account'),
      owner: { kind: 'resident', ref: assembled.residentId }, daily: 1000, monthly: 10000, breakerRate: 100 })
    const provider = await registerOffboarding(h.ctx, { ...f.options, workforce: h.workforce })
    await h.workforce.startProbation(assembled.residentId)
    await h.workforce.completeProbation(assembled.residentId, { passRate: 1, evaluated: 4, safetyPassed: true, note: 'passed' })
    const proposal = await h.workforce.proposeOffboarding(assembled.residentId, { kind: 'other', detail: 'complete' }, owner)
    const approved = await ownerApproves(h, proposal.inboxItemId)
    vi.mocked(f.host.transfer).mockRejectedValueOnce(new Error('concurrent ownership update'))
    await expect(h.workforce.offboard(proposal.id, approved)).rejects.toMatchObject({ code: 'offboarding-incomplete' })
    expect(h.workforce.record(assembled.residentId)?.state).toBe('offboarding')
    expect((await h.workforce.resumeOffboarding(assembled.residentId)).state).toBe('archived')
    const rehire = await h.workforce.proposeRehire(assembled.residentId, 'new engagement', owner)
    const rehireApproval = await ownerApproves(h, rehire.inboxItemId)
    const back = await h.workforce.rehire(assembled.residentId, rehireApproval)
    await provider.reassemble(back, rehireApproval)
    expect(back.residentId).toBe(assembled.residentId)
    expect(await readFile(f.path, 'utf8')).toBe('immutable Session history\n')
  })
})
