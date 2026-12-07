import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import { scopeOf } from '@moonweaveai/cantilune-scope'
import { SessionId } from '@moonweaveai/cantilune-session'
import { TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import { approval, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import * as plugin from '../src/index.ts'

function call(ctx: Context, name: string, args: unknown, agent?: Agent, signal = new AbortController().signal) {
  return ctx.tools.execute({
    name, arguments: args, callId: ToolCallId('charter-call'), signal,
    ...agent === undefined ? {} : { agent },
  })
}

function resultText(result: Awaited<ReturnType<typeof call>>): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('')
}

describe('resident charter read tool', () => {
  it('reads through the authenticated Session and removes the tool at disposal', async () => {
    const { ctx } = await bootHost(await makeDisk())
    const handle = await ctx.plugin(plugin)
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work'))
    const scope = scopeOf(agent.ctx)
    const registry = ctx.tools
    const read = registry.get('resident_charter_read', scope)
    expect(registry.get('resident_charter_apply', scope)).toBeUndefined()
    expect(read?.output.schema).toMatchObject({
      type: 'object', additionalProperties: false,
      required: expect.arrayContaining(['residentId', 'revision', 'autonomy', 'duties', 'personaPage']) as object,
    })
    expect(read?.presentCall?.({})).toMatchObject({ title: 'Read charter' })
    const active = await call(ctx, 'resident_charter_read', {}, agent)
    expect(active.isError, resultText(active)).toBe(false)
    expect(resultText(active)).toBe(JSON.stringify(resident.charter))
    expect(read?.presentResult?.({}, active)).toMatchObject({ title: 'Read charter' })

    await ctx.residents.archive(resident.id, approval)
    const archived = await call(ctx, 'resident_charter_read', {}, agent)
    expect(resultText(archived)).toContain('admissions are frozen')
    expect(read?.presentResult?.({}, archived)).toBeUndefined()
    await handle.dispose()
    expect(registry.get('resident_charter_read', scope)).toBeUndefined()
  })

  it('refuses a call without an Agent, an unbound Agent, and a cancelled call', async () => {
    const { ctx } = await bootHost(await makeDisk())
    await ctx.plugin(plugin)
    const noAgent = await call(ctx, 'resident_charter_read', {})
    expect(resultText(noAgent)).toContain('require a calling Agent')
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work'))
    const child = ctx.sessions.fork(agent.session, undefined, SessionId('charter-fork-seed'))
    const { agent: unbound } = await ctx.agents.create({
      sessionId: SessionId('charter-fork'),
      seed: child.snapshotEvents(),
      inheritedEventCount: child.inheritedEventCount,
      meta: { isSeeded: true },
    })
    expect(resultText(await call(ctx, 'resident_charter_read', {}, unbound))).toContain('does not belong')
    const cancelled = await call(ctx, 'resident_charter_read', {}, agent, AbortSignal.abort())
    expect(cancelled.isError).toBe(true)
  })
})

describe('agent lifecycle tools', () => {
  async function mounted(options: { autonomy?: boolean; lifecycle?: boolean } = {}) {
    const { ctx } = await bootHost(await makeDisk())
    const declared: string[] = []
    const classifiers: unknown[] = []
    const lifecycle = {
      create: vi.fn((_creator: unknown, request: { name: string }) => Promise.resolve({ residentId: 'new', personaPageId: 'p', revision: 1, name: request.name })),
      configure: vi.fn(() => Promise.resolve({ residentId: 'new', revision: 2 })),
      retire: vi.fn(() => Promise.resolve({ residentId: 'new', status: 'archived', revoked: [] })),
      restore: vi.fn(() => Promise.resolve({ residentId: 'new', status: 'active', revision: 3, regrant: [] })),
    }
    if (options.autonomy !== false) ctx.provide('autonomy', { declare: (name: string) => { declared.push(name); return () => {} },
      registerClassifier: (classifier: unknown) => { classifiers.push(classifier); return () => {} } } as never)
    if (options.lifecycle !== false) ctx.provide('agentLifecycle', lifecycle as never)
    const handle = await ctx.plugin(plugin)
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work'))
    return { ctx, lifecycle, declared, classifiers, agent, resident, handle }
  }

  it('registers the operation catalog classifier whenever autonomy is mounted', async () => {
    const { classifiers } = await mounted({ lifecycle: false })
    expect(classifiers).toHaveLength(1)
  })

  it('wraps each service call for the calling resident and classifies the tools as workforce', async () => {
    const { ctx, lifecycle, declared, agent, resident } = await mounted()
    expect(declared).toEqual(['agent_create', 'agent_configure', 'agent_retire', 'agent_restore'])
    const created = await call(ctx, 'agent_create', {
      requestId: 'r1', name: 'Kid', model: 'mock/mock', systemPrompt: 'Help.', plugins: [{ id: 'p/one', permission: 'ask' }],
    }, agent)
    expect(created.isError, resultText(created)).toBe(false)
    expect(lifecycle.create).toHaveBeenCalledExactlyOnceWith(resident.id, {
      requestId: 'r1', name: 'Kid', model: 'mock/mock', systemPrompt: 'Help.', pluginPermissions: { 'p/one': 'ask' },
    })
    expect(JSON.parse(resultText(created))).toMatchObject({ residentId: 'new', revision: 1 })
    await call(ctx, 'agent_configure', { requestId: 'r2', residentId: 'new', expectedRevision: 1 }, agent)
    expect(lifecycle.configure).toHaveBeenLastCalledWith(resident.id, { residentId: 'new', expectedRevision: 1 })
    await call(ctx, 'agent_configure', {
      requestId: 'r3', residentId: 'new', expectedRevision: 2, name: 'N', model: 'mock/mock', systemPrompt: 'S', plugins: [],
    }, agent)
    expect(lifecycle.configure).toHaveBeenLastCalledWith(resident.id, {
      residentId: 'new', expectedRevision: 2, name: 'N', model: 'mock/mock', systemPrompt: 'S', pluginPermissions: {},
    })
    expect(resultText(await call(ctx, 'agent_retire', { requestId: 'r4', residentId: 'new' }, agent))).toContain('archived')
    expect(lifecycle.retire).toHaveBeenCalledExactlyOnceWith(resident.id, 'new')
    expect(resultText(await call(ctx, 'agent_restore', { requestId: 'r5', residentId: 'new' }, agent))).toContain('regrant')
    expect(lifecycle.restore).toHaveBeenCalledExactlyOnceWith(resident.id, 'new')
  })

  it('presents each call and result, and hides a failed result', async () => {
    const { ctx, agent } = await mounted()
    const scope = scopeOf(agent.ctx)
    const ok = await call(ctx, 'agent_retire', { requestId: 'r', residentId: 'new' }, agent)
    const failed = { ...ok, isError: true }
    const create = { requestId: 'r', name: 'Kid', model: 'm', systemPrompt: 's', plugins: [] }
    const configure = { requestId: 'r', residentId: 'new', expectedRevision: 1 }
    const target = { requestId: 'r', residentId: 'new' }
    for (const [name, args, title, done] of [
      ['agent_create', create, 'Create agent Kid', 'Created agent'],
      ['agent_configure', configure, 'Configure agent', 'Configured agent'],
      ['agent_retire', target, 'Retire agent', 'Retired agent'],
      ['agent_restore', target, 'Restore agent', 'Restored agent'],
    ] as const) {
      const tool = ctx.tools.get(name, scope)
      expect(tool?.presentCall?.(args as never)).toMatchObject({ kind: 'other', title })
      expect(tool?.presentResult?.(args as never, ok)).toMatchObject({ title: done })
      expect(tool?.presentResult?.(args as never, failed)).toBeUndefined()
      expect(ctx.tools.attestedEffect(tool!)).toMatchObject({ effect: 'write', plugin: '@moonweaveai/cantilune-experimental-tool-resident' })
    }
  })

  it('refuses a plugin listed twice, a call without an Agent, and a cancelled call', async () => {
    const { ctx, agent, lifecycle } = await mounted()
    const twice = await call(ctx, 'agent_create', {
      requestId: 'r', name: 'Kid', model: 'm', systemPrompt: 's',
      plugins: [{ id: 'p', permission: 'read' }, { id: 'p', permission: 'ask' }],
    }, agent)
    expect(resultText(twice)).toContain('listed twice')
    expect(resultText(await call(ctx, 'agent_retire', { requestId: 'r', residentId: 'x' }))).toContain('require a calling Agent')
    expect((await call(ctx, 'agent_retire', { requestId: 'r', residentId: 'x' }, agent, AbortSignal.abort())).isError).toBe(true)
    expect(lifecycle.create).not.toHaveBeenCalled()
  })

  it.each([{ autonomy: false }, { lifecycle: false }])('registers no lifecycle tool without its gate or service (%o)', async (options) => {
    const { ctx, agent } = await mounted(options)
    expect(ctx.tools.get('agent_create', scopeOf(agent.ctx))).toBeUndefined()
    expect(ctx.tools.get('resident_charter_read', scopeOf(agent.ctx))).toBeDefined()
  })
})
