/** Refusals, resumed steps, and agents stored before direct management. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CharterRevisionConflict, CharterVerificationFailed, MAIN_TOPIC_KEY, ResidentId, type ApprovalRef, type CharterDraft,
  type OffboardingFenceOwner,
} from '@moonweaveai/orsus-experimental-resident'
import { RoleId } from '@moonweaveai/orsus-experimental-org'
import type { VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import { brandString } from '@moonweaveai/orsus-brand'
import { makeDisk, stopHost } from '../../resident/tests/threads-fixtures.ts'
import { charterDraft } from '../../resident/tests/harness.ts'
import { AgentLifecycle } from '../src/agent-lifecycle.ts'
import ResidentProfileController from '../src/index.ts'
import type { AgentRoster, CreateAgentResult, ResidentProfileView } from '../src/types.ts'
import { boot, MCP, TODO } from './lifecycle-harness.ts'

// Each case boots the whole organization composition.
vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

type Host = Awaited<ReturnType<typeof boot>>

const legacyApproval: ApprovalRef = { kind: 'human', principal: 'legacy', requestId: 'legacy-1', at: new Date(1_000) }
let legacyRequest = 0

/** A resident stored by an earlier flow: no configuration, with a scope and no daily cost limit. */
async function legacyResident(host: Host, overrides: Partial<CharterDraft> = {}) {
  host.ctx.residents.registerCharterResolver({
    verifyApproval: approval => approval.principal === 'legacy' ? 'accepted' : undefined,
    hasScope: () => true, hasSkill: () => true, hasHuman: () => true,
  })
  const { page } = await host.ctx.spaceRegistry.createPage({
    spaceId: host.identity.spaceId, title: 'Legacy', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
  })
  const base = charterDraft({
    presetId: 'resident', personaPage: { spaceId: host.identity.spaceId, pageId: page.id },
    duties: [], domains: [], scopes: [{ scope: { kind: 'space-page', id: page.id }, access: 'read' }],
    escalation: [{ kind: 'human', principal: host.identity.owner.principalId }], budget: { dailyTokenLimit: 10 },
    ...overrides,
  })
  const created = await host.ctx.residents.provision({ name: 'Legacy', charter: base }, legacyApproval)
  const archive = async () => {
    await host.ctx.residents.archive(created.id, { ...legacyApproval, requestId: `legacy-archive-${++legacyRequest}` })
  }
  return { id: created.id, pageId: page.id, archive }
}

const created = async (host: Host, overrides: Parameters<Host['creation']>[0] = {}) =>
  (await host.must<CreateAgentResult>('createAgent', host.creation(overrides))).residentId

