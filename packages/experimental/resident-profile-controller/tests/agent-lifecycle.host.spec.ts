/**
 * Direct agent management over the Gateway, composed with the real resident, Space, Inbox, organization,
 * messaging, duty, budget, and Workforce enforcement.
 */

import { brandString } from '@moonweaveai/orsus-brand'
import type { OffboardingFenceOwner } from '@moonweaveai/orsus-experimental-resident'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { credentialRef } from '@moonweaveai/orsus-credentials'
import { CircleId } from '@moonweaveai/orsus-experimental-org'
import { ResidentId, TopicKey, pluginPermission, type ApprovalRef } from '@moonweaveai/orsus-experimental-resident'
import { makeDisk, stopHost } from '../../resident/tests/threads-fixtures.ts'
import type ResidentProfileController from '../src/index.ts'
import { capabilityOfPlugin, expandCapabilityPermissions, KNOWN_AGENT_CAPABILITY_PLUGINS } from '../src/index.ts'
import { SessionId } from '@moonweaveai/orsus-session'
import { agentJournalDomainSpec } from '../src/agent-journal.ts'
import type { AgentRoster, CreateAgentResult, PluginCatalog, ResidentProfileView } from '../src/types.ts'
import { boot, MCP, MEMORY, TODO } from './lifecycle-harness.ts'

// Each case boots the whole organization composition.
vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

describe('plugin catalog', () => {
  it('offers exactly the attested plugin ids and reports what cannot be granted', async () => {
    const host = await boot(await makeDisk())
    const catalog = await host.must<PluginCatalog>('pluginCatalog')
    expect(catalog.presetId).toBe('resident')
    expect(catalog.plugins.map(plugin => [plugin.id, plugin.kind, plugin.permissions])).toEqual([
      [MEMORY, 'host', ['read', 'ask', 'write']],
      [TODO, 'host', ['ask', 'write']],
      [MCP, 'mcp', ['ask', 'write']],
    ])
    expect(catalog.unavailable).toEqual([{ id: 'unattested_probe', kind: 'tool', reason: 'unattested-tool' }])
    // Every offered id is the one tool policy reads from the live attestation of each of its tools.
    for (const plugin of catalog.plugins) {
      for (const name of [...plugin.readTools, ...plugin.writeTools]) {
        const definition = host.ctx.tools.get(name)
        expect(definition && host.ctx.tools.attestedEffect(definition)?.plugin).toBe(plugin.id)
      }
    }
  })

  it('needs an active human member', async () => {
    const host = await boot(await makeDisk())
    await expect(host.must<PluginCatalog>('pluginCatalog', undefined, 'member')).resolves.toBeDefined()
  })
})

