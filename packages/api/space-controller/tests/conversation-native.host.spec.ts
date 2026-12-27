import ProjectGraph from '@moonweaveai/orsus-project-graph'
import DataTree from '@moonweaveai/orsus-data-tree'
import { spaceAdapter } from '@moonweaveai/orsus-data-sources/src/space.ts'
/** Ordinary native tools retain local RPC ownership and current Session permissions. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import SpaceRegistry, { pageMutationRevision } from '@moonweaveai/orsus-space'
import { structuredPlan } from '@moonweaveai/orsus-space/types'
import SessionStore, { Session, SessionId, SessionLogOffset } from '@moonweaveai/orsus-session'
import AgentRegistry from '@moonweaveai/orsus-agent'
import type { Agent } from '@moonweaveai/orsus-agent'
import LlmRuntime, { LlmAdapter, createUserMessage, ToolCallId } from '@moonweaveai/orsus-llm'
import type { StreamChunk, UserMessage } from '@moonweaveai/orsus-llm'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SessionRequestId } from '@moonweaveai/orsus-api-session-controller'
import { createScope } from '@moonweaveai/orsus-scope'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import PermissionPresets from '@moonweaveai/orsus-permission-presets'
import OrsusToolRegistry, { ProjectRunId } from '@moonweaveai/orsus-workspace-tools'
import type { ProjectRunRecord } from '@moonweaveai/orsus-workspace-tools'
import * as Space from '@moonweaveai/orsus-workspace-tools/space'
import * as Content from '@moonweaveai/orsus-workspace-tools/content'
import * as Work from '@moonweaveai/orsus-workspace-tools/work'
import * as Agency from '@moonweaveai/orsus-workspace-tools/agency'
import SpaceController from '../src/index.ts'
import { assertHelperScope } from '../src/delegation.ts'
import { recordNativeDispatch } from '../src/native-conversation-context.ts'
import { notifyProjectRun } from '../src/project-run-notify.ts'
import { createSessionTestController } from '../../session-controller/tests/test-remote.ts'
import { GoalService } from '@moonweaveai/orsus-goal'

declare module '@moonweaveai/orsus-typert-protocol' {
  interface PrincipalMap {
    /** Remote caller with no local-owner native access. */
    'native-conversation-test-guest': { readonly kind: 'native-conversation-test-guest' }
  }
}

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    /** Trusted runtime context following a direct user prompt. */
    'native-conversation-test-context': { kind: 'native-conversation-test-context'; form: 'snapshot' | 'instructions' | 'catalog'; sections: { name: string; text: string }[] }
  }
}

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

class MetadataOnlyAdapter extends LlmAdapter {
  async * stream(): AsyncIterable<StreamChunk> { throw new Error('native conversation fixtures never invoke a model') }
  override listModels() { return Promise.resolve([{ provider: 'fixture', id: 'selected', name: 'Fixture selected' }]) }
}

async function fixture(meta?: { agentPreset?: string }) {
  const root = await mkdtemp(join(tmpdir(), 'orsus-native-conversation-'))
  const ctx = new Context(); resources.push({ ctx, root })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  ctx.effect(() => ctx.dataTree.register(spaceAdapter(ctx)))
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['fixture'], new MetadataOnlyAdapter())
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(OrsusToolRegistry)
  for (const provider of [Space, Content, Work, Agency]) await ctx.plugin(provider)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: {
    'read-only': { sandbox: 'read-only', approval: 'ask' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  } })
  const controller = await ctx.plugin(SpaceController, { trashSweepIntervalMs: 0 })
  const sessionId = SessionId('ordinary-native-conversation')
  const baseSession = Session.create(sessionId)
  const session = meta === undefined ? baseSession : Session.create(sessionId, undefined, { ...baseSession.header, ...meta })
  const unused = (): never => { throw new Error('this fixture does not invoke a model') }
  const agent = { id: session.id } as Agent
  let agentContext = ctx
  await ctx.plugin(Object.assign((inner: Context) => { agentContext = createScope(inner, agent).ctx },
    { inject: ['tools', 'systemPrompt'] }))
  const injected: UserMessage[] = [], followed: UserMessage[] = []
  const enqueue = (target: 'next-step' | 'next-turn', message: UserMessage): void => {
    session.append('agent/inbox/spliced', { target, start: 0, inserted: [message] })
    ;(target === 'next-step' ? injected : followed).push(message)
  }
  Object.assign(agent, { session, ctx: agentContext, status: 'idle', options: { provider: 'fixture', model: 'selected' },
    inbox: { nextTurn: [], nextStep: [], clear: unused, append: unused, prepend: unused,
      replace: unused, remove: unused, splice: unused },
    send: unused, followup: (message: UserMessage) => { enqueue('next-turn', message) }, steer: unused,
    inject: (message: UserMessage) => { enqueue('next-step', message) }, cancel: unused,
    runMaintenance: unused, whenIdle: async () => {} })
  await ctx.agents.register(agent)
  const prompt = (remote = false) => session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Create a research project and assign tasks.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>(`prompt-${session.seq}`),
      ...(remote ? { principal: { kind: 'native-conversation-test-guest' as const } } : {}) },
  }), { surfaceOp: 'append' })
  let calls = 0
  const run = (name: string, args: object) => ctx.tools.execute({ agent, callId: ToolCallId(`call-${++calls}`),
    name, arguments: args, signal: new AbortController().signal })
  return { root, ctx, session, agent, prompt, run, controller, injected, followed }
}

it('installs native tools at ordinary creation and persists real projects with a human conversation work set', async () => {
  const { ctx, agent, session, prompt, run } = await fixture()
  expect(ctx.tools.schemas(agent).map(tool => tool.name)).toContain('canti_project_apply')
  expect(ctx.tools.schemas()).toEqual([])
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))).toBeUndefined()
  prompt()
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Current request context.' }],
    source: { kind: 'native-conversation-test-context', form: 'snapshot', sections: [] } }), { surfaceOp: 'append' })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Workspace instructions.' }],
    source: { kind: 'native-conversation-test-context', form: 'instructions', sections: [] } }), { surfaceOp: 'append' })
  const created = await run('canti_space_apply', { action: 'create', changes: { title: 'Research space' }, requestId: 'create-space' })
  expect(created.isError).toBeFalsy()
  const space = ctx.spaceRegistry.listSpaces().find(item => item.title === 'Research space')!
  expect(space).toBeDefined()
  const project = await run('canti_project_apply', { action: 'create', spaceId: space.id,
    project: { title: 'Diffusion experiments', description: 'Compare controlled sampling experiments.' }, requestId: 'create-project' })
  expect(project.isError).toBeFalsy()
  expect(ctx.spaceRegistry.listProjects(space.id, 'owner').map(item => item.title)).toEqual(['Diffusion experiments'])
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))).toMatchObject({ aiMemberId: null,
    authorizedBy: 'owner', spaceId: space.id, purpose: 'conversation' })
  expect(agent.options).toEqual({ provider: 'fixture', model: 'selected' })
  expect(session.snapshotEvents().some(event => event.type === 'permission/preset')).toBe(false)
  expect((await run('canti_project_apply', { action: 'create', spaceId: space.id,
    project: { title: 'Diffusion experiments', description: 'Compare controlled sampling experiments.' }, requestId: 'create-project' })).isError).toBeFalsy()
  expect(ctx.spaceRegistry.listProjects(space.id, 'owner')).toHaveLength(1)
})

it('does not install native org tools on minimal-preset sessions', async () => {
  const { ctx, agent } = await fixture({ agentPreset: 'minimal' })
  expect(ctx.tools.schemas(agent)).toEqual([])
})

it('adds and removes the native tools when a blank Session switches its preset', async () => {
  const { ctx, agent } = await fixture()
  let preset = 'minimal'
  ctx.provide('agentPresets', { composedPreset: () => preset })
  const names = () => ctx.tools.schemas(agent).map(tool => tool.name)
  expect(names()).toContain('canti_project_apply')

  ctx.emit('agent-preset/selected', SessionId('unknown-session'), 'minimal')
  const unannounced: Agent = { ...agent, id: SessionId('unannounced'), session: Session.create(SessionId('unannounced')) }
  const detach = ctx.agents.enter(unannounced, agent)
  ctx.emit('agent-preset/selected', unannounced.id, 'minimal')
  expect(names()).toContain('canti_project_apply')
  detach()

  ctx.emit('agent-preset/selected', agent.id, 'minimal')
  await vi.waitFor(() => { expect(names()).toEqual([]) })
  // Selecting the minimal preset again finds nothing left to remove.
  ctx.emit('agent-preset/selected', agent.id, 'minimal')
  preset = 'standard'
  ctx.emit('agent-preset/selected', agent.id, 'standard')
  expect(names()).toContain('canti_project_apply')
})

it('reports native tools that a preset switch could not remove', async () => {
  const { ctx, agent } = await fixture({ agentPreset: 'minimal' })
  let preset = 'standard'
  ctx.provide('agentPresets', { composedPreset: () => preset })
  const failure = new Error('fixture removal failure')
  vi.spyOn(ctx.orsusTools, 'install').mockReturnValueOnce(async () => { throw failure })
  const logged = vi.spyOn(ctx.logger, 'error')
  ctx.emit('agent-preset/selected', agent.id, 'standard')
  preset = 'minimal'
  ctx.emit('agent-preset/selected', agent.id, 'minimal')
  await vi.waitFor(() => {
    expect(logged).toHaveBeenCalledWith('Native tools could not be removed after a preset switch.', failure)
  })
})

it('reports a Session as settling until every ended turn is recorded', async () => {
  const { ctx, session } = await fixture()
  const sessionId = String(session.id)
  expect(ctx.spaceController.isSettling(sessionId)).toBe(false)
  for (const turn of [1, 2]) {
    session.append('turn/start', { turn })
    ctx.emit('session/event', session, session.append('turn/end', { turn, reason: { kind: 'completed' } }))
    expect(ctx.spaceController.isSettling(sessionId)).toBe(true)
  }
  await vi.waitFor(() => { expect(ctx.spaceController.isSettling(sessionId)).toBe(false) })
})