describe('creation refusals', () => {
  it('creates an agent with no plugin, and reports the deployment agent limit', async () => {
    const host = await boot(await makeDisk(), { maxResidents: 1 })
    const first = await created(host, { pluginPermissions: {} })
    expect(host.ctx.residents.get(ResidentId(first))?.charter.capabilities?.pluginPermissions).toEqual({})
    expect(await host.refusal('createAgent', host.creation({ requestId: 'create-2' })))
      .toMatchObject({ code: 'resident-profile/agent-limit', details: { limit: 1 } })
    await host.must('archiveAgent', { residentId: first })
    const second = await created(host, { requestId: 'create-3' })
    // Reactivation reports the same limit through its wrapping failure.
    expect(await host.refusal('restoreAgent', { residentId: first }))
      .toMatchObject({ code: 'resident-profile/agent-limit' })
    expect(await host.admits(first)).toBe(false)
    expect(await host.admits(second)).toBe(true)
  })

  it('refuses an occupied role before writing, and a role assignment by someone else than the organization owner', async () => {
    const host = await boot(await makeDisk())
    const { roleId } = await host.vacantRole()
    await host.ctx.org.assignVacant(RoleId(roleId), { kind: 'human', principal: host.identity.member.principalId })
    expect(await host.refusal('createAgent', host.creation({ roleId })))
      .toMatchObject({ code: 'resident-profile/role-unavailable', details: { reason: 'occupied' } })
    await host.ctx.spaceRegistry.setMember(host.identity.spaceId, host.identity.member.principalId, 'owner')
    expect(await host.refusal('createAgent', host.creation({ roleId }), 'member'))
      .toMatchObject({ code: 'resident-profile/forbidden' })
    expect(host.ctx.residents.list()).toEqual([])
  })

  it('resumes a creation that failed after its role was assigned', async () => {
    const host = await boot(await makeDisk())
    const { roleId } = await host.vacantRole()
    const release = vi.spyOn(host.ctx.residentControls, 'releaseOffboardingFence').mockRejectedValueOnce(new Error('offline'))
    expect((await host.call('createAgent', host.creation({ roleId }))).ok).toBe(false)
    release.mockRestore()
    const residentId = await created(host, { roleId })
    expect(await host.admits(residentId)).toBe(true)
  })

  it('reports registry refusals and leaves unexpected failures internal', async () => {
    const host = await boot(await makeDisk(), { controller: { agentDefaults: { presetId: 'resident' } } })
    const validate = vi.spyOn(host.ctx.residents, 'validateCharter')
      .mockRejectedValueOnce(new CharterVerificationFailed('preset', 'offline'))
    expect(await host.refusal('createAgent', host.creation()))
      .toMatchObject({ code: 'resident-profile/agent-unavailable', details: { capability: 'approval' } })
    validate.mockRestore()
    vi.spyOn(host.ctx.residents, 'provision').mockRejectedValueOnce(new Error('disk full'))
    expect(await host.refusal('createAgent', host.creation())).toMatchObject({ code: 'gateway/internal' })
    expect(host.ctx.residents.list()).toEqual([])
    const residentId = await created(host)
    vi.spyOn(host.ctx.residents, 'rename')
      .mockRejectedValueOnce(new CharterRevisionConflict(ResidentId(residentId), 1, 2))
    expect(await host.refusal('updateAgent', { residentId, expectedRevision: 1, name: 'x' }))
      .toMatchObject({ code: 'resident-profile/revision-conflict', details: { currentRevision: 2 } })
  })

  it('refuses a deployment preset the Host does not have, and a budget it cannot record', async () => {
    const missing = await boot(await makeDisk(), { controller: { agentDefaults: { presetId: 'absent' } } })
    expect(await missing.refusal('createAgent', missing.creation({ pluginPermissions: {} })))
      .toMatchObject({ code: 'resident-profile/invalid-agent', details: { field: 'charter' } })
    expect(await missing.refusal('pluginCatalog'))
      .toMatchObject({ code: 'resident-profile/agent-unavailable', details: { capability: 'plugins' } })
    const huge = await boot(await makeDisk(), { controller: { agentDefaults: { dailyCostLimitUsd: 1e12 } } })
    expect(await huge.refusal('createAgent', huge.creation()))
      .toMatchObject({ code: 'resident-profile/invalid-agent', details: { field: 'charter' } })
    expect(await huge.admits(String(huge.ctx.residents.list()[0]?.id))).toBe(false)
  })

  it('creates and archives without a ledger when budget is not mounted', async () => {
    const host = await boot(await makeDisk(), { budget: false })
    const residentId = await created(host)
    expect(await host.admits(residentId)).toBe(true)
    await host.must('archiveAgent', { residentId })
    expect(await host.admits(residentId)).toBe(false)
  })

  it.each([
    ['a prompt over the limit', { systemPrompt: 'x'.repeat(100_001) }],
    ['permissions that are not an object', { pluginPermissions: [] }],
    ['too many plugins', { pluginPermissions: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`p${i}`, 'read'])) }],
  ])('rejects %s', async (_label, extra) => {
    const host = await boot(await makeDisk())
    expect(await host.refusal('createAgent', { ...host.creation(), ...extra })).toMatchObject({ code: 'gateway/bad-request' })
  })

  it('rejects an invalid expected revision', async () => {
    const host = await boot(await makeDisk())
    expect(await host.refusal('updateAgent', { residentId: 'x', expectedRevision: 0, name: 'y' }))
      .toMatchObject({ code: 'gateway/bad-request' })
  })

  it('stops when the authenticated peer changes during the operation', async () => {
    const host = await boot(await makeDisk())
    // The private method is widened to a plain object type so the test can replace it.
    const methods: object = ResidentProfileController.prototype
    const prototype = methods as { authenticate(): VerifiedSpaceMember }
    // oxlint-disable-next-line typescript/unbound-method -- called with the replaced method's receiver below
    const original = prototype.authenticate
    let calls = 0
    vi.spyOn(prototype, 'authenticate').mockImplementation(function (this: typeof prototype) {
      const member = original.call(this)
      return ++calls > 1 ? { ...member, principalId: 'someone-else' as VerifiedSpaceMember['principalId'] } : member
    })
    expect(await host.refusal('createAgent', host.creation())).toMatchObject({ code: 'resident-profile/unauthenticated' })
    expect(host.ctx.residents.list()).toEqual([])
  })
})

