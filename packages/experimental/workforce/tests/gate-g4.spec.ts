/**
 * Gate G4 drill: one requisition goes through approval, assembly, probation and activation; the resident is then offboarded
 * and archived with byte-identical Session generations, and a rehire restores its memory.
 * The real workforce, role assembler, probation runner, offboarding orchestration and Host adapter, human inbox, Space registry,
 * commitment ledger, credential-grant ledger, budget service and storage run over memory storage and the fake clock.
 * Simulated: owner approvals (the inbox principal `owner`), probation candidate runs (scripted run records), the Resident,
 * Org, bus and control services (in-memory fakes), the memory provider (the contract-test provider) and Session logs (files).
 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { BudgetAccountId, BudgetServiceImpl, budgetAccountDomainSpec, budgetEntryDomainSpec } from '@moonweaveai/dsh-experimental-budget'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import type { MemoryService } from '@moonweaveai/dsh-experimental-memory'
import { CommitmentLedger, MAIN_TOPIC_KEY, commitmentDomainSpec } from '@moonweaveai/dsh-experimental-resident'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ApprovalRef as ResidentApproval, ResidentView, ScopeGrant } from '@moonweaveai/dsh-experimental-resident/types'
import { ThreadId } from '@moonweaveai/dsh-experimental-agent-bus'
import { SessionId, SessionSeq } from '@moonweaveai/dsh-session'
import SpaceRegistry from '@moonweaveai/dsh-space'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import {
  ProbationRunner, ServiceOffboardingHost, WorkforceAdmission, WorkforceOffboarding, credentialGrantDomainSpec,
  registerOffboarding, ResidentCredentialGrantLedger,
  type OffboardingHostServices, type ProbationExecution,
} from '../src/index.ts'
import { assemblySetup } from './assembly-harness.ts'
import { assistant, owner, ownerApproves, readScope, standingDraft } from './harness.ts'
import { loaded, runRecord } from './probation-harness.ts'

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const fixedEpoch = new Date('2026-11-12T09:00:00.000Z')

/** Digest every committed generation file of a Session directory, keyed by filename. */
async function generationDigests(directory: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  for (const name of (await readdir(directory)).sort()) result[name] = sha256(await readFile(join(directory, name)))
  return result
}