it('rejects absent, remote, and child authorization without creating application records', async () => {
  const { ctx, agent, prompt, run } = await fixture()
  const input = { action: 'create', changes: { title: 'Unauthorized' }, requestId: 'unauthorized' }
  expect((await run('canti_space_apply', input)).isError).toBe(true)
  prompt(true)
  expect((await run('canti_space_apply', input)).isError).toBe(true)
  prompt()
  const child: Agent = { ...agent, id: SessionId('child-native'), session: Session.create(SessionId('child-native')) }
  Object.assign(child, { ctx: createScope(ctx, child).ctx })
  const detach = ctx.agents.enter(child, agent)
  await ctx.agents.announce(child, 'startup')
  child.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Create a space.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>('child-prompt') } }), { surfaceOp: 'append' })
  const result = await ctx.tools.execute({ agent: child, callId: ToolCallId('child-call'), name: 'canti_space_apply',
    arguments: input, signal: new AbortController().signal })
  expect(result.isError).toBe(true)
  detach()
  const resumedId = SessionId('resumed-child-native')
  const resumed: Agent = { ...agent, id: resumedId, session: Session.create(resumedId, undefined,
    { ...agent.session.header, id: resumedId, origin: 'subagent', delegationDepth: 1 }) }
  Object.assign(resumed, { ctx: createScope(ctx, resumed).ctx })
  await ctx.agents.register(resumed)
  resumed.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Create a space.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>('resumed-child-prompt') } }), { surfaceOp: 'append' })
  expect((await ctx.tools.execute({ agent: resumed, callId: ToolCallId('resumed-child-call'), name: 'canti_space_apply',
    arguments: input, signal: new AbortController().signal })).isError).toBe(true)
  expect(ctx.spaceRegistry.listSpaces()).toEqual([])
})

it('rechecks read-only mode and edit confirmation even for cached successful mutations', async () => {
  const { ctx, agent, prompt, run } = await fixture()
  prompt()
  const space = await ctx.spaceRegistry.createSpace('Read-only checks')
  const input = { action: 'create', spaceId: space.id, project: { title: 'Recorded project' }, requestId: 'recorded-project' }
  expect((await run('canti_project_apply', input)).isError).toBeFalsy()
  ctx.permissionPresets.set(agent.session, 'read-only')
  expect((await run('canti_project_apply', input)).isError).toBe(true)
  expect((await run('canti_project_query', { view: 'list', spaceId: space.id })).isError).toBeFalsy()
  ctx.permissionPresets.set(agent.session, 'workspace-write')
  await ctx.spaceRegistry.updateSettings(space.id, space.settings.revision,
    { confirm: { ...space.settings.confirm, edit: 'confirm' } })
  const denied = await run('canti_project_apply', { ...input, requestId: 'requires-confirmation' })
  expect(denied.isError).toBe(true)
  expect(JSON.stringify(denied)).toContain('APPROVAL_REQUIRED')
  expect(ctx.spaceRegistry.listProjects(space.id, 'owner')).toHaveLength(1)

  // When ApprovalService exposes request() and approves, edit confirmation prompts and applies.
  let askedTool: string | undefined
  const approvalStub = ctx.get('approval')!
  // The fixture stub may lack request(); restore whatever own property it had.
  const previous = Object.getOwnPropertyDescriptor(approvalStub, 'request')
  approvalStub.request = (req) => {
    askedTool = req.toolName
    return Promise.resolve('allowed-once' as const)
  }
  try {
    agent.session.append('turn/start', { turn: 99 })
    const allowed = await run('canti_project_apply', { ...input, project: { title: 'Confirmed project' }, requestId: 'confirmed-project' })
    agent.session.append('turn/end', { turn: 99, reason: { kind: 'completed' } })
    expect(askedTool).toBe('canti:projectApply')
    expect(allowed.isError).toBeFalsy()
    expect(ctx.spaceRegistry.listProjects(space.id, 'owner')).toHaveLength(2)
  } finally {
    if (previous === undefined) Reflect.deleteProperty(approvalStub, 'request')
    else Object.defineProperty(approvalStub, 'request', previous)
  }
})

it('observes and controls a retained project only with current ordinary owner authority', async () => {
  const { ctx, agent, prompt, run } = await fixture()
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Independent project review')
  const profile = { spaceId: space.id, duty: '', instructions: '', modelId: 'fixture/selected',
    toolPreset: 'workspace-write', avatar: { kind: 'monogram' } } as const
  const reviewer = await registry.upsertAgent({ ...profile, name: 'Reviewer', mayOwnTasks: false })
  const delivery = await registry.upsertAgent({ ...profile, name: 'Delivery', mayOwnTasks: true })
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'create', requestId: 'review-project',
    project: { title: 'Measured result' } })
  const other = await registry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'create', requestId: 'unrelated-project',
    project: { title: 'Unrelated project' } })
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'create_draft',
    expectedRevision: 0, requestId: 'review-plan', plan: structuredPlan.parse({ goal: 'Deliver a measured result',
      phases: [{ id: 'measure', title: 'Measure' }], acceptanceRules: ['Independent review of the retained result.'] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'activate',
    expectedRevision: draft.revision, requestId: 'active-review-plan' })
  const task = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Verify the result',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const prerequisite = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Provide source data',
    bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.saveTask(task.page.id, 1, { objective: 'Verify the source calculations', expectedOutputs: ['A checked result'],
    acceptanceCriteria: 'The result matches the source data' })
  await registry.updatePage(task.page.id, { assigneeAgentId: delivery.id })
  await registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: 'link-review-task', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId, dependencyTaskIds: [prerequisite.page.id] })

  const projectRun = (args: object) => run('canti_project_run', { projectId: project.projectId, ...args })
  const resultValue = (result: Awaited<ReturnType<typeof projectRun>>): unknown => {
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
    const text = result.content.find(item => item.type === 'text')
    if (text === undefined) throw new Error('The project tool did not return a JSON result')
    return JSON.parse(text.text)
  }
  const observe = { action: 'observe', requestId: 'observe-project' }
  const start = { action: 'start', reviewerAgentId: reviewer.id, deliveryAgentId: delivery.id, requestId: 'start-project' }
  const unauthorized = await projectRun(observe)
  expect(unauthorized.isError).toBe(true)
  expect(JSON.stringify(unauthorized.content)).toContain('current local-owner conversation prompt')
  prompt()
  ctx.permissionPresets.set(agent.session, 'read-only')
  expect(resultValue(await projectRun(observe))).toEqual({ items: [] })
  const readOnlyStart = await projectRun(start)
  expect(readOnlyStart.isError).toBe(true)
  expect(JSON.stringify(readOnlyStart.content)).toContain('permit reading only')
  expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toEqual([])

  const reviewRequest = () => run('canti_review_request', { taskId: task.page.id, reviewerAgentId: reviewer.id,
    requestId: 'independent-review' })
  const readOnlyReview = await reviewRequest()
  expect(JSON.stringify(readOnlyReview.content)).toContain('permissions permit reading only')

  ctx.permissionPresets.set(agent.session, 'workspace-write')
  // The tool gate admits the conversation, but the operation's own authority check no longer finds it among the roots.
  const rootAgents = ctx.agents.roots.bind(ctx.agents)
  for (const [refusedCall, reason] of [[() => projectRun(observe), 'project execution requires current ordinary owner authority'],
    [reviewRequest, 'requires current ordinary owner execution authority']] as const) {
    const roots = vi.spyOn(ctx.agents, 'roots')
      .mockImplementation(() => String(new Error().stack).includes('holdsOwnerConversation') ? [] : rootAgents())
    const refused = await refusedCall()
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused.content)).toContain(reason)
    roots.mockRestore()
  }
  // With its authority intact, the same check lets the review reach the review service.
  const reviews = ctx.get('nativeReviews')!
  const checked = vi.spyOn(reviews, 'request').mockImplementationOnce((_input, authorize) => {
    expect(() => { authorize?.() }).not.toThrow()
    return Promise.reject(new Error('review admission stopped after its authority check'))
  })
  expect(JSON.stringify((await reviewRequest()).content)).toContain('stopped after its authority check')
  checked.mockRestore()

  const agreement = () => registry.snapshot(space.id, 'owner').taskMeta.find(item => item.pageId === task.page.id)!
  const { objective, acceptanceCriteria } = agreement()
  await registry.updatePage(task.page.id, { assigneeAgentId: null })
  await registry.saveTask(task.page.id, agreement().revision, { objective: ' ', acceptanceCriteria: '' })
  const unready = await projectRun({ ...start, requestId: 'start-unready' })
  expect(unready.isError).toBe(true)
  expect(JSON.stringify(unready.content)).toContain('is missing: executor, objective, acceptance criteria.')
  expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toEqual([])
  await registry.saveTask(task.page.id, agreement().revision, { objective, acceptanceCriteria })
  await registry.updatePage(task.page.id, { assigneeAgentId: delivery.id })

  const missingMembers = await projectRun({ action: 'start', requestId: 'start-without-members' })
  expect(missingMembers.isError).toBe(true)
  expect(JSON.stringify(missingMembers.content)).toContain('select actual independent reviewer and delivery members')
  const started = resultValue(await projectRun(start))
  const retained = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (retained === undefined) throw new Error('The project execution was not retained')
  expect(started).toMatchObject({ id: retained.id, projectId: project.projectId, authorizer: 'owner',
    initiatorSessionId: agent.id, taskIds: [task.page.id] })
  await expect.poll(() => ctx.nativeProjectRuns.get(retained.id).phase).toBe('waiting')
  const waiting = ctx.nativeProjectRuns.get(retained.id)
  const observation = { items: [{ ...waiting, sourceRepairReceipts: [] }] }
  expect(resultValue(await projectRun(observe))).toEqual(observation)
  expect(resultValue(await projectRun({ ...observe, projectRunId: retained.id }))).toEqual(observation)
  const foreignObservation = await projectRun({ ...observe, projectId: other.projectId, projectRunId: retained.id })
  expect(foreignObservation.isError).toBe(true)
  expect(JSON.stringify(foreignObservation.content)).toContain('belongs to another scope')

  const pause = { action: 'pause', projectRunId: retained.id, expectedRevision: waiting.revision, requestId: 'pause-project' }
  const otherScope = await projectRun({ ...pause, projectId: other.projectId })
  expect(otherScope.isError).toBe(true)
  expect(JSON.stringify(otherScope.content)).toContain('belongs to another scope')
  const stale = await projectRun({ ...pause, expectedRevision: waiting.revision - 1, requestId: 'stale-pause-project' })
  expect(stale.isError).toBe(true)
  expect(JSON.stringify(stale.content)).toContain('read its current revision')
  expect(ctx.nativeProjectRuns.get(retained.id)).toEqual(waiting)
  expect(resultValue(await projectRun(pause))).toMatchObject({ id: retained.id, phase: 'paused' })
  const paused = ctx.nativeProjectRuns.get(retained.id)
  ctx.permissionPresets.set(agent.session, 'read-only')
  const cancel = { action: 'cancel', projectRunId: retained.id, expectedRevision: paused.revision, requestId: 'cancel-project' }
  const readOnlyCancel = await projectRun(cancel)
  expect(readOnlyCancel.isError).toBe(true)
  expect(JSON.stringify(readOnlyCancel.content)).toContain('permit reading only')
  expect(ctx.nativeProjectRuns.get(retained.id)).toEqual(paused)
  ctx.permissionPresets.set(agent.session, 'workspace-write')
  expect(resultValue(await projectRun(cancel))).toMatchObject({ id: retained.id, phase: 'cancelled' })
  // A task can lose its AI executor after the project was admitted; dispatch checks it again.
  await registry.updatePage(task.page.id, { assigneeAgentId: null })
  const runs = ctx.nativeProjectRuns
  // The admission check would refuse first, so only the executor check at dispatch is exercised.
  const admission = runs['assert']
  runs['assert'] = () => {}
  await expect(runs['execute'](ctx.nativeProjectRuns.get(retained.id), task.page.id, 'dispatch')).rejects.toThrow('The task needs an AI executor.')
  runs['assert'] = admission
  await registry.updatePage(task.page.id, { assigneeAgentId: delivery.id })
  expect(registry.snapshot(space.id, 'owner').runs).toEqual([])
  expect(registry.snapshot(space.id, 'owner').acceptances).toEqual([])
})