describe('direct creation', () => {
  it('creates an admissible agent with no role, its own budget account, and only the selected plugins', async () => {
    const host = await boot(await makeDisk())
    const created = await host.must<CreateAgentResult>('createAgent', host.creation())
    const resident = host.ctx.residents.get(ResidentId(created.residentId))
    expect(resident).toMatchObject({ name: 'Nova', state: 'active', charterRevision: 1 })
    expect(resident?.charter).toMatchObject({ scopes: [], duties: [], budget: { dailyCostLimitUsd: 5 } })
    expect(resident?.charter.escalation).toEqual([{ kind: 'human', principal: host.identity.owner.principalId }])
    expect(pluginPermission(resident?.charter.capabilities, TODO)).toBe('write')
    expect(pluginPermission(resident?.charter.capabilities, MCP)).toBeUndefined()
    expect(host.ctx.budget.accountFor({ kind: 'resident', ref: created.residentId }))
      .toMatchObject({ daily: 5_000_000 })
    expect(await host.admits(created.residentId)).toBe(true)
    const roster = await host.must<AgentRoster>('listRoster')
    expect(roster.canManage).toBe(true)
    expect(roster.agents).toEqual([expect.objectContaining({
      residentId: created.residentId, status: 'active', frozen: false, roles: [], model: 'mock/mock',
    })])
    expect(roster.humans.map(human => human.name).sort()).toEqual(['Mallory', 'Olive'])
    const profile = await host.must<ResidentProfileView>('getProfile', { residentId: created.residentId })
    expect(profile).toMatchObject({ status: 'active', canManage: true, roles: [], config: {
      model: 'mock/mock', systemPrompt: 'Research the market.',
      pluginPermissions: { [TODO]: 'write', [MEMORY]: 'read' },
    } })
  })

  it('keeps the persona page readable but out of Space navigation, beside ordinary pages', async () => {
    const host = await boot(await makeDisk())
    const created = await host.must<CreateAgentResult>('createAgent', host.creation())
    const { spaceId, owner } = host.identity
    const { page: document } = await host.ctx.spaceRegistry.createPage({
      requestId: 'agent-persona:not-a-journaled-agent', actorId: owner.principalId, spaceId,
      title: 'Nova', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: '',
    })
    const snapshot = host.ctx.spaceRegistry.snapshot(spaceId, owner.principalId)
    expect(snapshot.pages.map(page => page.id)).toContain(created.personaPageId)
    expect(snapshot.navigationPageIds).not.toContain(created.personaPageId)
    expect(snapshot.navigationPageIds).toContain(document.id)
    const personaPage = host.ctx.spaceRegistry.getPage(created.personaPageId)
    expect(personaPage).toMatchObject({ kind: 'organization', organizationRole: 'index' })
  })

  it('migrates legacy content persona pages to organizationRole index on startup idempotently', async () => {
    const disk = await makeDisk()
    const first = await boot(disk)
    const { spaceId, owner } = first.identity
    // Simulate a legacy pre-#14 agent whose persona page was created as kind: 'content' alongside a user doc.
    const originalCreatePage = first.ctx.spaceRegistry.createPage.bind(first.ctx.spaceRegistry)
    vi.spyOn(first.ctx.spaceRegistry, 'createPage').mockImplementationOnce((input, preconditions) =>
      originalCreatePage({ ...input, kind: 'content', organizationRole: null }, preconditions))
    const created = await first.must<CreateAgentResult>('createAgent', first.creation({
      requestId: 'legacy-111', name: '111',
    }))
    const { page: userDoc } = await first.ctx.spaceRegistry.createPage({
      requestId: 'regular-user-doc', actorId: owner.principalId, spaceId,
      title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: 'hello',
    })
    expect(first.ctx.spaceRegistry.getPage(created.personaPageId)).toMatchObject({ kind: 'content', organizationRole: null })
    await stopHost(first.ctx)

    // First restart reconciles the legacy content persona page to organizationRole: 'index' and spares user docs.
    const second = await boot(disk, { identity: first.identity })
    expect(second.ctx.spaceRegistry.getPage(created.personaPageId)?.organizationRole).toBe('index')
    expect(second.ctx.spaceRegistry.getPage(userDoc.id)).toMatchObject({ kind: 'content', organizationRole: null })
    await stopHost(second.ctx)

    // Second restart is idempotent.
    const third = await boot(disk, { identity: first.identity })
    expect(third.ctx.spaceRegistry.getPage(created.personaPageId)?.organizationRole).toBe('index')
    expect(third.ctx.spaceRegistry.getPage(userDoc.id)?.organizationRole).toBeNull()
    await stopHost(third.ctx)
  })

  it('assigns a vacant role and returns the same agent when the request is repeated', async () => {
    const host = await boot(await makeDisk())
    const { roleId, circleId } = await host.vacantRole()
    const request = host.creation({ roleId })
    const [first, second] = await Promise.all([
      host.must<CreateAgentResult>('createAgent', request), host.must<CreateAgentResult>('createAgent', request),
    ])
    expect(second).toEqual(first)
    expect(host.ctx.residents.list()).toHaveLength(1)
    expect(host.openAssignment(roleId)?.member).toEqual({ kind: 'agent', resident: first.residentId })
    const roster = await host.must<AgentRoster>('listRoster')
    expect(roster.agents[0]?.roles).toEqual([{ roleId, role: 'Analyst', circleId, circle: 'Analyst circle' }])
    expect(await host.refusal('createAgent', { ...request, name: 'Other' }))
      .toMatchObject({ code: 'resident-profile/request-conflict' })
  })

  it.each([
    ['an unknown plugin', { pluginPermissions: { 'nobody/plugin': 'read' as const } }, 'resident-profile/invalid-agent'],
    ['the intrinsic resident tools', { pluginPermissions: { '@moonweaveai/orsus-experimental-tool-resident': 'read' as const } },
      'resident-profile/invalid-agent'],
    ['an unconfigured model provider', { model: 'nowhere/model' }, 'resident-profile/invalid-agent'],
    ['a missing role', { roleId: 'no-such-role' }, 'resident-profile/role-unavailable'],
  ])('writes nothing for %s', async (_label, overrides, code) => {
    const host = await boot(await makeDisk())
    const before = host.ctx.spaceRegistry.listPages(host.identity.spaceId).length
    expect(await host.refusal('createAgent', host.creation(overrides))).toMatchObject({ code })
    expect(host.ctx.residents.list()).toEqual([])
    expect(host.ctx.spaceRegistry.listPages(host.identity.spaceId)).toHaveLength(before)
  })

  it.each([
    ['a budget field', { budget: { dailyCostLimitUsd: 100 } }],
    ['an autonomy field', { autonomy: {} }],
    ['an unknown permission', { pluginPermissions: { [TODO]: 'admin' } }],
    ['a blank name', { name: ' ' }],
  ])('rejects %s as a bad request', async (_label, extra) => {
    const host = await boot(await makeDisk())
    expect(await host.refusal('createAgent', { ...host.creation(), ...extra })).toMatchObject({ code: 'gateway/bad-request' })
    expect(host.ctx.residents.list()).toEqual([])
  })

  it('keeps an agent whose creation failed after it was stored refused, and finishes it on retry', async () => {
    const host = await boot(await makeDisk())
    const account = vi.spyOn(host.ctx.budget, 'createAccount').mockRejectedValueOnce(new Error('ledger offline'))
    expect((await host.call('createAgent', host.creation())).ok).toBe(false)
    const [stored] = host.ctx.residents.list()
    expect(stored).toBeDefined()
    const id = String(stored?.id)
    expect(await host.admits(id)).toBe(false)
    expect((await host.must<AgentRoster>('listRoster')).agents[0]).toMatchObject({ status: 'creating', frozen: true })
    expect(await host.refusal('updateAgent', { residentId: id, expectedRevision: 1, name: 'Early' }))
      .toMatchObject({ code: 'resident-profile/lifecycle-conflict', details: { reason: 'creation-incomplete' } })
    account.mockRestore()
    await expect(host.must<CreateAgentResult>('createAgent', host.creation())).resolves.toMatchObject({ residentId: id })
    expect(host.ctx.residents.list()).toHaveLength(1)
    expect(await host.admits(id)).toBe(true)
  })

  it('stays refused across a restart until the same request is repeated', async () => {
    const disk = await makeDisk()
    const first = await boot(disk)
    const { roleId } = await first.vacantRole()
    vi.spyOn(first.ctx.org, 'assignVacant').mockRejectedValue(new Error('organization offline'))
    expect((await first.call('createAgent', first.creation({ roleId }))).ok).toBe(false)
    const id = String(first.ctx.residents.list()[0]?.id)
    await stopHost(first.ctx)
    vi.restoreAllMocks()
    const second = await boot(disk, { identity: first.identity })
    expect(await second.admits(id)).toBe(false)
    expect(second.ctx.residentControls.isResidentFrozen(ResidentId(id))).toBe(true)
    await expect(second.must<CreateAgentResult>('createAgent', second.creation({ roleId })))
      .resolves.toMatchObject({ residentId: id })
    expect(second.openAssignment(roleId)?.member).toEqual({ kind: 'agent', resident: id })
    expect(await second.admits(id)).toBe(true)
  })

  it('reports a role taken during creation with the agent that stays refused, which can be archived', async () => {
    const host = await boot(await makeDisk())
    const { roleId } = await host.vacantRole()
    const original = host.ctx.org.assignVacant.bind(host.ctx.org)
    vi.spyOn(host.ctx.org, 'assignVacant').mockImplementationOnce(async (role) => {
      await original(role, { kind: 'human', principal: host.identity.member.principalId })
      throw new Error('the role is occupied')
    })
    const failure = await host.refusal('createAgent', host.creation({ roleId }))
    const id = String(host.ctx.residents.list()[0]?.id)
    expect(failure).toMatchObject({ code: 'resident-profile/role-unavailable', details: { reason: 'occupied', residentId: id } })
    expect(await host.admits(id)).toBe(false)
    await host.must('archiveAgent', { residentId: id })
    expect(host.openAssignment(roleId)?.member).toEqual({ kind: 'human', principal: host.identity.member.principalId })
    expect(await host.refusal('createAgent', host.creation({ roleId })))
      .toMatchObject({ code: 'resident-profile/lifecycle-conflict', details: { reason: 'archived' } })
  })
})

