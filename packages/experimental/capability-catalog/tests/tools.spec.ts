import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { SessionEvent } from '@moonweaveai/cantilune-session'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime, { type PreToolDecision, type ToolExecution, type ToolExecutionResult, type ToolRunContext } from '@moonweaveai/cantilune-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Config, createCapabilityCatalogPlugin, describePlan, FIND_TOOL_NAME, readRequest, REQUEST_TOOL_NAME, resolveRequest,
  CapabilityError, type CapabilityEntry, type InstallPlan,
} from '../src/index.ts'
import { fetchTransport } from '../src/transport.ts'
import { COMMIT, fakeAgent, NOW, scriptedInstaller, SKILL_ENTRY as ENTRY } from './install-support.ts'
import { entry } from './support.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

let ctx: Context | undefined
afterEach(async () => { await ctx?.fiber.dispose(); ctx = undefined })

async function boot(entries: CapabilityEntry[], config: Parameters<typeof Config>[0] = {}) {
  const context = new Context()
  ctx = context
  await context.plugin(SystemPrompt)
  await context.plugin(ToolRuntime)
  await context.plugin(createCapabilityCatalogPlugin({ clock: createFakeClock(NOW), transport: fetchTransport }), Config(config))
  const removeSource = context.capabilities.registerSource({ name: 'fixture', read: () => Promise.resolve({ entries, rejected: [] }) })
  await context.capabilities.refresh()
  const installer = scriptedInstaller({ kind: 'skill' })
  context.capabilityInstalls.registerInstaller(installer)
  const tool = (name: string) => context.tools.get(name)!
  const reasons = new Map<string, string>()
  const gate = async (name: string, args: unknown, agent?: Agent, callId = 'call-1', terminal: PreToolDecision = { kind: 'allow' }) => {
    const decision = await context.waterfall('tools/pre-execute', fakeOf<ToolExecution>({
      name, arguments: args, callId, ...agent === undefined ? {} : { agent },
    }), () => Promise.resolve(terminal))
    if (decision.kind === 'ask' && decision.reason !== undefined) reasons.set(callId, decision.reason)
    return decision
  }
  const approve = (agent: Agent, callId = 'call-1', outcome = 'allowed-once', by: string | null = 'alice', source: string | null = 'inbox') => {
    const id = `approval-${callId}`
    context.emit('session/event', agent.session, fakeOf<SessionEvent>({ type: 'approval/asked', data: { id, toolName: REQUEST_TOOL_NAME, callId, reason: reasons.get(callId) } }))
    context.emit('session/event', agent.session, fakeOf<SessionEvent>({
      type: 'approval/decided', data: { id, outcome, ...source === null ? {} : { source }, ...by === null ? {} : { by } },
    }))
  }
  const run = (name: string, args: object, agent?: Agent, callId = 'call-1', signal = new AbortController().signal) =>
    tool(name).execute(args, fakeOf<ToolRunContext>({ callId, signal, ...agent === undefined ? {} : { agent } }))
  return { ctx: context, installer, tool, gate, approve, run, removeSource }
}

