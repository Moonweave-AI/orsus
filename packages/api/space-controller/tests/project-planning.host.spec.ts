/** Project planning via a bound native Agent, its retained Session, and human adoption of the saved draft. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { ModelSelection } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/cantilune-agent-loop-testkit'
import CantiluneTools from '@moonweaveai/cantilune-cantilune-tools'
import DataTree from '@moonweaveai/cantilune-data-tree'
import PermissionPresets from '@moonweaveai/cantilune-permission-presets'
import ProjectGraph from '@moonweaveai/cantilune-project-graph'
import SandboxPolicy from '@moonweaveai/cantilune-sandbox-policy'
import { SessionId } from '@moonweaveai/cantilune-session'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import SessionTitle from '@moonweaveai/cantilune-session-title'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import SubagentRuntime from '@moonweaveai/cantilune-subagent'
import * as Fork from '@moonweaveai/cantilune-subagent-fork-in-process'
import * as Spawn from '@moonweaveai/cantilune-subagent-spawn-in-process'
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
    root = await mkdtemp(join(tmpdir(), 'cantilune-project-planning-'))
    roots.push(root)
  }
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  const adapter = new class extends MockAdapter {
    override listModels(provider: string) { return Promise.resolve([{ provider, id: 'fixture', name: 'Fixture model' }]) }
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
  await ctx.plugin(SessionTitle, { fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 40 })
  await ctx.plugin(SubagentRuntime, { maxDepth: 4 })
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  await ctx.plugin(Fork, { providerName: 'fork' })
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

const draftTool = 'canti_project_plan_draft'
const plan = { goal: 'Publish the research brief.', milestones: [{ title: 'Reviewed brief',
  tasks: [{ title: 'Draft the brief', objective: 'Write the first version.' }] }] }

async function bound(test: Awaited<ReturnType<typeof boot>>) {
  const { registry, controller } = test
  const space = await registry.createSpace('Project planning')
  const member = await registry.upsertAgent({ spaceId: space.id, name: 'Brief planner', duty: 'Plan projects',
    instructions: 'Prepare ordered milestones.', modelId: 'planner/fixture', toolPreset: 'workspace-write',
    mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const { project } = await controller.applyProject({ spaceId: space.id, action: 'create', requestId: 'plan-project',
    project: { title: 'Research brief', description: 'Publish the brief.', agentBindings: [{ agentId: member.id, role: 'Planner' }] } })
  return { space, member, project }
}

it('opens the bound planner Session, finds it after a reload and lets the owner adopt the saved draft once', async () => {
  const test = await boot([toolCallResponse('read', draftTool, {}), toolCallResponse('write', draftTool, { plan }), textResponse('Ready.')])
  const { controller, ctx, registry } = test
  const { space, member, project } = await bound(test)
  await expect(controller.getProjectPlanningSession({ projectId: project.projectId })).resolves.toEqual({ sessionId: null })
  const kickoff = await controller.startProjectPlanning({ projectId: project.projectId, agentId: member.id, requestId: 'kickoff' })
  const agent = ctx.agents.get(SessionId(kickoff.sessionId))
  if (agent === undefined) throw new Error('Expected the native planning Agent')
  await agent.whenIdle()
  await expect(controller.getProjectPlanningSession({ projectId: project.projectId, actorId: 'owner' }))
    .resolves.toEqual({ sessionId: kickoff.sessionId })

  const draft = registry.structuredPlan(project.projectId, 'owner')
  const milestone = draft.versions[0]?.plan.milestones[0]
  const task = draft.versions[0]?.plan.taskBlueprints[0]
  if (milestone === undefined || task === undefined) throw new Error('Expected the saved draft to keep its milestone and task')
  const adoption = { projectId: project.projectId, expectedRevision: draft.revision, draftVersion: 1,
    milestoneIds: [milestone.id], taskBlueprintIds: [task.id], requestId: 'accept-draft' }
  await controller.adoptProjectPlan(adoption)
  await controller.adoptProjectPlan({ ...adoption, actorId: 'owner' })
  expect(registry.snapshot(space.id).taskMeta).toHaveLength(1)
})