describe('authority', () => {
  it('refuses every management operation to a member who is not the organization owner', async () => {
    const host = await boot(await makeDisk())
    const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation())
    for (const [method, request] of [
      ['createAgent', host.creation({ requestId: 'create-2' })],
      ['updateAgent', { residentId, expectedRevision: 1, pluginPermissions: { [MCP]: 'write' } }],
      ['setAssignment', { residentId, expectedRevision: 1, pluginPermissions: { [MCP]: 'write' } }],
      ['archiveAgent', { residentId }],
      ['restoreAgent', { residentId }],
    ] as const) {
      expect(await host.refusal(method, request, 'member')).toMatchObject({ code: 'resident-profile/forbidden' })
    }
    expect(host.ctx.residents.list()).toHaveLength(1)
    expect(host.ctx.residents.get(ResidentId(residentId))?.charterRevision).toBe(1)
  })

  it('refuses a call without an authenticated peer, such as an agent calling the service', async () => {
    const host = await boot(await makeDisk())
    const service = host.ctx.get('residentProfile') as ResidentProfileController
    await expect(service.createAgent(host.creation())).rejects.toMatchObject({ code: 'resident-profile/unauthenticated' })
    await expect(service.updateAgent({ residentId: 'x', expectedRevision: 1, name: 'y' }))
      .rejects.toMatchObject({ code: 'resident-profile/unauthenticated' })
  })

  it('does not accept a lifecycle approval an agent posted, or one reused after its operation finished', async () => {
    const host = await boot(await makeDisk())
    const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation())
    const id = ResidentId(residentId)
    const owner = host.identity.owner.principalId
    const approve = async (from: Parameters<typeof host.ctx.humanInbox.post>[0]['from'], trigger: string) => {
      const item = await host.ctx.humanInbox.post({
        kind: 'draft', from, to: [owner], title: 'Nova', body: trigger, section: 'resident-lifecycle', basis: { trigger },
      })
      await host.ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: owner })
      const at = host.ctx.humanInbox.audit(item.id).find(entry => entry.action === 'approved')?.at ?? 0
      return { kind: 'human', principal: owner, at: new Date(at), requestId: item.id } satisfies ApprovalRef
    }
    const forged = await approve({ kind: 'agent', resident: id }, `resident:update:${id}:1`)
    await expect(host.ctx.residents.amendCharter(id, { budget: { dailyCostLimitUsd: 1_000 } }, 1, forged))
      .rejects.toMatchObject({ code: 'approval-rejected' })
    for (const trigger of [`resident:archive:${id}`, `resident:create:${id}`, `resident:restore:${id}`]) {
      const stale = await approve({ kind: 'human', principal: owner }, trigger)
      await expect(host.ctx.residents.archive(id, stale)).rejects.toMatchObject({ code: 'approval-rejected' })
    }
    await host.must('updateAgent', { residentId, expectedRevision: 1, name: 'Renamed' })
    const forgedInbox = host.ctx.humanInbox.list(owner, 'resident-lifecycle', { offset: 0, limit: 50, states: ['approved'] }).items
      .find(item => item.basis.trigger === `resident:update:${id}:1` && item.from.kind === 'human')
    expect(forgedInbox).toBeUndefined()
    const replay: ApprovalRef = {
      kind: 'human', principal: owner, requestId: 'direct-human:forged-or-replayed',
      at: new Date(),
    }
    await expect(host.ctx.residents.amendCharter(id, { budget: { dailyCostLimitUsd: 1_000 } }, 2, replay))
      .rejects.toMatchObject({ code: 'approval-rejected' })
    expect(host.ctx.residents.get(id)?.charter.budget).toEqual({ dailyCostLimitUsd: 5 })
  })
})