it('withdraws controller-owned native registrations on reload and reinstalls existing root Sessions', async () => {
  const { ctx, agent, prompt, run, controller } = await fixture()
  prompt()
  await controller.dispose()
  expect(ctx.tools.schemas(agent)).toEqual([])
  await ctx.plugin(SpaceController, { trashSweepIntervalMs: 0 })
  expect((await run('canti_space_query', { view: 'list' })).isError).toBeFalsy()
  expect(ctx.tools.schemas(agent).map(tool => tool.name).filter(name => name === 'canti_project_apply')).toHaveLength(1)
})

it('replays RPC authorization while requiring a new owner prompt after a fork-inherited prefix', async () => {
  const { ctx, session, prompt } = await fixture()
  prompt()
  const events = session.snapshotEvents()
  const restored = Session.create(session.id, events, session.header)
  expect(ctx.sessionProjections.stateOf(restored, 'nativeConversationAuthorization')).toMatchObject({ localOwner: true })
  const childId = SessionId('forked-native-conversation')
  const child = Session.create(childId, events, { ...session.header, id: childId, isSeeded: true,
    parentSession: session.id }, SessionLogOffset(events.length))
  expect(ctx.sessionProjections.stateOf(child, 'nativeConversationAuthorization')).toMatchObject({ localOwner: false })
  child.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Continue this project.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>('new-fork-prompt') } }), { surfaceOp: 'append' })
  expect(ctx.sessionProjections.stateOf(child, 'nativeConversationAuthorization')).toMatchObject({ localOwner: true })
})

it('never falls back to local-owner authority when a Session receives an AI-member delegation', async () => {
  const { ctx, agent, prompt, run } = await fixture()
  prompt()
  const space = await ctx.spaceRegistry.createSpace('Delegated scope')
  const member = await ctx.spaceRegistry.upsertAgent({ spaceId: space.id, name: 'Reader', duty: 'Read selected inputs',
    instructions: '', modelId: 'fixture/selected', toolPreset: 'workspace-write', mayOwnTasks: true,
    avatar: { kind: 'monogram' } })
  await ctx.spaceRegistry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', aiMemberId: member.id, runId: null,
    sessionId: String(agent.id), purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const result = await run('canti_project_apply', { action: 'create', spaceId: space.id,
    project: { title: 'Outside delegation' }, requestId: 'no-owner-fallback' })
  expect(result.isError).toBe(true)
  expect(ctx.spaceRegistry.listProjects(space.id, 'owner')).toEqual([])
})

it('denies read-only controls and stronger worker instructions before reserving a control revision', async () => {
  const { ctx, agent, prompt, run } = await fixture()
  prompt()
  const space = await ctx.spaceRegistry.createSpace('Worker controls')
  const member = await ctx.spaceRegistry.upsertAgent({ spaceId: space.id, name: 'Full-access worker', duty: '',
    instructions: '', modelId: 'fixture/selected', toolPreset: 'danger-full-access', mayOwnTasks: true,
    avatar: { kind: 'monogram' } })
  const task = await ctx.spaceRegistry.createPage({ spaceId: space.id, title: 'Existing worker task',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  await ctx.spaceRegistry.transitionTask(task.page.id, 'queued', 'owner')
  const started = await ctx.spaceRegistry.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id,
    readablePageIds: [], toolPreset: 'danger-full-access', hold: true })
  await ctx.spaceRegistry.attachRunSession(started.run.id, 'existing-worker-session')
  await ctx.spaceRegistry.activateRun(started.run.id)
  await ctx.spaceRegistry.setRunPhase(started.run.id, 'paused', null, null)
  const revision = ctx.spaceRegistry.getRun(started.run.id).revision
  const control = { attemptId: started.run.id, action: 'resume_if_supported', expectedRevision: revision, requestId: 'resume-worker' }
  ctx.permissionPresets.set(agent.session, 'read-only')
  expect((await run('canti_agent_control', control)).isError).toBe(true)
  ctx.permissionPresets.set(agent.session, 'workspace-write')
  expect((await run('canti_agent_control', control)).isError).toBe(true)
  expect((await run('canti_agent_control', { ...control, action: 'message', payload: { message: 'Continue the work.' },
    requestId: 'message-worker' })).isError).toBe(true)
  expect(ctx.spaceRegistry.getRun(started.run.id)).toMatchObject({ phase: 'paused', revision })
})

it('creates actual task-owning profiles with a registered model and permissions bounded by the conversation', async () => {
  const { ctx, prompt, run } = await fixture()
  prompt()
  const space = await ctx.spaceRegistry.createSpace('Research personnel')
  const profile = { name: 'Literature researcher', duty: 'Review primary literature',
    instructions: 'Save cited findings as task outputs.', modelId: 'fixture/selected', toolPreset: 'workspace-write', mayOwnTasks: true }
  const input = { spaceId: space.id, action: 'create', profile, requestId: 'create-profile' }
  expect((await run('canti_team_apply', input)).isError).toBe(true)
  const created: unknown[] = []
  const directory: { id: string; name: string; pageId: string; status: 'active' }[] = []
  ctx.spaceRegistry.registerAgentDirectory({ list: () => directory, async create(spaceId, request) {
    created.push(request)
    const page = await ctx.spaceRegistry.createPage({ spaceId, title: request.name, kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
    directory.push({ id: 'resident-1', name: request.name, pageId: page.page.id, status: 'active' })
    return { id: 'resident-1', pageId: page.page.id, revision: 1 }
  } })
  expect((await run('canti_team_apply', input)).isError).toBeFalsy()
  expect(created).toEqual([expect.objectContaining({ name: profile.name, model: profile.modelId, permissionPreset: 'balanced' })])
  expect(ctx.spaceRegistry.snapshot(space.id).agents).toEqual([])
  expect(ctx.spaceRegistry.snapshot(space.id).directoryAgents).toEqual([expect.objectContaining({ id: 'resident-1', name: profile.name })])
  expect((await run('canti_team_query', { spaceId: space.id, view: 'list' })).isError).toBeFalsy()
  expect((await run('canti_team_apply', { ...input, profile: { ...profile, toolPreset: 'danger-full-access' },
    requestId: 'stronger-profile' })).isError).toBe(true)
  expect((await run('canti_team_apply', { ...input, profile: { ...profile, modelId: 'missing-provider/model' },
    requestId: 'unknown-model-profile' })).isError).toBe(true)
  expect(created).toHaveLength(1)
})

it('undoes a recorded routine operation through the owner conversation tool call', async () => {
  const { ctx, prompt, run } = await fixture()
  prompt()
  const space = await ctx.spaceRegistry.createSpace('Undo scope')
  const owner = (await ctx.spaceRegistry.inviteMember(space.id, null, 'Ada', 'owner', 'secret')).principalId
  const captured = await ctx.spaceRegistry.createPage({ spaceId: space.id, actorId: owner, title: 'Call the dentist', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const activityId = await ctx.spaceRegistry.recordActivity({ spaceId: space.id, actorId: owner, action: 'capture-task',
    pageId: captured.page.id, detail: 'Call the dentist', kind: 'routine', source: 'ui', inverse: { operation: 'page.trash',
      input: { pageId: captured.page.id, expectedStateRevision: pageMutationRevision(ctx.spaceRegistry.getPage(captured.page.id)!) } } })
  const undone = await run('canti_activity_undo', { spaceId: space.id, activityId, requestId: 'undo-from-conversation' })
  expect(undone.isError).toBeFalsy()
  expect(ctx.spaceRegistry.getPage(captured.page.id)?.lifecycle).toBe('trashed')
})

it('executes an agreed task with an empty prose body while preserving failures for explicitly selected unavailable inputs', async () => {
  const { ctx, agent, followed, injected } = await fixture()
  ctx.provide('sessionController', { prompt: async () => { throw new Error('Task continuation uses the retained Agent owner') } })
  const space = await ctx.spaceRegistry.createSpace('Task instructions')
  const member = await ctx.spaceRegistry.upsertAgent({ spaceId: space.id, name: 'Task worker', duty: '', instructions: '',
    modelId: 'fixture/selected', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await ctx.spaceRegistry.createPage({ spaceId: space.id, title: 'Agreed task', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain' })
  expect(task.revision.text).toBeNull()
  await ctx.spaceRegistry.transitionTask(task.page.id, 'queued', 'owner')
  const started = await ctx.spaceRegistry.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id,
    readablePageIds: [], toolPreset: 'workspace-write', hold: true })
  const admitted = await ctx.spaceController.executeHeldRun(started, { title: task.page.title,
    objective: 'Review primary sources.', acceptanceCriteria: 'Cite the evidence.', owner: undefined }, String(agent.id))
  expect(admitted.run.phase).toBe('running')
  expect(followed).toHaveLength(1)
  expect(JSON.stringify(injected)).toContain('Review primary sources.')
  await ctx.spaceRegistry.setRunPhase(started.run.id, 'cancelled', null, null)
  const selected = await ctx.spaceRegistry.createPage({ spaceId: space.id, title: 'Unavailable selected input', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const nextTask = await ctx.spaceRegistry.createPage({ spaceId: space.id, title: 'Task with selected input', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Task details.' })
  await ctx.spaceRegistry.transitionTask(nextTask.page.id, 'queued', 'owner')
  const next = await ctx.spaceRegistry.startRun({ taskPageId: nextTask.page.id, ownerPrincipalId: member.id,
    readablePageIds: [selected.page.id], toolPreset: 'workspace-write', hold: true })
  await expect(ctx.spaceController.executeHeldRun(next, { title: nextTask.page.title, objective: 'Read the selected input.',
    acceptanceCriteria: '', owner: undefined }, String(agent.id))).rejects.toThrow('empty')
  expect(ctx.spaceRegistry.getRun(next.run.id).phase).toBe('failed')
  expect(followed).toHaveLength(1)
})

it('logs an explicit product selection before the first prompt without granting tools or changing the filesystem scope', async () => {
  const { ctx, agent, session, run, prompt, injected, followed } = await fixture()
  const space = await ctx.spaceRegistry.createSpace('Selected product space')
  const project = await ctx.spaceRegistry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'create',
    project: { title: 'Selected research project' }, requestId: 'selected-project' })
  expect(ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: space.id,
    projectId: project.projectId, pageId: project.projectId }))
    .toEqual({ spaceId: space.id, projectId: project.projectId, pageId: project.projectId })
  expect(injected.at(-1)?.source.kind).toBe('native-context')
  expect(followed).toEqual([])
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))).toBeUndefined()
  expect((await run('canti_project_query', { view: 'list', spaceId: space.id })).isError).toBe(true)
  prompt()
  ctx.permissionPresets.set(agent.session, 'read-only')
  const current = await run('canti_space_query', { view: 'current' })
  expect(current.isError).toBeFalsy()
  expect(JSON.stringify(current)).toContain(space.id)
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))?.spaceId).toBe(space.id)
  const context = (await ctx.systemPrompt.assemble({ scope: agent, agent })).contexts
    .find(item => item.name === 'orsus:product-context')?.text
  expect(context).toContain('Selected product space')
  expect(context).toContain('Selected research project')
  expect(context).toContain(JSON.stringify({ tool: 'project_graph_overview', arguments: { spaceId: space.id, projectId: project.projectId } }))
  expect((await run('canti_project_query', { view: 'graph', spaceId: space.id, projectId: project.projectId })).isError).toBe(false)
  expect(context).toContain('"sandboxMode":"read-only"')
  expect(context).toContain('independent of the filesystem directory')
  const restored = Session.create(session.id, session.snapshotEvents(), session.header)
  expect(ctx.sessionProjections.stateOf(restored, 'nativeConversationAuthorization')).toMatchObject({
    spaceId: space.id, projectId: project.projectId, localOwner: true })
})

