/**
 * Offboarding reconciliation and workforce state gate the real resident and duty services,
 * and the same credential-grant ledger gates a real credential operation across hire, archival, and rehire.
 */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { credentialRef } from '@moonweaveai/dsh-credentials'
import { Config as DutyConfig, createDutyPlugin, TriggerEventId } from '@moonweaveai/dsh-experimental-duty'
import { ResidentAdmissionDenied, TopicKey } from '@moonweaveai/dsh-experimental-resident'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { WorkforceAdmission } from '../src/admission.ts'
import { installCredentialAccess } from '../src/credential-access.ts'
import { credentialGrantDomainSpec, ResidentCredentialGrantLedger } from '../src/credential-grants.ts'
import type { ApprovalRef, WorkforceRecord } from '../src/types.ts'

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
  } })
  ctx.residents.registerAdmissionPrecondition(admission)
  await ctx.plugin(createDutyPlugin({ clock: host.clock }), DutyConfig({ triageModel: 'mock-triage' }))
  ctx.duties.registerLifecycleAdmission(admission)
  const credentials = new MemoryCredentials(ctx, { VAULT_API: 'secret', OTHER_KEY: 'other' })
  const domain = await ctx.storageDomain.open(credentialGrantDomainSpec)
  ctx.effect(() => () => domain.close())
  const ledger = new ResidentCredentialGrantLedger(domain, () => 1000)
  installCredentialAccess(ctx, ledger, () => admission.reconciling())
  const agent = await ctx.residents.openThread(id, TopicKey('main'))
  const deliver = (key: string) => ctx.duties.deliver({
    id: TriggerEventId(key), kind: 'feed', origin: { source: 'rss' }, trust: 'verified',
    dedupeKey: key, occurredAt: host.clock.now(), payload: [], targets: [id],
  })
  const resolveAs = (name = API) => ctx.agents.withInitiator(agent, () => credentials.resolve(name))
  return { ctx, id, states, admission, ledger, credentials, agent, deliver, resolveAs }
}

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
    expect(() => h.ctx.sessions.assertUse(h.agent.id, 'fork')).toThrow(state)
    h.states.set(h.id, 'active')
    await expect(h.ctx.residents.openThread(h.id, TopicKey('feature/a'))).resolves.toBeDefined()
  })
})

describe('credential issuance and authorization share the grant ledger', () => {
  it('serves a granted name before offboarding, refuses it after archival, and serves a new grant after rehire', async () => {
    const h = await composed()
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
    const [first] = await h.ledger.install(h.id, hire, ['VAULT_API'])
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
    expect(await h.resolveAs(credentialRef('OTHER_KEY'))).toMatchObject({ value: 'other' })

    await h.ledger.revokeResident(h.id)
    h.states.set(h.id, 'archived')
    expect(await h.resolveAs()).toBeUndefined()
    expect(await h.credentials.resolve(API)).toMatchObject({ value: 'secret' })
    await expect(h.ctx.agents.withInitiator(h.agent, () => h.credentials.modifyRecord(
      'vault' as never, async () => undefined,
    ))).resolves.toBeUndefined()

    h.states.set(h.id, 'active')
    const [second] = await h.ledger.install(h.id, rehire, ['VAULT_API'])
    expect(second).not.toBe(first)
    expect(h.ledger.allows(h.id, first!)).toBe(false)
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
  })

  it('leaves unmanaged names to residents and denies a managed name to a resident without an active grant', async () => {
    const h = await composed()
    const second = (await h.ctx.residents.provision(provisionRequest('Bob'), approval)).id
    const bobAgent = await h.ctx.residents.openThread(second, TopicKey('main'))
    const bob = (name = API) => h.ctx.agents.withInitiator(bobAgent, () => h.credentials.resolve(name))
    expect(await bob()).toMatchObject({ value: 'secret' })
    expect(await bob(credentialRef('OTHER_KEY'))).toMatchObject({ value: 'other' })
    await h.ledger.install(h.id, hire, ['VAULT_API'])
    expect(await bob()).toBeUndefined()
    expect(await bob(credentialRef('OTHER_KEY'))).toMatchObject({ value: 'other' })
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
    await h.ledger.revokeResident(h.id)
    expect(await h.resolveAs()).toBeUndefined()
    await h.ledger.install(h.id, rehire, ['VAULT_API'])
    expect(await h.resolveAs()).toMatchObject({ value: 'secret' })
    expect(await bob()).toBeUndefined()
  })

  it('refuses when the resident binding service is unavailable', async () => {
    const h = await composed()
    const bindings = h.ctx.residentBindings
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
