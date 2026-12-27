/**
 * Agent lifecycle for agent callers, composed with the real resident, Space, Inbox, organization, messaging, duty,
 * budget, and Workforce enforcement.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId, pluginPermission } from '@moonweaveai/orsus-experimental-resident'
import { charterDraft } from '../../resident/tests/harness.ts'
import { makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { SessionId } from '@moonweaveai/orsus-session'
import type { AgentActivity, AgentAssignment, AgentRoster, CreateAgentResult, PluginCatalog } from '../src/types.ts'
import { boot, MCP, MEMORY, TODO } from './lifecycle-harness.ts'

vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

const child = (overrides: Record<string, unknown> = {}) => ({
  requestId: 'child-1', name: 'Child', model: 'mock/mock', systemPrompt: 'Help the parent.',
  pluginPermissions: { [TODO]: 'ask' as const, [MEMORY]: 'read' as const }, ...overrides,
})

async function creator(autonomy: 'full' | 'ask-for-sensitive' | 'no-workforce' = 'full') {
  const host = await boot(await makeDisk(), {
    controller: autonomy === 'no-workforce'
      ? { agentDefaults: { autonomy: { read: 4, 'write-domain': 4, task: 4, 'message-agent': 4, 'message-human': 2, 'external-send': 2, 'merge-deploy': 2, spend: 0, workforce: 0 } } }
      : { agentDefaults: { autonomy } },
  })
  const parent = await host.must<CreateAgentResult>('createAgent', host.creation({ requestId: 'parent' }))
  return { host, parent: ResidentId(parent.residentId), lifecycle: host.ctx.agentLifecycle }
}

describe('agent origin', () => {
  it('creates inside the creator grants and records a brief to the owner instead of a decision', async () => {
    const { host, parent, lifecycle } = await creator()
    const created = await lifecycle.create(parent, child())
    const resident = host.ctx.residents.get(ResidentId(created.residentId))
    expect(pluginPermission(resident?.charter.capabilities, TODO)).toBe('ask')
    expect(resident?.charter.autonomy.workforce).toBe(4)
    const owner = host.identity.owner.principalId
    const { items } = host.ctx.humanInbox.list(owner, 'resident-lifecycle', { limit: 20 })
    const brief = items.find(item => item.basis.trigger === `resident:create:${created.residentId}`)
    expect(brief).toMatchObject({ kind: 'brief', from: { kind: 'agent', resident: parent }, to: [owner], state: 'open' })
    expect(await host.admits(created.residentId)).toBe(true)
    expect(await lifecycle.create(parent, child())).toEqual(created)
  })

  it.each([
    ['a plugin the creator lacks', { [MCP]: 'ask' }],
    ['a higher level than the creator holds', { [MEMORY]: 'write' }],
  ])('refuses %s and writes nothing', async (_label, pluginPermissions) => {
    const { host, parent, lifecycle } = await creator()
    await expect(lifecycle.create(parent, child({ pluginPermissions })))
      .rejects.toMatchObject({ code: 'resident-profile/invalid-agent', details: { field: 'pluginPermissions' } })
    expect(host.ctx.residents.list()).toHaveLength(1)
  })

  it('refuses a creator without workforce autonomy, an archived creator, and a frozen creator', async () => {
    const none = await creator('no-workforce')
    await expect(none.lifecycle.create(none.parent, child())).rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    const { host, parent, lifecycle } = await creator('ask-for-sensitive')
    await expect(lifecycle.create(parent, child())).resolves.toMatchObject({ revision: 1 })
    vi.spyOn(host.ctx.residentControls, 'isResidentFrozen').mockReturnValue(true)
    await expect(lifecycle.create(parent, child({ requestId: 'child-2' })))
      .rejects.toMatchObject({ code: 'resident-profile/forbidden', details: { reason: expect.stringContaining('frozen') as string } })
    vi.restoreAllMocks()
    await host.must('archiveAgent', { residentId: parent })
    await expect(lifecycle.create(parent, child({ requestId: 'child-3' })))
      .rejects.toMatchObject({ code: 'resident-profile/forbidden' })
  })

  it('configures within the creator grants and refuses to exceed them', async () => {
    const { host, parent, lifecycle } = await creator()
    const created = await lifecycle.create(parent, child())
    await expect(lifecycle.configure(parent, {
      residentId: created.residentId, expectedRevision: created.revision, name: 'Renamed',
      pluginPermissions: { [TODO]: 'write', [MEMORY]: 'read' },
    })).resolves.toEqual({ residentId: created.residentId, revision: 2 })
    expect(host.ctx.residents.get(ResidentId(created.residentId))?.name).toBe('Renamed')
    await expect(lifecycle.configure(parent, {
      residentId: created.residentId, expectedRevision: 2, pluginPermissions: { [MCP]: 'ask' },
    })).rejects.toMatchObject({ code: 'resident-profile/invalid-agent' })
    await expect(lifecycle.configure(parent, { residentId: 'nobody', expectedRevision: 1, name: 'X' }))
      .rejects.toMatchObject({ code: 'resident-profile/not-found' })
    await expect(lifecycle.configure(parent, { residentId: created.residentId, expectedRevision: 2, name: ' Plain ' }))
      .resolves.toMatchObject({ revision: 3 })
    expect(host.ctx.residents.get(ResidentId(created.residentId))?.name).toBe('Plain')
  })

  it('retires another agent with a revoked list and restores it with a re-grant list, but never itself', async () => {
    const { host, parent, lifecycle } = await creator()
    const created = await lifecycle.create(parent, child())
    const { roleId } = await host.vacantRole()
    await host.ctx.org.assignVacant(roleId, { kind: 'agent', resident: ResidentId(created.residentId) })
    await host.clock.advance(1_000)
    await expect(lifecycle.retire(parent, parent)).rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    const retired = await lifecycle.retire(parent, created.residentId)
    expect(retired).toMatchObject({ residentId: created.residentId, status: 'archived' })
    expect(retired.revoked.map(item => [item.kind, item.outcome])).toEqual(expect.arrayContaining([
      ['budget', 'revoked'], ['roles', 'revoked'],
      ['objectives', 'unavailable'], ['schedules', 'unavailable'], ['automations', 'unavailable'], ['chat', 'unavailable'],
      ['allowances', 'unavailable'],
    ]))
    await expect(lifecycle.retire(parent, created.residentId)).resolves.toMatchObject({ revoked: [] })
    const restored = await lifecycle.restore(parent, created.residentId)
    expect(restored).toMatchObject({ status: 'active' })
    expect(restored.regrant).toEqual(expect.arrayContaining([
      { kind: 'scopes', action: 'grant-again' }, { kind: 'roles', action: 'grant-again', count: 1 },
    ]))
    await expect(lifecycle.restore(parent, created.residentId)).resolves.toMatchObject({ status: 'active' })
  })

  it('refuses to change an agent that holds more than the acting agent', async () => {
    const { host, parent, lifecycle } = await creator()
    const strong = await host.must<CreateAgentResult>('createAgent', host.creation({
      requestId: 'strong', pluginPermissions: { [MCP]: 'write', [TODO]: 'write' },
    }))
    for (const operation of [
      lifecycle.configure(parent, { residentId: strong.residentId, expectedRevision: 1, name: 'X' }),
      lifecycle.retire(parent, strong.residentId),
    ]) await expect(operation).rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    await host.must('archiveAgent', { residentId: strong.residentId })
    await expect(lifecycle.restore(parent, strong.residentId)).rejects.toMatchObject({ code: 'resident-profile/forbidden' })
  })

  it('treats an agent stored without a configuration as holding nothing', async () => {
    const { host, lifecycle } = await creator()
    host.ctx.residents.registerCharterResolver({
      verifyApproval: approval => approval.principal === 'legacy' ? 'accepted' : undefined,
      hasScope: () => true, hasSkill: () => true, hasHuman: () => true,
    })
    const provision = async (name: string, workforce: 0 | 3) => {
      const { page } = await host.ctx.spaceRegistry.createPage({
        spaceId: host.identity.spaceId, title: name, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
      })
      const base = charterDraft({
        presetId: 'resident', personaPage: { spaceId: host.identity.spaceId, pageId: page.id }, duties: [], domains: [],
        escalation: [{ kind: 'human', principal: host.identity.owner.principalId }], budget: { dailyTokenLimit: 10 },
      })
      const approval = { kind: 'human' as const, principal: 'legacy', requestId: `legacy-${name}`, at: new Date(1_000) }
      return (await host.ctx.residents.provision({ name, charter: { ...base, autonomy: { ...base.autonomy, workforce } } }, approval)).id
    }
    const legacyCreator = await provision('Legacy creator', 3)
    const legacyTarget = await provision('Legacy target', 0)
    await expect(lifecycle.create(legacyCreator, child())).rejects.toMatchObject({ code: 'resident-profile/invalid-agent' })
    await expect(lifecycle.create(legacyCreator, child({ pluginPermissions: {} }))).resolves.toMatchObject({ revision: 1 })
    await expect(lifecycle.configure(legacyCreator, {
      residentId: legacyTarget, expectedRevision: 1, name: 'Legacy',
      model: 'mock/mock', systemPrompt: 'Help.', pluginPermissions: {},
    })).resolves.toMatchObject({ revision: 2 })
  })

  it('accounts to the bound organization owner when one is bound', async () => {
    const { host, parent, lifecycle } = await creator()
    const owner = host.identity.owner.principalId
    host.ctx.provide('localOrganizationSpace', { readOwner: () => ({ spaceId: host.identity.spaceId, principalId: owner }) } as never)
    const created = await lifecycle.create(parent, child())
    const { items } = host.ctx.humanInbox.list(owner, 'resident-lifecycle', { limit: 20 })
    expect(items.some(item => item.basis.trigger === `resident:create:${created.residentId}`)).toBe(true)
  })

  it('refuses an organization without an owner', async () => {
    const { host, parent, lifecycle } = await creator()
    vi.spyOn(host.ctx.spaceRegistry, 'listMembers').mockReturnValue([])
    await expect(lifecycle.create(parent, child())).rejects.toMatchObject({ code: 'resident-profile/forbidden' })
  })

  it('validates the same fields as the Remote requests', async () => {
    const { parent, lifecycle } = await creator()
    await expect(lifecycle.create(parent, { ...child(), roleId: 'role' } as never))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(lifecycle.create(parent, child({ name: ' ' }))).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(lifecycle.configure(parent, { residentId: 'x', expectedRevision: 0, name: 'n' }))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
  })
})

describe('admin authority', () => {
  it('lets an admin manage agents and their approvals, and keeps members out', async () => {
    const host = await boot(await makeDisk())
    await host.ctx.spaceRegistry.setMember(host.identity.spaceId, host.identity.member.principalId, 'admin')
    const created = await host.must<CreateAgentResult>('createAgent', host.creation(), 'member')
    await expect(host.must('updateAgent', { residentId: created.residentId, expectedRevision: 1, name: 'Admin edit' }, 'member'))
      .resolves.toMatchObject({ revision: 2 })
    await expect(host.must('archiveAgent', { residentId: created.residentId }, 'member')).resolves.toMatchObject({ status: 'archived' })
    await host.ctx.spaceRegistry.setMember(host.identity.spaceId, host.identity.member.principalId, 'member')
    expect(await host.refusal('restoreAgent', { residentId: created.residentId }, 'member'))
      .toMatchObject({ code: 'resident-profile/forbidden' })
  })

  it('accepts an admin only in the organization Space and an owner only when bound', async () => {
    const host = await boot(await makeDisk())
    await host.ctx.spaceRegistry.setMember(host.identity.spaceId, host.identity.member.principalId, 'admin')
    const bound = { spaceId: host.identity.spaceId, principalId: host.identity.owner.principalId }
    const binding = { owner: bound }
    host.ctx.provide('localOrganizationSpace', { readOwner: () => binding.owner } as never)
    await expect(host.must<CreateAgentResult>('createAgent', host.creation(), 'member')).resolves.toBeDefined()
    binding.owner = { ...bound, spaceId: 'elsewhere' }
    expect(await host.refusal('createAgent', host.creation({ requestId: 'two' }), 'member'))
      .toMatchObject({ code: 'resident-profile/forbidden' })
  })
})

describe('catalog, presets, activity, and assignment', () => {
  it('describes risk, destinations, and per-plugin presets', async () => {
    const host = await boot(await makeDisk())
    const catalog = await host.must<PluginCatalog>('pluginCatalog')
    const byId = Object.fromEntries(catalog.plugins.map(plugin => [plugin.id, plugin]))
    expect(byId[MEMORY]).toMatchObject({ risky: true, dataDestinations: [] })
    expect(byId[MCP]).toMatchObject({ risky: true, dataDestinations: [{ en: 'MCP server github' }] })
    expect(Object.fromEntries(catalog.presets.map(preset => [preset.id, preset.permissions]))).toEqual({
      'careful': { [MEMORY]: 'read' },
      'balanced': { [MEMORY]: 'ask', [TODO]: 'ask', [MCP]: 'ask' },
      'hands-off': { [MEMORY]: 'write', [TODO]: 'write', [MCP]: 'write' },
    })
  })

  it('reads and writes one plugin assignment, with a revision check', async () => {
    const host = await boot(await makeDisk())
    const created = await host.must<CreateAgentResult>('createAgent', host.creation())
    const read = await host.must<AgentAssignment>('getAssignment', { residentId: created.residentId }, 'member')
    expect(read).toEqual({ residentId: created.residentId, revision: 1, pluginPermissions: { [TODO]: 'write', [MEMORY]: 'read' } })
    await expect(host.must('setAssignment', {
      residentId: created.residentId, expectedRevision: 1, pluginPermissions: { [TODO]: 'ask', [MCP]: 'write' },
    })).resolves.toEqual({ residentId: created.residentId, revision: 2 })
    expect((await host.must<AgentAssignment>('getAssignment', { residentId: created.residentId })).pluginPermissions)
      .toEqual({ [TODO]: 'ask', [MCP]: 'write' })
    expect(await host.refusal('setAssignment', {
      residentId: created.residentId, expectedRevision: 1, pluginPermissions: {},
    })).toMatchObject({ code: 'resident-profile/revision-conflict' })
  })

  it('projects idle, working, paused, refused, and archived agents without changing them', async () => {
    const host = await boot(await makeDisk())
    const created = await host.must<CreateAgentResult>('createAgent', host.creation())
    const id = created.residentId
    const state = async () => (await host.must<readonly AgentActivity[]>('agentActivity', undefined, 'member'))[0]
    expect(await state()).toEqual({ residentId: id, state: 'idle' })
    const agent = await host.ctx.residents.openThread(ResidentId(id), 'work' as never)
    const task = await host.ctx.spaceRegistry.createPage({
      requestId: 'task-1', actorId: host.identity.owner.principalId, spaceId: host.identity.spaceId,
      title: 'Write report', kind: 'task', bodyKind: 'prose', mediaType: 'text/markdown', text: '',
    })
    vi.spyOn(host.ctx.spaceRegistry, 'snapshot').mockReturnValue({
      pages: [{ id: task.page.id, kind: 'task', lifecycle: 'active', title: 'Write report' }],
      runs: [
        { id: 'run-0', taskPageId: task.page.id, sessionId: null, phase: 'running', startedAt: new Date(1).toISOString() },
        { id: 'run-1', taskPageId: task.page.id, sessionId: agent.session.id, phase: 'running', startedAt: new Date(2).toISOString() },
        { id: 'run-2', taskPageId: task.page.id, sessionId: agent.session.id, phase: 'failed', startedAt: new Date(3).toISOString() },
        { id: 'run-3', taskPageId: 'missing', sessionId: agent.session.id, phase: 'running', startedAt: new Date(4).toISOString() },
      ],
    } as never)
    // A stored run alone says nothing about now; the agent's own turn does.
    expect(await state()).toEqual({ residentId: id, state: 'idle' })
    vi.spyOn(agent, 'status', 'get').mockReturnValue('running')
    await host.ctx.parallel('agent/status', { agent, status: 'running' } as never)
    expect(await state()).toMatchObject({ residentId: id, state: 'working', task: { runId: 'run-1', taskId: task.page.id, title: 'Write report' } })
    vi.restoreAllMocks()
    await host.must('setPaused', { residentId: id, paused: true })
    expect(await state()).toEqual({ residentId: id, state: 'paused' })
    vi.spyOn(host.ctx.residentControls, 'isResidentFrozen').mockReturnValue(true)
    expect(await state()).toEqual({ residentId: id, state: 'refused' })
    vi.restoreAllMocks()
    await host.must('archiveAgent', { residentId: id })
    expect(await state()).toEqual({ residentId: id, state: 'archived' })
    expect(host.ctx.residents.get(ResidentId(id))?.state).toBe('archived')
    expect(SessionId(String(agent.session.id))).toBeDefined()
    expect((await host.must<AgentRoster>('listRoster')).agents).toHaveLength(1)
  })
})