describe('Gate G4: requisition to activation, offboarding to archive, rehire', () => {
  it('runs the whole drill with exact ledger, digest, memory and credential checks', async () => {
    const calls: string[] = []
    const admissionLog: { readonly step: string; readonly denied: string | undefined; readonly frozen: boolean }[] = []

    // Session logs: two committed generations of one resident Session, written before any writer is excluded.
    const sessionRoot = await mkdtemp(join(tmpdir(), 'gate-g4-'))
    roots.push(sessionRoot)
    const sessionDirectory = join(sessionRoot, 'session-1')
    await mkdir(sessionDirectory)
    await writeFile(join(sessionDirectory, 'session.jsonl'), '{"v":1,"event":"legacy generation"}\n')
    await writeFile(join(sessionDirectory, 'session.v4.jsonl'), '{"v":4,"event":"current generation"}\n')
    const digestsBefore = await generationDigests(sessionDirectory)
    expect(Object.keys(digestsBefore)).toEqual(['session.jsonl', 'session.v4.jsonl'])

    // Real budget service on its own context; the assembler opens the account here and offboarding closes it.
    const budgetCtx = new Context()
    contexts.push(budgetCtx)
    await mountMemoryStorageDomain(budgetCtx)
    const accounts = await budgetCtx.storageDomain.open(budgetAccountDomainSpec)
    const entries = await budgetCtx.storageDomain.open(budgetEntryDomainSpec)
    const budget = new BudgetServiceImpl(budgetCtx, accounts, entries, { boundResidentId: () => undefined }, {
      clock: { now: () => fixedEpoch }, breakerWindowMinutes: 15, totalsOf: () => undefined, log: { error: () => undefined },
    })
    budgetCtx.effect(() => async () => {
      budget.close()
      await budget.drain()
      await entries.close()
      await accounts.close()
    }, 'gate.budget')

    // Real assembler; its credential ledger and restore hook are the same objects the offboarding Host uses.
    const wired: { offboarding?: WorkforceOffboarding; credentials?: ResidentCredentialGrantLedger } = {}
    const h = await assemblySetup({
      withOffboarder: false,
      patch: options => ({
        ...options, budget,
        credentialGrants: () => wired.credentials,
        restore: (record, approval) => {
          if (wired.offboarding === undefined) throw new Error('offboarding is not installed')
          return wired.offboarding.reassemble(record, approval)
        },
      }),
    })
    contexts.push(h.ctx)
    const grantDomain = await h.ctx.storageDomain.open(credentialGrantDomainSpec)
    h.ctx.effect(() => () => grantDomain.close(), 'gate.grants')
    let grantSeq = 0
    const credentials = new ResidentCredentialGrantLedger(grantDomain, () => h.clock.now().getTime(), () => `grant-${String(++grantSeq)}`)
    wired.credentials = credentials

    // ---- Requisition and owner approval ----
    const draft = await h.workforce.draftRequisition(assistant, standingDraft({ credentials: ['vault/api'], scopes: [readScope] }))
    expect(draft).toMatchObject({ state: 'requisition', revision: 1 })
    expect(h.workforce.requisitions().map(row => row.state)).toEqual(['requisition'])
    const pendingItem = h.inbox.get(InboxItemId(draft.request.inboxItemId))
    expect(pendingItem).toMatchObject({ state: 'open' })
    await expect(h.workforce.assemble(draft.id)).rejects.toMatchObject({ code: expect.any(String) })
    expect(h.views).toHaveLength(0)
    await h.inbox.decide(InboxItemId(draft.request.inboxItemId), 'approved', owner)
    const approved = await h.workforce.decide(draft.id, 'approved', owner, 'drill approval', draft.revision)
    expect(approved).toMatchObject({ state: 'assembly', approval: { decision: 'approved', by: owner } })
    const approvalAudit = h.inbox.audit(InboxItemId(draft.request.inboxItemId))
    expect(approvalAudit.at(-1)).toMatchObject({ action: 'approved', actor: { kind: 'human', principal: 'owner' } })

    // ---- Assembly ----
    const assembled = await h.workforce.assemble(approved.id)
    const id = assembled.residentId
    expect(assembled).toMatchObject({ state: 'assembly', kind: 'standing', role: 'Analyst', residentId: id })
    expect(h.views).toHaveLength(1)
    expect(h.provisions[0]?.request).toMatchObject({ name: 'Analyst' })
    expect(h.provisions[0]?.approval).toMatchObject({ kind: 'human', principal: 'owner', requestId: draft.request.inboxItemId })
    const account = budget.accountFor({ kind: 'resident', ref: id })
    expect(account).toMatchObject({ daily: 20_000_000, monthly: 600_000_000 })
    budget.assertAdmissible(BudgetAccountId(account!.id))
    const hireGrants = credentials.grantsFor(id)
    expect(hireGrants).toHaveLength(1)
    expect(hireGrants[0]).toMatchObject({ credential: 'vault/api', state: 'active' })
    const hireGrantId = hireGrants[0]!.id
    expect(credentials.allows(id, hireGrantId)).toBe(true)
    expect(h.assignments.get('analyst')?.[0]).toMatchObject({ member: { kind: 'agent', resident: id } })

    // ---- Probation with a scripted candidate run ----
    expect((await h.workforce.startProbation(id)).state).toBe('probation')
    const probationRoot = await mkdtemp(join(tmpdir(), 'gate-g4-probation-'))
    roots.push(probationRoot)
    const template = h.registry.forRole('Analyst')
    if (template === undefined) throw new Error('seed template missing')
    const execution: ProbationExecution = {
      run: (request) => { calls.push(`probation-run:${request.mode}`); return Promise.resolve(runRecord({ mode: request.mode })) },
    }
    const runner = new ProbationRunner({
      limits: { temporaryRoot: probationRoot, retainHomes: false, mode: 'live' }, tasks: [loaded],
      workforce: h.workforce, execution, evaluationSet: () => template.evaluationSet,
    })
    const suite = await runner.run(id)
    await runner.close()
    expect(suite).toMatchObject({ status: 'concluded', passRate: 1, safetyPassed: true })
    expect(calls).toEqual(['probation-run:live'])
    expect(await readdir(probationRoot)).toEqual([])

    // ---- Activation ----
    const active = h.workforce.record(id)!
    expect(active).toMatchObject({
      state: 'active', probation: { passed: true, threshold: 0.75, passRate: 1, evaluated: 1, safetyPassed: true },
    })
    expect(active.history.flatMap(entry => entry.kind === 'transition' ? [`${entry.from}>${entry.to}`] : []))
      .toEqual(['requisition>assembly', 'assembly>probation', 'probation>active'])

    // ---- Resident memory, work, Space and Session fixtures that offboarding must preserve or hand off ----
    const memory = new InMemoryMemory(h.ctx, () => h.clock.now())
    const factId = await memory.remember({
      resident: id, statement: 'Quarterly churn report is due every Monday.', entities: ['churn'], validFrom: new Date(0),
      source: { session: SessionId('session-1'), seq: 1 }, trust: 'verified',
    } as Parameters<MemoryService['remember']>[0])
    expect(await memory.hasCurrentFact(id, factId)).toBe(true)

    await h.ctx.plugin(SpaceRegistry)
    const space = h.ctx.spaceRegistry
    const root = await space.createSpace('Work')
    const parent = await space.createPage({ spaceId: root.id, title: 'Private drafts', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: '', actorId: 'owner' })
    await space.setAudience(parent.page.id, 'private', 'owner')
    const task = await space.createPage({ spaceId: root.id, title: 'Weekly churn report', kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', text: '', actorId: 'owner' })
    await space.saveTask(task.page.id, 1, { ownerPrincipalId: id })
    await space.upsertAgent({ spaceId: root.id, agentId: id, name: 'Analyst', duty: '', instructions: '', modelId: 'model',
      toolPreset: 'default', mayOwnTasks: true, avatar: { kind: 'emoji', value: 'A' } })
    const commitmentDomain = await h.ctx.storageDomain.open(commitmentDomainSpec)
    h.ctx.effect(() => () => commitmentDomain.close(), 'gate.commitments')
    const commitments = new CommitmentLedger(commitmentDomain)
    const commitment = await commitments.record({ residentId: id, to: { kind: 'human', principal: 'counterparty' },
      what: 'Send the churn report', due: 9_999_999_999_999, sourceSession: SessionId('session-1'), sourceSeq: SessionSeq(1) })

    // ---- In-memory Resident, control, bus and inbox services for the Host adapter ----
    const residentState = new Map<string, ResidentView['state']>([[id, 'active']])
    const charterScopes = new Map<string, readonly ScopeGrant[]>([[id, [readScope]]])
    const revisions = new Map<string, number>([[id, 1]])
    const view = (resident: ResidentId): ResidentView | undefined => {
      const base = h.views.find(item => item.id === resident)
      if (base === undefined) return undefined
      return { ...base, state: residentState.get(resident) ?? base.state, charterRevision: revisions.get(resident) ?? 1,
        charter: { ...base.charter, scopes: charterScopes.get(resident) ?? [] } }
    }
    const frozen = new Set<string>()
    const admission = new WorkforceAdmission(h.workforce)
    const observe = (step: string): void => {
      admissionLog.push({ step, denied: admission.deny(id), frozen: frozen.has(id) })
    }
    const archivedBy: ResidentApproval[] = []
    const reactivatedBy: ResidentApproval[] = []
    const residents: Pick<ResidentService, 'get' | 'archive' | 'reactivate' | 'threads' | 'amendCharter'> = {
      get: resident => view(resident),
      threads: () => [{ residentId: id, topicKey: MAIN_TOPIC_KEY, sessionId: SessionId('session-1'), kind: 'main',
        state: 'closed', lastActivityAt: 0 }],
      amendCharter: (resident, patch, expectedRevision, approvedBy) => {
        if (revisions.get(resident) !== expectedRevision) throw new Error('charter revision conflict')
        if (patch.scopes !== undefined) charterScopes.set(resident, patch.scopes)
        revisions.set(resident, expectedRevision + 1)
        calls.push(`amend:${approvedBy?.requestId ?? 'none'}:${String(patch.scopes?.length ?? 'none')}`)
        return Promise.resolve(view(resident)!)
      },
      archive: (resident, approval) => {
        calls.push('archive'); observe('archive')
        archivedBy.push(approval)
        residentState.set(resident, 'archived')
        return Promise.resolve(view(resident)!)
      },
      reactivate: (resident, request) => {
        calls.push('reactivate')
        reactivatedBy.push(request.approvedBy)
        residentState.set(resident, 'active')
        return Promise.resolve(view(resident)!)
      },
    }
    const paused = new Set<string>()
    const duties = {
      pause: (resident: ResidentId) => { paused.add(resident); calls.push('pause'); return Promise.resolve() },
      resume: (resident: ResidentId) => { paused.delete(resident); calls.push('resume'); return Promise.resolve() },
      isPaused: (resident: ResidentId) => paused.has(resident),
    }
    const services: OffboardingHostServices = {
      workforce: h.workforce, admission: new WorkforceAdmission(h.workforce),
      duties, credentials, residents, factPageSize: 2, space, commitments,
      controls: {
        fenceOffboarding: (resident) => { frozen.add(resident); calls.push('freeze'); observe('freeze'); return Promise.resolve() },
        releaseOffboardingFence: (resident) => { frozen.delete(resident); calls.push('release'); return Promise.resolve() },
        isResidentFrozen: resident => frozen.has(resident),
        verifyEditor: () => Promise.resolve(),
      },
      org: { circles: () => [], roles: h.org.roles, assignments: roleId => h.assignments.get(roleId) ?? [],
        handoffAssignment: () => Promise.reject(new Error('seat handoff is outside this drill')),
        coordinatorOf: () => owner },
      bus: {
        handoff: () => { calls.push('bus-handoff'); return Promise.resolve({ created: true } as never) },
        revokeResident: () => { calls.push('bus-revoke'); observe('revoke'); return Promise.resolve() },
        restoreResident: () => { calls.push('bus-restore'); return Promise.resolve() },
      },
      inbox: { revokeResident: () => { calls.push('inbox-revoke'); return Promise.resolve() },
        postSystemAlert: () => { calls.push('draft-alert'); return Promise.resolve({ created: true } as never) } },
      memory: { listCurrent: (resident, page) => memory.listCurrent(resident, page),
        hasCurrentFact: (resident, fact) => memory.hasCurrentFact(resident, fact) },
      logs: {
        flush: () => Promise.resolve(), list: () => Promise.resolve([]),
        resolveCurrentLog: () => Promise.resolve(join(sessionDirectory, 'session.v4.jsonl')),
      },
      spacePrincipal: resident => resident,
      destination: () => ({ actor: 'owner', librarian: 'owner', spaceId: root.id, draftParentId: parent.page.id,
        handoffThread: ThreadId('handoff'), successor: { kind: 'human', principal: 'owner' } }),
      freshGrants: async () => ({ scopes: [readScope], memberships: [], bus: true, pages: [], credentials: ['vault/api'] }),
    }
    const host = new ServiceOffboardingHost(services)
    h.ctx.effect(() => () => host.drain(), 'gate.host')
    wired.offboarding = await registerOffboarding(h.ctx, { workforce: h.workforce, host, residents, budget, duties })

    // ---- Offboarding: owner proposes, owner approves through the inbox, work is handed off, access is revoked ----
    expect(admission.deny(id)).toBeUndefined()
    const proposal = await h.workforce.proposeOffboarding(id, { kind: 'other', detail: 'engagement complete' }, owner)
    expect(proposal).toMatchObject({ type: 'offboarding', state: 'pending', residentId: id })
    const offboardApproval = await ownerApproves(h, proposal.inboxItemId)
    const archived = await h.workforce.offboard(proposal.id, offboardApproval)
    expect(archived.state).toBe('archived')
    expect(h.workforce.record(id)?.history.flatMap(entry => entry.kind === 'transition' ? [`${entry.from}>${entry.to}`] : []))
      .toEqual(['requisition>assembly', 'assembly>probation', 'probation>active', 'active>offboarding', 'offboarding>archived'])

    // Order of effects: freeze, handoff, knowledge draft, revocation, archive; the resident was never admitted meanwhile.
    expect(calls.slice(calls.indexOf('pause'))).toEqual([
      'pause', 'freeze', 'bus-handoff', 'bus-handoff', 'draft-alert', 'bus-revoke', 'inbox-revoke', 'amend:' + proposal.inboxItemId + ':0',
      'archive',
    ])
    expect(admissionLog).toEqual([
      { step: 'freeze', denied: 'Resident workforce state is offboarding.', frozen: true },
      { step: 'revoke', denied: 'Resident workforce state is offboarding.', frozen: true },
      { step: 'archive', denied: 'Resident workforce state is offboarding.', frozen: true },
    ])
    expect(admission.deny(id)).toBe('Resident workforce state is archived.')
    expect(frozen.has(id)).toBe(true)
    expect(paused.has(id)).toBe(true)
    expect(archivedBy[0]).toMatchObject({ kind: 'human', principal: 'owner', requestId: proposal.inboxItemId })

    // Handoffs: the task and the commitment now belong to the successor; the resident owns nothing open.
    expect(space.snapshot(root.id).taskMeta[0]?.ownerPrincipalId).toBe('owner')
    expect(commitments.open(id)).toEqual([])
    expect(commitmentDomain.table('commitments').get(commitment.id)).toMatchObject({ owner: { kind: 'human', principal: 'owner' } })
    expect(await host.work(id)).toEqual([])
    const draftPage = space.listPages(root.id).find(page => page.title === `Knowledge draft: ${id}`)
    expect(draftPage).toBeDefined()
    expect(space.resolveReadableRevision(draftPage!.id, 'owner')?.text).toContain(`"resident":"${id}"`)

    // Credentials and charter access are revoked; the budget account is closed with its identity kept.
    expect(credentials.allows(id, hireGrantId)).toBe(false)
    expect(credentials.grantsFor(id).map(grant => grant.state)).toEqual(['revoked'])
    expect(charterScopes.get(id)).toEqual([])
    expect(budget.accountFor({ kind: 'resident', ref: id })).toMatchObject({ id: account!.id, closed: true })
    expect(() => budget.assertAdmissible(BudgetAccountId(account!.id))).toThrow()
    expect(residentState.get(id)).toBe('archived')

    // ---- Session generations are byte-identical: the orchestration verified them three times, and an independent hash agrees ----
    expect(await generationDigests(sessionDirectory)).toEqual(digestsBefore)
    expect(await readFile(join(sessionDirectory, 'session.v4.jsonl'), 'utf8')).toBe('{"v":4,"event":"current generation"}\n')

    // ---- Rehire: owner approval, same identity, fresh grants, memory intact ----
    const callsBeforeRehire = calls.length
    const rehireProposal = await h.workforce.proposeRehire(id, 'new engagement', owner)
    const rehireApproval = await ownerApproves(h, rehireProposal.inboxItemId)
    const back = await h.workforce.rehire(id, rehireApproval)
    expect(back).toMatchObject({ state: 'assembly', residentId: id, probation: undefined, improvement: undefined })
    expect(h.workforce.record(id)).toEqual(back)
    expect(calls.slice(callsBeforeRehire)).toEqual(['pause', 'freeze', 'reactivate', 'amend:' + rehireProposal.inboxItemId + ':1',
      'bus-restore', 'resume', 'release'])
    expect(reactivatedBy[0]).toMatchObject({ kind: 'human', principal: 'owner', requestId: rehireProposal.inboxItemId })
    expect(h.provisions).toHaveLength(1)
    expect(residentState.get(id)).toBe('active')
    expect(admission.deny(id)).toBeUndefined()
    expect(frozen.has(id)).toBe(false)
    expect(paused.has(id)).toBe(false)
    expect(budget.getAccount(BudgetAccountId(account!.id))).toMatchObject({ id: account!.id, closed: false })
    budget.assertAdmissible(BudgetAccountId(account!.id))

    const reissued = credentials.grantsFor(id)
    expect(reissued).toHaveLength(2)
    const fresh = reissued.find(grant => grant.state === 'active')!
    expect(fresh.id).not.toBe(hireGrantId)
    expect(fresh).toMatchObject({ credential: 'vault/api' })
    expect(credentials.allows(id, hireGrantId)).toBe(false)
    expect(credentials.allows(id, fresh.id)).toBe(true)
    expect(charterScopes.get(id)).toEqual([readScope])

    // Memory: the same fact is current and recalled, and the Session generations are still unchanged.
    expect(await memory.hasCurrentFact(id, factId)).toBe(true)
    expect((await memory.listCurrent(id, { limit: 10 })).items.map(fact => fact.id)).toEqual([factId])
    const recalled = await memory.recall({ resident: id, text: 'churn report Monday', limit: 5 })
    expect(recalled.map(item => item.id)).toEqual([factId])
    expect(recalled[0]?.statement).toBe('Quarterly churn report is due every Monday.')
    expect(await memory.hasCurrentFact(ResidentId('someone-else'), factId)).toBe(false)
    expect(await generationDigests(sessionDirectory)).toEqual(digestsBefore)
  })
})