describe('update', () => {
  it('commits name, model, prompt, and permissions in one revision and refuses a stale editor', async () => {
    const host = await boot(await makeDisk())
    const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation())
    await expect(host.must('updateAgent', {
      residentId, expectedRevision: 1, name: 'Nova II', systemPrompt: 'Write less.', pluginPermissions: { [MCP]: 'ask' },
    })).resolves.toEqual({ residentId, revision: 2 })
    const updated = host.ctx.residents.get(ResidentId(residentId))
    expect(updated).toMatchObject({ name: 'Nova II', charterRevision: 2 })
    expect(updated?.charter.capabilities).toMatchObject({
      model: 'mock/mock', systemPrompt: 'Write less.', mcpServers: ['github'], pluginPermissions: { [MCP]: 'ask' },
    })
    expect(pluginPermission(updated?.charter.capabilities, TODO)).toBeUndefined()
    expect(await host.refusal('updateAgent', { residentId, expectedRevision: 1, name: 'Late' }))
      .toMatchObject({ code: 'resident-profile/revision-conflict', details: { currentRevision: 2 } })
    expect(await host.refusal('updateAgent', { residentId, expectedRevision: 2 }))
      .toMatchObject({ code: 'gateway/bad-request' })
    await host.must('updateAgent', { residentId, expectedRevision: 2, model: 'mock/other' })
    expect(host.ctx.residents.get(ResidentId(residentId))?.charter.capabilities)
      .toMatchObject({ model: 'mock/other', pluginPermissions: { [MCP]: 'ask' } })
  })

  it('lets only one of two concurrent edits of the same revision commit', async () => {
    const host = await boot(await makeDisk())
    const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation())
    const results = await Promise.all(['A', 'B'].map(name =>
      host.call('updateAgent', { residentId, expectedRevision: 1, name })))
    expect(results.filter(result => result.ok)).toHaveLength(1)
    expect(host.ctx.residents.get(ResidentId(residentId))?.charterRevision).toBe(2)
  })

  it('keeps a disconnected plugin at its level but refuses to raise it', async () => {
    const host = await boot(await makeDisk())
    const { residentId } = await host.must<CreateAgentResult>('createAgent',
      host.creation({ pluginPermissions: { [MCP]: 'ask' } }))
    const spy = vi.spyOn(host.ctx.tools, 'attestedEffect').mockReturnValue(undefined)
    await host.must('updateAgent', { residentId, expectedRevision: 1, pluginPermissions: { [MCP]: 'ask' } })
    expect(await host.refusal('updateAgent', { residentId, expectedRevision: 2, pluginPermissions: { [MCP]: 'write' } }))
      .toMatchObject({ code: 'resident-profile/invalid-agent', details: { pluginId: MCP } })
    spy.mockRestore()
  })
})