async function pausedNotificationRun(test: Awaited<ReturnType<typeof fixture>>, sessionId = 'observed-worker-session') {
  const { ctx } = test
  const space = await ctx.spaceRegistry.createSpace('Observed native attempt')
  const member = await ctx.spaceRegistry.upsertAgent({ spaceId: space.id, name: 'Observed worker', duty: '', instructions: '',
    modelId: 'fixture/selected', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await ctx.spaceRegistry.createPage({ spaceId: space.id, title: 'Observed task', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await ctx.spaceRegistry.transitionTask(task.page.id, 'queued', 'owner')
  const started = await ctx.spaceRegistry.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id,
    readablePageIds: [], toolPreset: 'workspace-write', hold: true })
  await ctx.spaceRegistry.attachRunSession(started.run.id, sessionId)
  await ctx.spaceRegistry.activateRun(started.run.id)
  return ctx.spaceRegistry.getRun(started.run.id)
}

async function legacySubmissionFixture(declareDestination = true) {
  const test = await fixture()
  const { ctx, agent: original } = test
  createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'selected' }), cwd: test.root })
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Explicit legacy candidate submission')
  const human = await registry.inviteMember(space.id, null, 'Actual authorizer', 'member', 'fixture-password')
  const actorId = human.principalId
  const member = await registry.upsertAgent({ spaceId: space.id, name: 'Legacy producer', duty: '', instructions: '',
    modelId: 'fixture/selected', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const target = await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Exact report destination', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Template', actorId: 'owner' })
  await registry.setAudience(target.page.id, 'private', 'owner')
  const grant = { pageId: target.page.id, actorId: 'owner', granteePrincipalId: actorId,
    actions: ['read', 'write'] as const, expiresAt: null, previewId: null }
  const previewId = await registry.share(grant)
  await registry.share({ ...grant, previewId })
  const task = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Fill exact destination', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', actorId })
  await registry.saveTask(task.page.id, 1, { outputPageId: declareDestination ? target.page.id : null, objective: 'Fill the existing report destination',
    expectedOutputs: ['Checked report'], acceptanceCriteria: 'Exact destination contains checked output' })
  await registry.updatePage(task.page.id, { assigneeAgentId: member.id })
  await registry.transitionTask(task.page.id, 'queued', actorId)
  const session = ctx.sessions.create(SessionId('legacy-explicit-submission'))
  const started = await registry.startRun({ taskPageId: task.page.id, actorId, ownerPrincipalId: member.id,
    readablePageIds: [task.page.id], writablePageIds: [target.page.id], toolPreset: 'workspace-write', hold: true })
  await registry.attachRunSession(started.run.id, String(session.id))
  await registry.activateRun(started.run.id)
  const worker = { id: session.id } as Agent
  let workerContext = ctx
  await ctx.plugin(Object.assign((inner: Context) => { workerContext = createScope(inner, worker).ctx },
    { inject: ['tools', 'systemPrompt'] }))
  Object.assign(worker, { ...original, id: session.id, session, ctx: workerContext })
  await ctx.agents.register(worker)
  let nextCall = 0
  const invoke = (name: string, args: object) => ctx.tools.execute({ agent: worker,
    callId: ToolCallId(`legacy-${++nextCall}`), name, arguments: args, signal: new AbortController().signal })
  const write = () => invoke('space_write', { page_id: target.page.id, expected_head_id: target.revision.id, text: 'Actual checked output' })
  const submit = () => invoke('space_run_status', { phase: 'submitted', message: 'Wrote and checked the exact declared report destination.' })
  expect(ctx.tools.schemas(worker).map(tool => tool.name)).toContain('space_run_status')
  return { ctx, registry, space, actorId, target, task, worker, runId: started.run.id, invoke, write, submit }
}

it('registers the actual tracked target revision as a candidate only on explicit legacy submission', async () => {
  const { registry, space, target, runId, write, submit } = await legacySubmissionFixture()
  expect((await write()).isError).toBeFalsy()
  const writtenHead = registry.getPage(target.page.id)?.headRevisionId
  expect(writtenHead).not.toBe(target.revision.id)
  expect(registry.getRun(runId).outputRevisionIds).toContain(writtenHead)
  expect(registry.getRun(runId).artifacts).toEqual([])
  expect((await submit()).isError).toBeFalsy()
  expect(registry.getRun(runId)).toMatchObject({ phase: 'submitted', artifacts: [
    { pageId: target.page.id, revisionId: writtenHead, evidence: 'Wrote and checked the exact declared report destination.' },
  ] })
  expect(registry.snapshot(space.id).acceptances).toEqual([])
})

it('registers actual tracked writes on explicit legacy submission even without declared output destinations', async () => {
  const { registry, space, target, runId, write, submit } = await legacySubmissionFixture(false)
  expect((await write()).isError).toBeFalsy()
  const head = registry.getPage(target.page.id)?.headRevisionId
  expect(registry.getRun(runId).artifacts).toEqual([])
  expect(registry.taskOutputPageIds(registry.getRun(runId).taskPageId, 'owner')).toEqual([])
  expect((await submit()).isError).toBeFalsy()
  expect(registry.getRun(runId)).toMatchObject({ phase: 'submitted', artifacts: [{ pageId: target.page.id, revisionId: head }] })
  expect(registry.snapshot(space.id).acceptances).toEqual([])
})

it.each(['missing-candidate', 'already-submitted'] as const)('contains completed-goal settlement for %s without changing committed submissions', async (mode) => {
  const { ctx, registry, space, target, worker, runId, write, submit } = await legacySubmissionFixture()
  await ctx.plugin(GoalService)
  if (mode === 'already-submitted') {
    expect((await write()).isError).toBeFalsy()
    expect((await submit()).isError).toBeFalsy()
  }
  const before = registry.getRun(runId)
  const goal = ctx.goals.create(worker, { objective: 'Complete the report' })
  ctx.goals.complete(worker, goal)
  worker.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  if (mode === 'missing-candidate') {
    await vi.waitFor(() => { expect(registry.getRun(runId).phase).toBe('failed') })
    const failed = registry.getRun(runId)
    expect(failed).toMatchObject({ stageLabel: 'Candidate submission failed', failure: { code: 'page/forbidden' }, artifacts: [] })
    expect(failed.failure?.message).toContain(target.page.id)
    expect(failed.failure?.message).toContain('requires a candidate')
    expect(failed.endedAt).not.toBeNull()
    expect(registry.getPage(failed.taskPageId)?.status).toBe('failed')
  } else {
    expect(registry.getRun(runId)).toEqual(before)
  }
  expect(registry.snapshot(space.id).acceptances).toEqual([])
})

it.each(['no-write', 'same-name-substitute'] as const)('rejects explicit legacy submission with %s instead of the declared target', async (mode) => {
  const { registry, target, task, runId, invoke, submit } = await legacySubmissionFixture()
  if (mode === 'same-name-substitute') {
    expect((await invoke('space_create', { parent_page_id: task.page.id, title: target.page.title, text: 'Different page identity' })).isError)
      .toBeFalsy()
    expect(registry.getRun(runId).outputRevisionIds.length).toBeGreaterThan(0)
  }
  expect((await submit()).isError).toBe(true)
  expect(registry.getRun(runId)).toMatchObject({ phase: 'running', artifacts: [] })
  expect(registry.getPage(target.page.id)?.headRevisionId).toBe(target.revision.id)
})

it.each(['revoked-write', 'changed-head', 'read-only-preset'] as const)('refuses legacy candidate publication after %s', async (mode) => {
  const { ctx, registry, target, actorId, worker, runId, write, submit } = await legacySubmissionFixture()
  expect((await write()).isError).toBeFalsy()
  if (mode === 'revoked-write') await registry.revoke(target.page.id, actorId)
  else if (mode === 'read-only-preset') ctx.permissionPresets.set(worker.session, 'read-only')
  else {
    const head = registry.getPage(target.page.id)?.headRevisionId
    if (head === undefined) throw new Error('The written target is required')
    await registry.appendRevision(target.page.id, head, { text: 'A later external edit' }, { authorPrincipalId: 'owner' })
  }
  expect((await submit()).isError).toBe(true)
  expect(registry.getRun(runId)).toMatchObject({ phase: 'running', artifacts: [] })
})

