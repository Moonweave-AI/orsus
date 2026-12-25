/** Plugin permissions, optional roles, rename, skill admission, and thread pause through the real resident service. */

import { describe, expect, it, vi } from 'vitest'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import {
  CharterApprovalRejected, CharterApprovalRequired, CharterRevisionConflict, residentIdentityFields,
  pluginPermission, resolvePluginPermissions, ResidentAdmissionDenied, ResidentArchived, ResidentId, ResidentInputInvalid, ResidentNotFound,
  selectedPluginIds, SKILL_PLUGIN_ID, TopicKey,
} from '../src/index.ts'
import type { AgentCapabilityConfig, CharterDraft, ResidentChange } from '../src/index.ts'
import { approval, boot, charterDraft, makeRoot, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, prompt, stopHost, threadsOf } from './threads-fixtures.ts'

const capabilities: AgentCapabilityConfig = {
  model: 'mock/mock', systemPrompt: '', skills: [], mcpServers: ['library'], plugins: ['@moonweaveai/orsus-tool-todo'],
}

function rolelessCharter(): CharterDraft {
  const { role: _role, ...draft } = charterDraft()
  return draft
}

describe('plugin permissions', () => {
  it('reads every plugin without a stored map, and only the listed plugins with one', () => {
    expect(selectedPluginIds({ plugins: ['a', 'a'], mcpServers: ['b'] })).toEqual(['a', 'mcp:b'])
    expect(resolvePluginPermissions(capabilities))
      .toEqual({ '@moonweaveai/orsus-tool-todo': 'read', 'mcp:library': 'read' })
    const stored = { ...capabilities, pluginPermissions: { 'mcp:library': 'write' as const } }
    expect(resolvePluginPermissions(stored)).toEqual({ 'mcp:library': 'write' })
    expect(pluginPermission(stored, '@moonweaveai/orsus-tool-todo')).toBeUndefined()
    expect(pluginPermission(stored, 'constructor')).toBeUndefined()
    expect(pluginPermission(undefined, 'anything')).toBe('read')
    expect(pluginPermission(capabilities, 'anything')).toBe('read')
  })

  it('stores a permission map, requires approval to change it, and refuses unknown ids and levels', async () => {
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(
      provisionRequest('Ada', { charter: charterDraft({ capabilities }) }), approval,
    )
    expect(resident.charter.capabilities).toEqual(capabilities)
    const raised = { ...capabilities, pluginPermissions: { 'mcp:library': 'ask' as const } }
    await expect(ctx.residents.amendCharter(resident.id, { capabilities: raised }, 1))
      .rejects.toBeInstanceOf(CharterApprovalRequired)
    const unknown = { ...capabilities, pluginPermissions: { 'mcp:other': 'write' as const } }
    await expect(ctx.residents.amendCharter(resident.id, { capabilities: unknown }, 1, approval)).rejects.toMatchObject({
      code: 'input-invalid',
      issues: [{ path: 'capabilities.pluginPermissions.mcp:other', message: expect.stringContaining('not a selected plugin') as string }],
    })
    await expect(ctx.residents.provision(provisionRequest('Bob', { charter: charterDraft({
      capabilities: { ...capabilities, pluginPermissions: { 'mcp:library': 'admin' as 'write' } },
    }) }), approval)).rejects.toBeInstanceOf(ResidentInputInvalid)
    expect(ctx.residents.get(resident.id)?.charterRevision).toBe(1)
    const amended = await ctx.residents.amendCharter(resident.id, { capabilities: raised }, 1, approval)
    expect(amended.charter.capabilities).toEqual(raised)
  })
})