describe('archive and restore', () => {
  async function granted() {
    const disk = await makeDisk()
    const host = await boot(disk)
    const { roleId } = await host.vacantRole()
    const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation({ roleId }))
    const id = ResidentId(residentId)
    await host.ctx.workforceCredentialGrants.install(id,
      { kind: 'human', principal: host.identity.owner.principalId, requestId: 'grant-1', at: new Date(1000) }, ['VAULT_API'])
    const resolve = async () => {
      const agent = await host.ctx.residents.openThread(id, TopicKey('main'))
      return await host.ctx.agents.withInitiator(agent, () => host.credentials.resolve(credentialRef('VAULT_API')))
    }
    // Organization assignments end strictly after they start.
    await host.clock.advance(1_000)
    return { disk, host, residentId, id, roleId, resolve }
  }

  it('revokes every access, ends roles, closes the budget account, and keeps the record', async () => {
    const { host, residentId, id, roleId, resolve } = await granted()
    expect(await host.admits(residentId)).toBe(true)
    expect(await resolve()).toMatchObject({ value: 'secret' })
    await expect(host.must('archiveAgent', { residentId })).resolves.toMatchObject({ residentId, status: 'archived' })
    expect(host.ctx.residents.get(id)).toMatchObject({ state: 'archived', name: 'Nova' })
    expect(await host.admits(residentId)).toBe(false)
    expect(host.ctx.workforceCredentialGrants.grantsFor(id).map(grant => 'revokedAt' in grant)).toEqual([true])
    expect(host.ctx.agentBus.isResidentRevoked(id)).toBe(true)
    expect(host.ctx.duties.isPaused(id)).toBe(true)
    expect(host.ctx.budget.accountFor({ kind: 'resident', ref: id })?.closed).toBe(true)
    expect(host.openAssignment(roleId)).toBeUndefined()
    const roster = await host.must<AgentRoster>('listRoster')
    expect(roster.agents[0]).toMatchObject({ status: 'archived', roles: [] })
    await expect(host.must('archiveAgent', { residentId })).resolves.toMatchObject({ status: 'archived' })
    expect(await host.refusal('updateAgent', { residentId, expectedRevision: 1, name: 'x' }))
      .toMatchObject({ code: 'resident-profile/lifecycle-conflict', details: { reason: 'archived' } })
  })

  it('restores identity and budget only: no credential, scope, or role returns', async () => {
    const { host, residentId, id, roleId, resolve } = await granted()
    await host.must('archiveAgent', { residentId })
    await expect(host.must('restoreAgent', { residentId })).resolves.toMatchObject({ residentId, status: 'active' })
    expect(await host.admits(residentId)).toBe(true)
    expect(await resolve()).toBeUndefined()
    expect(host.ctx.residents.get(id)?.charter.scopes).toEqual([])
    expect(host.openAssignment(roleId)).toBeUndefined()
    expect(host.ctx.agentBus.isResidentRevoked(id)).toBe(false)
    expect(host.ctx.duties.isPaused(id)).toBe(false)
    expect(host.ctx.budget.accountFor({ kind: 'resident', ref: id })?.closed).not.toBe(true)
    await expect(host.must('restoreAgent', { residentId })).resolves.toMatchObject({ status: 'active' })
  })

  it('leaves a half-archived agent refused after a failure and a restart, then finishes it', async () => {
    const { disk, host, residentId, id } = await granted()
    vi.spyOn(host.ctx.logger, 'error').mockImplementation(() => {})
    vi.spyOn(host.ctx.agentBus, 'revokeResident').mockRejectedValue(new Error('bus offline'))
    expect((await host.call('archiveAgent', { residentId })).ok).toBe(false)
    expect(host.ctx.residents.get(id)?.state).toBe('active')
    expect(await host.admits(residentId)).toBe(false)
    expect((await host.must<AgentRoster>('listRoster')).agents[0]).toMatchObject({ status: 'archiving', frozen: true })
    expect(await host.refusal('restoreAgent', { residentId }))
      .toMatchObject({ code: 'resident-profile/lifecycle-conflict', details: { reason: 'archive-incomplete' } })
    expect(await host.refusal('updateAgent', { residentId, expectedRevision: 1, name: 'x' }))
      .toMatchObject({ details: { reason: 'archive-incomplete' } })
    await stopHost(host.ctx)
    vi.restoreAllMocks()
    // The restarted Host resumes the archive under the stored human decision.
    const second = await boot(disk, { identity: host.identity, start: new Date('2026-11-09T09:00:00.000Z') })
    await vi.waitFor(() => { expect(second.ctx.residents.get(id)?.state).toBe('archived') })
    expect(second.ctx.agentBus.isResidentRevoked(id)).toBe(true)
    expect(await second.admits(residentId)).toBe(false)
  })

  it('finishes an unfinished archive when the owner repeats it', async () => {
    const { host, residentId, id } = await granted()
    const close = vi.spyOn(host.ctx.budget, 'closeAccount').mockRejectedValueOnce(new Error('ledger offline'))
    expect((await host.call('archiveAgent', { residentId })).ok).toBe(false)
    expect(await host.admits(residentId)).toBe(false)
    await host.must('archiveAgent', { residentId })
    expect(close).toHaveBeenCalledTimes(2)
    expect(host.ctx.residents.get(id)?.state).toBe('archived')
  })

  it('keeps a restore that failed refused until it is repeated, and lets an archive replace it', async () => {
    const { host, residentId, id } = await granted()
    await host.must('archiveAgent', { residentId })
    const bus = vi.spyOn(host.ctx.agentBus, 'restoreResident').mockRejectedValueOnce(new Error('bus offline'))
    expect((await host.call('restoreAgent', { residentId })).ok).toBe(false)
    expect(host.ctx.residents.get(id)?.state).toBe('active')
    expect(await host.admits(residentId)).toBe(false)
    expect((await host.must<AgentRoster>('listRoster')).agents[0]).toMatchObject({ status: 'restoring' })
    expect(await host.refusal('updateAgent', { residentId, expectedRevision: 1, name: 'x' }))
      .toMatchObject({ details: { reason: 'restore-incomplete' } })
    await host.must('restoreAgent', { residentId })
    expect(await host.admits(residentId)).toBe(true)
    await host.must('archiveAgent', { residentId })
    bus.mockRejectedValueOnce(new Error('bus offline'))
    expect((await host.call('restoreAgent', { residentId })).ok).toBe(false)
    await host.must('archiveAgent', { residentId })
    expect(host.ctx.residents.get(id)?.state).toBe('archived')
    expect(host.ctx.agentBus.isResidentRevoked(id)).toBe(true)
  })

  it('never revives an agent that Workforce refuses', async () => {
    const { host, residentId, id } = await granted()
    await host.must('archiveAgent', { residentId })
    const record = {
      residentId: id, state: 'archived' as const, kind: 'standing' as const, role: 'worker', circleId: CircleId('c'),
      requisitionId: 'req' as never, hiredAt: 0, since: 0, history: [],
    }
    vi.spyOn(host.ctx.workforce, 'record').mockReturnValue(record)
    expect(await host.refusal('restoreAgent', { residentId }))
      .toMatchObject({ code: 'resident-profile/lifecycle-conflict', details: { reason: 'workforce-refused' } })
    expect(host.ctx.residents.get(id)?.state).toBe('archived')
    vi.spyOn(host.ctx.workforce, 'record').mockReturnValue({ ...record, state: 'offboarding' })
    expect(await host.refusal('restoreAgent', { residentId })).toMatchObject({ code: 'resident-profile/lifecycle-conflict' })
  })

  it('finishes a stored offboarding by archiving under the fence its approval owns', async () => {
    const { host, residentId, id } = await granted()
    const record = {
      residentId: id, state: 'offboarding' as const, kind: 'standing' as const, role: 'worker', circleId: CircleId('c'),
      requisitionId: 'req' as never, hiredAt: 0, since: 0, history: [{
        kind: 'transition' as const, seq: 1, from: 'active' as const, to: 'offboarding' as const, at: 0,
        by: { kind: 'human' as const, principal: 'owner' }, approvalRequestId: 'offboarding-approval',
      }],
    }
    vi.spyOn(host.ctx.workforce, 'record').mockReturnValue(record)
    const fence = brandString<OffboardingFenceOwner>('offboarding-approval')
    await host.ctx.residentControls.fenceOffboarding(id, fence)
    await host.must('archiveAgent', { residentId })
    expect(host.ctx.residents.get(id)?.state).toBe('archived')
    expect(await host.admits(residentId)).toBe(false)
    // Restart reconciliation repeats this fence for the unchanged record.
    await expect(host.ctx.residentControls.fenceOffboarding(id, fence)).resolves.toBeUndefined()
    expect(await host.refusal('restoreAgent', { residentId }))
      .toMatchObject({ details: { reason: 'workforce-refused' } })
  })

  it('refuses to archive an offboarding record without a recorded human approval', async () => {
    const { host, residentId, id } = await granted()
    vi.spyOn(host.ctx.workforce, 'record').mockReturnValue({ state: 'offboarding', history: [] } as never)
    expect(await host.refusal('archiveAgent', { residentId }))
      .toMatchObject({ code: 'resident-profile/lifecycle-conflict', details: { reason: 'offboarding' } })
    expect(host.ctx.residents.get(id)?.state).toBe('active')
  })

  it('changes nothing when revocation is unavailable', async () => {
    const { host, residentId, id } = await granted()
    await host.workforce.dispose()
    expect(await host.refusal('archiveAgent', { residentId }))
      .toMatchObject({ code: 'resident-profile/agent-unavailable', details: { capability: 'revocation' } })
    expect(host.ctx.residentControls.isResidentFrozen(id)).toBe(false)
    expect(host.ctx.residents.get(id)?.state).toBe('active')
  })

  it('stores no journal row for an agent that was restored', async () => {
    const { host, residentId } = await granted()
    await host.must('archiveAgent', { residentId })
    await host.must('restoreAgent', { residentId })
    const journal = host.ctx.storageDomain.get(agentJournalDomainSpec.name)
    expect([...journal!.table('lifecycles').entries()]).toEqual([])
  })
})