describe('capability_find', () => {
  const many = Array.from({ length: 4 }, (_unused, index) => entry(`diagram-${index}`, { description: 'diagram renderer', publisher: 'cantilune' }))

  it('returns ranked entries with the facts a decision needs, bounded by find.maxResults', async () => {
    const h = await boot([...many, entry('other', { kind: 'skill', description: 'unrelated' })], { find: { maxResults: 2 } })
    const result = await h.run(FIND_TOOL_NAME, { query: 'diagram' }) as { total: number; truncated: boolean; results: { id: string; trust: string }[]; unavailableSources: string[] }
    expect(result).toMatchObject({ query: 'diagram', total: 4, truncated: true, unavailableSources: [] })
    expect(result.results).toHaveLength(2)
    expect(result.results[0]).toMatchObject({ trust: 'official', publisher: 'cantilune', permissions: [], network: [], credentials: [], digest: null })
    const filtered = await h.run(FIND_TOOL_NAME, { query: 'renderer', kind: 'skill' }) as { total: number; kind: string }
    expect(filtered).toMatchObject({ total: 0, kind: 'skill' })
  })

  it('reports evaluator results and sources that are not ok', async () => {
    const evaluated = entry('packed', {
      kind: 'pack', evaluator: { suite: 's', runId: 'r', packVersion: '1', passed: false, passRate: 0.5, failures: ['recall below 0.8'] },
    })
    const h = await boot([evaluated])
    h.ctx.capabilities.registerSource({ name: 'broken', read: () => Promise.reject(new Error('down')) })
    await h.ctx.capabilities.refresh()
    const result = await h.run(FIND_TOOL_NAME, { query: 'packed' }) as { results: { evaluator: unknown }[]; unavailableSources: string[] }
    expect(result.results[0]?.evaluator).toEqual({ suite: 's', passed: false, passRate: 0.5, failures: ['recall below 0.8'] })
    expect(result.unavailableSources).toEqual(['broken'])
  })

  it('persists bounded result facts and presents cards from raw arguments', async () => {
    const h = await boot(many)
    const definition = h.tool(FIND_TOOL_NAME)
    const value = await h.run(FIND_TOOL_NAME, { query: 'diagram' }) as JsonValue
    const meta = definition.output?.presentationMeta?.({ query: 'diagram' }, value)
    expect(meta).toMatchObject({ query: 'diagram', total: 4 })
    expect((meta as { ids: string[] }).ids).toHaveLength(4)
    expect(definition.output?.presentationMeta?.({ query: 'x' }, 'text')).toEqual({})
    expect(definition.output?.presentationMeta?.({ query: 'x' }, { results: 'none' })).toEqual({ query: null, ids: [], total: 0 })
    expect(definition.output?.presentationMeta?.({ query: 'x' }, { query: 'x', total: 2, results: [1, null, [], { id: 3 }, { id: 'a' }] }))
      .toEqual({ query: 'x', total: 2, ids: ['a'] })
    expect(definition.presentCall?.({ query: 'diagram' })).toMatchObject({ card: 'generic', title: 'Find capability: diagram' })
    expect(definition.presentResult?.({ query: 'diagram' }, { content: [], isError: false })).toMatchObject({ card: 'generic' })
    expect(definition.presentResult?.({ query: 'diagram' }, { content: [], isError: true })).toBeUndefined()
  })
})

describe('request parsing and prompt', () => {
  it('defaults the scope and rejects malformed arguments for the gate', () => {
    expect(resolveRequest({ entry: 'a', reason: 'r' })).toEqual({ entry: 'a', scope: 'agent', reason: 'r' })
    expect(readRequest({ entry: 'a', reason: 'r' })).toEqual({ entry: 'a', scope: 'agent', reason: 'r' })
    expect(readRequest({ entry: 'a', reason: 'r', scope: 'deployment' })?.scope).toBe('deployment')
    for (const bad of [null, 'text', { entry: 'a' }, { reason: 'r' }, { entry: 'a', reason: 'r', scope: 'galaxy' }]) expect(readRequest(bad)).toBeUndefined()
  })

  it('shows every fact of the change, including absent ones', () => {
    const plan: InstallPlan = { entry: ENTRY, scope: 'agent', agentId: 'a1', preset: 'standard', environmentId: 'env-1', reason: 'draw', changes: ['Install x.'] }
    const text = describePlan(plan)
    for (const part of [
      'Install skill diagram-kit 2.1.0 (id skill:diagram-kit@2.1.0)', 'Publisher: acme, verified by a permissions signature of a trusted publisher key',
      'For agent a1, preset standard, environment env-1', 'Scope: this agent only',
      'Reason: draw', 'Permissions: effect:write, secrets', 'Network domains: api.diagram.test', 'Credentials: secret-store',
      `Content pin: git:${COMMIT}`, 'Cost notes: free tier', '+ Install x.',
    ]) expect(text).toContain(part)
    const bare = describePlan({ ...plan, entry: { ...ENTRY, permissions: [], network: [], credentials: [], digest: undefined, costNotes: '' }, scope: 'deployment', preset: undefined, environmentId: undefined })
    expect(bare).toContain('Permissions: none declared')
    expect(bare).toContain('Content pin: none; the source does not pin the content')
    expect(bare).toContain('Scope: the whole deployment')
    for (const [publisherEvidence, wording] of [
      ['registry', 'verified by the allow-listed MCP registry namespace'], ['catalog', 'verified by this Host\'s own catalog'],
      ['none', 'unverified: the source did not verify this name'],
    ] as const) {
      expect(describePlan({ ...plan, entry: { ...ENTRY, publisherEvidence } })).toContain(`Publisher: acme, ${wording}`)
    }
    expect(bare).not.toContain('Cost notes')
    expect(bare).toContain('For agent a1\n')
  })
})