describe('optional role', () => {
  it('provisions and reloads a resident whose charter names no role', async () => {
    const root = await makeRoot()
    const first = await boot(root)
    const resident = await first.ctx.residents.provision(provisionRequest('Ada', { charter: rolelessCharter() }), approval)
    expect(resident.charter).not.toHaveProperty('role')
    await first.ctx.fiber.dispose()
    expect((await boot(root)).ctx.residents.get(resident.id)).toEqual(resident)
  })

  it('describes zero, one, or several role titles', async () => {
    const { ctx } = await boot(await makeRoot())
    const roleless = await ctx.residents.provision(provisionRequest('Ada', { charter: rolelessCharter() }), approval)
    const assigned = await ctx.residents.provision(provisionRequest('Bob'), approval)
    expect(residentIdentityFields(roleless)).not.toHaveProperty('roleTitle')
    expect(residentIdentityFields(roleless)).not.toHaveProperty('roleTitles')
    expect(residentIdentityFields(assigned)).toMatchObject({ roleTitle: 'Research analyst' })
    expect(residentIdentityFields(assigned, [])).not.toHaveProperty('roleTitle')
    expect(residentIdentityFields(roleless, ['Editor'])).toMatchObject({ roleTitle: 'Editor' })
    const several = residentIdentityFields(assigned, ['Editor', 'Reviewer'])
    expect(several).toMatchObject({ roleTitles: ['Editor', 'Reviewer'] })
    expect(several).not.toHaveProperty('roleTitle')
  })

  it('logs the role titles of the first source that answers, else the charter role', async () => {
    const host = await bootHost(await makeDisk(), { script: Array.from({ length: 4 }, () => textResponse('done')) })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada', { charter: rolelessCharter() }), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('main'))
    const identity = async (text: string): Promise<string> => {
      await prompt(host.ctx, agent.id, text)
      const event = agent.session.snapshotEvents()
        .findLast(item => item.type === 'user/message' && item.data.source.kind === 'runtime-context')
      return JSON.stringify(event?.type === 'user/message' ? event.data.content : undefined)
    }
    expect(await identity('No source.')).toContain('Roles: []')
    let titles: readonly string[] | undefined = ['Editor', 'Reviewer']
    const removeSilent = host.ctx.residents.registerRoleTitles(() => undefined)
    const remove = host.ctx.residents.registerRoleTitles(resident => resident === id ? titles : undefined)
    expect(await identity('Two roles.')).toContain(String.raw`Roles: [\"Editor\",\"Reviewer\"]`)
    titles = ['Editor']
    expect(await identity('One role.')).toContain(String.raw`Role: \"Editor\"`)
    remove()
    remove()
    removeSilent()
    expect(await identity('Removed.')).toContain('Roles: []')
  })
})

describe('rename', () => {
  it('advances the revision, records the approval, reports the change, and survives a reload', async () => {
    const root = await makeRoot()
    const first = await boot(root)
    const resident = await first.ctx.residents.provision(provisionRequest('Ada'), approval)
    const changes: ResidentChange[] = []
    first.ctx.residents.onChange((change) => { changes.push(change) })
    const renamed = await first.ctx.residents.rename(resident.id, '  Grace ', 1, approval)
    expect(renamed).toMatchObject({ name: 'Grace', charterRevision: 2, charter: { revision: 2 } })
    expect({ ...renamed.charter, revision: 1 }).toEqual(resident.charter)
    expect(changes).toEqual([{ kind: 'charter-amended', resident: renamed, previous: resident.charter }])
    await first.ctx.fiber.dispose()
    const second = await boot(root)
    expect(second.ctx.residents.get(resident.id)).toEqual(renamed)
    await expect(second.ctx.residents.rename(resident.id, 'Hopper', 2)).resolves.toMatchObject({ name: 'Hopper' })
  })

  it('lets only one writer of a revision win and refuses blank, rejected, archived, and unknown targets', async () => {
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const [won, lost] = await Promise.allSettled([
      ctx.residents.rename(resident.id, 'Grace', 1), ctx.residents.rename(resident.id, 'Hopper', 1),
    ])
    expect(won).toMatchObject({ status: 'fulfilled', value: { name: 'Grace' } })
    expect(lost.status === 'rejected' && lost.reason).toBeInstanceOf(CharterRevisionConflict)
    await expect(ctx.residents.rename(resident.id, '   ', 2)).rejects.toBeInstanceOf(ResidentInputInvalid)
    const reject = ctx.residents.registerCharterResolver({ verifyApproval: () => 'not-an-editor' })
    await expect(ctx.residents.rename(resident.id, 'Hopper', 2, approval)).rejects.toBeInstanceOf(CharterApprovalRejected)
    reject()
    await expect(ctx.residents.rename(ResidentId('missing'), 'Hopper', 1)).rejects.toBeInstanceOf(ResidentNotFound)
    expect(ctx.residents.get(resident.id)).toMatchObject({ name: 'Grace', charterRevision: 2 })
    await ctx.residents.archive(resident.id, approval)
    await expect(ctx.residents.rename(resident.id, 'Hopper', 2)).rejects.toBeInstanceOf(ResidentArchived)
  })
})