describe('agents as task assignees', () => {
  const taskIn = async (host: Awaited<ReturnType<typeof boot>>, title: string) => (await host.ctx.spaceRegistry.createPage({
    spaceId: host.identity.spaceId, title, kind: 'task', bodyKind: 'prose', mediaType: 'text/markdown', text: '',
    actorId: host.identity.owner.principalId,
  })).page.id

  it('assigns a created agent, stops new assignment once archived, keeps history, and resumes after restore', async () => {
    const host = await boot(await makeDisk())
    const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation())
    const { spaceId, owner } = host.identity
    const registry = host.ctx.spaceRegistry
    const listed = () => registry.snapshot(spaceId, owner.principalId).directoryAgents
    expect(listed()).toEqual([expect.objectContaining({ id: residentId, name: 'Nova', status: 'active' })])
    expect(registry.listAgents(spaceId)).toEqual([])
    const held = await taskIn(host, 'Earlier work')
    await registry.assignTask(held, 1, residentId, owner.principalId)
    expect(registry.listMembers(spaceId).some(row => row.principalId === residentId)).toBe(false)
    expect(host.ctx.residents.get(ResidentId(residentId))?.charter.scopes).toEqual([])

    await host.tick()
    await host.must('archiveAgent', { residentId })
    const next = await taskIn(host, 'Later work')
    await expect(registry.assignTask(next, 1, residentId, owner.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.getPage(held)?.assigneeAgentId).toBe(residentId)
    expect(listed()).toEqual([expect.objectContaining({ id: residentId, name: 'Nova', status: 'archived' })])

    await host.tick()
    await host.must('restoreAgent', { residentId })
    await expect(registry.assignTask(next, 1, residentId, owner.principalId))
      .resolves.toMatchObject({ ownerPrincipalId: residentId })
  })

  it('refuses an agent while its creation is unfinished and an agent of another Space', async () => {
    const host = await boot(await makeDisk())
    const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation())
    const registry = host.ctx.spaceRegistry
    const other = await registry.createSpace('Elsewhere')
    const outsider = await registry.inviteMember(other.id, null, 'Otto', 'owner', 'password-otto')
    const { page } = await registry.createPage({ spaceId: other.id, title: 'Their work', kind: 'task', bodyKind: 'prose',
      mediaType: 'text/markdown', text: '', actorId: outsider.principalId })
    await expect(registry.assignTask(page.id, 1, residentId, outsider.principalId))
      .rejects.toMatchObject({ code: 'page/forbidden' })
    expect(registry.snapshot(other.id, outsider.principalId).directoryAgents).toEqual([])

    vi.spyOn(host.ctx.budget, 'createAccount').mockRejectedValueOnce(new Error('ledger offline'))
    expect((await host.call('createAgent', host.creation({ requestId: 'create-2', name: 'Pending' }))).ok).toBe(false)
    const unfinished = registry.snapshot(host.identity.spaceId, host.identity.owner.principalId).directoryAgents
      ?.find(agent => agent.name === 'Pending')
    expect(unfinished?.status).toBe('paused')
    const mine = await taskIn(host, 'Local work')
    await expect(registry.assignTask(mine, 1, unfinished?.id ?? '', host.identity.owner.principalId))
      .rejects.toMatchObject({ code: 'page/forbidden' })
  })
})