it('retains the output-token stop diagnosis when an unsubmitted worker cannot continue', async () => {
  const test = await fixture()
  const { ctx, session } = test
  const run = await pausedNotificationRun(test, String(session.id))
  const continuation = vi.spyOn(ctx.nativeProjectRuns, 'continueProducerTurn').mockResolvedValue(false)
  const event = session.append('turn/end', { turn: 7, reason: { kind: 'max-tokens' } })
  ctx.emit('session/event', session, event)
  await vi.waitFor(() => { expect(ctx.spaceRegistry.getRun(run.id).phase).toBe('waiting') })
  const stopped = ctx.spaceRegistry.getRun(run.id)
  expect(continuation).toHaveBeenCalledWith(run.id, 7, { kind: 'max-tokens' })
  expect(stopped).toMatchObject({ endedAt: null, artifacts: [], failure: { code: 'max-tokens' } })
  expect(stopped.stageLabel).toContain('before submitting a candidate')
  expect(stopped.failure?.message).toContain('response output-token limit')
  expect(ctx.spaceRegistry.snapshot(run.spaceId).acceptances).toEqual([])
})

it('reports an uncertain continuation outcome without replaying it or losing the original stop cause', async () => {
  const test = await fixture()
  const { ctx, session } = test
  const run = await pausedNotificationRun(test, String(session.id))
  const continuation = vi.spyOn(ctx.nativeProjectRuns, 'continueProducerTurn').mockRejectedValue(new Error('Reservation storage is unavailable'))
  const event = session.append('turn/end', { turn: 4, reason: { kind: 'max-tokens' } })
  ctx.emit('session/event', session, event)
  await vi.waitFor(() => { expect(ctx.spaceRegistry.getRun(run.id).failure?.code).toBe('producer-continuation') })
  expect(ctx.spaceRegistry.getRun(run.id).failure?.message).toContain('max-tokens')
  expect(ctx.spaceRegistry.getRun(run.id).failure?.message).toContain('Reservation storage is unavailable')
  expect(continuation).toHaveBeenCalledTimes(1)
  expect(ctx.spaceRegistry.snapshot(run.spaceId).runs).toHaveLength(1)
})

it('delivers one durable follow-up for an actual initiated attempt and keeps that receipt across controller reload', async () => {
  const test = await fixture()
  const { ctx, agent, prompt, followed, controller } = test
  prompt()
  const run = await pausedNotificationRun(test)
  recordNativeDispatch(ctx, agent, run,
    ctx.sessionProjections.stateOf(agent.session, 'nativeConversationAuthorization')?.requestId ?? null)
  await ctx.spaceRegistry.setRunPhase(run.id, 'paused', null, null)
  await expect.poll(() => followed.length).toBe(1)
  expect(followed[0]?.source).toMatchObject({ kind: 'native-attempt', stage: 'changed', attemptId: run.id, phase: 'paused' })
  expect(JSON.stringify(followed[0]?.content)).toContain('neither accepts the task nor authorizes another attempt')
  await ctx.spaceRegistry.setRunPhase(run.id, 'paused', 'Updated attention label', null)
  await controller.dispose()
  expect(followed).toHaveLength(1)
  const reloaded = await ctx.plugin(SpaceController, { trashSweepIntervalMs: 0 })
  await ctx.spaceRegistry.setRunPhase(run.id, 'running', null, null)
  await ctx.spaceRegistry.setRunPhase(run.id, 'waiting', null, null)
  await expect.poll(() => followed.length).toBe(2)
  prompt(true)
  await ctx.spaceRegistry.setRunPhase(run.id, 'failed', null, { code: 'fixture', message: 'Worker failed after ownership changed.' })
  await reloaded.dispose()
  expect(followed).toHaveLength(2)
})

it('retains a factual completion notice without waking a read-only parent conversation', async () => {
  const test = await fixture()
  const { ctx, agent, prompt, followed, injected, controller } = test
  prompt()
  const run = await pausedNotificationRun(test)
  recordNativeDispatch(ctx, agent, run,
    ctx.sessionProjections.stateOf(agent.session, 'nativeConversationAuthorization')?.requestId ?? null)
  ctx.permissionPresets.set(agent.session, 'read-only')
  await ctx.spaceRegistry.setRunPhase(run.id, 'paused', null, null)
  await expect.poll(() => injected.some(message => message.source.kind === 'native-attempt'
    && message.source.stage === 'changed')).toBe(true)
  await controller.dispose()
  expect(followed).toEqual([])
})

it('does not wake a parent after its originating execution request was aborted or replaced', async () => {
  const test = await fixture()
  const { ctx, agent, session, prompt, followed, controller } = test
  prompt()
  const run = await pausedNotificationRun(test)
  recordNativeDispatch(ctx, agent, run,
    ctx.sessionProjections.stateOf(agent.session, 'nativeConversationAuthorization')?.requestId ?? null)
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await ctx.spaceRegistry.setRunPhase(run.id, 'failed', null, { code: 'fixture', message: 'Actual worker failure.' })
  await controller.dispose()
  expect(followed).toEqual([])
  expect(ctx.spaceRegistry.getRun(run.id).phase).toBe('failed')
})

it('reports actual worker failure without retrying or accepting the business task', async () => {
  const test = await fixture()
  const { ctx, agent, prompt, followed } = test
  prompt()
  const run = await pausedNotificationRun(test)
  recordNativeDispatch(ctx, agent, run,
    ctx.sessionProjections.stateOf(agent.session, 'nativeConversationAuthorization')?.requestId ?? null)
  await ctx.spaceRegistry.setRunPhase(run.id, 'failed', null, { code: 'worker-fixture', message: 'The experiment failed.' })
  await expect.poll(() => followed.length).toBe(1)
  expect(followed[0]?.source).toMatchObject({ kind: 'native-attempt', attemptId: run.id, phase: 'failed' })
  expect(JSON.stringify(followed[0]?.content)).toContain('The experiment failed.')
  expect(ctx.spaceRegistry.snapshot(run.spaceId).runs).toHaveLength(1)
  expect(ctx.spaceRegistry.snapshot(run.spaceId).acceptances).toEqual([])
})

it('preserves native context and attempt metadata through a detached reader without the native producer', async () => {
  const test = await fixture()
  const { ctx, agent, session, prompt, injected } = test
  prompt()
  const run = await pausedNotificationRun(test)
  ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: run.spaceId, pageId: run.taskPageId })
  recordNativeDispatch(ctx, agent, run,
    ctx.sessionProjections.stateOf(agent.session, 'nativeConversationAuthorization')?.requestId ?? null)
  for (const message of injected) session.append('user/message', message, { surfaceOp: 'append' })
  const detachedId = SessionId('detached-native-metadata-reader')
  const detached = Session.create(detachedId, session.snapshotEvents(), { ...session.header, id: detachedId })
  expect(detached.deriveMessages().filter(message => message.source.kind === 'native-context'
    || message.source.kind === 'native-attempt').map(message => message.source)).toEqual(injected.map(message => message.source))
})

it('keeps active owner tools authorized while a queued replacement prevents older attempts from waking', async () => {
  const test = await fixture()
  const { ctx, agent, session, prompt, run: tool, followed, controller } = test
  prompt()
  const run = await pausedNotificationRun(test)
  const requestId = ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')?.requestId ?? null
  recordNativeDispatch(ctx, agent, run, requestId)
  const replacement = createUserMessage({ content: [{ type: 'text', text: 'Discuss another project.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>('queued-owner-replacement') } })
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [replacement] })
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({
    localOwner: true, continuationAllowed: false, requestId })
  expect((await tool('canti_space_query', { view: 'list' })).isError).toBeFalsy()
  await ctx.spaceRegistry.setRunPhase(run.id, 'paused', null, null)
  expect(followed).toEqual([])
  session.append('user/message', replacement, { surfaceOp: 'append' })
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({
    localOwner: true, continuationAllowed: true, requestId: 'queued-owner-replacement' })
  await controller.dispose()
  expect(followed).toEqual([])
})

it('does not attribute a finished dispatch to a replacement owner request admitted during execution setup', async () => {
  const test = await fixture()
  const { ctx, agent, session, prompt, followed, controller } = test
  prompt()
  const requestId = ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')?.requestId ?? null
  const run = await pausedNotificationRun(test)
  prompt()
  recordNativeDispatch(ctx, agent, run, requestId)
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')?.attempts).toEqual({})
  await ctx.spaceRegistry.setRunPhase(run.id, 'paused', null, null)
  await controller.dispose()
  expect(followed).toEqual([])
})

it('resolves the current space from the latest selection while explicit tool scope retains priority', async () => {
  const { ctx, agent, prompt, run } = await fixture()
  const first = await ctx.spaceRegistry.createSpace('Original selected space')
  const second = await ctx.spaceRegistry.createSpace('New selected space')
  prompt()
  ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: first.id })
  expect((await run('canti_space_query', { view: 'current' })).isError).toBeFalsy()
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))?.spaceId).toBe(first.id)
  ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: second.id })
  const selected = await run('canti_space_query', { view: 'current' })
  expect(selected.isError).toBeFalsy()
  expect(JSON.stringify(selected)).toContain(second.id)
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))?.spaceId).toBe(second.id)
  const explicit = await run('canti_space_query', { view: 'get', spaceId: first.id })
  expect(explicit.isError).toBeFalsy()
  expect(JSON.stringify(explicit)).toContain(first.id)
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))?.spaceId).toBe(first.id)
  ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: second.id })
  await ctx.spaceRegistry.setArchived(second.id, true)
  expect((await run('canti_space_query', { view: 'current' })).isError).toBe(true)
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))?.spaceId).toBe(first.id)
})

it('rejects a protected root before injecting a valid Space selection', async () => {
  const { ctx, agent } = await fixture()
  const selected = await ctx.spaceRegistry.createSpace('Restricted selection')
  ctx.sessions.registerUsePolicy(({ sessionId }) => sessionId === agent.id ? 'Duty owns this Session.' : undefined)
  const inject = vi.spyOn(agent, 'inject')

  expect(() => ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: selected.id }))
    .toThrow('Duty owns this Session.')
  expect(inject).not.toHaveBeenCalled()
})