describe('skill admission', () => {
  const stored = { ...capabilities, mcpServers: [], plugins: [SKILL_PLUGIN_ID] }

  it.each<[string, AgentCapabilityConfig | undefined, boolean, boolean]>([
    ['no capability selection', undefined, true, true],
    ['an empty list stored without permissions', stored, false, false],
    ['an empty list with a permission for another plugin only', {
      ...stored, plugins: [SKILL_PLUGIN_ID, 'other'], pluginPermissions: { other: 'write' },
    }, false, false],
    ['an empty list with the skill plugin enabled', { ...stored, pluginPermissions: { [SKILL_PLUGIN_ID]: 'read' } }, true, true],
    ['a named list with the skill plugin enabled', {
      ...stored, skills: ['review'], pluginPermissions: { [SKILL_PLUGIN_ID]: 'read' },
    }, true, false],
  ])('applies %s', async (_label, selection, review, other) => {
    const gates: ((name: string) => boolean)[] = []
    const host = await bootHost(await makeDisk(), {
      setup: async (ctx) => {
        ctx.provide('skills', { registerGate: (create: (control: unknown) => { admits(candidate: { name: string }): boolean }) => {
          const gate = create({ signal: new AbortController().signal, invalidate: () => {} })
          gates.push(name => gate.admits({ name }))
          return () => {}
        } } as never)
        vi.spyOn(ctx.agentPresets, 'mountSelection').mockImplementation((agentCtx, id) => ctx.agentPresets.mount(agentCtx, id))
      },
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada', { charter: charterDraft(
      selection === undefined ? {} : { capabilities: selection },
    ) }), approval)
    await host.ctx.residents.openThread(id, TopicKey('main'))
    expect([gates[0]?.('review'), gates[0]?.('other')]).toEqual([review, other])
  })
})

describe('thread admission preconditions', () => {
  it('refuses new and live thread opens and triage while leaving Session use and host maintenance alone', async () => {
    const host = await bootHost(await makeDisk())
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('main'))
    const remove = host.ctx.residents.registerThreadAdmissionPrecondition({ deny: () => 'paused' })
    for (const topic of ['main', 'feature/a']) {
      await expect(host.ctx.residents.openThread(id, TopicKey(topic)))
        .rejects.toMatchObject({ code: 'admission-denied', reason: 'paused' })
    }
    await expect(host.ctx.residentTriage.openThread(id, '2026-11-08', {
      model: {}, signal: new AbortController().signal, setup: () => undefined,
    })).rejects.toBeInstanceOf(ResidentAdmissionDenied)
    expect(threadsOf(host, id).map(thread => thread.topicKey)).toEqual(['main'])
    expect(() => { host.ctx.sessions.assertToolUse(agent.id, agent.session) }).not.toThrow()
    await expect(host.ctx.residentMaintenance.run(id, '2026-11-08', {
      owner: host.ctx, model: { provider: 'mock', model: 'mock' }, signal: new AbortController().signal,
      setup: () => undefined,
    }, async () => 'maintained')).resolves.toBe('maintained')
    remove()
    await expect(host.ctx.residents.openThread(id, TopicKey('feature/a'))).resolves.toBeDefined()
    await stopHost(host.ctx)
  })

  it.each([1, 2])('refuses a thread paused after %i passing checks and leaves no new Agent', async (passes) => {
    const host = await bootHost(await makeDisk())
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    let remaining = passes
    host.ctx.residents.registerThreadAdmissionPrecondition({ deny: () => remaining-- > 0 ? undefined : 'paused' })
    await expect(host.ctx.residents.openThread(id, TopicKey('feature/a'))).rejects.toMatchObject({ reason: 'paused' })
    const [record] = threadsOf(host, id)
    expect(host.ctx.agents.get(record!.sessionId)).toBeUndefined()
  })
})
