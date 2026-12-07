/** Assigned task planning via a native Agent, committed drafts, and human selection. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { ModelSelection } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { SessionRequestId } from '@moonweaveai/cantilune-api-session-controller'
import { brandString } from '@moonweaveai/cantilune-brand'
import CantiluneTools from '@moonweaveai/cantilune-cantilune-tools'
import DataTree from '@moonweaveai/cantilune-data-tree'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import PermissionPresets from '@moonweaveai/cantilune-permission-presets'
import ProjectGraph from '@moonweaveai/cantilune-project-graph'
import SandboxPolicy from '@moonweaveai/cantilune-sandbox-policy'
import { SessionId } from '@moonweaveai/cantilune-session'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import Storage from '@moonweaveai/cantilune-storage'
import * as Domain from '@moonweaveai/cantilune-storage-domain'
import * as Sqlite from '@moonweaveai/cantilune-storage-sqlite'
import { afterEach, expect, it } from 'vitest'
import { createSessionTestController } from '../../session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SpaceController from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function boot(script: ConstructorParameters<typeof MockAdapter>[0], root?: string) {
  if (root === undefined) {
    root = await mkdtemp(join(tmpdir(), 'cantilune-task-planning-'))
    roots.push(root)
  }
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  const adapter = new class extends MockAdapter {
    override listModels() { return Promise.resolve([{ provider: 'fixture', id: 'fixture', name: 'Fixture model' }]) }
  }(script)
  ctx.effect(() => ctx.llm.registerAdapter(['fixture', 'planner'], adapter))
  ctx.effect(() => ctx.systemPrompt.section({ name: 'other-workspace', order: 1, text: 'Unrelated workspace details.' }))
  await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } } })
  await ctx.plugin(AgentLoop, { agents: [] })
  const defaultWrites: ModelSelection[] = []
  const sessions = createSessionTestController(ctx, {
    defaultModelSelection: () => defaultWrites.at(-1) ?? { provider: 'fixture', model: 'fixture' },
    saveDefaultModelSelection: async (selection) => { defaultWrites.push(selection) },
    cwd: root,
  })
  await ctx.plugin(CantiluneTools)
  const plugin = await ctx.plugin(SpaceController, { autoReview: false, trashSweepIntervalMs: 0 })
  return { ctx, root, sessions, adapter, plugin, defaultWrites, controller: ctx.spaceController, registry: ctx.spaceRegistry }
}

const draftTool = 'canti_task_plan_draft'
const proposal = { expectedRevision: 0, plan: { goal: 'Check the survey', steps: [{ title: 'Read the responses' },
  { title: 'Compare against last year', acceptance: ['Comparison is documented'] }, { title: 'Review the result' }] } }

async function assigned(test: Awaited<ReturnType<typeof boot>>) {
  const { registry, controller } = test
  const space = await registry.createSpace('Task planning')
  const member = await registry.upsertAgent({ spaceId: space.id, name: 'Survey planner', duty: 'Plan assigned tasks',
    instructions: 'Prepare ordered survey checks.', modelId: 'planner/fixture', toolPreset: 'workspace-write',
    mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const { page } = await controller.createPage({ spaceId: space.id, title: 'Review responses', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain',
    actorId: 'owner', assigneeAgentId: member.id,
    taskAgreement: { requestId: 'create-survey-task', objective: 'Compare this year’s survey responses.', acceptanceCriteria: '' } })
  const request = { taskId: page.id, plannerId: member.id, expectedRevision: 0, requestId: 'draft-survey' }
  return { space, member, page, request }
}

it('drafts only this task and selects ordered steps atomically without creating tasks or a run', async () => {
  const test = await boot([toolCallResponse('draft', draftTool, proposal), textResponse('Draft saved.')])
  const { controller, ctx, registry, adapter, defaultWrites } = test
  const { request, space, page } = await assigned(test)
  const defaultSelection = ctx.agentDefaultModel.currentSelection()
  const signal = new AbortController().signal
  const kickoff = await controller.startTaskPlanning(request, signal)
  const agent = ctx.agents.get(SessionId(kickoff.sessionId))
  if (agent === undefined) throw new Error('Expected the native planning Agent')
  await agent.whenIdle()
  expect(await controller.startTaskPlanning(request, signal)).toEqual(kickoff)
  expect(adapter.requests).toHaveLength(2)
  expect(adapter.requests.every(options => options.provider === 'planner')).toBe(true)
  expect(ctx.agentDefaultModel.currentSelection()).toEqual(defaultSelection)
  expect(defaultWrites).toEqual([])
  expect(adapter.requests[0]?.tools?.map(tool => tool.name)).toEqual([draftTool])
  const input = JSON.stringify(adapter.requests[0]?.messages)
  expect(input).toContain('Compare this year’s survey responses.')
  expect(input).toContain('Prepare ordered survey checks.')
  expect(input).not.toContain('Unrelated workspace details.')
  const draft = registry.structuredPlan(page.id, 'owner')
  expect(draft).toMatchObject({ activeVersion: null, draftVersion: 1, versions: [{
    source: 'task_agent', status: 'draft', plan: { phases: proposal.plan.steps.map(step => ({ title: step.title })) },
  }] })
  await expect(registry.applyPlan({ ownerPageId: page.id, actorId: 'owner', requestId: 'agent-activate',
    expectedRevision: draft.revision, action: 'activate' }, () => undefined)).rejects.toMatchObject({ code: 'page/forbidden' })
  const review = { ownerPageId: page.id, expectedRevision: draft.revision, requestId: 'owner-review',
    action: 'adopt_task_draft' as const, taskSelection: { draftVersion: 1, phaseIds: ['step-3', 'step-1'] } }
  const conflicting = { ...review, requestId: 'competing-review', taskSelection: { draftVersion: 1, phaseIds: ['step-2'] } }
  const results = await Promise.allSettled([controller.applyStructuredPlan(review), controller.applyStructuredPlan(conflicting)])
  expect(results[0]).toMatchObject({ status: 'fulfilled', value: { plan: { activeVersion: 2, draftVersion: null } } })
  expect(results[1]).toMatchObject({ status: 'rejected', reason: { code: 'page/revision-conflict' } })
  const retried = await controller.applyStructuredPlan(review)
  expect(retried.plan.versions[1]?.plan.phases.map(step => step.title)).toEqual(['Read the responses', 'Review the result'])
  expect(registry.snapshot(space.id).runs).toEqual([])
  expect(registry.snapshot(space.id).pages.filter(page => page.kind === 'task')).toHaveLength(1)
})

it('preserves draft ownership and the native Session across restart, and refuses fork or revoked assignment', async () => {
  const test = await boot([toolCallResponse('draft', draftTool, proposal), textResponse('Draft saved.')])
  const { request, page } = await assigned(test)
  const signal = new AbortController().signal
  const { sessionId } = await test.controller.startTaskPlanning(request, signal)
  const sid = SessionId(sessionId)
  await test.ctx.agents.get(sid)?.whenIdle()
  expect(test.ctx.sessions.checkUse(sid, 'fork')?.message).toMatch(/cannot be forked/)
  await test.plugin.dispose()
  expect(test.ctx.sessions.checkUse(sid, 'open')?.message).toMatch(/requires its task-planning owner/)
  await test.ctx.fiber.dispose()

  const restored = await boot([], test.root)
  const { registry, ctx, controller } = restored
  expect(registry.structuredPlan(page.id, 'owner').draftVersion).toBe(1)
  expect(await controller.startTaskPlanning(request, signal)).toEqual({ sessionId })
  const live = ctx.agents.get(sid)
  if (live === undefined) throw new Error('Expected the restored planning Agent')
  expect(ctx.tools.schemas(live).map(tool => tool.name)).toEqual([draftTool])
  const discard = await controller.applyStructuredPlan({ ownerPageId: page.id, requestId: 'discard',
    expectedRevision: 1, action: 'adopt_task_draft', taskSelection: { draftVersion: 1, phaseIds: [] } })
  expect(discard.plan).toMatchObject({ activeVersion: null, draftVersion: null, versions: [{ status: 'superseded' }] })
  await controller.updatePage({ pageId: page.id, expectedHeadId: page.headRevisionId, assigneeAgentId: null, actorId: 'owner' })
  expect(ctx.sessions.checkUse(sid, 'open')?.message).toMatch(/current assignment/)
  const attempted = await ctx.tools.execute({ agent: live, callId: ToolCallId('after-revocation'),
    name: draftTool, arguments: { ...proposal, expectedRevision: 2 }, signal })
  expect(attempted.isError).toBe(true)
  await expect(restored.sessions.prompt({ sessionId: sid, requestId: brandString<SessionRequestId>('after-revocation'),
    mode: 'queue', content: [{ type: 'text', text: 'Try to update again.' }] }, signal)).rejects.toThrow(/current assignment/)
  expect(registry.structuredPlan(page.id, 'owner').revision).toBe(2)
})