it('cannot replace a delegated work set using an earlier ordinary conversation selection', async () => {
  const { ctx, agent, prompt, run } = await fixture()
  const selected = await ctx.spaceRegistry.createSpace('Earlier ordinary selection')
  const delegated = await ctx.spaceRegistry.createSpace('Confined member space')
  prompt()
  ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: selected.id })
  const member = await ctx.spaceRegistry.upsertAgent({ spaceId: delegated.id, name: 'Confined member', duty: '',
    instructions: '', modelId: 'fixture/selected', toolPreset: 'read-only', mayOwnTasks: true,
    avatar: { kind: 'monogram' } })
  const workSet = await ctx.spaceRegistry.bindWorkSet({ spaceId: delegated.id, authorizedBy: 'owner',
    aiMemberId: member.id, runId: null, sessionId: String(agent.id), purpose: 'conversation',
    readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
    toolPreset: 'read-only', maxTokens: null, instruction: null })
  expect((await run('canti_space_query', { view: 'current' })).isError).toBe(true)
  expect(() => ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: selected.id }))
    .toThrow('ordinary root conversation')
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))).toEqual(workSet)
})

async function projectNotification(test: Awaited<ReturnType<typeof fixture>>): Promise<ProjectRunRecord> {
  const { ctx, agent, prompt } = test
  const space = await ctx.spaceRegistry.createSpace('Terminal project notice')
  const project = await ctx.spaceRegistry.applyProject({ spaceId: space.id, actorId: 'owner', action: 'create',
    project: { title: 'Reviewed delivery' }, requestId: 'notification-project' })
  prompt()
  ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: space.id, projectId: project.projectId })
  const scope = ctx.sessionProjections.stateOf(agent.session, 'nativeConversationAuthorization')
  if (scope?.requestId === null || scope === undefined) throw new Error('notification fixture needs its actual owner request')
  return { id: ProjectRunId('notification-project-run'), projectId: project.projectId, spaceId: space.id,
    authorizer: 'owner', initiatorSessionId: String(agent.id), initiatorRequestId: scope.requestId,
    workSetId: 'not-needed-for-notification', cwd: null, toolPreset: 'workspace-write', reviewerAgentId: 'reviewer',
    deliveryAgentId: 'delivery', planVersion: 1, taskIds: [], contractDigests: {}, deliveryTaskId: null, milestoneTasks: {},
    limits: { maxParallel: 1, maxAttemptsPerTask: 2, maxTasks: 3 }, phase: 'completed', revision: 4,
    reason: null, pending: null, createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:01.000Z' }
}

it('logs a terminal project notice with actual execution identity while preserving the current selection and owner request', async () => {
  const test = await fixture()
  const record = await projectNotification(test)
  const selected = await test.ctx.spaceRegistry.applyProject({ spaceId: record.spaceId, actorId: 'owner', action: 'create',
    project: { title: 'New selected project' }, requestId: 'selected-after-start' })
  test.ctx.spaceController.selectConversationContext({ sessionId: String(test.agent.id), spaceId: record.spaceId,
    projectId: selected.projectId, pageId: selected.projectId })
  notifyProjectRun(test.ctx, record)
  expect(test.followed).toHaveLength(1)
  const source = test.followed[0]?.source
  if (source?.kind !== 'native-context') throw new Error('project notice needs logged native context')
  expect(source).toMatchObject({ spaceId: record.spaceId, projectId: selected.projectId, pageId: selected.projectId })
  expect(source.sections[0]?.name).toBe('orsus:project-execution')
  expect(source.sections[0]?.text).toContain(record.projectId)
  expect(test.ctx.sessionProjections.stateOf(test.session, 'nativeConversationAuthorization')).toMatchObject({
    localOwner: true, continuationAllowed: true, requestId: record.initiatorRequestId, projectId: selected.projectId,
    pageId: selected.projectId })
  const delivery = test.session.snapshotEvents().findLast(event => event.type === 'agent/inbox/spliced')
  expect(delivery?.data).toMatchObject({ target: 'next-turn', inserted: test.followed })
})

it('suppresses project wakeups for nonterminal, uncaptured, stale, and remote owner requests', async () => {
  const test = await fixture()
  const record = await projectNotification(test)
  notifyProjectRun(test.ctx, { ...record, phase: 'waiting' })
  notifyProjectRun(test.ctx, { ...record, initiatorRequestId: null })
  notifyProjectRun(test.ctx, { ...record, initiatorRequestId: 'stale-request' })
  expect(test.followed).toEqual([])
  test.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [createUserMessage({
    content: [{ type: 'text', text: 'A queued replacement request.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>('project-notice-replacement') } })] })
  notifyProjectRun(test.ctx, record)
  expect(test.followed).toEqual([])
  test.prompt()
  notifyProjectRun(test.ctx, record)
  expect(test.followed).toEqual([])
  test.prompt(true)
  const remote = test.ctx.sessionProjections.stateOf(test.session, 'nativeConversationAuthorization')
  notifyProjectRun(test.ctx, { ...record, initiatorRequestId: remote?.requestId ?? null })
  expect(test.followed).toEqual([])
})

it('injects blocked project facts in read-only mode and contains inbox delivery failure after a committed outcome', async () => {
  const test = await fixture()
  const record = await projectNotification(test)
  test.ctx.permissionPresets.set(test.session, 'read-only')
  const before = test.injected.length
  notifyProjectRun(test.ctx, { ...record, phase: 'blocked', reason: 'Pinned measurements contradict the required range.' })
  expect(test.followed).toEqual([])
  expect(test.injected).toHaveLength(before + 1)
  const source = test.injected.at(-1)?.source
  if (source?.kind !== 'native-context') throw new Error('blocked project notice needs logged native context')
  expect(source.sections[0]?.name).toBe('orsus:project-execution')
  expect(source.sections[0]?.text).toContain('contradict')
  test.ctx.permissionPresets.set(test.session, 'workspace-write')
  const fail = vi.spyOn(test.agent, 'followup').mockImplementation(() => { throw new Error('fixture inbox unavailable') })
  try {
    expect(() => { notifyProjectRun(test.ctx, record) }).not.toThrow()
    expect(record.phase).toBe('completed')
    expect(fail).toHaveBeenCalledOnce()
  } finally { fail.mockRestore() }
})


it('does not wake an AI-member conversation even when its earlier owner request still matches', async () => {
  const test = await fixture()
  const record = await projectNotification(test)
  const member = await test.ctx.spaceRegistry.upsertAgent({ spaceId: record.spaceId, name: 'Delegated analyst', duty: '', instructions: '',
    modelId: 'fixture/selected', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await test.ctx.spaceRegistry.bindWorkSet({ spaceId: record.spaceId, authorizedBy: 'owner', aiMemberId: member.id, runId: null,
    sessionId: String(test.agent.id), readablePageIds: [record.projectId], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  notifyProjectRun(test.ctx, record)
  expect(test.followed).toEqual([])
})

it('uses source-native data tools with live ownership, exact versions and durable retry receipts', async () => {
  const { ctx, prompt, run } = await fixture()
  const space = await ctx.spaceRegistry.createSpace('Unified data')
  const source = await ctx.spaceRegistry.createPage({ spaceId: space.id, title: 'Evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/markdown', text: 'original evidence', actorId: 'owner' })
  const target = { sourceKind: 'space', scopeId: space.id, objectId: source.page.id }
  const reference = { target, selection: { mode: 'pinned', versionId: source.revision.id } }
  expect((await run('data_object_read', { reference, offset: 0, maxBytes: 200 })).isError).toBe(true)
  prompt()
  expect((await run('data_tree_query', { target: { ...target, objectId: 'root' }, limit: 10 })).isError).toBeFalsy()
  expect((await run('data_reference_resolve', { reference })).isError).toBeFalsy()
  expect((await run('data_object_read', { reference, offset: 0, maxBytes: 200 })).isError).toBeFalsy()
  const change = { requestId: 'data-edit-once', operations: [{ operationId: 'edit', type: 'edit', target,
    expectedVersion: source.revision.id, content: 'updated evidence' }] }
  expect((await run('data_change_apply', change)).isError).toBeFalsy()
  expect(ctx.spaceRegistry.resolveReadableRevision(source.page.id, 'owner')?.text).toBe('updated evidence')
  const count = ctx.spaceRegistry.listRevisions(source.page.id).length
  expect((await run('data_change_apply', change)).isError).toBeFalsy()
  expect(ctx.spaceRegistry.listRevisions(source.page.id)).toHaveLength(count)
  expect((await run('data_object_read', { reference, offset: 0, maxBytes: 200 })).isError).toBeFalsy()
  prompt(true)
  expect((await run('data_change_apply', change)).isError).toBe(true)
  expect((await run('data_object_read', { reference, offset: 0, maxBytes: 200 })).isError).toBe(true)
})

it('delegates the captured application scope to native helpers and revokes it with the initiating owner', async () => {
  const { ctx, agent, prompt, run } = await fixture()
  const space = await ctx.spaceRegistry.createSpace('Scoped native helpers')
  const page = await ctx.spaceRegistry.createPage({ spaceId: space.id, title: 'Readable project evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Retained authorized evidence' })
  prompt()
  ctx.spaceController.selectConversationContext({ sessionId: String(agent.id), spaceId: space.id })
  expect((await run('canti_space_query', { view: 'current' })).isError).toBeFalsy()
  const id = SessionId('scoped-native-helper')
  const session = Session.create(id, undefined, { ...agent.session.header, id, origin: 'subagent', parentSession: agent.id, delegationDepth: 1 })
  const child: Agent = { ...agent, id, session,
    inject: (message) => { session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [message] }) } }
  Object.assign(child, { ctx: createScope(ctx, child).ctx })
  const detach = ctx.agents.enter(child, agent)
  try {
    await ctx.agents.announce(child, 'startup')
    const delegated = ctx.spaceRegistry.getSessionWorkSet(id)
    if (delegated === undefined) throw new Error('The native helper must receive a retained scope')
    expect(delegated).toMatchObject({ purpose: null, authorizedBy: 'owner', aiMemberId: null })
    expect(() => { assertHelperScope(ctx, ctx.spaceRegistry, session, delegated) }).not.toThrow()
    const read = () => ctx.tools.execute({ agent: child, callId: ToolCallId(`helper-${session.seq}`), name: 'canti_content_read',
      arguments: { refs: [{ spaceId: space.id, nodeId: page.page.id }], view: 'content' }, signal: new AbortController().signal })
    expect((await read()).isError).toBeFalsy()
    prompt(true)
    expect(() => { assertHelperScope(ctx, ctx.spaceRegistry, session, delegated) }).toThrow('local-owner authorization')
    expect((await read()).isError).toBe(true)
  } finally { detach() }
})

it('authorizes local user prompts without rpcId and explicit owner principals while still blocking remote guests', async () => {
  const { ctx, session, run } = await fixture()
  await ctx.spaceRegistry.createSpace('Side chat space')
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'List my spaces from side chat.' }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({ localOwner: true })
  expect((await run('canti_space_query', { view: 'list' })).isError).toBeFalsy()

  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Owner principal prompt.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>('owner-explicit'), principal: { kind: 'owner' } },
  }), { surfaceOp: 'append' })
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({ localOwner: true })
  expect((await run('canti_space_query', { view: 'list' })).isError).toBeFalsy()

  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Remote guest prompt.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>('guest-blocked'), principal: { kind: 'native-conversation-test-guest' } },
  }), { surfaceOp: 'append' })
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({ localOwner: false })
  expect((await run('canti_space_query', { view: 'list' })).isError).toBe(true)
})