describe('agents as task executors', () => {
  it('opens one dedicated resident Session per run, usable by Space, and refuses it once the agent is paused', async () => {
    const host = await boot(await makeDisk())
    const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation())
    const { spaceId, owner } = host.identity
    const registry = host.ctx.spaceRegistry
    const listed = () => registry.snapshot(spaceId, owner.principalId).directoryAgents?.[0]
    const runs = registry.directoryRunHost(spaceId, residentId)!
    expect(listed()).toMatchObject({ status: 'active', runnable: true })
    const session = SessionId(await runs.openSession(residentId, 'run-1'))
    expect(session).toMatch(/^resident-/)
    expect(await runs.openSession(residentId, 'run-1')).toBe(session)
    expect(await runs.openSession(residentId, 'run-2')).not.toBe(session)
    expect(host.ctx.agents.get(session)).toBeDefined()
    expect(host.ctx.sessions.checkUse(session, 'open')).toBeUndefined()
    await host.must('setPaused', { residentId, paused: true })
    expect(listed()).toMatchObject({ status: 'paused', runnable: false })
    await expect(runs.openSession(residentId, 'run-3')).rejects.toThrow()
  })
})

describe('capability-to-plugin mapping', () => {
  it('expands capability aliases to attested @moonweaveai/orsus-tool-* plugin IDs and maps them back', () => {
    const catalog: PluginCatalog = {
      presetId: 'resident',
      plugins: [
        { id: '@moonweaveai/orsus-tool-fs', kind: 'preset', label: 'Files', readTools: [], writeTools: [], risky: false, dataDestinations: [], permissions: ['read', 'ask', 'write'] },
        { id: '@moonweaveai/orsus-tool-fs-search', kind: 'preset', label: 'Search', readTools: [], writeTools: [], risky: false, dataDestinations: [], permissions: ['read', 'ask', 'write'] },
        { id: '@moonweaveai/orsus-tool-bash', kind: 'preset', label: 'Shell', readTools: [], writeTools: [], risky: false, dataDestinations: [], permissions: ['read', 'ask', 'write'] },
        { id: '@moonweaveai/orsus-tool-web', kind: 'preset', label: 'Web', readTools: [], writeTools: [], risky: false, dataDestinations: [], permissions: ['read', 'ask', 'write'] },
      ],
      unavailable: [],
      presets: [],
    }
    expect(expandCapabilityPermissions({ files: 'write', shell: 'ask', web: 'read' }, catalog)).toEqual({
      '@moonweaveai/orsus-tool-fs': 'write',
      '@moonweaveai/orsus-tool-fs-search': 'write',
      '@moonweaveai/orsus-tool-bash': 'ask',
      '@moonweaveai/orsus-tool-web': 'read',
    })
    expect(capabilityOfPlugin('@moonweaveai/orsus-tool-fs')).toBe('files')
    expect(capabilityOfPlugin('@moonweaveai/orsus-tool-bash')).toBe('shell')
    expect(capabilityOfPlugin('@moonweaveai/orsus-tool-web')).toBe('web')
    expect(capabilityOfPlugin('@moonweaveai/orsus-experimental-workspace-domain')).toBe('content')
    expect(capabilityOfPlugin('unknown-plugin')).toBeUndefined()
    for (const pluginId of [
      '@moonweaveai/orsus-feed-collector',
      '@moonweaveai/orsus-tool-schedule',
      '@moonweaveai/orsus-tool-subagent',
      '@moonweaveai/orsus-tool-subagent-control',
      '@moonweaveai/orsus-tool-jobs',
      '@moonweaveai/orsus-tool-goal',
      '@moonweaveai/orsus-tool-present',
      '@moonweaveai/orsus-tool-working-directory',
      '@moonweaveai/orsus-mcp-resources',
      '@moonweaveai/orsus-experimental-workspace-domain',
    ]) {
      expect(KNOWN_AGENT_CAPABILITY_PLUGINS.has(pluginId)).toBe(true)
    }
  })

  it('allows granting a configured mcp:<serverName> connector even when not yet connected in the tool catalog', async () => {
    const host = await boot(await makeDisk())
    vi.spyOn(host.ctx.loader, 'entries').mockImplementation(function* () {
      yield { disabled: false, options: { name: '@moonweaveai/orsus-mcp-client', config: { serverName: 'linear' } } } as never
    })
    const created = await host.must<CreateAgentResult>('createAgent', host.creation({
      pluginPermissions: { [TODO]: 'write', 'mcp:linear': 'read' },
    }))
    const resident = host.ctx.residents.get(ResidentId(created.residentId))
    expect(resident?.charter.capabilities?.pluginPermissions).toMatchObject({ [TODO]: 'write', 'mcp:linear': 'read' })
    expect(resident?.charter.capabilities?.mcpServers).toEqual(['linear'])
  })

  it('accepts flexible grant levels, installed non-UI skill bundles, and preserves charter skills across updateAgent', async () => {
    const host = await boot(await makeDisk())
    host.ctx.provide('pluginManager' as never, {
      listBundles: () => [
        {
          name: '@moonweaveai/orsus-experimental-pack-design',
          installed: true,
          enabled: true,
          rows: [{ rowId: 'design-skills', moduleName: '@moonweaveai/orsus-experimental-pack-design' }],
        },
        {
          name: '@moonweaveai/orsus-experimental-cot-translation-bundle',
          installed: true,
          enabled: true,
          rows: [{ rowId: 'cot-ui', moduleName: '@moonweaveai/orsus-experimental-client-ui-cot-translation' }],
        },
      ],
    } as never)

    const created = await host.must<CreateAgentResult>('createAgent', host.creation({
      pluginPermissions: {
        [TODO]: 'read',
        '@moonweaveai/orsus-experimental-pack-design': 'write',
      },
    }))
    expect(host.ctx.residents.get(ResidentId(created.residentId))?.charter.capabilities?.pluginPermissions).toEqual({
      [TODO]: 'read',
      '@moonweaveai/orsus-experimental-pack-design': 'write',
    })

    expect(await host.refusal('createAgent', host.creation({
      requestId: 'req-ui-only',
      pluginPermissions: { '@moonweaveai/orsus-experimental-cot-translation-bundle': 'write' },
    }))).toMatchObject({ code: 'resident-profile/invalid-agent' })

    const before = host.ctx.residents.get(ResidentId(created.residentId))!
    const management = host.ctx.agentManagement
    if (management.amendCharter === undefined) throw new Error('expected agentManagement.amendCharter')
    await management.amendCharter(
      { spaceId: host.identity.spaceId, principalId: host.identity.owner.principalId },
      before.id,
      before.charterRevision,
      { capabilities: { ...before.charter.capabilities!, skills: ['deploy-check', 'incident-runbook'] } },
    )
    const afterSeed = host.ctx.residents.get(ResidentId(created.residentId))!
    await host.must('updateAgent', {
      residentId: created.residentId,
      expectedRevision: afterSeed.charterRevision,
      name: 'Renamed Analyst',
      systemPrompt: 'Updated instructions.',
    })
    expect(host.ctx.residents.get(ResidentId(created.residentId))?.charter.capabilities?.skills).toEqual([
      'deploy-check',
      'incident-runbook',
    ])
  })
})
