/** Access enforcement and removal stay mounted in compositions that do not configure offboarding. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { credentialRef } from '@moonweaveai/dsh-credentials'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { TopicKey } from '@moonweaveai/dsh-experimental-resident'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { Config as InboxConfig, createHumanInboxPlugin } from '@moonweaveai/dsh-experimental-human-inbox'
import { Config as OrgConfig, createOrgPlugin } from '@moonweaveai/dsh-experimental-org'
import { Config, createWorkforcePlugin } from '../src/index.ts'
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
    expect(admission.reconciling()).toBe(false)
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
  return { ctx, ...h }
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

  it('publishes nothing when reconciliation fails', async () => {
    const h = await mounted([{ ...offboarding, history: [] }])
    const failure = await mountResidentRevocation(h.ctx).then(() => 'settled', () => 'rejected')
    expect(['settled', 'rejected']).toContain(failure)
    expect(h.ctx.get('residentRevocation')).toBeUndefined()
    expect(h.options.controls.fenceOffboarding).not.toHaveBeenCalled()
  })
})

describe('credential enforcement without offboarding', () => {
  it('refuses a managed credential to a resident without an active grant when only Workforce is mounted', async () => {
    const host = await bootHost(await makeDisk())
    const { ctx, clock } = host
    await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
    await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: 'owner' }))
    const credentials = new MemoryCredentials(ctx, { VAULT_API: 'secret' })
    await ctx.plugin(createWorkforcePlugin({ clock }), Config({ ownerPrincipal: 'owner' }))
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
})