it('falls back to v7 workspaceDomain entities when legacy canti query tools return zero items', async () => {
  const { ctx, prompt, run } = await fixture()
  const space = await ctx.spaceRegistry.createSpace('Unified v7 Space')
  prompt()
  const store: Record<string, readonly Record<string, unknown>[]> = {
    task: [{ id: 't1', rev: 1, title: 'Ship v7 workspace tools', status: 'in-progress', priority: 'high', who: 'atlas' }],
    project: [{ id: 'p1', rev: 1, name: 'Orsus v7', summary: 'Unified workspace', status: 'active', lead: 'owner' }],
    person: [{ id: 'atlas', rev: 1, kind: 'agent', name: 'Atlas', status: 'active', title: 'Engineering lead', model: 'openai/gpt-5' }],
    doc: [{ id: 'd1', rev: 1, title: 'Architecture spec', body: 'Workspace domain unifies v7 kinds.' }],
  }
  ctx.provide('workspaceDomain' as never, {
    query: (kind: string) => ({ items: store[kind] ?? [], nextCursor: null }),
  } as never)

  const parse = (res: Awaited<ReturnType<typeof run>>) => {
    expect(res.isError).toBeFalsy()
    const first = res.content[0]
    return JSON.parse(first?.type === 'text' ? first.text : '{}') as { items: Record<string, unknown>[]; total: number }
  }

  expect(parse(await run('canti_task_query', { spaceId: space.id, view: 'list' }))).toMatchObject({
    total: 1,
    items: [expect.objectContaining({ taskId: 't1', title: 'Ship v7 workspace tools', source: 'workspace-domain' })],
  })
  expect(parse(await run('canti_project_query', { spaceId: space.id, view: 'list' }))).toMatchObject({
    total: 1,
    items: [expect.objectContaining({ projectId: 'p1', title: 'Orsus v7', source: 'workspace-domain' })],
  })
  expect(parse(await run('canti_team_query', { spaceId: space.id, view: 'list' }))).toMatchObject({
    total: 1,
    items: [expect.objectContaining({ id: 'atlas', kind: 'ai', name: 'Atlas', source: 'workspace-domain' })],
  })
  expect(parse(await run('canti_content_find', { spaceId: space.id, operation: 'search', query: 'architecture' }))).toMatchObject({
    total: 1,
    items: [expect.objectContaining({ nodeId: 'd1', title: 'Architecture spec', source: 'workspace-domain' })],
  })
})

it('normalizes literal null/blank spaceId arguments to the Resident persona Space or sole active Space without breaking strict unbound checks', async () => {
  const { ctx, agent, prompt, run } = await fixture()
  const personal = await ctx.spaceRegistry.createSpace('Personal')
  prompt()
  ctx.provide('workspaceDomain' as never, {
    query: (kind: string) => ({
      items: kind === 'project'
        ? [{ id: 'p1', rev: 1, name: 'Personal roadmap', status: 'active' }]
        : kind === 'task'
          ? [{ id: 'CAN-1', rev: 1, title: 'Verify fallback', status: 'todo' }]
          : [],
      nextCursor: null,
    }),
  } as never)

  // Strict unbound check still fails when spaceId is omitted entirely and no space or resident is bound.
  const strictUnbound = await run('canti_space_query', { view: 'current' })
  expect(strictUnbound.isError).toBe(true)
  expect(JSON.stringify(strictUnbound)).toContain('select a logical space explicitly or list spaces first')

  // Literal "null" / "" / "undefined" spaceId falls back to the sole active Space and normalizes spaceId downstream.
  const listNull = await run('canti_project_query', { view: 'list', spaceId: 'null' })
  expect(listNull.isError).toBeFalsy()
  expect(JSON.parse(listNull.content[0]?.type === 'text' ? listNull.content[0].text : '{}')).toMatchObject({
    total: 1,
    items: [expect.objectContaining({ projectId: 'p1', title: 'Personal roadmap', source: 'workspace-domain' })],
  })

  // Non-native taskId like "CAN-1" with spaceId: "null" bridges seamlessly to workspace-domain instead of throwing page not found.
  const getNonNative = await run('canti_task_query', { view: 'get', spaceId: 'null', taskId: 'CAN-1' })
  expect(getNonNative.isError).toBeFalsy()
  expect(JSON.parse(getNonNative.content[0]?.type === 'text' ? getNonNative.content[0].text : '{}')).toMatchObject({
    taskId: 'CAN-1',
    title: 'Verify fallback',
    source: 'workspace-domain',
  })

  // With two active Spaces and a fresh session bound to an Org Resident, spaceId: "null" resolves to the Resident's persona Space.
  const second = await fixture()
  const spaceA = await second.ctx.spaceRegistry.createSpace('Space A')
  const spaceB = await second.ctx.spaceRegistry.createSpace('Space B')
  second.prompt()
  second.ctx.provide('residentBindings' as never, {
    boundResidentId: (sid: string) => (sid === String(second.agent.id) ? 'res-1' : undefined),
  } as never)
  second.ctx.provide('residents' as never, {
    get: (id: string) => (id === 'res-1' ? { charter: { personaPage: { spaceId: spaceB.id } } } : undefined),
  } as never)

  const residentList = await second.run('canti_project_query', { view: 'list', spaceId: ' undefined ' })
  expect(residentList.isError).toBeFalsy()
  expect(second.ctx.spaceRegistry.getSessionWorkSet(String(second.agent.id))?.spaceId).toBe(spaceB.id)
  expect(spaceA.id).not.toBe(spaceB.id)
  expect(agent.id).toBeDefined()
  expect(personal.id).toBeDefined()
})

it('preserves local-owner Space access across inbox_decision wakeups and intra-team agent-message relays while blocking recall and guests', async () => {
  const { ctx, session, prompt, run } = await fixture()
  const space = await ctx.spaceRegistry.createSpace('Continuity Space')
  const doc = await ctx.spaceRegistry.createPage({
    spaceId: space.id, title: 'Research Root', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: '# Findings\n',
  })
  prompt()

  // Simulate an Inbox approval wakeup (`source.kind === 'inbox_decision'`).
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: '收到执行请求' }],
    source: { kind: 'inbox_decision', itemId: 'item-1', verdict: 'approved' } as never,
  }), { surfaceOp: 'append' })
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({ localOwner: true })
  const readAfterInbox = await run('canti_content_read', {
    refs: [{ spaceId: space.id, nodeId: doc.page.id }], view: 'content',
  })
  expect(readAfterInbox.isError).toBeFalsy()
  expect(JSON.stringify(readAfterInbox.content)).toContain('# Findings')

  // Simulate a Swarm teammate relay (`agent-message`, `form: 'relay'`).
  const relayMsg = createUserMessage({
    content: [{ type: 'text', text: 'Team message from analyst: complete' }],
    source: { kind: 'agent-message', form: 'relay', senderSessionId: SessionId('swarm-worker-1') },
  })
  session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [relayMsg] })
  session.append('user/message', relayMsg, { surfaceOp: 'append' })
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({ localOwner: true })
  expect((await run('canti_content_read', { refs: [{ spaceId: space.id, nodeId: doc.page.id }], view: 'content' })).isError).toBeFalsy()

  // Spliced `recall` still clears local-owner authorization.
  session.append('agent/inbox/spliced', {
    target: 'next-step', start: 0, inserted: [createUserMessage({
      content: [{ type: 'text', text: 'Recall injection' }],
      source: { kind: 'agent-message', form: 'recall', senderSessionId: SessionId('external-recall') } as never,
    })],
  })
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({ localOwner: false })
  expect((await run('canti_content_read', { refs: [{ spaceId: space.id, nodeId: doc.page.id }], view: 'content' })).isError).toBe(true)
})

it('authorizes first-party space-chat, work, schedule, internal duty-trigger, and verified chat prompts while blocking unverified chat and untrusted external triggers', async () => {
  const { ctx, session, run } = await fixture()
  const space = await ctx.spaceRegistry.createSpace('Workspace Entrypoints')
  const doc = await ctx.spaceRegistry.createPage({
    spaceId: space.id, title: 'Shared Brief', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: 'Brief body',
  })

  for (const source of [
    { kind: 'space-chat' },
    { kind: 'work', runId: 'run-1', taskId: 'CAN-1' },
    { kind: 'schedule' },
    { kind: 'duty-trigger', source: 'workspace:daily-check' },
    { kind: 'chat', author: 'human:owner', trust: 'verified' },
  ] as const) {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `Trigger from ${source.kind}` }],
      source: source as never,
    }), { surfaceOp: 'append' })
    expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({ localOwner: true })
    const res = await run('canti_content_read', { refs: [{ spaceId: space.id, nodeId: doc.page.id }], view: 'content' })
    expect(res.isError).toBeFalsy()
  }

  // A human chat author without verified owner standing stays blocked.
  for (const source of [{ kind: 'chat', author: 'human:guest' }, { kind: 'chat', author: 'human:owner', trust: 'untrusted' }] as const) {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Chat message' }],
      source: source as never,
    }), { surfaceOp: 'append' })
    expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({ localOwner: false })
    expect((await run('canti_content_read', { refs: [{ spaceId: space.id, nodeId: doc.page.id }], view: 'content' })).isError).toBe(true)
  }

  // Unverified external webhook duty-trigger stays blocked.
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'External webhook payload' }],
    source: { kind: 'duty-trigger', source: 'webhook:github' } as never,
  }), { surfaceOp: 'append' })
  expect(ctx.sessionProjections.stateOf(session, 'nativeConversationAuthorization')).toMatchObject({ localOwner: false })
  expect((await run('canti_content_read', { refs: [{ spaceId: space.id, nodeId: doc.page.id }], view: 'content' })).isError).toBe(true)
})

