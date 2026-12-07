/**
 * Offboarding reconciliation and workforce state gate the real resident and duty services,
 * and the same credential-grant ledger gates a real credential operation across hire, archival, and rehire.
 */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { SessionId } from '@moonweaveai/cantilune-session'
import { credentialRef } from '@moonweaveai/cantilune-credentials'
import { Config as DutyConfig, createDutyPlugin, TriggerEventId } from '@moonweaveai/cantilune-experimental-duty'
import { ResidentAdmissionDenied, TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { WorkforceAdmission } from '../src/admission.ts'
import { installCredentialAccess } from '../src/credential-access.ts'
import { credentialGrantDomainSpec, ResidentCredentialGrantLedger } from '../src/credential-grants.ts'
import type { ApprovalRef, WorkforceRecord, WorkforceState } from '../src/types.ts'

const API = credentialRef('VAULT_API')
const hire: ApprovalRef = { kind: 'human', principal: 'owner', requestId: 'hire', at: new Date(1000) }
const rehire: ApprovalRef = { kind: 'human', principal: 'owner', requestId: 'rehire', at: new Date(2000) }

const base = charterDraft()

async function composed() {
  const host = await bootHost(await makeDisk())
  const { ctx } = host
  const id: ResidentId = (await ctx.residents.provision(provisionRequest('Ada', { charter: charterDraft({ duties: [{ ...base.duties[0]!, triggers: [{ kind: 'feed', config: {} }] }] }) }), approval)).id
  const states = new Map<string, WorkforceRecord['state']>()
  const admission = new WorkforceAdmission({ record: (resident) => {
    const state = states.get(resident)
    return state === undefined ? undefined : { state } as WorkforceRecord
  }, assembling: () => false })
  ctx.residents.registerAdmissionPrecondition(admission)
  await ctx.plugin(createDutyPlugin({ clock: host.clock }), DutyConfig({ triageModel: 'mock-triage' }))
  ctx.duties.registerLifecycleAdmission(admission)
  const credentials = new MemoryCredentials(ctx, { VAULT_API: 'secret', OTHER_KEY: 'other', OPEN_KEY: 'open' })
  const domain = await ctx.storageDomain.open(credentialGrantDomainSpec)
  ctx.effect(() => () => domain.close())
  const ledger = new ResidentCredentialGrantLedger(domain, () => 1000, undefined, new Set(['OPEN_KEY']))
  installCredentialAccess(ctx, ledger, () => admission.reconciling())
  const agent = await ctx.residents.openThread(id, TopicKey('main'))
  const deliver = (key: string) => ctx.duties.deliver({
    id: TriggerEventId(key), kind: 'feed', origin: { source: 'rss' }, trust: 'verified',
    dedupeKey: key, occurredAt: host.clock.now(), payload: [], targets: [id],
  })
  const resolveAs = (name = API) => ctx.agents.withInitiator(agent, () => credentials.resolve(name))
  return { ctx, id, states, admission, ledger, credentials, agent, deliver, resolveAs }
}

describe('workforce eligibility', () => {
  const subject = ResidentId('subject')
  const admissionOver = (state: WorkforceState | undefined, assembling = false) => new WorkforceAdmission({
    record: () => state === undefined ? undefined : { state } as WorkforceRecord,
    assembling: () => assembling,
  })

  it.each([
    ['requisition', true, false], ['rejected', false, false], ['assembly', true, false], ['probation', true, false],
    ['active', true, true], ['improvement', true, true], ['dormant', true, true],
    ['offboarding', false, false], ['archived', false, false],
  ] as const)('for a %s record allows threads %s and outside work %s', (state, thread, assignment) => {
    const admission = admissionOver(state)
    const refused = `Resident workforce state is ${state}.`
    expect(admission.deny(subject)).toBe(thread ? undefined : refused)
    expect(admission.refusal(subject, 'assignment')).toBe(assignment ? undefined : refused)
  })

  it('refuses only outside work for a resident a pending assembly may have provisioned', () => {
    expect(admissionOver(undefined).refusal(subject, 'assignment')).toBeUndefined()
    const pending = admissionOver(undefined, true)
    expect(pending.refusal(subject, 'assignment')).toBe('Resident workforce assembly has not finished.')
    expect(pending.deny(subject)).toBeUndefined()
  })

  it('refuses every use while reconciling', () => {
    const admission = admissionOver('active')
    admission.beginReconciliation()
    expect(admission.refusal(subject, 'assignment')).toMatch(/reconciliation/)
    expect(admission.deny(subject)).toMatch(/reconciliation/)
    admission.endReconciliation()
    expect(admission.refusal(subject, 'assignment')).toBeUndefined()
  })
})

describe('startup reconciliation gates admission through the real services', () => {
  it('refuses thread opens, duty delivery, and resident credential reads until reconciliation ends', async () => {
    const h = await composed()
    await h.ledger.install(h.id, hire, ['VAULT_API'])
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
    h.admission.beginReconciliation()
    await expect(h.ctx.residents.openThread(h.id, TopicKey('feature/a'))).rejects.toMatchObject({
      code: 'admission-denied', reason: 'Workforce offboarding reconciliation has not finished.',
    })
    await expect(h.deliver('during')).resolves.toMatchObject({
      decision: 'dropped', reason: 'lifecycle', message: 'Workforce offboarding reconciliation has not finished.',
    })
    expect(await h.resolveAs()).toBeUndefined()
    h.admission.endReconciliation()
    h.admission.endReconciliation()
    await expect(h.ctx.residents.openThread(h.id, TopicKey('feature/a'))).resolves.toBeDefined()
    expect(await h.deliver('after')).not.toMatchObject({ reason: 'lifecycle' })
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
  })

  it.each(['offboarding', 'archived'] as const)('refuses a resident whose workforce state is %s', async (state) => {
    const h = await composed()
    h.states.set(h.id, state)
    await expect(h.ctx.residents.openThread(h.id, TopicKey('feature/a'))).rejects.toBeInstanceOf(ResidentAdmissionDenied)
    await expect(h.deliver(state)).resolves.toMatchObject({
      decision: 'dropped', reason: 'lifecycle', message: `Resident workforce state is ${state}.`,
    })
    expect(() => { h.ctx.sessions.assertUse(h.agent.id, 'fork') }).toThrow(state)
    h.states.set(h.id, 'active')
    await expect(h.ctx.residents.openThread(h.id, TopicKey('feature/a'))).resolves.toBeDefined()
  })
})

describe('credential issuance and authorization share the grant ledger', () => {
  it('serves a granted name before offboarding, refuses it after archival, and serves a new grant after rehire', async () => {
    const h = await composed()
    expect(await h.resolveAs()).toBeUndefined()
    const [first] = await h.ledger.install(h.id, hire, ['VAULT_API'])
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
    expect(await h.resolveAs(credentialRef('OTHER_KEY'))).toBeUndefined()
    expect(await h.resolveAs(credentialRef('OPEN_KEY'))).toMatchObject({ value: 'open' })

    await h.ledger.revokeResident(h.id)
    h.states.set(h.id, 'archived')
    expect(await h.resolveAs()).toBeUndefined()
    expect(await h.credentials.resolve(API)).toMatchObject({ value: 'secret' })
    await expect(h.ctx.agents.withInitiator(h.agent, () => h.credentials.modifyRecord(
      'vault' as never, async () => undefined,
    ))).rejects.toMatchObject({ code: 'credential-access-denied' })

    h.states.set(h.id, 'active')
    const [second] = await h.ledger.install(h.id, rehire, ['VAULT_API'])
    expect(second).not.toBe(first)
    expect(h.ledger.allows(h.id, first!)).toBe(false)
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
  })

  it('denies a never-granted name and a name granted to another resident, and leaves an open name readable', async () => {
    const h = await composed()
    const second = (await h.ctx.residents.provision(provisionRequest('Bob'), approval)).id
    const bobAgent = await h.ctx.residents.openThread(second, TopicKey('main'))
    const bob = (name = API) => h.ctx.agents.withInitiator(bobAgent, () => h.credentials.resolve(name))
    expect(await bob()).toBeUndefined()
    expect(await bob(credentialRef('OTHER_KEY'))).toBeUndefined()
    expect(await bob(credentialRef('OPEN_KEY'))).toMatchObject({ value: 'open' })
    await h.ledger.install(h.id, hire, ['VAULT_API'])
    expect(await bob()).toBeUndefined()
    expect(await bob(credentialRef('OTHER_KEY'))).toBeUndefined()
    expect(await bob(credentialRef('OPEN_KEY'))).toMatchObject({ value: 'open' })
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
    await h.ledger.revokeResident(h.id)
    expect(await h.resolveAs()).toBeUndefined()
    await h.ledger.install(h.id, rehire, ['VAULT_API'])
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
    expect(await bob()).toBeUndefined()
  })

  it('applies the resident grants to every Session descended from its thread', async () => {
    const h = await composed()
    const create = async (id: string, parentSession: SessionId) => (await h.ctx.agents.create({
      sessionId: SessionId(id), meta: { parentSession }, agentOptions: { provider: 'mock', model: 'mock' },
    })).agent
    const child = await create('subagent', h.agent.id)
    const grandchild = await create('nested-subagent', child.id)
    await h.ledger.install(ResidentId('someone-else'), hire, ['VAULT_API'])
    expect(await h.ctx.agents.withInitiator(child, () => h.credentials.resolve(API))).toBeUndefined()
    expect(await h.ctx.agents.withInitiator(grandchild, () => h.credentials.resolve(API))).toBeUndefined()
    await h.ledger.install(h.id, hire, ['VAULT_API'])
    expect(await h.ctx.agents.withInitiator(grandchild, () => h.credentials.resolve(API)))
      .toMatchObject({ value: 'secret' })
  })

  it('refuses a descendant whose parent Session cannot be read', async () => {
    const h = await composed()
    const orphan = { id: SessionId('orphan'), session: { header: { id: SessionId('orphan'), parentSession: SessionId('gone') } } }
    expect(await h.ctx.agents.withInitiator(orphan as Agent, () => h.credentials.resolve(API))).toBeUndefined()
  })

  it('refuses when the resident binding service is unavailable', async () => {
    const h = await composed()
    await h.ledger.install(h.id, hire, ['VAULT_API'])
    const bindings = h.ctx.residentBindings
    // oxlint-disable-next-line typescript/unbound-method -- The saved method is invoked with its original receiver.
    const original = bindings.boundResidentId
    bindings.boundResidentId = () => { throw new Error('binding lookup failed') }
    expect(await h.resolveAs()).toBeUndefined()
    bindings.boundResidentId = original
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
  })
})

describe('credential access without a resident caller', () => {
  it('allows callers with no agent service or no initiating Agent and refuses an initiator without bindings', async () => {
    const ctx = new Context()
    const credentials = new MemoryCredentials(ctx, { VAULT_API: 'secret' })
    const domainHost = await bootHost(await makeDisk())
    const domain = await domainHost.ctx.storageDomain.open(credentialGrantDomainSpec)
    const registered = vi.spyOn(credentials, 'registerAccessGrant')
    installCredentialAccess(ctx, new ResidentCredentialGrantLedger(domain, () => 1), () => false)
    await vi.waitFor(() => { expect(registered).toHaveBeenCalledOnce() })
    expect(await credentials.resolve(API)).toMatchObject({ value: 'secret' })
    const caller: { initiator?: { id: string } } = {}
    ctx.provide('agents', { currentInitiator: () => caller.initiator } as never)
    expect(await credentials.resolve(API)).toMatchObject({ value: 'secret' })
    caller.initiator = { id: 'session' }
    expect(await credentials.resolve(API)).toBeUndefined()
    await domain.close()
    await ctx.fiber.dispose()
  })
})
