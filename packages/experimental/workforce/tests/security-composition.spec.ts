/** Access enforcement and restart reconciliation of access removal stay mounted with Workforce. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, FiberState } from '@moonweaveai/cordis'
import { Config as BusConfig, createAgentBusPlugin } from '@moonweaveai/cantilune-experimental-agent-bus'
import { Config as DutyConfig, createDutyPlugin } from '@moonweaveai/cantilune-experimental-duty'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { credentialRef } from '@moonweaveai/cantilune-credentials'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResidentView } from '@moonweaveai/cantilune-experimental-resident/types'
import { CircleId } from '@moonweaveai/cantilune-experimental-org'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { Config as InboxConfig, createHumanInboxPlugin } from '@moonweaveai/cantilune-experimental-human-inbox'
import { Config as OrgConfig, createOrgPlugin } from '@moonweaveai/cantilune-experimental-org'
import * as workforcePlugin from '../src/index.ts'
import { mountResidentRevocation } from '../src/revocation-host.ts'
import { ResidentRevocation } from '../src/revocation.ts'
import { pendingOffboardings } from '../src/offboarding-pending.ts'
import { WorkforceAdmission } from '../src/admission.ts'
import { RequisitionId, type WorkforceRecord } from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })
const resident = ResidentId('resident')
const decision = { kind: 'human' as const, principal: 'owner', requestId: 'archive-1', at: new Date(1000) }
const offboarding: WorkforceRecord = { residentId: resident, state: 'offboarding', kind: 'standing', role: 'worker',
  circleId: CircleId('circle'), requisitionId: RequisitionId('req'), hiredAt: 0, since: 1000,
  history: [{ kind: 'transition', seq: 1, from: 'active', to: 'offboarding', at: 1000,
    by: { kind: 'human', principal: 'owner' }, approvalRequestId: 'archive-1' }] }

function services(scopes: ResidentView['charter']['scopes'] = []) {
  const calls: string[] = []
  const step = (name: string) => vi.fn(async () => { calls.push(name) })
  const view: ResidentView = { id: resident, name: 'Resident', state: 'active', charterRevision: 3, createdAt: 0,
    charter: { ...charterDraft(), scopes, residentId: resident, revision: 3 } }
  const space = {
    listSpaces: vi.fn(() => [{ id: 'space' }]), listPages: vi.fn(() => [{ id: 'page' }]), revoke: step('page-grant'),
    snapshot: vi.fn(() => ({ members: [{ principalId: resident, status: 'active' }] })), removeMember: step('membership'),
  }
  const options = {
    duties: { pause: step('pause') }, controls: { fenceOffboarding: step('fence') }, logs: { flush: step('flush') },
    credentials: { revokeResident: step('credentials') }, bus: { revokeResident: step('bus') },
    inbox: { revokeResident: step('inbox') },
    residents: { get: vi.fn((): ResidentView | undefined => view), amendCharter: vi.fn(async () => { calls.push('scopes'); return view }) },
    space: space as never,
    spacePrincipal: (id: ResidentId) => id,
  }
  return { options, calls, view }
}

describe('resident access removal', () => {
  it('removes every kind of access in order under the supplied approval', async () => {
    const h = services([{ scope: { kind: 'space-page', id: 'page' }, access: 'write' }])
    await new ResidentRevocation(h.options).revoke(resident, () => decision)
    expect(h.calls).toEqual(['credentials', 'bus', 'inbox', 'scopes', 'page-grant', 'membership'])
    expect(h.options.residents.amendCharter).toHaveBeenCalledWith(resident, { scopes: [] }, 3, decision)
  })

  it('reads no scope approval without scopes and reports a resident that is not stored', async () => {
    const h = services()
    const approve = vi.fn(() => decision)
    await new ResidentRevocation(h.options).revoke(resident, approve)
    expect(approve).not.toHaveBeenCalled()
    h.options.residents.get.mockReturnValue(undefined)
    await expect(new ResidentRevocation(h.options).revoke(resident, approve))
      .rejects.toMatchObject({ code: 'revocation-resident-missing', resident })
  })

  it('refuses all admissions while unfinished removals are excluded again, including after a failure', async () => {
    const h = services()
    const admission = new WorkforceAdmission({ record: () => undefined, assembling: () => false })
    const observed: boolean[] = []
    h.options.controls.fenceOffboarding.mockImplementation(async () => { observed.push(admission.reconciling()) })
    const revocation = new ResidentRevocation({ ...h.options, admission })
    await revocation.reconcile(pendingOffboardings([{ ...offboarding, state: 'active' }, offboarding]))
    expect(observed).toEqual([true])
    expect(admission.reconciling()).toBe(false)
    expect(h.options.duties.pause).toHaveBeenCalledWith(resident, 'approved workforce offboarding',
      { kind: 'human', principal: 'owner' })
    await expect(revocation.reconcile(pendingOffboardings([{ ...offboarding, history: [] }])))
      .rejects.toMatchObject({ code: 'revocation-record-unapproved', resident })
    // A failed pass leaves some removal possibly unexcluded, so admission stays closed.
    expect(admission.reconciling()).toBe(true)
  })
})

async function mounted(records: readonly WorkforceRecord[]) {
  const ctx = new Context()
  contexts.push(ctx)
  const h = services()
  const admission = new WorkforceAdmission({ record: () => undefined, assembling: () => false })
  const provided: Record<string, unknown> = {
    workforce: { records: () => records }, workforceAdmission: admission,
    workforceCredentialGrants: h.options.credentials, duties: h.options.duties, residents: h.options.residents,
    residentControls: h.options.controls, agentBus: h.options.bus, humanInbox: h.options.inbox,
    spaceRegistry: h.options.space, sessionPersistence: h.options.logs,
  }
  for (const [name, value] of Object.entries(provided)) ctx.provide(name, value)
  return { ctx, admission, ...h }
}

describe('mounted resident revocation', () => {
  it('excludes unfinished offboardings before publishing the service', async () => {
    const h = await mounted([offboarding])
    await mountResidentRevocation(h.ctx)
    await vi.waitFor(() => { expect(h.ctx.get('residentRevocation')).toBeDefined() })
    expect(h.calls).toEqual(['pause', 'fence', 'flush'])
    await h.ctx.residentRevocation.revoke(resident, () => decision)
    expect(h.calls.slice(3)).toEqual(['credentials', 'bus', 'inbox', 'page-grant', 'membership'])
  })

  it('reports a failed reconciliation without unloading its parent, and keeps admission closed', async () => {
    const h = await mounted([{ ...offboarding, history: [] }])
    const errors = vi.spyOn(h.ctx.logger, 'error').mockImplementation(() => {})
    const parent = await h.ctx.plugin({ name: 'gate-owner', apply: async (scope: Context) => {
      scope.provide('probeGate' as never, {} as never)
      await mountResidentRevocation(scope)
    } })
    expect(parent.state).toBe(FiberState.ACTIVE)
    const probe: string = 'probeGate'
    const gate: unknown = h.ctx.get(probe)
    expect(gate).toBeDefined()
    expect(h.ctx.get('residentRevocation')).toBeUndefined()
    expect(h.admission.reconciling()).toBe(true)
    expect(errors.mock.calls.flat().join(' ')).toContain('stays refused')
  })

  it('keeps admission closed when a fence fails', async () => {
    const h = await mounted([offboarding])
    vi.spyOn(h.ctx.logger, 'error').mockImplementation(() => {})
    h.options.controls.fenceOffboarding.mockRejectedValue(new Error('fence storage unavailable'))
    await mountResidentRevocation(h.ctx)
    expect(h.admission.reconciling()).toBe(true)
    expect(h.ctx.get('residentRevocation')).toBeUndefined()
  })
})

describe('an unusable offboarding record', () => {
  it('leaves Workforce, resident admission, and the credential gate mounted and closed', async () => {
    const disk = await makeDisk()
    const seed = new Context()
    await mountMemoryStorageDomain(seed, { media: disk.media })
    const records = await seed.storageDomain.open(workforcePlugin.workforceRecordDomainSpec)
    const unapproved: WorkforceRecord = { ...offboarding, history: [{ kind: 'transition', seq: 1, from: 'active',
      to: 'offboarding', at: 1000, by: { kind: 'human', principal: 'owner' } }] }
    await records.table('records').put(resident, unapproved)
    await records.close()
    await seed.fiber.dispose()
    const { ctx, clock } = await bootHost(disk, { presets: ['resident'] })
    const errors = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    await ctx.plugin(SpaceRegistry)
    await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
    await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: 'owner' }))
    await ctx.plugin(createAgentBusPlugin({ clock }), BusConfig({}))
    await ctx.plugin((scope) => { new InMemoryMemory(scope, () => clock.now()) })
    await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: 'mock/mock' }))
    ctx.provide('budget', { admissionRefusal: () => undefined } as never)
    const credentials = new MemoryCredentials(ctx, { VAULT_API: 'secret' })
    const workforce = await ctx.plugin(workforcePlugin, {})
    await vi.waitFor(() => {
      expect(errors.mock.calls.flat().join('\n')).toContain('resident revocation is unavailable')
    })
    expect(workforce.state).toBe(FiberState.ACTIVE)
    expect(ctx.get('residentRevocation')).toBeUndefined()
    const other = (await ctx.residents.provision(provisionRequest('Ada'), approval)).id
    await expect(ctx.residents.openThread(other, TopicKey('main'))).rejects.toMatchObject({ code: 'admission-denied' })
    await ctx.workforceCredentialGrants.install(other, decision, ['VAULT_API'])
    expect(ctx.workforceAdmission.reconciling()).toBe(true)
    expect(await credentials.resolve(credentialRef('VAULT_API'))).toMatchObject({ value: 'secret' })
  })
})

describe('credential enforcement with only Workforce mounted', () => {
  it('refuses a managed credential to a resident without an active grant when only Workforce is mounted', async () => {
    const host = await bootHost(await makeDisk())
    const { ctx, clock } = host
    await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
    await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: 'owner' }))
    const credentials = new MemoryCredentials(ctx, { VAULT_API: 'secret' })
    await ctx.plugin(workforcePlugin, {})
    const first = (await ctx.residents.provision(provisionRequest('Ada'), approval)).id
    const second = (await ctx.residents.provision(provisionRequest('Bob'), approval)).id
    await ctx.workforceCredentialGrants.install(first, decision, ['VAULT_API'])
    const resolveAs = async (id: ResidentId) => {
      const agent = await ctx.residents.openThread(id, TopicKey('main'))
      return await ctx.agents.withInitiator(agent, () => credentials.resolve(credentialRef('VAULT_API')))
    }
    expect(await resolveAs(second)).toBeUndefined()
    expect(await resolveAs(first)).toMatchObject({ value: 'secret' })
    await ctx.workforceCredentialGrants.revokeResident(first)
    expect(await resolveAs(first)).toBeUndefined()
  })

  it('denies a never-granted name until a grant exists and reads the configured open names without one', async () => {
    const host = await bootHost(await makeDisk())
    const { ctx, clock } = host
    await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
    await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: 'owner' }))
    const credentials = new MemoryCredentials(ctx, { VAULT_API: 'secret', PROVIDER_KEY: 'provider' })
    await ctx.plugin(workforcePlugin, { credentials: { residentOpenNames: ['PROVIDER_KEY'] } })
    const resident = (await ctx.residents.provision(provisionRequest('Ada'), approval)).id
    const agent = await ctx.residents.openThread(resident, TopicKey('main'))
    const resolve = (name: string) => ctx.agents.withInitiator(agent, () => credentials.resolve(credentialRef(name)))
    expect(await resolve('VAULT_API')).toBeUndefined()
    expect(await resolve('PROVIDER_KEY')).toMatchObject({ value: 'provider' })
    await ctx.workforceCredentialGrants.install(resident, decision, ['VAULT_API'])
    expect(await resolve('VAULT_API')).toMatchObject({ value: 'secret' })
    await ctx.workforceCredentialGrants.revokeResident(resident)
    expect(await resolve('VAULT_API')).toBeUndefined()
    expect(await credentials.resolve(credentialRef('VAULT_API'))).toMatchObject({ value: 'secret' })
  })

  it('allows credentials declared by mounted llm providers while keeping non-llm secrets refused', async () => {
    const host = await bootHost(await makeDisk())
    const { ctx, clock } = host
    await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
    await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: 'owner' }))
    const credentials = new MemoryCredentials(ctx, {
      OPENAI_API_KEY: 'sk-openai',
      DEEPSEEK_API_KEY: 'sk-deepseek',
      VAULT_API: 'secret',
    })
    ctx.llm.registerConfigurableProviders([
      {
        provider: 'openai',
        displayName: 'OpenAI',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'openai'],
        credentialRefs: ['OPENAI_API_KEY'],
      },
      {
        provider: 'deepseek',
        displayName: 'DeepSeek',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'deepseek'],
        nativeAuth: { env: ['DEEPSEEK_API_KEY'], oauth: false },
      },
    ])
    await ctx.plugin(workforcePlugin, {})
    const resident = (await ctx.residents.provision(provisionRequest('Ada'), approval)).id
    const agent = await ctx.residents.openThread(resident, TopicKey('main'))
    const resolve = (name: string) => ctx.agents.withInitiator(agent, () => credentials.resolve(credentialRef(name)))
    expect(await resolve('OPENAI_API_KEY')).toMatchObject({ value: 'sk-openai' })
    expect(await resolve('DEEPSEEK_API_KEY')).toMatchObject({ value: 'sk-deepseek' })
    expect(await resolve('VAULT_API')).toBeUndefined()
  })
})