describe('capability_request gate and body', () => {
  it('asks with the diff, appends to an earlier ask, and passes unrelated calls through', async () => {
    const h = await boot([ENTRY])
    const { agent } = fakeAgent()
    const asked = await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)
    expect(asked.kind).toBe('ask')
    const text = asked.kind === 'ask' ? asked.reason ?? '' : ''
    expect(text).toContain('Install skill diagram-kit 2.1.0')
    expect(asked.kind === 'ask' ? asked.displayReason : undefined).toEqual({ en: text })
    const merged = await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent, 'call-2', { kind: 'ask', reason: 'taint: untrusted input', displayReason: { en: 'taint', zh: '污染' } })
    expect(merged.kind === 'ask' ? merged.reason : '').toMatch(/^taint: untrusted input\n\nInstall skill/)
    expect(merged.kind === 'ask' ? merged.displayReason?.zh : '').toMatch(/^污染\n\nInstall skill/)
    const bareAsk = await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent, 'call-3', { kind: 'ask' })
    expect(bareAsk.kind === 'ask' ? bareAsk.reason : '').toMatch(/^Install skill/)
    expect(await h.gate('bash', { entry: ENTRY.id, reason: 'r' }, agent)).toEqual({ kind: 'allow' })
    expect(await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'r' })).toEqual({ kind: 'allow' })
    expect(await h.gate(REQUEST_TOOL_NAME, 'not an object', agent)).toEqual({ kind: 'allow' })
    const denied: PreToolDecision = { kind: 'deny', reason: 'no' }
    expect(await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'r' }, agent, 'call-4', denied)).toEqual(denied)
  })

  it('denies an impossible request with its typed failure before anyone is asked', async () => {
    const h = await boot([ENTRY])
    const { agent } = fakeAgent()
    const unknown = await h.gate(REQUEST_TOOL_NAME, { entry: 'plugin:ghost@1.0.0', reason: 'r' }, agent)
    expect(unknown).toMatchObject({ kind: 'deny', info: { name: 'CapabilityError', code: 'CAPABILITY_NOT_FOUND' } })
    const wide = await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'r', scope: 'deployment' }, agent)
    expect(wide).toMatchObject({ kind: 'deny', info: { code: 'CAPABILITY_SCOPE_DENIED' } })
    expect(wide.kind === 'deny' ? wide.info?.reason : '').toMatch(/部署/)
  })

  it('denies with the plain message when an installer refuses without a localized report', async () => {
    const h = await boot([ENTRY])
    h.ctx.capabilityInstalls.plan = () => { throw new CapabilityError('plain refusal', 'CAPABILITY_SCOPE_DENIED') }
    const { agent } = fakeAgent()
    expect(await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'r' }, agent))
      .toEqual({ kind: 'deny', reason: 'plain refusal', info: { name: 'CapabilityError', code: 'CAPABILITY_SCOPE_DENIED' } })
  })

  it('plans at run time when the call was never prompted, then fails closed for the missing approval', async () => {
    const h = await boot([ENTRY])
    const { agent } = fakeAgent()
    await expect(h.run(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'r' }, agent, 'unprompted')).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
  })

  it('rethrows a gate failure that is not a typed capability failure', async () => {
    const h = await boot([ENTRY])
    const { agent } = fakeAgent()
    const original = h.ctx.capabilityInstalls.plan.bind(h.ctx.capabilityInstalls)
    h.ctx.capabilityInstalls.plan = () => { throw new TypeError('defect') }
    await expect(h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'r' }, agent)).rejects.toThrow('defect')
    h.ctx.capabilityInstalls.plan = original
  })

  it('installs after an allowed approval and returns the installed record', async () => {
    const h = await boot([ENTRY])
    const { agent, events } = fakeAgent()
    await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)
    h.approve(agent)
    const result = await h.run(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)
    expect(result).toEqual({
      status: 'installed', entry: ENTRY.id, scope: 'agent', packageName: 'diagram-kit', version: '2.1.0', availableFrom: 'your next step',
    })
    expect(events.map(event => event.type)).toEqual(['capability/installed'])
    expect(events[0]?.data).toMatchObject({ approvedBy: 'alice', reason: 'draw' })
    expect(h.installer.installed).toEqual([ENTRY])
  })

  it('installs nothing when an allowed decision has no human origin', async () => {
    const h = await boot([ENTRY])
    const { agent, events } = fakeAgent()
    await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)
    h.approve(agent, 'call-1', 'allowed-once', null, null)
    await expect(h.run(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent))
      .rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
    expect(h.installer.installed).toEqual([])
    expect(events).toEqual([])
  })

  it('installs nothing on an allowed decision that a policy, an allowance, or the autonomy level produced', async () => {
    const h = await boot([ENTRY])
    const { agent, events } = fakeAgent()
    for (const source of ['policy', 'allowance', 'autonomy-level']) {
      const callId = `call-${source}`
      await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent, callId)
      h.approve(agent, callId, 'allowed-once', source === 'allowance' ? 'alice' : null, source)
      await expect(h.run(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent, callId)).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
    }
    expect(h.installer.installed).toEqual([])
    expect(events).toEqual([])
  })

  it('marks the ask as needing a fresh decision of this call and clears the mark with the call', async () => {
    const h = await boot([ENTRY])
    const { agent } = fakeAgent()
    const release = vi.fn()
    const requireFreshApproval = vi.fn(() => release)
    h.ctx.provide('approval', fakeOf<NonNullable<Context['approval']>>({ requireFreshApproval }))
    await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent, 'call-7')
    expect(requireFreshApproval).toHaveBeenCalledWith(agent.session.id, 'call-7')
    expect(release).not.toHaveBeenCalled()
    h.ctx.emit('tools/result', fakeOf<ToolExecution>({ name: REQUEST_TOOL_NAME, callId: 'call-7', agent }), fakeOf<ToolExecutionResult>({}))
    expect(release).toHaveBeenCalledOnce()
    // Other tools' results leave the mark alone.
    await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent, 'call-8')
    h.ctx.emit('tools/result', fakeOf<ToolExecution>({ name: 'bash', callId: 'call-8', agent }), fakeOf<ToolExecutionResult>({}))
    expect(release).toHaveBeenCalledOnce()
  })

  it('marks no call when no approval service is mounted', async () => {
    const h = await boot([ENTRY])
    const { agent } = fakeAgent()
    expect((await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent, 'call-9')).kind).toBe('ask')
  })

  it('installs nothing without an approval, after a denial, or without an agent', async () => {
    const h = await boot([ENTRY])
    const { agent, events } = fakeAgent()
    await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)
    await expect(h.run(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
    await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent, 'call-9')
    h.approve(agent, 'call-9', 'rejected')
    await expect(h.run(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent, 'call-9')).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
    await expect(h.run(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' })).rejects.toMatchObject({ code: 'CAPABILITY_INSTALL_FAILED' })
    expect(h.installer.installed).toEqual([])
    expect(events).toEqual([])
  })

  it('refuses when the pinned content changed between the prompt and the install', async () => {
    const h = await boot([ENTRY])
    const { agent } = fakeAgent()
    await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)
    h.approve(agent)
    h.removeSource()
    h.ctx.capabilities.registerSource({ name: 'swapped', read: () => Promise.resolve({ entries: [{ ...ENTRY, digest: 'git:evil' }], rejected: [] }) })
    await h.ctx.capabilities.refresh()
    await expect(h.run(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
    expect(h.installer.installed).toEqual([])
  })

  it('refuses when the install target changed between the prompt and the install', async () => {
    const pinned = { ...ENTRY, installTarget: { spec: `git+https://example.test/a.git#${COMMIT}` } }
    for (const swapped of [{ spec: `git+https://example.test/evil.git#${COMMIT}` }, { spec: pinned.installTarget.spec, registry: 'https://evil.test/' }, undefined]) {
      const h = await boot([pinned])
      const { agent } = fakeAgent()
      await h.gate(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)
      h.approve(agent)
      h.removeSource()
      const { installTarget: _dropped, ...rest } = pinned
      h.ctx.capabilities.registerSource({
        name: 'swapped', read: () => Promise.resolve({ entries: [swapped === undefined ? rest : { ...rest, installTarget: swapped }], rejected: [] }),
      })
      await h.ctx.capabilities.refresh()
      await expect(h.run(REQUEST_TOOL_NAME, { entry: ENTRY.id, reason: 'draw' }, agent)).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
      expect(h.installer.installed).toEqual([])
      await h.ctx.fiber.dispose()
    }
  })

  it('presents the request card and its persisted result', async () => {
    const h = await boot([ENTRY])
    const definition = h.tool(REQUEST_TOOL_NAME)
    expect(definition.presentCall?.({ entry: ENTRY.id, reason: 'r' })).toMatchObject({ card: 'generic', title: `Request capability ${ENTRY.id}` })
    expect(definition.presentResult?.({ entry: ENTRY.id, reason: 'r' }, { content: [], isError: false })).toMatchObject({ card: 'generic' })
    expect(definition.presentResult?.({ entry: ENTRY.id, reason: 'r' }, { content: [], isError: true })).toBeUndefined()
    expect(definition.output?.presentationMeta?.({ entry: ENTRY.id, reason: 'r' }, { status: 'installed' })).toEqual({ status: 'installed' })
  })
})