describe('agents stored before direct management', () => {
  it('shows them without a configuration and requires a complete one to configure them', async () => {
    const host = await boot(await makeDisk())
    const legacy = await legacyResident(host)
    const roster = await host.must<AgentRoster>('listRoster')
    expect(roster.agents[0]).toMatchObject({ residentId: legacy.id, status: 'active' })
    expect(roster.agents[0]).not.toHaveProperty('model')
    expect(await host.must<ResidentProfileView>('getProfile', { residentId: legacy.id })).not.toHaveProperty('config')
    expect(await host.refusal('updateAgent', { residentId: legacy.id, expectedRevision: 1, model: 'mock/mock' }))
      .toMatchObject({ code: 'resident-profile/invalid-agent' })
    await host.must('updateAgent', { residentId: legacy.id, expectedRevision: 1, name: 'Still legacy' })
    expect(host.ctx.residents.get(legacy.id)?.charter.capabilities).toBeUndefined()
    await expect(host.must('getAssignment', { residentId: legacy.id }))
      .resolves.toEqual({ residentId: legacy.id, revision: 2, pluginPermissions: {} })
    await host.must('updateAgent', {
      residentId: legacy.id, expectedRevision: 2, model: 'mock/mock', systemPrompt: '', pluginPermissions: { [TODO]: 'ask' },
    })
    expect(host.ctx.residents.get(legacy.id)?.charter.capabilities?.pluginPermissions).toEqual({ [TODO]: 'ask' })
  })

  it('restores one archived without revocation only after removing its stored access', async () => {
    const host = await boot(await makeDisk())
    const legacy = await legacyResident(host)
    await legacy.archive()
    await expect(host.must('archiveAgent', { residentId: legacy.id })).resolves.toMatchObject({ status: 'archived' })
    await host.must('restoreAgent', { residentId: legacy.id })
    expect(host.ctx.residents.get(legacy.id)).toMatchObject({ state: 'active' })
    expect(host.ctx.residents.get(legacy.id)?.charter.scopes).toEqual([])
    expect(host.ctx.budget.accountFor({ kind: 'resident', ref: legacy.id })).toMatchObject({ daily: 5_000_000 })
    expect(await host.admits(legacy.id)).toBe(true)
  })

  it('archives over a restore that stopped before reactivation', async () => {
    const host = await boot(await makeDisk())
    const legacy = await legacyResident(host)
    await legacy.archive()
    vi.spyOn(host.ctx.residents, 'reactivate').mockRejectedValueOnce(new Error('offline'))
    expect((await host.call('restoreAgent', { residentId: legacy.id })).ok).toBe(false)
    expect((await host.must<AgentRoster>('listRoster')).agents[0]).toMatchObject({ status: 'restoring' })
    await host.must('archiveAgent', { residentId: legacy.id })
    expect((await host.must<AgentRoster>('listRoster')).agents[0]).toMatchObject({ status: 'archived' })
    expect(await host.admits(legacy.id)).toBe(false)
  })

  it('does not take over a fence another removal holds', async () => {
    const host = await boot(await makeDisk())
    const legacy = await legacyResident(host)
    await host.ctx.residentControls.fenceOffboarding(legacy.id, brandString<OffboardingFenceOwner>('other-removal'))
    expect(await host.refusal('archiveAgent', { residentId: legacy.id }))
      .toMatchObject({ code: 'resident-profile/lifecycle-conflict', details: { reason: 'offboarding' } })
    expect(host.ctx.residents.get(legacy.id)?.state).toBe('active')
  })

  it('reports nothing to restore for an active agent and refuses an unfinished creation', async () => {
    const host = await boot(await makeDisk())
    vi.spyOn(host.ctx.budget, 'createAccount').mockRejectedValueOnce(new Error('offline'))
    await host.call('createAgent', host.creation())
    const residentId = String(host.ctx.residents.list()[0]?.id)
    expect(await host.refusal('restoreAgent', { residentId }))
      .toMatchObject({ code: 'resident-profile/lifecycle-conflict', details: { reason: 'creation-incomplete' } })
    vi.spyOn(host.ctx.agentBus, 'revokeResident').mockRejectedValueOnce(new Error('offline'))
    await host.call('archiveAgent', { residentId })
    expect(await host.refusal('createAgent', host.creation()))
      .toMatchObject({ code: 'resident-profile/lifecycle-conflict', details: { reason: 'archive-incomplete' } })
    await host.tick()
    await host.must('archiveAgent', { residentId })
    expect(await host.admits(residentId)).toBe(false)
  })

  it('does not end an assignment that changed members during the archive', async () => {
    const host = await boot(await makeDisk())
    const { roleId } = await host.vacantRole()
    const residentId = await created(host, { roleId })
    await host.tick()
    const original = host.ctx.org.endAssignment.bind(host.ctx.org)
    vi.spyOn(host.ctx.org, 'endAssignment').mockImplementationOnce(async (role, authorize) => {
      await host.ctx.org.handoffAssignment(host.openAssignment(roleId)!,
        { kind: 'human', principal: host.identity.member.principalId })
      return await original(role, authorize)
    })
    await host.tick()
    expect((await host.call('archiveAgent', { residentId })).ok).toBe(false)
    await host.tick()
    await host.must('archiveAgent', { residentId })
    expect(host.openAssignment(roleId)?.member).toEqual({ kind: 'human', principal: host.identity.member.principalId })
  })
})

