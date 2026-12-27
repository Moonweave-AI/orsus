/** Project ownership uses the shipped native child manager, including cold continuation. */
import { brandString } from '@moonweaveai/orsus-brand'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/orsus-agent-loop-testkit'
import { createUserMessage, type ContentBlock } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import SpaceRegistry from '@moonweaveai/orsus-space'
import SubagentRuntime from '@moonweaveai/orsus-subagent'
import * as Spawn from '@moonweaveai/orsus-subagent-spawn-in-process'
import * as Fork from '@moonweaveai/orsus-subagent-fork-in-process'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { TestSessionQuery } from '../../../subagent/tool-subagent-control/tests/test-session-query.ts'
import { parkParent } from '../../../subagent/tool-subagent-control/tests/park-parent.ts'
import { workSessionId } from '@moonweaveai/orsus-api-session-controller'
import type { SessionCreateRequest, SessionForWorkRequest, SessionPromptRequest, SessionRequestId, SessionWork } from '@moonweaveai/orsus-api-session-controller'
import { DispatchDecisions } from '../src/dispatch-decisions.ts'
import { ExecutionSessions, type ExecutionSessionRequest } from '../src/execution-sessions.ts'

const fixtures: { ctx: Context; root: string }[] = []
afterEach(async () => {
  for (const { ctx, root } of fixtures.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
async function fixture(park = true, script?: ConstructorParameters<typeof MockAdapter>[0]) {
  const root = await mkdtemp(join(tmpdir(), 'orsus-native-executions-'))
  const ctx = new Context(); fixtures.push({ ctx, root })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(Persistence, { root: join(root, 'sessions') })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentRuntime, { maxDepth: 4 })
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  await ctx.plugin(Fork, { providerName: 'fork' })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'state.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SpaceRegistry)
  ctx.provide('attachments', { admitPromptContent: async (parts: ContentBlock[]) => parts })
  const promptIds = new Set<string>()
  ctx.provide('sessionController', { prompt: async (request: SessionPromptRequest) => {
    const key = `${request.sessionId}:${request.requestId}`
    if (!promptIds.has(key)) {
      const agent = ctx.agents.get(request.sessionId)
      if (agent === undefined) throw new Error('Coordinator is unavailable')
      agent.followup(createUserMessage({ content: request.content.map((part) => {
        if (part.type !== 'text') throw new Error('Coordination fixture accepts text only')
        return part
      }), source: { kind: 'user', rpcId: request.requestId } }))
      promptIds.add(key)
    }
    return { accepted: true as const }
  }, create: async (request: SessionCreateRequest) => {
    if (request.sessionId === undefined) throw new Error('Coordinator must reserve its identity before creation')
    await ctx.agentLoop.create(request.sessionId, { provider: 'mock', model: 'mock' }, { cwd: root })
    return { sessionId: request.sessionId }
  }, workSessionIdFor: (work: SessionWork) => workSessionId(work.kind, work.ref),
  forWork: async (request: SessionForWorkRequest) => {
    const sessionId = request.keep ?? workSessionId(request.kind, request.ref)
    if (ctx.agents.get(sessionId) === undefined && await ctx.sessionPersistence.stat(sessionId) === undefined) {
      await ctx.agentLoop.create(sessionId, { provider: 'mock', model: 'mock' }, { cwd: root })
    }
    return { sessionId, created: true }
  }, rename: async () => undefined, resolveAgent: async (id: SessionId) => {
    const agent = ctx.agents.get(id)
    if (agent === undefined) throw new Error('Unexpected ordinary Session restoration')
    return agent
  } })
  const adapter = new MockAdapter(script ?? [textResponse('First retained result'), textResponse('Continued result')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const parent = await ctx.agentLoop.create(SessionId('project-parent'), { provider: 'mock', model: 'mock' }, { cwd: root })
  if (park) parkParent(ctx, parent)
  const space = await ctx.spaceRegistry.createSpace('Native execution test')
  const project = await ctx.spaceRegistry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
    action: 'create', project: { title: 'Retained project' } })
  const task = await ctx.spaceRegistry.createPage({ spaceId: space.id, kind: 'task', title: 'Assigned research',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const bridge = new ExecutionSessions(ctx)
  const request: ExecutionSessionRequest = { key: 'task:attempt-1', spaceId: space.id, projectId: project.projectId,
    taskId: task.page.id, actorId: 'owner', memberId: 'researcher', parentSessionId: parent.id, mode: 'spawn',
    label: task.page.title, cwd: root, prepare: async () => [{ type: 'text', text: 'Fixed project scope and assigned work' }] }
  return { ctx, parent, bridge, request, adapter }
}

it('refuses a protected live Session before prepare, continuation, or creating a child', async () => {
  const { ctx, parent, bridge, request, adapter } = await fixture(false, [])
  const prepare = vi.fn(() => Promise.resolve([{ type: 'text' as const, text: 'Prepare work' }]))
  ctx.sessions.registerUsePolicy(({ sessionId }) => sessionId === parent.id ? 'Duty owns this Session.' : undefined)
  const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue work' }] })

  await expect(bridge.restore(parent.id)).rejects.toThrow('Duty owns this Session.')
  await expect(bridge.continue(parent.id, input, prepare)).rejects.toThrow('Duty owns this Session.')
  await expect(bridge.launch({ ...request, prepare })).rejects.toThrow('Duty owns this Session.')
  expect(prepare).not.toHaveBeenCalled()
  expect(await ctx.subagents.listChildren(parent.id)).toEqual([])
  expect(adapter.requests).toEqual([])
})

it('creates one native child for repeated dispatch and preserves project ownership', async () => {
  const { ctx, parent, bridge, request, adapter } = await fixture()
  const [first, repeated] = await Promise.all([bridge.launch(request), bridge.launch(request)])
  expect(repeated).toBe(first)
  await vi.waitFor(async () => { expect((await bridge.list('owner'))[0]?.phase).toBe('settled') })
  expect((await ctx.sessionPersistence.stat(SessionId(first)))?.header).toMatchObject({ origin: 'subagent', parentSession: parent.id })
  expect(await ctx.subagents.listChildren(parent.id)).toHaveLength(1)
  expect(adapter.requests).toHaveLength(1)
  await vi.waitFor(() => { expect(JSON.stringify(parent.session.snapshotEvents())).toContain('First retained result') })
  expect(JSON.stringify(adapter.requests[0])).toContain('Fixed project scope and assigned work')
  expect((await bridge.list('owner'))[0]?.summary).toBe('First retained result')
  expect(await bridge.list('someone-else')).toEqual([])
  await expect(bridge.launch({ ...request, memberId: 'different-member' })).rejects.toThrow('different dispatch')
})

it('continues the same cold native child without creating an ordinary conversation', async () => {
  const { ctx, parent, bridge, request, adapter } = await fixture()
  const id = await bridge.launch(request)
  await vi.waitFor(() => { expect(ctx.agents.get(SessionId(id))).toBeUndefined() })
  await expect(bridge.restore(id)).rejects.toThrow('resume it through its original parent')
  await bridge.continue(id, createUserMessage({ content: [{ type: 'text', text: 'Resume the retained work' }], source: { kind: 'user' } }))
  await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
  await vi.waitFor(() => { expect(ctx.agents.get(SessionId(id))).toBeUndefined() })
  expect(await ctx.subagents.listChildren(parent.id)).toHaveLength(1)
  expect(JSON.stringify(adapter.requests[1])).toContain('Resume the retained work')
})

it('retains an uncertain admission identity instead of dispatching a replacement', async () => {
  const { bridge, request, ctx, parent } = await fixture()
  const failed = { ...request, prepare: async (): Promise<never> => { throw new Error('Scope preparation failed') } }
  await expect(bridge.launch(failed)).rejects.toThrow('Scope preparation failed')
  const retained = (await bridge.list('owner'))[0]
  expect(retained?.phase).toBe('interrupted')
  await expect(bridge.launch(request)).rejects.toThrow('uncertain outcome')
  expect((await bridge.list('owner'))[0]?.sessionId).toBe(retained?.sessionId)
  expect(await ctx.subagents.listChildren(parent.id)).toHaveLength(0)
})

it('uses a native fork only when explicitly selected by the dispatching Agent', async () => {
  const { ctx, parent, bridge, request, adapter } = await fixture(false)
  parent.followup(createUserMessage({ content: [{ type: 'text', text: 'Shared completed research context' }], source: { kind: 'user' } }))
  await parent.whenIdle()
  parkParent(ctx, parent)
  const id = await bridge.launch({ ...request, mode: 'fork' })
  await vi.waitFor(async () => { expect((await bridge.list('owner'))[0]?.phase).toBe('settled') })
  expect((await ctx.sessionPersistence.stat(SessionId(id)))?.header).toMatchObject({ origin: 'subagent', parentSession: parent.id, isSeeded: true })
  expect(JSON.stringify(adapter.requests[1])).toContain('Shared completed research context')
})

it('classifies legacy execution entries without hiding an existing user conversation', async () => {
  const { ctx, parent, bridge } = await fixture(false)
  expect(await bridge.legacyExecution(parent.id, parent.session.seq)).toBe(true)
  parent.followup(createUserMessage({ content: [{ type: 'text', text: 'A user-owned conversation' }], source: { kind: 'user' } }))
  await parent.whenIdle()
  await ctx.sessions.flush(parent.session)
  expect(await bridge.legacyExecution(parent.id, parent.session.seq)).toBe(false)
  expect(await bridge.legacyExecution('missing-session', 10)).toBe(false)
  expect((await ctx.sessionPersistence.stat(parent.id))?.header.origin).not.toBe('subagent')
})

it('reuses one project coordinator across autonomous tasks and retained dispatch replay', async () => {
  const { ctx, bridge, request, adapter } = await fixture()
  const automatic = { ...request, parentSessionId: null }
  const first = await bridge.launch(automatic)
  await vi.waitFor(async () => { expect((await bridge.list('owner'))[0]?.phase).toBe('settled') })
  const second = await bridge.launch({ ...automatic, key: 'task:attempt-2' })
  await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
  const rows = await bridge.list('owner')
  expect(new Set(rows.map(row => row.parentSessionId)).size).toBe(1)
  expect(second).not.toBe(first)
  await bridge.dispose()
  const restored = new ExecutionSessions(ctx)
  expect(await restored.launch(automatic)).toBe(first)
  expect(adapter.requests).toHaveLength(2)
})

it('restores a cold native ancestor and continues its original descendant without replacement Sessions', async () => {
  const { ctx, bridge, request, parent, adapter } = await fixture(true, [
    textResponse('Parent work'), textResponse('Nested work'), textResponse('Parent receives nested result'),
    textResponse('Nested continuation'), textResponse('Parent receives continuation result'),
  ])
  const first = await bridge.launch(request)
  await vi.waitFor(() => { expect(ctx.agents.get(SessionId(first))).toBeUndefined() })
  const nested = await bridge.launch({ ...request, key: 'task:nested', parentSessionId: first })
  await vi.waitFor(() => {
    expect(ctx.agents.get(SessionId(nested))).toBeUndefined()
    expect(ctx.agents.get(SessionId(first))).toBeUndefined()
  })
  await bridge.continue(nested, createUserMessage({ content: [{ type: 'text', text: 'Continue nested retained work' }], source: { kind: 'user' } }))
  await vi.waitFor(() => { expect(JSON.stringify(adapter.requests)).toContain('Continue nested retained work') })
  expect((await ctx.subagents.listChildren(parent.id))).toHaveLength(1)
  expect(await ctx.subagents.listChildren(SessionId(first))).toHaveLength(1)
  expect((await ctx.sessionPersistence.stat(SessionId(nested)))?.header.parentSession).toBe(first)
  await vi.waitFor(() => { expect(JSON.stringify(parent.session.snapshotEvents())).toContain('Parent receives continuation result') })
  expect(adapter.requests).toHaveLength(5)
  expect((await bridge.list('owner')).map(row => row.sessionId).sort()).toEqual([first, nested].sort())
})

it('persists the Agent chosen dispatch method and replays it without another model request', async () => {
  const { ctx, bridge, request, adapter } = await fixture(true, [
    toolCallResponse('choose-fork', 'canti_dispatch_decide', { requestId: 'task:attempt-1', mode: 'fork', reason: 'Reuse the completed parent analysis.' }),
  ])
  const decisions = new DispatchDecisions(ctx, bridge, 5000)
  const selection = { ...request, context: 'Compare the retained analysis with new evidence.', authorize: () => {} }
  const selected = await decisions.decide(selection)
  expect(selected).toEqual({ mode: 'fork', sessionId: null, reason: 'Reuse the completed parent analysis.' })
  expect(await decisions.decide(selection)).toEqual(selected)
  await decisions.dispose()
  const restoredDecisions = new DispatchDecisions(ctx, bridge, 5000)
  expect(await restoredDecisions.decide(selection)).toEqual(selected)
  await expect(restoredDecisions.decide({ ...selection, context: 'Changed task agreement and input evidence.' })).rejects.toThrow('does not match')
  expect(adapter.requests).toHaveLength(1)
  expect(await bridge.list('owner')).toEqual([])
  const coordinator = await bridge.coordinator(request)
  const trace = coordinator.session.snapshotEvents().flatMap(event => event.type === 'tool/call'
    ? [{ type: event.type, name: event.data.name, arguments: event.data.arguments }]
    : [])
  expect(trace).toMatchInlineSnapshot(`
    [
      {
        "arguments": "{"requestId":"task:attempt-1","mode":"fork","reason":"Reuse the completed parent analysis."}",
        "name": "canti_dispatch_decide",
        "type": "tool/call",
      },
    ]
  `)
})

it('refuses to dispatch when the Agent ends without choosing a method', async () => {
  const { ctx, bridge, request } = await fixture(true, [textResponse('No structured choice')])
  const decisions = new DispatchDecisions(ctx, bridge, 5000)
  await expect(decisions.decide({ ...request, context: 'A ready task', authorize: () => {} })).rejects.toThrow('without a durable dispatch decision')
  expect(await bridge.list('owner')).toEqual([])
})

it('rechecks authorization before replaying a retained decision', async () => {
  const { ctx, bridge, request, adapter } = await fixture(true, [
    toolCallResponse('choose-spawn', 'canti_dispatch_decide', { requestId: 'task:attempt-1', mode: 'spawn', reason: 'Keep independent inputs isolated.' }),
  ])
  const decisions = new DispatchDecisions(ctx, bridge, 5000)
  let allowed = true
  const selection = { ...request, context: 'Independent evidence review', authorize: () => { if (!allowed) throw new Error('Access revoked') } }
  expect((await decisions.decide(selection)).mode).toBe('spawn')
  allowed = false
  await expect(decisions.decide(selection)).rejects.toThrow('Access revoked')
  expect(adapter.requests).toHaveLength(1)
})

it('rejects a model-selected Session outside the offered member executions', async () => {
  const { ctx, bridge, request } = await fixture(true, [
    toolCallResponse('bad-session', 'canti_dispatch_decide', { requestId: 'task:attempt-1', mode: 'reuse', sessionId: 'unrelated-user-session', reason: 'Reuse it.' }),
    textResponse('No compatible Session available'),
  ])
  const decisions = new DispatchDecisions(ctx, bridge, 5000)
  await expect(decisions.decide({ ...request, context: 'An isolated task', authorize: () => {} })).rejects.toThrow('without a durable dispatch decision')
  expect(await bridge.list('owner')).toEqual([])
})

it('rejects a late decision intended for a different project node', async () => {
  const { ctx, bridge, request } = await fixture(true, [
    toolCallResponse('stale-node', 'canti_dispatch_decide', { requestId: 'task:old-attempt', mode: 'spawn', reason: 'An earlier node choice.' }),
    textResponse('No current decision.'),
  ])
  const decisions = new DispatchDecisions(ctx, bridge, 5000)
  await expect(decisions.decide({ ...request, context: 'Current node', authorize: () => {} })).rejects.toThrow('without a durable dispatch decision')
  expect(await bridge.list('owner')).toEqual([])
})

it('recovers a coordinator prompt admission gap with the same native request identity', async () => {
  const { ctx, bridge, request, adapter } = await fixture(true, [
    toolCallResponse('recovered-choice', 'canti_dispatch_decide', { requestId: 'task:attempt-1', mode: 'spawn', reason: 'Independent node work.' }),
  ])
  const prompt = vi.spyOn(ctx.sessionController, 'prompt').mockRejectedValueOnce(new Error('Admission unavailable'))
  const selection = { ...request, context: 'Recover this node', authorize: () => {} }
  const interrupted = new DispatchDecisions(ctx, bridge, 5000)
  await expect(interrupted.decide(selection)).rejects.toThrow('Admission unavailable')
  await interrupted.dispose()
  const recovered = new DispatchDecisions(ctx, bridge, 5000)
  expect(await recovered.decide(selection)).toMatchObject({ mode: 'spawn' })
  expect(prompt.mock.calls[0]?.[0].requestId).toBe(prompt.mock.calls[1]?.[0].requestId)
  expect(prompt.mock.calls[0]?.[0].sessionId).toBe(prompt.mock.calls[1]?.[0].sessionId)
  expect(adapter.requests).toHaveLength(1)
})

it('consumes a retained ancestor recovery relay without another model request', async () => {
  const { ctx, bridge, request, adapter } = await fixture()
  const child = await bridge.launch(request)
  await vi.waitFor(() => { expect(ctx.agents.get(SessionId(child))).toBeUndefined() })
  await bridge.continue(child, createUserMessage({ content: [{ type: 'text', text:
    `Orsus recovery relay ${child}: retain this native ancestor while its existing descendant receives a continuation.` }],
  source: { kind: 'user', rpcId: brandString<SessionRequestId>(`canti-ancestor-recovery:${child}`) } }))
  await vi.waitFor(() => { expect(ctx.agents.get(SessionId(child))).toBeUndefined() })
  expect(adapter.requests).toHaveLength(1)
  await bridge.continue(child, createUserMessage({ content: [{ type: 'text', text: 'Continue the actual work.' }], source: { kind: 'user' } }))
  await vi.waitFor(() => { expect(ctx.agents.get(SessionId(child))).toBeUndefined() })
  expect(adapter.requests).toHaveLength(2)
})
