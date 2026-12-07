/** Scoped native tool execution, validation, and lifecycle behavior. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import PluginInventoryGateway from '@moonweaveai/cantilune-host-plugin-inventory'
import { readPluginMeta } from '@moonweaveai/cantilune-app-boot'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { createScope } from '@moonweaveai/cantilune-scope'
import { SessionId } from '@moonweaveai/cantilune-session'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import type { ToolExecutionToken } from '@moonweaveai/cantilune-tools'
import CantiluneToolRegistry, { cantiluneToolGroups, installCantiluneTools } from '../src/index.ts'
import * as spacePlugin from '../src/space-plugin.ts'
import * as contentPlugin from '../src/content-plugin.ts'
import * as workPlugin from '../src/work-plugin.ts'
import * as agencyPlugin from '../src/agency-plugin.ts'
import type { CantiluneExecution, CantiluneOperationAudit, CantiluneToolGroup, OperationAuditEntry } from '../src/index.ts'
import { parameters } from '../src/parameters.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function setup(groups?: readonly CantiluneToolGroup[], managed = false, audit?: CantiluneOperationAudit) {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  const providerIds = new Map<CantiluneToolGroup, string>()
  if (managed) {
    await ctx.plugin(Loader)
    await ctx.plugin(PluginInventoryGateway)
    await ctx.plugin(CantiluneToolRegistry)
    for (const [group, plugin] of Object.entries({ space: spacePlugin, content: contentPlugin, work: workPlugin, agency: agencyPlugin })) {
      ctx.loader.builtins[plugin.name] = plugin
      providerIds.set(group as CantiluneToolGroup, await ctx.loader.create({ name: `cordis:${plugin.name}` }))
    }
  }
  const agent = { id: SessionId('native-cantilune-test'), session: { id: SessionId('native-cantilune-test') } } as Agent
  const other = { id: SessionId('other-cantilune-test') } as Agent
  const execution: CantiluneExecution = {
    projectGraphOverview: vi.fn(async () => ({ graphRevision: 'graph-1', nodes: [], edges: [], truncated: false })),
    projectGraphExpand: vi.fn(async () => ({ graphRevision: 'graph-1', nodes: [], edges: [], truncated: false })),
    projectGraphPath: vi.fn(async () => ({ graphRevision: 'graph-1', nodes: [], edges: [], truncated: false })),
    projectGraphInspect: vi.fn(async () => ({ graphRevision: 'graph-1', nodes: [], edges: [], truncated: false })),
    projectGraphChanges: vi.fn(async () => ({ graphRevision: 'graph-1', nodes: [], edges: [], truncated: false })),
    projectExecutionNext: vi.fn(async () => ({ graphRevision: 'graph-1', nodes: [], edges: [], truncated: false })),
    projectCheckpoint: vi.fn(async () => ({ graphRevision: 'graph-1', nodes: [], edges: [], truncated: false })),

    dataTreeQuery: vi.fn(async () => ({ status: 'resolved', value: { items: [], completeness: 'complete' } })),
    dataObjectRead: vi.fn(async () => ({ status: 'resolved', value: { content: 'Evidence', encoding: 'utf8', offset: 0, totalBytes: 8, truncated: false } })),
    dataReferenceResolve: vi.fn(async () => ({ status: 'version_unavailable', message: 'Exact bytes were not retained' })),
    dataChangeApply: vi.fn(async () => ({ status: 'resolved', value: { changeId: 'change-1', status: 'complete', operations: [] } })),
    dataHistoryQuery: vi.fn(async () => ({ status: 'resolved', value: { items: [], completeness: 'complete' } })),
    dataSnapshotCreate: vi.fn(async () => ({ status: 'resolved', value: { snapshotId: 'snapshot-1', entries: [], coverage: 'partial', consistency: 'observed', recoverability: 'metadata-only' } })),
    dataChangeObserve: vi.fn(async () => ({ status: 'resolved', value: { items: [], completeness: 'complete' } })),
    spaceQuery: vi.fn(async () => ({ spaceId: 'space-1', revision: 1 })),
    spaceApply: vi.fn(async () => ({ spaceId: 'space-1', revision: 2 })),
    teamQuery: vi.fn(async () => ({ items: [], total: 0, nextCursor: null })),
    teamApply: vi.fn(async () => ({ id: 'agent-1', kind: 'ai' })),
    activityUndo: vi.fn(async () => ({ activityId: 'row-1', undoActivityId: 'row-2' })),
    projectQuery: vi.fn(async () => ({ projectId: 'project-1' })),
    projectApply: vi.fn(async () => ({ projectId: 'project-1', revision: 1 })),
    projectPlan: vi.fn(async () => ({ revision: 1, activeVersion: null })),
    projectRun: vi.fn(async () => ({ projectId: 'project-1', phase: 'running' })),
    contentFind: vi.fn(async () => ({ items: [], truncated: false })),
    contentRead: vi.fn(async () => ({ items: [], truncated: false })),
    contentEdit: vi.fn(async () => ({ nodeId: 'page-1', revision: 'revision-2' })),
    contentOrganize: vi.fn(async () => ({ nodeId: 'page-1' })),
    taskQuery: vi.fn(async () => ({ items: [], truncated: false })),
    taskApply: vi.fn(async () => ({ taskId: 'task-1', revision: 1 })),
    taskPlan: vi.fn(async () => ({ revision: 1, activeVersion: null })),
    taskTransition: vi.fn(async () => ({ taskId: 'task-1', status: 'ready' })),
    reviewDecide: vi.fn(async () => ({ reviewId: 'review-1', decision: 'reject' })),
    reviewRequest: vi.fn(async () => ({ reviewId: 'review-1', phase: 'reviewing' })),
    agentDispatch: vi.fn(async () => ({ attemptId: 'attempt-1', dshSessionId: 'session-1' })),
    agentObserve: vi.fn(async () => ({ attemptId: 'attempt-1', status: 'unknown' })),
    agentControl: vi.fn(async () => ({ attemptId: 'attempt-1', status: 'canceled' })),
    artifactSubmit: vi.fn(async () => ({ artifactIds: ['artifact-1'], reviewStatus: 'candidate' })),
  }
  let dispose!: () => Promise<void>
  await ctx.plugin(Object.assign((inner: Context) => {
    const scope = createScope(inner, agent)
    Object.assign(agent, { ctx: scope.ctx })
    dispose = managed ? inner.cantiluneTools.install(agent, execution, groups, audit)
      : installCantiluneTools(inner, agent, execution, groups, audit)
  }, { inject: managed ? ['cantiluneTools'] : [] }))
  async function run(name: string, args: object, signal = new AbortController().signal, caller = agent) {
    return ctx.tools.execute({ callId: ToolCallId('native-cantilune-call'), name, arguments: args, agent: caller, signal })
  }
  return { ctx, agent, other, execution, dispose, run, providerIds }
}

describe('Cantilune semantic native tools', () => {
  it('lists four real Loader providers and updates existing Agent capabilities on disable and re-enable', async () => {
    const test = await setup(undefined, true)
    const inventory = test.ctx.get('pluginInventory') as PluginInventoryGateway
    expect((await inventory.list()).entries.map(entry => `${entry.moduleName}:${entry.fiberPhase}`).sort()).toEqual([
      'cordis:cantilune-agency:active', 'cordis:cantilune-content:active',
      'cordis:cantilune-space:active', 'cordis:cantilune-work:active',
    ])
    expect(test.ctx.cantiluneTools.groups()).toEqual(['space', 'content', 'work', 'agency'])
    expect(test.ctx.tools.schemas(test.agent)).toHaveLength(39)
    expect(() => test.ctx.cantiluneTools.register('space')).toThrow("Cantilune group 'space' is already registered")
    const contentId = test.providerIds.get('content')!
    await test.ctx.loader.update(contentId, { disabled: true })
    expect(test.ctx.tools.schemas(test.agent)).toHaveLength(28)
    await expect.poll(async () => (await inventory.list()).entries.find(entry => entry.entryId === contentId))
      .toMatchObject({ enabled: false, fiberPhase: null })
    expect((await test.run('canti_content_read', { refs: [{ nodeId: 'page-1' }], view: 'metadata' })).isError).toBe(true)
    expect(test.execution.contentRead).not.toHaveBeenCalled()
    await test.ctx.loader.update(contentId, { disabled: false })
    expect(test.ctx.tools.schemas(test.agent)).toHaveLength(39)
    expect(test.ctx.tools.schemas()).toEqual([])
    expect(test.ctx.tools.schemas(test.other)).toEqual([])
    await test.dispose()
    expect(test.ctx.tools.schemas(test.agent)).toEqual([])
    await test.ctx.loader.update(contentId, { disabled: true })
    await test.ctx.loader.update(contentId, { disabled: false })
    expect(test.ctx.tools.schemas(test.agent)).toEqual([])
  })

  it('keeps a newly installed disabled group absent until its real provider is enabled', async () => {
    const test = await setup(['content'], true)
    await test.dispose()
    const contentId = test.providerIds.get('content')!
    await test.ctx.loader.update(contentId, { disabled: true })
    const dispose = test.ctx.cantiluneTools.install(test.agent, test.execution, ['content'])
    expect(test.ctx.tools.schemas(test.agent)).toEqual([])
    await test.ctx.loader.update(contentId, { disabled: false })
    expect(test.ctx.tools.schemas(test.agent).map(tool => tool.name).sort()).toEqual([...cantiluneToolGroups.content].sort())
    await dispose()
  })

  it('keeps native workflow guidance scoped and removes it with its real provider', async () => {
    const test = await setup(['space'], true)
    const section = async (scope?: Agent) => (await test.ctx.systemPrompt.assemble(scope === undefined ? {} : { scope })).sections
      .find(item => item.name === 'tool:cantilune-native-workflow')?.text
    expect(await section()).toBeUndefined()
    expect(await section(test.other)).toBeUndefined()
    await expect(`${await section(test.agent)}\n`).toMatchFileSnapshot('./expected/native-workflow.expected.md')
    const spaceId = test.providerIds.get('space')!
    await test.ctx.loader.update(spaceId, { disabled: true })
    expect(await section(test.agent)).toBeUndefined()
    await test.ctx.loader.update(spaceId, { disabled: false })
    expect(await section(test.agent)).toContain('canti_team_query')
    await test.dispose()
    expect(await section(test.agent)).toBeUndefined()
  })

  it('publishes the native lifecycle descriptions through the exact Agent tool schemas', async () => {
    const test = await setup()
    const descriptions = test.ctx.tools.schemas(test.agent).map(schema => `### ${schema.name}\n\n${schema.description}`)
    await expect(`${descriptions.join('\n\n')}\n`).toMatchFileSnapshot('./expected/native-descriptions.expected.md')
  })

  it('publishes explicit current and historical graph selection in the model tool schemas', async () => {
    const test = await setup()
    const schemas = test.ctx.tools.schemas(test.agent).filter(tool => tool.name.startsWith('project_graph_')
      || tool.name === 'project_execution_next' || tool.name === 'project_checkpoint')
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot('./expected/project-graph-schema.expected.json')
  })

  it('publishes blocking findings and successful decision termination in the independent review schema', async () => {
    const test = await setup()
    const schema = test.ctx.tools.schemas(test.agent).find(tool => tool.name === 'canti_review_decide')
    await expect(`${JSON.stringify(schema, null, 2)}\n`).toMatchFileSnapshot('./expected/native-review-schema.expected.json')
  })

  it('advertises only supported dispatch token limits and rejects turn or timeout overrides before execution', async () => {
    const test = await setup()
    const schema = test.ctx.tools.schemas(test.agent).find(tool => tool.name === 'canti_agent_dispatch')
    await expect(`${JSON.stringify(schema, null, 2)}\n`).toMatchFileSnapshot('./expected/native-dispatch-schema.expected.json')
    const dispatch = { taskId: 'task-1', agentProfile: 'agent-1', projectBindingId: 'project-1',
      inputRefs: [], limits: { maxTokens: 321 }, requestId: 'dispatch-with-limits' }
    expect((await test.run('canti_agent_dispatch', dispatch)).isError).toBe(false)
    expect(test.execution.agentDispatch).toHaveBeenCalledOnce()
    expect(test.execution.agentDispatch).toHaveBeenCalledWith(dispatch, expect.any(AbortSignal))
    for (const limits of [{ maxTurns: 4 }, { timeoutMs: 1000 }]) {
      const result = await test.run('canti_agent_dispatch', { ...dispatch, limits: { ...dispatch.limits, ...limits } })
      expect(result.isError).toBe(true)
    }
    expect(test.execution.agentDispatch).toHaveBeenCalledOnce()
  })

  it('retains selected groups through provider reloads and exposes localized metadata with distinct artwork', async () => {
    const test = await setup(['space'], true)
    expect(test.ctx.tools.schemas(test.agent)).toHaveLength(17)
    const spaceId = test.providerIds.get('space')!
    await test.ctx.loader.update(spaceId, { disabled: true })
    expect(test.ctx.tools.schemas(test.agent)).toEqual([])
    await test.ctx.loader.update(spaceId, { disabled: false })
    expect(test.ctx.tools.schemas(test.agent)).toHaveLength(17)
    const artwork = new Set<string | undefined>()
    for (const [group, en, zh] of [
      ['space', 'Cantilune spaces and projects', 'Cantilune 空间与项目'],
      ['content', 'Cantilune content', 'Cantilune 内容'],
      ['work', 'Cantilune tasks and review', 'Cantilune 任务与审核'],
      ['agency', 'Cantilune native execution', 'Cantilune 原生执行'],
    ]) {
      const meta = readPluginMeta(`@moonweaveai/cantilune-cantilune-tools/${group}`, new URL('../package.json', import.meta.url).href)
      expect(meta?.title).toEqual({ en, zh })
      expect(meta?.icon).toMatch(/^data:image\/svg\+xml;base64,/)
      artwork.add(meta?.icon)
    }
    expect(artwork.size).toBe(4)
  })

  it('exposes thirty-nine tools in four groups only to their exact Agent and unregisters on disposal', async () => {
    const test = await setup()
    const names = Object.values(cantiluneToolGroups).flat().sort()
    expect(names).toHaveLength(39)
    expect(test.ctx.tools.schemas(test.agent).map(schema => schema.name).sort()).toEqual(names)
    expect(test.ctx.tools.schemas()).toEqual([])
    expect(test.ctx.tools.schemas(test.other)).toEqual([])
    await test.dispose()
    expect(test.ctx.tools.schemas(test.agent)).toEqual([])
    const result = await test.run('canti_space_query', { view: 'current' })
    expect(result.isError).toBe(true)
    expect(test.execution.spaceQuery).not.toHaveBeenCalled()
  })

  it('installs only preset-selected groups and retains structured canonical results', async () => {
    const test = await setup(['space', 'space'])
    expect(test.ctx.tools.schemas(test.agent).map(schema => schema.name).sort()).toEqual([...cantiluneToolGroups.space].sort())
    const signal = new AbortController().signal
    const result = await test.run('canti_space_query', { view: 'get', spaceId: 'space-1' }, signal)
    expect(result.isError).toBe(false)
    expect(result.value).toEqual({ spaceId: 'space-1', revision: 1 })
    expect(result.content).toEqual([{ type: 'text', text: '{"spaceId":"space-1","revision":1}' }])
    expect(test.execution.spaceQuery).toHaveBeenCalledWith({ view: 'get', spaceId: 'space-1' }, signal)
  })

  it('rejects forged identity and arbitrary operations before calling the trusted service', async () => {
    const test = await setup()
    for (const args of [
      { view: 'current', actorId: 'owner' },
      { view: 'current', role: 'admin' },
      { view: 'current', ops: [{ operation: 'delete-everything' }] },
    ]) expect((await test.run('canti_space_query', args)).isError).toBe(true)
    expect(test.execution.spaceQuery).not.toHaveBeenCalled()
    expect((await test.run('canti_space_query', { view: 'current' }, undefined, test.other)).isError).toBe(true)
    const definition = test.ctx.tools.get('canti_space_query', test.agent)!
    await expect(definition.execute({ view: 'current' }, {
      callId: ToolCallId('forged'), rootCallId: ToolCallId('forged'), name: 'canti_space_query', arguments: { view: 'current' },
      token: Symbol('forged') as ToolExecutionToken, signal: new AbortController().signal, agent: test.other,
      deferContext() {}, concludeTurn() {},
    })).rejects.toThrow('belongs to another session')
  })

  it('requires revision protection and a nonempty durable request identity for mutations', async () => {
    const test = await setup()
    const cases = [
      ['canti_space_apply', { action: 'update', spaceId: 'space-1', requestId: 'request-1' }],
      ['canti_project_apply', { action: 'archive', spaceId: 'space-1', projectId: 'project-1', requestId: 'request-1' }],
      ['canti_content_edit', { action: 'patch', spaceId: 'space-1', nodeId: 'page-1', requestId: 'request-1' }],
      ['canti_task_apply', { action: 'assign', taskId: 'task-1', spaceId: 'space-1', requestId: 'request-1' }],
      ['canti_task_transition', { transition: 'ready', taskId: 'task-1', requestId: 'request-1' }],
      ['canti_space_apply', { action: 'create', changes: { title: 'New space' }, requestId: ' ' }],
      ['canti_space_apply', { action: 'update', spaceId: 'space-1', expectedRevision: -1, requestId: 'request-1' }],
    ] as const
    for (const [name, args] of cases) expect((await test.run(name, args)).isError).toBe(true)
    expect(test.execution.spaceApply).not.toHaveBeenCalled()
    expect(test.execution.contentEdit).not.toHaveBeenCalled()
    expect((await test.run('canti_space_apply', { action: 'create', changes: { title: 'New space' }, requestId: 'request-1' })).isError).toBe(false)
  })

  it('keeps schema variants constrained and bounds content acquisition', async () => {
    const test = await setup()
    for (const [name, args] of [
      ['canti_task_transition', { taskId: 'task-1', transition: 'completed', expectedRevision: 1, requestId: 'complete' }],
      ['canti_content_read', { refs: [], view: 'content' }],
      ['canti_content_find', { spaceId: 'space-1', limit: 101 }],
      ['canti_content_read', { refs: [{ spaceId: 'space-1', nodeId: 'page-1' }], view: 'content', limit: 100001 }],
      ['canti_project_apply', { action: 'create', spaceId: 'space-1', project: { title: 'Test', isAdmin: true }, requestId: 'create' }],
      ['canti_team_apply', { action: 'create', spaceId: 'space-1', profile: { name: 'Researcher', duty: 'Research',
        instructions: 'Investigate', modelId: 'provider/model', toolPreset: 'workspace', mayOwnTasks: true,
        readableScope: 'space', collaboratorIds: ['owner'] }, requestId: 'widen-profile' }],
    ] as const) expect((await test.run(name, args)).isError).toBe(true)
    expect(test.execution.taskTransition).not.toHaveBeenCalled()
    expect(test.execution.contentRead).not.toHaveBeenCalled()
    expect(test.execution.teamApply).not.toHaveBeenCalled()
  })

  it('reports service rejection as a native failed tool call and honors cancellation', async () => {
    const test = await setup()
    vi.mocked(test.execution.spaceQuery).mockRejectedValueOnce(new Error('FORBIDDEN: current membership was revoked'))
    const denied = await test.run('canti_space_query', { view: 'current' })
    expect(denied.isError).toBe(true)
    expect(denied.value).toBeUndefined()
    expect(denied.content).toEqual([{ type: 'text', text: 'Error: FORBIDDEN: current membership was revoked' }])
    const controller = new AbortController(); controller.abort()
    const canceled = await test.run('canti_space_query', { view: 'current' }, controller.signal)
    expect(canceled.isError).toBe(true)
    expect(test.execution.spaceQuery).toHaveBeenCalledTimes(1)
  })

  it('admits project execution start and observation without a previous run revision', async () => {
    const test = await setup()
    for (const action of ['start', 'observe'] as const) {
      const args = { action, projectId: 'project-1', requestId: `project-${action}` }
      expect((await test.run('canti_project_run', args)).isError).toBe(false)
      expect(test.execution.projectRun).toHaveBeenCalledWith(args, expect.any(AbortSignal))
    }
    expect((await test.run('canti_project_run', { action: 'pause', projectId: 'project-1', requestId: 'pause' })).isError).toBe(true)
    expect(test.execution.projectRun).toHaveBeenCalledTimes(2)
  })

  it('admits task metadata and pinned typed references while excluding review authority', async () => {
    const test = await setup()
    const task = { action: 'create', spaceId: 'space-1', task: { title: 'Check evidence', collaboratorIds: ['human-1'],
      priority: 2, budget: { currency: 'USD', amount: 10 }, outputPageId: 'output-1' }, requestId: 'task-metadata' }
    expect((await test.run('canti_task_apply', task)).isError).toBe(false)
    expect(test.execution.taskApply).toHaveBeenCalledWith(task, expect.any(AbortSignal))
    expect((await test.run('canti_task_apply', { ...task, task: { ...task.task, acceptanceRuleId: 'forged-review-authority' } })).isError).toBe(true)
    expect(test.execution.taskApply).toHaveBeenCalledOnce()
    const link = { action: 'link', targetId: 'page-1', destination: { parentNodeId: 'source-1' },
      reference: { kind: 'source', revision: 'revision-1', blockId: 'block-1' }, expectedRevision: 'current-page-1', requestId: 'source-link' }
    expect((await test.run('canti_content_organize', link)).isError).toBe(false)
    expect(test.execution.contentOrganize).toHaveBeenCalledWith(link, expect.any(AbortSignal))
    expect((await test.run('canti_content_organize', { ...link, reference: { ...link.reference, kind: 'unknown' } })).isError).toBe(true)
    expect(test.execution.contentOrganize).toHaveBeenCalledOnce()
    const dependency = { action: 'relate', spaceId: 'space-1', taskId: 'task-1', expectedRevision: 1,
      relations: { dependencies: [{ taskId: 'prerequisite-1', requires: 'submitted' }] }, requestId: 'submitted-prerequisite' }
    expect((await test.run('canti_task_apply', dependency)).isError).toBe(false)
    expect(test.execution.taskApply).toHaveBeenCalledWith(dependency, expect.any(AbortSignal))
    expect((await test.run('canti_task_apply', { ...dependency,
      relations: { dependencies: [{ taskId: 'prerequisite-1', requires: 'running' }] } })).isError).toBe(true)
    expect(test.execution.taskApply).toHaveBeenCalledTimes(2)
  })

  it('rejects Data Tree authority injection, malformed fixed references, and unbounded acquisition before execution', async () => {
    const test = await setup(['content'])
    const target = { sourceKind: 'space', scopeId: 'space-1', objectId: 'page-1' }
    const reference = { target, selection: { mode: 'pinned', versionId: 'revision-1' } }
    for (const [name, args] of [
      ['data_tree_query', { target, actorId: 'owner' }],
      ['data_tree_query', { target: { ...target, role: 'admin' } }],
      ['data_tree_query', { target, workingSet: [target] }],
      ['data_tree_query', { target, limit: 101 }],
      ['data_tree_query', { target, limit: 0 }],
      ['data_tree_query', { target: { ...target, objectId: ' ' } }],
      ['data_object_read', { reference, maxBytes: 1048577 }],
      ['data_object_read', { reference, offset: -1 }],
      ['data_object_read', { reference: { target, selection: { mode: 'pinned' } } }],
      ['data_object_read', { reference: { target, selection: { mode: 'current', versionId: 'ignored' } } }],
      ['data_change_apply', { requestId: 'change', operations: [] }],
      ['data_change_apply', { requestId: 'change', operations: [{ operationId: 'edit', type: 'edit', target, content: 'Changed' }] }],
      ['data_change_apply', { requestId: 'change', operations: [{ operationId: 'restore', type: 'restore', target, expectedVersion: 'revision-1' }] }],
      ['data_snapshot_create', { roots: [target], maxEntries: 1001, maxBytes: 100, retainContent: true, requireVerified: false }],
      ['data_snapshot_create', { roots: [], maxEntries: 10, maxBytes: 100, retainContent: true, requireVerified: false }],
      ['data_snapshot_create', { roots: [target], maxEntries: 10, maxBytes: 16777217, retainContent: true, requireVerified: false }],
      ['data_change_observe', { target, after: -1 }],
    ] as const) expect((await test.run(name, args)).isError, JSON.stringify(args)).toBe(true)
    for (const key of ['dataTreeQuery', 'dataObjectRead', 'dataChangeApply', 'dataSnapshotCreate', 'dataChangeObserve'] as const) {
      expect(test.execution[key]).not.toHaveBeenCalled()
    }
    expect((await test.run('data_reference_resolve', { reference }, undefined, test.other)).isError).toBe(true)
    expect(test.execution.dataReferenceResolve).not.toHaveBeenCalled()
  })

  it('records exact Data Tree states and derives pure summaries from persisted result metadata', async () => {
    const test = await setup(['content'])
    const target = { sourceKind: 'space', scopeId: 'space-1', objectId: 'page-1' }
    const outputs: object[] = []
    for (const [name, args] of [
      ['data_tree_query', { target }],
      ['data_object_read', { reference: { target, selection: { mode: 'pinned', versionId: 'revision-1' } }, offset: 0, maxBytes: 1000 }],
      ['data_reference_resolve', { reference: { target, selection: { mode: 'pinned', versionId: 'missing-revision' } } }],
      ['data_snapshot_create', { roots: [target], maxEntries: 10, maxBytes: 1000, retainContent: false, requireVerified: false }],
    ] as const) {
      const result = await test.run(name, args)
      const definition = test.ctx.tools.get(name, test.agent)!
      outputs.push({ name, value: result.value, content: result.content, meta: result.meta,
        presentation: definition.presentResult?.(args, result) })
    }
    await expect(`${JSON.stringify(outputs, null, 2)}\n`).toMatchFileSnapshot('./expected/data-tools.expected.json')
  })

  it('routes commands through installed capability groups without bypassing disabled providers', async () => {
    const test = await setup(undefined, true)
    const args = { command: { kind: 'task', arguments: { action: 'create', spaceId: 'space-1', task: { title: 'Review evidence' }, requestId: 'command-1' } } }
    expect((await test.run('project_command', args)).isError).toBe(false)
    expect(test.execution.taskApply).toHaveBeenCalledOnce()
    await test.ctx.loader.update(test.providerIds.get('work')!, { disabled: true })
    expect((await test.run('project_command', args)).isError).toBe(true)
    expect(test.execution.taskApply).toHaveBeenCalledOnce()
    expect((await test.run('project_command', { command: { ...args.command, arguments: { ...args.command.arguments, actorId: 'owner' } } })).isError).toBe(true)
  })

  it('keeps underlying named policies and guard denials for project commands', async () => {
    const test = await setup()
    const command = { command: { kind: 'task', arguments: { action: 'create', spaceId: 'space-1',
      task: { title: 'Review' }, requestId: 'guarded-command' } } }
    const stop = test.ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec.name === 'canti_task_apply') {
        expect(exec.parent).toBeDefined()
        expect(exec.rootCallId).toBeDefined()
        return { kind: 'deny' as const, reason: 'Task policy denied' }
      }
      return next()
    })
    expect(await test.run('project_command', command)).toMatchObject({ isError: true, error: { message: 'Task policy denied' } })
    expect(test.execution.taskApply).not.toHaveBeenCalled()
    stop()
    const unguard = test.ctx.tools.guard(exec => exec.name === 'canti_task_apply' ? 'Task guard denied' : undefined)
    expect(await test.run('project_command', command)).toMatchObject({ isError: true, error: { message: 'Task guard denied' } })
    expect(test.execution.taskApply).not.toHaveBeenCalled()
    unguard()
    const unreview = test.ctx.tools.guard(exec => exec.name === 'canti_review_request' ? 'Review guard denied' : undefined)
    expect(await test.run('project_review_request', { taskId: 'task-1', reviewerAgentId: 'reviewer-1', requestId: 'review-1' }))
      .toMatchObject({ isError: true, error: { message: 'Review guard denied' } })
    expect(test.execution.reviewRequest).not.toHaveBeenCalled()
    unreview()
    expect((await test.run('project_command', command)).isError).toBe(false)
    expect(test.execution.taskApply).toHaveBeenCalledOnce()
  })

  it('has one operation per manifest entry with no model-controlled principal', () => {
    expect(Object.keys(parameters)).toHaveLength(37)
    for (const schema of Object.values(parameters)) {
      expect(schema).not.toHaveProperty('actorId')
      expect(schema).not.toHaveProperty('role')
      expect(schema).not.toHaveProperty('ops')
    }
  })

  it('routes every semantic schema to its corresponding trusted application operation', async () => {
    const test = await setup()
    const cases = [
      ['data_tree_query', 'dataTreeQuery', { target: { sourceKind: 'space', scopeId: 'space-1', objectId: 'root' } }],
      ['data_object_read', 'dataObjectRead', { reference: { target: { sourceKind: 'space', scopeId: 'space-1', objectId: 'page-1' }, selection: { mode: 'pinned', versionId: 'revision-1' } }, offset: 0, maxBytes: 1000 }],
      ['data_reference_resolve', 'dataReferenceResolve', { reference: { target: { sourceKind: 'space', scopeId: 'space-1', objectId: 'page-1' }, selection: { mode: 'current' } } }],
      ['data_change_apply', 'dataChangeApply', { requestId: 'data-edit', operations: [{ operationId: 'edit-1', type: 'edit', target: { sourceKind: 'space', scopeId: 'space-1', objectId: 'page-1' }, expectedVersion: 'revision-1', content: 'New evidence', encoding: 'utf8' }] }],
      ['data_history_query', 'dataHistoryQuery', { target: { sourceKind: 'space', scopeId: 'space-1', objectId: 'page-1' }, limit: 10 }],
      ['data_snapshot_create', 'dataSnapshotCreate', { roots: [{ sourceKind: 'space', scopeId: 'space-1', objectId: 'page-1' }], maxEntries: 10, maxBytes: 1000, retainContent: false, requireVerified: false }],
      ['data_change_observe', 'dataChangeObserve', { target: { sourceKind: 'space', scopeId: 'space-1', objectId: 'root' }, after: 0, limit: 20 }],
      ['project_graph_overview', 'projectGraphOverview', { spaceId: 'space-1', projectId: 'project-1', limit: 10, history: true }],
      ['project_graph_expand', 'projectGraphExpand', { spaceId: 'space-1', projectId: 'project-1', focus: 'page:task-1', depth: 1 }],
      ['project_graph_inspect', 'projectGraphInspect', { spaceId: 'space-1', projectId: 'project-1', nodeId: 'page:task-1' }],
      ['project_graph_path', 'projectGraphPath', { spaceId: 'space-1', projectId: 'project-1', from: 'page:a', to: 'page:b' }],
      ['project_graph_changes', 'projectGraphChanges', { spaceId: 'space-1', projectId: 'project-1', since: 'revision-1' }],
      ['project_execution_next', 'projectExecutionNext', { spaceId: 'space-1', projectId: 'project-1' }],
      ['project_checkpoint', 'projectCheckpoint', { spaceId: 'space-1', projectId: 'project-1', requestId: 'checkpoint-1', title: 'Before review' }],
      ['project_review_request', 'reviewRequest', { taskId: 'task-1', reviewerAgentId: 'agent-2', requestId: 'review-1' }],
      ['canti_space_query', 'spaceQuery', { view: 'current' }],
      ['canti_space_apply', 'spaceApply', { action: 'create', changes: { title: 'Research' }, requestId: 'create-space' }],
      ['canti_team_query', 'teamQuery', { spaceId: 'space-1', view: 'list' }],
      ['canti_team_apply', 'teamApply', { spaceId: 'space-1', action: 'create', profile: {
        name: 'Researcher', duty: 'Evaluate evidence', instructions: 'Investigate the assigned task',
        modelId: 'provider/model', toolPreset: 'workspace', mayOwnTasks: true }, requestId: 'create-member' }],
      ['canti_project_query', 'projectQuery', { view: 'list', spaceId: 'space-1' }],
      ['canti_project_apply', 'projectApply', { action: 'create', spaceId: 'space-1', project: { title: 'Baseline' }, requestId: 'create-project' }],
      ['canti_project_plan', 'projectPlan', { projectId: 'project-1', action: 'create_draft', expectedRevision: 0,
        plan: { goal: 'Evaluate', phases: [] }, requestId: 'plan-project' }],
      ['canti_content_find', 'contentFind', { spaceId: 'space-1', query: 'baseline', limit: 20 }],
      ['canti_content_read', 'contentRead', { refs: [{ spaceId: 'space-1', nodeId: 'page-1', revision: 'revision-1' }], view: 'content', limit: 2000 }],
      ['canti_content_edit', 'contentEdit', { action: 'patch', spaceId: 'space-1', nodeId: 'page-1', expectedRevision: 'revision-1',
        patches: [{ operation: 'replace', blockId: 'block-1', block: { id: 'block-1', type: 'paragraph', text: 'Results' } }], requestId: 'edit-page' }],
      ['canti_content_organize', 'contentOrganize', { action: 'trash', targetId: 'page-1', expectedRevision: 'revision-2', requestId: 'trash-page' }],
      ['canti_task_query', 'taskQuery', { view: 'graph', spaceId: 'space-1', taskId: 'task-1' }],
      ['canti_task_apply', 'taskApply', { action: 'assign', taskId: 'task-1', spaceId: 'space-1', expectedRevision: 1,
        assignee: { principalId: 'agent-1' }, requestId: 'assign-task' }],
      ['canti_task_plan', 'taskPlan', { taskId: 'task-1', action: 'activate', expectedRevision: 1, requestId: 'activate-task-plan' }],
      ['canti_task_transition', 'taskTransition', { taskId: 'task-1', transition: 'request_review', expectedRevision: 2, requestId: 'review-task' }],
      ['canti_review_decide', 'reviewDecide', { reviewId: 'review-1', decision: 'reject', expectedRevision: 1, comment: 'Missing evidence', requestId: 'reject-review' }],
      ['canti_agent_dispatch', 'agentDispatch', { taskId: 'task-1', agentProfile: 'agent-1', projectBindingId: 'mount-1', inputRefs: [], requestId: 'dispatch' }],
      ['canti_agent_observe', 'agentObserve', { attemptId: 'attempt-1', view: 'summary' }],
      ['canti_agent_control', 'agentControl', { attemptId: 'attempt-1', action: 'cancel', expectedRevision: 1, requestId: 'cancel' }],
      ['canti_artifact_submit', 'artifactSubmit', { taskId: 'task-1', attemptId: 'attempt-1', items: [{
        sourceRef: { spaceId: 'space-1', nodeId: 'page-1' }, kind: 'page', revision: 'revision-2', evidence: 'Readable result',
      }], requestId: 'submit-artifact' }],
    ] as const
    for (const [name, operation, args] of cases) {
      const result = await test.run(name, args)
      expect(result.isError, name).toBe(false)
      expect(test.execution[operation], name).toHaveBeenCalledOnce()
      if (name === 'canti_content_read' || name === 'data_object_read') {
        expect(test.execution[operation], name).toHaveBeenCalledWith(args, expect.any(AbortSignal), expect.objectContaining({ name }))
      } else expect(test.execution[operation], name).toHaveBeenCalledWith(args, expect.any(AbortSignal))
    }
  })

  it('writes exactly one audit row per executed catalog operation, with its tool-call origin', async () => {
    const rows: OperationAuditEntry[] = []
    const test = await setup(undefined, false, { record: (entry) => { rows.push(entry); return Promise.resolve() }, failed: vi.fn() })
    await test.run('canti_content_edit', { action: 'create', spaceId: 'space-1', requestId: 'create-page', title: 'Notes' })
    await test.run('canti_task_query', { view: 'list', spaceId: 'space-1' })
    await test.run('canti_agent_dispatch', { taskId: 'task-1', agentProfile: 'agent-1', projectBindingId: 'mount-1', inputRefs: [], requestId: 'dispatch' })
    await test.run('canti_activity_undo', { spaceId: 'space-1', activityId: 'row-1', requestId: 'undo-1' })
    expect(rows.map(row => [row.operation, row.kind, row.outcome])).toEqual([
      ['canti_content_edit.create', 'routine', 'applied'], ['canti_agent_dispatch', 'sensitive', 'applied'],
    ])
    expect(rows[0]).toMatchObject({ tool: 'canti_content_edit', value: { nodeId: 'page-1' },
      origin: { kind: 'session-tool-call', sessionId: 'native-cantilune-test', toolCallId: 'native-cantilune-call' } })
  })

  it('records a failed operation and rethrows its error, and reports an audit write that fails', async () => {
    const failed = vi.fn()
    const record = vi.fn(() => Promise.reject(new Error('ledger down')))
    const test = await setup(undefined, false, { record, failed })
    vi.mocked(test.execution.taskApply).mockRejectedValueOnce(new Error('stale revision'))
    const refused = await test.run('canti_task_apply', { action: 'create', spaceId: 'space-1', task: { title: 'Task' }, requestId: 'task-1' })
    expect(refused.isError).toBe(true)
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'failed', operation: 'canti_task_apply.create' }))
    expect(failed).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'ledger down' }), expect.objectContaining({ outcome: 'failed' }))
    const applied = await test.run('canti_task_apply', { action: 'create', spaceId: 'space-1', task: { title: 'Task' }, requestId: 'task-2' })
    expect(applied.isError).toBe(false)
    expect(failed).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'ledger down' }), expect.objectContaining({ outcome: 'applied' }))
  })

  it('refuses a never operation before schema validation and the service, and logs the refusal with its origin', async () => {
    const rows: OperationAuditEntry[] = []
    const failed = vi.fn()
    const test = await setup(undefined, false, { record: (entry) => { rows.push(entry); return Promise.resolve() }, failed })
    const result = await test.run('canti_team_apply', { spaceId: 'space-1', action: 'grant_permissions', requestId: 'escalate' })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('canti_team_apply.grant_permissions is never allowed to an agent.')
    expect(test.execution.teamApply).not.toHaveBeenCalled()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ operation: 'canti_team_apply.grant_permissions', kind: 'never', outcome: 'refused',
      origin: { kind: 'session-tool-call', toolCallId: 'native-cantilune-call' } })
    expect(failed).not.toHaveBeenCalled()
    await test.run('canti_task_query', { view: 'list', spaceId: 'space-1' })
    expect(rows).toHaveLength(1)
  })

  it('refuses a never operation without a ledger, reports a refusal row that could not be written, and ignores other Agents', async () => {
    const bare = await setup()
    expect((await bare.run('canti_space_apply', { action: 'spend', requestId: 'r' })).isError).toBe(true)
    const failed = vi.fn()
    const test = await setup(undefined, false, { record: () => Promise.reject(new Error('ledger down')), failed })
    expect((await test.run('canti_space_apply', { action: 'reveal_secret', requestId: 'r' })).isError).toBe(true)
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: 'ledger down' }), expect.objectContaining({ outcome: 'refused' }))
    const text = (await test.run('canti_space_apply', { action: 'spend', requestId: 'r' }, undefined, test.other)).content
    expect(JSON.stringify(text)).not.toContain('never allowed')
    expect((await test.run('canti_space_apply', 'not an object' as never)).isError).toBe(true)
  })
})