describe('roster visibility', () => {
  it('lists active humans and readable agents of the Space only', async () => {
    const host = await boot(await makeDisk())
    const residentId = await created(host)
    await host.ctx.spaceRegistry.removeMember(host.identity.spaceId, host.identity.owner.principalId, host.identity.member.principalId)
    // A membership row without a human principal is not a person on the roster.
    await host.ctx.spaceRegistry.setMember(host.identity.spaceId, 'no-such-principal', 'member')
    const roster = await host.must<AgentRoster>('listRoster')
    expect(roster.humans.map(human => human.name)).toEqual(['Olive'])
    expect(roster.agents[0]).toMatchObject({ residentId, paused: false })
    const read = vi.spyOn(host.ctx.spaceRegistry, 'assertPageAction').mockImplementation(() => {
      throw new SpaceStateError('page/forbidden', 'read denied')
    })
    expect((await host.must<AgentRoster>('listRoster')).agents).toEqual([])
    read.mockImplementation(() => { throw new Error('storage offline') })
    expect(await host.refusal('listRoster')).toMatchObject({ code: 'gateway/internal' })
  })

  it('still lists an agent whose persona page is gone', async () => {
    const host = await boot(await makeDisk())
    const residentId = await created(host)
    vi.spyOn(host.ctx.spaceRegistry, 'getPage').mockReturnValue(undefined)
    expect((await host.must<AgentRoster>('listRoster')).agents).toMatchObject([{ residentId }])
    expect(await host.must('agentActivity')).toMatchObject([{ residentId }])
  })

  it('omits what unmounted services would report', async () => {
    const host = await boot(await makeDisk())
    await created(host)
    await host.duty.dispose()
    expect((await host.must<AgentRoster>('listRoster')).agents[0]).not.toHaveProperty('paused')
  })

  it('lets only the bound local organization owner manage agents', async () => {
    const host = await boot(await makeDisk())
    const owner = { spaceId: host.identity.spaceId, principalId: host.identity.member.principalId }
    host.ctx.provide('localOrganizationSpace', { readOwner: () => owner } as never)
    expect(await host.must<AgentRoster>('listRoster')).toMatchObject({ canManage: false })
    expect(await host.refusal('createAgent', host.creation())).toMatchObject({ code: 'resident-profile/forbidden' })
    owner.principalId = host.identity.owner.principalId
    expect(await host.must<AgentRoster>('listRoster')).toMatchObject({ canManage: true })
  })

  it('refuses agent operations before the journal is open', () => {
    const agents = ResidentProfileController.prototype['agents']
    expect(() => agents.call({} as ResidentProfileController)).toThrow(expect.objectContaining({ code: 'resident-profile/agent-unavailable' }))
  })
})