it('lazily inherits Space scope for Swarm subagents spawned before the Lead bound a WorkSet and revokes on guest prompt', async () => {
  const { ctx, agent, prompt } = await fixture()
  const space = await ctx.spaceRegistry.createSpace('Swarm Space')
  const doc = await ctx.spaceRegistry.createPage({
    spaceId: space.id, title: 'Swarm Target', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: 'Initial swarm note',
  })
  // Lead receives an owner prompt, then immediately spawns a subagent BEFORE calling any canti_* tool itself.
  prompt()
  expect(ctx.spaceRegistry.getSessionWorkSet(String(agent.id))).toBeUndefined()

  const childId = SessionId('lazy-swarm-worker')
  const childSession = Session.create(childId, undefined, {
    ...agent.session.header, id: childId, origin: 'subagent', parentSession: agent.id, delegationDepth: 1,
  })
  const child: Agent = {
    ...agent, id: childId, session: childSession,
    inject: (message) => { childSession.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [message] }) },
  }
  Object.assign(child, { ctx: createScope(ctx, child).ctx })
  const detach = ctx.agents.enter(child, agent)
  try {
    await ctx.agents.announce(child, 'startup')
    const readWithNullSpace = () => ctx.tools.execute({
      agent: child, callId: ToolCallId(`lazy-helper-${childSession.seq}`), name: 'canti_content_read',
      arguments: { refs: [{ spaceId: 'null', nodeId: doc.page.id }], view: 'content' }, signal: new AbortController().signal,
    })
    const okRead = await readWithNullSpace()
    expect(okRead.isError).toBeFalsy()
    expect(JSON.stringify(okRead.content)).toContain('Initial swarm note')
    expect(ctx.spaceRegistry.getSessionWorkSet(childId)).toMatchObject({ spaceId: space.id, purpose: null, authorizedBy: 'owner' })

    // Remote guest prompt on the Lead immediately revokes helper Space access.
    prompt(true)
    expect((await readWithNullSpace()).isError).toBe(true)
  } finally {
    detach()
  }
})

describe('workspaceDomain task bridge', () => {
  async function bridged(outcome: { ok: boolean } = { ok: true }, afterAct: (entities: Record<string, unknown>[]) => void = () => {}) {
    const { ctx, agent, prompt, run } = await fixture()
    const space = await ctx.spaceRegistry.createSpace('Unified task Space')
    prompt()
    ctx.provide('residentBindings' as never, {
      boundResidentId: (sid: string) => (sid === String(agent.id) ? 'res-1' : undefined),
    } as never)
    ctx.provide('residents' as never, {
      get: (id: string) => (id === 'res-1' ? { charter: { personaPage: { spaceId: space.id } } } : undefined),
    } as never)
    // A native content page is not an active task, so the native operation reports the id unavailable.
    const note = await ctx.spaceRegistry.createPage({ spaceId: space.id, title: 'Not a native task', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const taskId = note.page.id
    const tasks: Record<string, unknown>[] = [{ id: taskId, rev: 1, title: 'Bridged task', status: 'todo' }]
    const patches: Array<{ action: string; input: Record<string, unknown> }> = []
    ctx.provide('workspaceDomain' as never, {
      query: (kind: string) => ({
        items: kind === 'task' ? tasks : kind === 'project' ? [{ id: taskId, rev: 1, name: 'Bridged project', status: 'active' }] : [],
        nextCursor: null,
      }),
      act: (action: string, input: Record<string, unknown>) => {
        patches.push({ action, input })
        afterAct(tasks)
        return Promise.resolve(outcome)
      },
    } as never)
    const parse = (result: Awaited<ReturnType<typeof run>>) =>
      JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}') as Record<string, unknown>
    return { space, taskId, run, patches, parse }
  }

  it.each([
    { transition: 'start', extra: {}, patch: { status: 'progress', blocked: false } },
    { transition: 'request_review', extra: {}, patch: { status: 'review' } },
    { transition: 'cancel', extra: { reason: 'Superseded' }, patch: { status: 'canceled', canceledReason: 'Superseded' } },
  ])('maps the $transition transition onto a workspaceDomain task patch', async ({ transition, extra, patch }) => {
    const { taskId, run, patches, parse } = await bridged()
    const result = await run('canti_task_transition', { taskId, transition, expectedRevision: 1, requestId: `bridge-${transition}`, ...extra })
    expect(result.isError).toBeFalsy()
    expect(parse(result)).toMatchObject({ taskId, title: 'Bridged task' })
    expect(patches).toMatchObject([{ action: 'updateTask', input: { id: taskId, patch } }])
  })

  it('applies a task update and dependency list to a workspaceDomain task', async () => {
    const { taskId, run, patches } = await bridged()
    const result = await run('canti_task_apply', {
      action: 'update', spaceId: 'null', taskId, expectedRevision: 1, task: { title: ' Renamed ', objective: 'Do it', priority: 2 },
      assignee: { principalId: 'atlas' }, relations: { dependencyTaskIds: ['CAN-0'] }, requestId: 'bridge-update',
    })
    expect(result.isError).toBeFalsy()
    expect(patches[0]?.input).toMatchObject({ patch: { title: 'Renamed', desc: 'Do it', prio: 2, assignee: 'atlas', blockedBy: ['CAN-0'] } })
  })

  it('returns the stored workspaceDomain task when an update changes nothing', async () => {
    const { taskId, run, patches, parse } = await bridged()
    const result = await run('canti_task_apply', { action: 'update', spaceId: 'null', taskId, expectedRevision: 1, requestId: 'bridge-noop' })
    expect(result.isError).toBeFalsy()
    expect(parse(result)).toMatchObject({ taskId })
    expect(patches).toEqual([])
  })

  it('updates a workspaceDomain project the legacy store does not know', async () => {
    const { space, taskId: projectId, run, patches } = await bridged()
    const result = await run('canti_project_apply', {
      action: 'update', spaceId: space.id, projectId, expectedRevision: 1, project: { title: 'Renamed project' }, requestId: 'bridge-project',
    })
    expect(result.isError).toBeFalsy()
    expect(patches.map(entry => entry.action)).toEqual(['renameProject'])
  })

  it('reports the original failure when the updated task cannot be read back', async () => {
    const { taskId, run, patches } = await bridged({ ok: true }, (entities) => { entities.length = 0 })
    const result = await run('canti_task_transition', { taskId, transition: 'start', expectedRevision: 1, requestId: 'bridge-lost' })
    expect(result.isError).toBe(true)
    expect(patches).toHaveLength(1)
  })

  it('reports the original failure when workspaceDomain refuses the update', async () => {
    const { taskId, run, patches } = await bridged({ ok: false })
    const result = await run('canti_task_transition', { taskId, transition: 'start', expectedRevision: 1, requestId: 'bridge-refused' })
    expect(result.isError).toBe(true)
    expect(patches).toHaveLength(1)
  })
})

it('treats a literal null parentNodeId as the Space root when creating content', async () => {
  const { ctx, prompt, run } = await fixture()
  const space = await ctx.spaceRegistry.createSpace('Root create Space')
  prompt()
  const created = await run('canti_content_edit', {
    action: 'create', spaceId: space.id, parentNodeId: 'null', title: 'Root note', text: 'Body', requestId: 'root-create',
  })
  expect(created.isError).toBeFalsy()
  expect(ctx.spaceRegistry.snapshot(space.id).pages.find(page => page.title === 'Root note')?.parentId).toBeNull()
})

describe('the member behind a Session in a shared Space', () => {
  async function shared() {
    const value = await fixture()
    const { ctx, prompt } = value
    const registry = ctx.spaceRegistry
    const space = await registry.createSpace('Shared Space')
    const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
    const member = (await registry.inviteMember(space.id, owner, 'Bo', 'member', 'password-bo')).principalId
    const guest = (await registry.inviteMember(space.id, owner, 'Gus', 'guest', 'password-gus')).principalId
    const session: { behind?: string; actor?: { kind: 'human' | 'agent'; id: string; spaceId: string } } = {}
    ctx.provide('executionEnvelope' as never, {
      memberBehind: () => session.behind,
      resolve: () => ({ actor: session.actor ?? { kind: 'human', id: session.behind ?? owner, spaceId: space.id } }),
    } as never)
    prompt()
    const createProject = (title: string) => value.run('canti_project_apply', {
      action: 'create', spaceId: space.id, project: { title, description: title }, requestId: `create-${title}` })
    return { ...value, registry, space, owner, member, guest, behindSession: session, createProject }
  }

  it('gives the Session of the owner and of an unrecorded person the owner authorization', async () => {
    const { agent, registry, owner, behindSession, createProject } = await shared()
    expect((await createProject('Unrecorded')).isError).toBeFalsy()
    behindSession.behind = owner
    expect((await createProject('Owned')).isError).toBeFalsy()
    expect(registry.getSessionWorkSet(String(agent.id))).toMatchObject({ authorizedBy: 'owner' })
  })

  it('authorizes a member Session as the member, a guest read only, and nothing for a member who left', async () => {
    const { agent, registry, space, owner, member, guest, behindSession, createProject, run } = await shared()
    behindSession.behind = member
    expect((await createProject('By a member')).isError).toBeFalsy()
    expect(registry.getSessionWorkSet(String(agent.id))).toMatchObject({ authorizedBy: member })

    behindSession.behind = guest
    expect((await createProject('By a guest')).isError).toBe(true)

    await registry.removeMember(space.id, owner, member)
    behindSession.behind = member
    expect((await createProject('After leaving')).isError).toBe(true)
    expect((await run('canti_project_query', { spaceId: space.id, view: 'list' })).isError).toBe(true)
    expect(registry.listProjects(space.id, 'owner').map(project => project.title)).toEqual(['By a member'])
  })

  it('acts in the workspace domain as the agent itself and reports a waiting approval', async () => {
    const { ctx, registry, space, member, owner, behindSession, run } = await shared()
    const note = await registry.createPage({ spaceId: space.id, title: 'Not a native task', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const taskId = note.page.id
    const actors: unknown[] = []
    ctx.provide('workspaceDomain' as never, {
      query: () => ({ items: [{ id: taskId, rev: 1, title: 'Bridged task', status: 'todo' }], nextCursor: null }),
      act: (_action: string, _input: unknown, actor: unknown) => {
        actors.push(actor)
        return Promise.resolve({ ok: false, status: 'pending', itemId: 'item-7' })
      },
    } as never)
    const move = () => run('canti_task_transition', { taskId, transition: 'start', expectedRevision: 1, requestId: 'move' })
    behindSession.behind = member
    behindSession.actor = { kind: 'agent', id: 'res-1', spaceId: space.id }
    const waiting = await move()
    expect(waiting.isError).toBe(true)
    expect(JSON.stringify(waiting.content)).toContain('item-7')
    expect(actors).toEqual([{ kind: 'agent', id: 'res-1', spaceId: space.id }])

    await registry.removeMember(space.id, owner, member)
    expect((await move()).isError).toBe(true)
    expect(actors).toHaveLength(1)
  })
})