describe('restart and disposal', () => {
  it('removes the stored access of an active agent that has some', async () => {
    const host = await boot(await makeDisk())
    const legacy = await legacyResident(host)
    await host.must('archiveAgent', { residentId: legacy.id })
    expect(host.ctx.residents.get(legacy.id)).toMatchObject({ state: 'archived' })
    expect(host.ctx.residents.get(legacy.id)?.charter.scopes).toEqual([])
  })

  it('logs an archive it cannot resume and keeps that agent refused', async () => {
    const disk = await makeDisk()
    const first = await boot(disk)
    // A finished archive is left alone by the next start.
    const done = await created(first, { requestId: 'create-done', pluginPermissions: {} })
    await first.must('archiveAgent', { residentId: done })
    const residentId = await created(first)
    vi.spyOn(first.ctx.agentBus, 'revokeResident').mockRejectedValue(new Error('offline'))
    await first.call('archiveAgent', { residentId })
    // The stored approval stops counting once its human no longer owns the Space.
    await first.ctx.spaceRegistry.setMember(first.identity.spaceId, first.identity.member.principalId, 'owner')
    await first.ctx.spaceRegistry.setMember(first.identity.spaceId, first.identity.owner.principalId, 'member')
    await stopHost(first.ctx)
    vi.restoreAllMocks()
    const second = await boot(disk, { identity: first.identity })
    await second.ctx.residents.openThread(ResidentId(residentId), MAIN_TOPIC_KEY).catch(() => undefined)
    expect(await second.admits(residentId)).toBe(false)
  })

  it('finishes an unfinished archive once when resumed twice at the same time', async () => {
    const resumed = vi.spyOn(AgentLifecycle.prototype, 'resumeArchives')
    const host = await boot(await makeDisk())
    const residentId = await created(host)
    const revoke = vi.spyOn(host.ctx.agentBus, 'revokeResident').mockRejectedValueOnce(new Error('offline'))
    await host.call('archiveAgent', { residentId })
    revoke.mockClear()
    await host.tick()
    const lifecycle = resumed.mock.contexts[0] as AgentLifecycle
    await Promise.all([lifecycle.resumeArchives(), lifecycle.resumeArchives()])
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(host.ctx.residents.get(ResidentId(residentId))?.state).toBe('archived')
  })

  it('finishes an admitted archive before disposal releases the journal', async () => {
    const host = await boot(await makeDisk())
    const residentId = await created(host)
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    const original = host.ctx.agentBus.revokeResident.bind(host.ctx.agentBus)
    vi.spyOn(host.ctx.agentBus, 'revokeResident').mockImplementation(async (id) => {
      entered.resolve(undefined)
      await gate.promise
      await original(id)
    })
    const archive = host.call('archiveAgent', { residentId })
    await entered.promise
    let disposed = false
    const disposal = host.controller.dispose().then(() => { disposed = true })
    await new Promise(resolve => setImmediate(resolve))
    expect(disposed).toBe(false)
    gate.resolve(undefined)
    const [outcome] = await Promise.all([archive, disposal])
    expect(outcome).toMatchObject({ ok: true })
    expect(host.ctx.residents.get(ResidentId(residentId))?.state).toBe('archived')
  })

  it('keeps the MCP permission it was given', async () => {
    const host = await boot(await makeDisk())
    const residentId = await created(host, { pluginPermissions: { [MCP]: 'write' } })
    expect(host.ctx.residents.get(ResidentId(residentId))?.charter.capabilities?.mcpServers).toEqual(['github'])
  })
})
