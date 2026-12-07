/** Directory agent runs through the controller: admission, resume, per-call refusals, and tool removal. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import * as Sqlite from '@moonweaveai/cantilune-storage-sqlite'
import * as Domain from '@moonweaveai/cantilune-storage-domain'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import SpaceRegistry, { SpaceStateError, type SpaceDirectoryRunHost } from '@moonweaveai/cantilune-space'
import { ProjectTeamId } from '@moonweaveai/cantilune-space/src/workstreams.ts'
import ProjectGraph from '@moonweaveai/cantilune-project-graph'
import DataTree from '@moonweaveai/cantilune-data-tree'
import * as DataFiles from '@moonweaveai/cantilune-data-files'
import { SessionId } from '@moonweaveai/cantilune-session'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/cantilune-agent-loop-testkit'
import CantiluneToolRegistry from '@moonweaveai/cantilune-cantilune-tools'
import PermissionPresets from '@moonweaveai/cantilune-permission-presets'
import SandboxPolicy from '@moonweaveai/cantilune-sandbox-policy'
import WorkspaceRegistry from '@moonweaveai/cantilune-workspace'
import SpaceController from '../src/index.ts'
import type { TeamController } from '../src/team.ts'
import { createSessionTestController } from '../../session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

type Script = ConstructorParameters<typeof MockAdapter>[0]

interface Options {
  /** Model replies, built from the task page identity. */
  readonly script?: (task: { id: string; head: string }) => Script
  /** Mounts the permission preset service. */
  readonly presets?: boolean
  /** Mounts the Session services that execute a run. */
  readonly sessions?: boolean
}

/** One queued task assigned to the directory agent `scout`, with an owner whose answers each test can change. */
async function fixture(options: Options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-directory-run-'))
  const ctx = new Context()
  resources.push({ ctx, root })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  await ctx.plugin(DataFiles)
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(CantiluneToolRegistry)
  await ctx.plugin(SpaceController, { autoReview: false })
  const controller = ctx.spaceController, space = ctx.spaceRegistry
  const { space: created } = await controller.createSpace({ title: 'Directory runs' })
  const page = (title: string, kind: 'content' | 'task' = 'content') =>
    controller.createPage({ spaceId: created.id, title, kind, bodyKind: 'prose', mediaType: 'text/plain', text: title })
  const anchor = await page('Scout persona')
  const task = await page('Survey', 'task')
  const adapter = new MockAdapter(options.script?.({ id: task.page.id, head: task.revision.id }) ?? ['hang', 'hang', 'hang'])
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter))
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  if (options.presets !== false) {
    await ctx.plugin(PermissionPresets, { presets: { 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      'read-only': { sandbox: 'read-only', approval: 'ask' } }, defaultPreset: 'workspace-write' })
  }
  await ctx.plugin(AgentLoop, { agents: [] })
  if (options.sessions !== false) {
    createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture' }), cwd: root })
  }
  const create = (id: string) => ctx.agentLoop.create(SessionId(id), { provider: 'fixture', model: 'fixture' }, { cwd: root })
  const open: SpaceDirectoryRunHost['openSession'] = async (_agentId, runId) => {
    const id = SessionId(`scout-run-${runId}`)
    if (ctx.agents.get(id) === undefined) await create(id)
    return id
  }
  const owner: OwnerState = { open, canWork: true, withdraw: () => {}, grants: [] }
  const unregister = space.registerAgentDirectory({
    list: spaceId => spaceId === created.id ? [{ id: 'scout', name: 'Scout', pageId: anchor.page.id, status: 'active' }] : [],
    runs: {
      openSession: (agentId, runId) => owner.open(agentId, runId),
      canWork: () => owner.canWork,
      grantTools: ({ open: isOpen }) => {
        owner.grants.push(isOpen)
        return { withdraw: () => { owner.withdraw() }, refusal: () => owner.refusal }
      },
    },
  })
  await space.assignTask(task.page.id, 1, 'scout', 'owner')
  await controller.saveTask({ pageId: task.page.id,
    expectedRevision: space.snapshot(created.id).taskMeta.find(meta => meta.pageId === task.page.id)!.revision,
    objective: 'Check the survey', acceptanceCriteria: 'Save the checked survey' })
  await controller.transitionTask({ pageId: task.page.id, status: 'queued', actorId: 'owner' })
  const request = { taskPageId: task.page.id, ownerPrincipalId: 'scout', actorId: 'owner', readablePageIds: [],
    toolPreset: 'workspace-write' }
  const start = () => controller.startRun(request)
  const onlyRun = () => space.snapshot(created.id).runs.find(run => run.taskPageId === task.page.id)!
  const stage = (status: 'running' | 'paused' | 'waiting', actorId = 'owner') =>
    controller.transitionTask({ pageId: task.page.id, status, actorId })
  return { ctx, root, controller, space, spaceId: created.id, adapter, owner, unregister, request, start, onlyRun, stage,
    create, taskId: task.page.id, head: task.revision.id }
}

interface OwnerState {
  open: SpaceDirectoryRunHost['openSession']
  canWork: boolean
  refusal?: string
  withdraw: () => void
  grants: (() => boolean)[]
}

type Fixture = Awaited<ReturnType<typeof fixture>>

/** Start a run, wait for its first model request, then pause it and let its Session settle. */
async function paused(f: Fixture) {
  const { run } = await f.start()
  await expect.poll(() => f.adapter.requests.length).toBe(1)
  await f.stage('paused')
  await f.ctx.agents.get(SessionId(`scout-run-${run.id}`))!.whenIdle()
  return run
}

/** Every error text the model received for its tool calls. */
const toolErrors = (f: Fixture) => f.ctx.agents.get(SessionId(`scout-run-${f.onlyRun().id}`))!.session.snapshotEvents()
  .flatMap(event => event.type === 'tool/result' && event.data.message.isError === true
    ? [JSON.stringify(event.data.message.content)] : [])

it('starts a record run only after the person confirms the reviewed page access', async () => {
  const f = await fixture()
  const input = { pageId: f.taskId, actorId: 'owner', expectedHeadId: f.head, instruction: 'Check the survey',
    inputPageIds: [], sessionId: null }
  const preview = await f.controller.prepareRecordRun({ ...input, previewId: null })
  expect(preview).toMatchObject({ run: null, workSet: null })
  expect(preview.review.pageAccess?.writable.map(item => item.pageId)).toEqual([f.taskId])
  expect(f.space.snapshot(f.spaceId).runs).toEqual([])
  const started = await f.controller.prepareRecordRun({ ...input, previewId: preview.previewId })
  expect(started).toMatchObject({ previewId: null, run: { assigneeSource: 'directory' } })
  await expect.poll(() => f.adapter.requests.length).toBe(1)
})

it('refuses a record run without permission presets, and without the Session services fails the held run', async () => {
  const input = (f: Fixture) => ({ pageId: f.taskId, actorId: 'owner', expectedHeadId: f.head, instruction: 'Check',
    inputPageIds: [], sessionId: null })
  const bare = await fixture({ presets: false })
  await expect(bare.controller.prepareRecordRun({ ...input(bare), previewId: null }))
    .rejects.toThrow('record execution requires permission presets')
  const headless = await fixture({ sessions: false })
  const preview = await headless.controller.prepareRecordRun({ ...input(headless), previewId: null })
  await expect(headless.controller.prepareRecordRun({ ...input(headless), previewId: preview.previewId }))
    .rejects.toThrow('task execution requires the session services')
  expect(headless.onlyRun()).toMatchObject({ phase: 'failed', failure: { code: 'execution' } })
})

it('explains directory refusals to the client and passes every other failure through', async () => {
  const f = await fixture()
  const startRun = vi.spyOn(f.space, 'startRun')
  startRun.mockRejectedValueOnce(new SpaceStateError('directory-run/inactive', 'paused agent'))
  await expect(f.start()).rejects.toMatchObject({ code: 'space/directory-run-refused', details: { reason: 'inactive' } })
  const stale = new SpaceStateError('page/revision-conflict', 'stale')
  startRun.mockRejectedValueOnce(stale)
  await expect(f.start()).rejects.toBe(stale)
  const storage = new Error('disk full')
  startRun.mockRejectedValueOnce(storage)
  await expect(f.start()).rejects.toBe(storage)
  // An owner that is neither an AI member nor a directory agent keeps the selected preset and Space decides.
  startRun.mockRejectedValueOnce(stale)
  await expect(f.controller.startRun({ ...f.request, ownerPrincipalId: 'unknown' })).rejects.toBe(stale)
  expect(startRun.mock.calls.at(-1)![0]).toMatchObject({ toolPreset: 'workspace-write', sessionId: null })
})

it.each([[new Error('the agent is frozen'), 'the agent is frozen'], ['refused', 'task execution failed']] as const)(
  'fails the run when its owner refuses the Session with %s', async (refusal, message) => {
    const f = await fixture()
    // A runtime may reject with a value that is not an Error.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    f.owner.open = () => Promise.reject(refusal)
    await expect(f.start()).rejects.toBe(refusal)
    expect(f.onlyRun()).toMatchObject({ phase: 'failed', failure: { code: 'directory-run-admission', message } })
  })

it('keeps the recorded end of a run cancelled while its Session was opening', async () => {
  const f = await fixture()
  f.owner.open = async (_agentId, runId) => {
    await f.space.setRunPhase(runId, 'cancelled', null, null)
    throw new Error('too late')
  }
  await expect(f.start()).rejects.toThrow('too late')
  expect(f.onlyRun()).toMatchObject({ phase: 'cancelled', failure: null })
})

it('refuses a run whose runtime disconnected after it was admitted', async () => {
  const f = await fixture()
  const startRun = f.space.startRun.bind(f.space)
  vi.spyOn(f.space, 'startRun').mockImplementation(async (...args) => {
    const started = await startRun(...args)
    f.unregister()
    return started
  })
  await expect(f.start()).rejects.toThrow('no connected runtime')
  expect(f.onlyRun()).toMatchObject({ phase: 'failed', failure: { code: 'directory-run-admission' } })
})

it('lets only the authorizing person resume, only within the agent limits, and only with an idle Session', async () => {
  const f = await fixture()
  const other = await f.space.inviteMember(f.spaceId, 'owner', 'Grace', 'admin', 'password-grace')
  const run = await paused(f)
  await expect(f.stage('running', other.principalId))
    .rejects.toMatchObject({ code: 'space/directory-run-refused', details: { reason: 'unavailable' } })
  f.owner.canWork = false
  await expect(f.stage('running')).rejects.toMatchObject({ details: { reason: 'read-only' } })
  expect(f.space.getRun(run.id).phase).toBe('paused')
  f.owner.canWork = true
  const agent = f.ctx.agents.get(SessionId(`scout-run-${run.id}`))!
  vi.spyOn(agent, 'status', 'get').mockReturnValueOnce('running')
  await expect(f.stage('running')).rejects.toMatchObject({ code: 'task/active-run' })
  expect(f.space.getRun(run.id).phase).toBe('paused')
})

it.each([
  ['rejects', () => Promise.reject(new Error('still frozen')), 'directory-run-admission', 'still frozen'],
  // A runtime may reject with a value that is not an Error.
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors
  ['rejects without an error', () => Promise.reject('refused'), 'directory-run-admission', 'task resume failed'],
  ['returns another Session', () => Promise.resolve('elsewhere'), 'execution', 'the retained run Session is unavailable'],
] as const)('fails a resumed run when its owner %s', async (_case, open, code, message) => {
  const f = await fixture()
  const run = await paused(f)
  f.owner.open = open
  await expect(f.stage('running')).rejects.toBeDefined()
  expect(f.space.getRun(run.id)).toMatchObject({ phase: 'failed', failure: { code, message } })
})

it('keeps the recorded end of a run cancelled while it was resuming', async () => {
  const f = await fixture()
  const run = await paused(f)
  f.owner.open = async () => {
    await f.space.setRunPhase(run.id, 'cancelled', null, null)
    throw new Error('too late')
  }
  await expect(f.stage('running')).rejects.toThrow('too late')
  expect(f.space.getRun(run.id)).toMatchObject({ phase: 'cancelled', failure: null })
})

it('pauses a run whose Session has closed, but not a Space member run in that state', async () => {
  const f = await fixture()
  const { run } = await f.start()
  await expect.poll(() => f.adapter.requests.length).toBe(1)
  const agent = f.ctx.agents.get(SessionId(`scout-run-${run.id}`))!
  const lookup = vi.spyOn(f.ctx.agents, 'get').mockReturnValue(undefined)
  await f.stage('paused')
  expect(f.space.getRun(run.id).phase).toBe('paused')
  const snapshot = f.space.snapshot.bind(f.space)
  vi.spyOn(f.space, 'snapshot').mockImplementation((...args) => {
    const current = snapshot(...args)
    return { ...current, runs: current.runs.map(({ assigneeSource: _source, ...item }) => item) }
  })
  await expect(f.stage('running')).rejects.toThrow('the task session must be open')
  lookup.mockRestore()
  agent.cancel({ kind: 'user' })
  await agent.whenIdle()
})

it('never lets a coordinating conversation resume a directory run', async () => {
  const f = await fixture()
  const run = await paused(f)
  const coordinator = await f.create('coordinator')
  const controls = f.controller['sessionControls'](coordinator)
  await expect(controls.resume(`scout-run-${run.id}`)).rejects.toThrow('only a person can resume a run of this agent')
  expect(f.space.getRun(run.id).phase).toBe('paused')
})

const read = (task: { id: string }) => toolCallResponse('read', 'space_read', { page_id: task.id })
const write = (task: { id: string; head: string }) =>
  toolCallResponse('write', 'space_write', { page_id: task.id, expected_head_id: task.head, text: 'Checked' })
const report = (phase: string, message: string) => toolCallResponse('report', 'space_run_status', { phase, message })

async function settled(f: Fixture) {
  await f.start()
  await expect.poll(() => f.adapter.requests.length, { timeout: 5_000 }).toBe(2)
  await f.ctx.agents.get(SessionId(`scout-run-${f.onlyRun().id}`))!.whenIdle()
}

it('refuses a write while the dedicated Session permits reading only', async () => {
  const f = await fixture({ script: task => [write(task), textResponse('Done')] })
  const open = f.owner.open
  f.owner.open = async (agentId, runId) => {
    const id = await open(agentId, runId)
    f.ctx.permissionPresets.set(f.ctx.agents.get(SessionId(id))!.session, 'read-only')
    return id
  }
  await settled(f)
  expect(toolErrors(f)).toEqual([expect.stringContaining('the current permissions permit reading only')])
  expect(f.space.getPage(f.taskId)!.headRevisionId).toBe(f.head)
})

it('does not save a write that needs a human confirmation', async () => {
  const f = await fixture({ script: task => [write(task), textResponse('Done')] })
  const settings = f.space.getSpace(f.spaceId)!.settings
  await f.space.updateSettings(f.spaceId, settings.revision, { confirm: { ...settings.confirm, edit: 'confirm' } })
  await settled(f)
  expect(toolErrors(f)).toEqual([expect.stringContaining('human confirmation is required')])
  expect(f.space.getPage(f.taskId)!.headRevisionId).toBe(f.head)
})

it('refuses a read once no revision of the page is readable', async () => {
  const f = await fixture({ script: task => [read(task), textResponse('Done')] })
  vi.spyOn(f.space, 'resolveWorkSetRevision').mockImplementation(() => undefined)
  await settled(f)
  expect(toolErrors(f)).toEqual([expect.stringContaining('outside the current authorized execution scope')])
})

it('refuses a tool call when the stored run no longer names this Session or its authorizer', async () => {
  const f = await fixture()
  const { run } = await f.start()
  await expect.poll(() => f.adapter.requests.length).toBe(1)
  const agent = f.ctx.agents.get(SessionId(`scout-run-${run.id}`))!
  expect(f.ctx.tools.get('space_run_status', agent)!.presentCall?.({ phase: 'waiting', message: 'Need input' }))
    .toMatchObject({ title: 'Update task', details: 'Need input' })
  let calls = 0
  const call = () => f.ctx.tools.execute({ agent, callId: ToolCallId(`space-list-${++calls}`), name: 'space_list', arguments: {},
    signal: new AbortController().signal })
  const refusal = async () => JSON.stringify((await call()).content)
  expect((await call()).isError).not.toBe(true)
  const current = f.space.getRun(run.id)
  const stored = vi.spyOn(f.space, 'getRun').mockReturnValueOnce({ ...current, sessionId: 'another' })
  expect(await refusal()).toContain('this task run belongs to another session')
  stored.mockRestore()
  const getRunWorkSet = f.space.getRunWorkSet.bind(f.space)
  vi.spyOn(f.space, 'getRunWorkSet').mockImplementation(id => ({ ...getRunWorkSet(id), authorizedBy: null }))
  expect(await refusal()).toContain('the run is no longer authorized')
})

it('needs an explanation for every report and keeps a waiting run open to resume', async () => {
  const f = await fixture({ script: () => [report('running', '  '), report('waiting', 'Need the totals'), textResponse('Done')] })
  await f.start()
  await expect.poll(() => f.adapter.requests.length, { timeout: 5_000 }).toBe(3)
  await f.ctx.agents.get(SessionId(`scout-run-${f.onlyRun().id}`))!.whenIdle()
  expect(toolErrors(f)).toEqual([expect.stringContaining('a task update needs an explanation')])
  expect(f.onlyRun()).toMatchObject({ phase: 'waiting', endedAt: null })
})

it.each(['the delegation changes', 'a written output changes'])('does not submit when %s during submission', async (change) => {
  const f = await fixture({ script: task => [write(task), report('submitted', 'Checked'), textResponse('Done')] })
  const register = f.space.registerRunArtifacts.bind(f.space)
  const getRunWorkSet = f.space.getRunWorkSet.bind(f.space)
  vi.spyOn(f.space, 'registerRunArtifacts').mockImplementation(async (...args) => {
    if (change === 'a written output changes') {
      await f.space.appendRevision(f.taskId, f.space.getPage(f.taskId)!.headRevisionId, { text: 'Human edit' })
    } else {
      vi.spyOn(f.space, 'getRunWorkSet').mockImplementation(id => ({ ...getRunWorkSet(id), id: 'replaced' }))
    }
    return register(...args)
  })
  await f.start()
  await expect.poll(() => f.adapter.requests.length, { timeout: 5_000 }).toBe(3)
  await f.ctx.agents.get(SessionId(`scout-run-${f.onlyRun().id}`))!.whenIdle()
  expect(toolErrors(f)).toEqual([expect.stringContaining(change === 'a written output changes'
    ? 'a written output changed before submission' : 'the submitting attempt authorization changed')])
  expect(f.onlyRun().phase).not.toBe('submitted')
})

it('reports run tools that could not be removed after submission', async () => {
  const f = await fixture({ script: task => [write(task), report('submitted', 'Checked'), textResponse('Done')] })
  const failure = new Error('owner is gone')
  f.owner.withdraw = () => { throw failure }
  const log = vi.spyOn(f.ctx.logger, 'error').mockImplementation(() => {})
  await f.start()
  await expect.poll(() => log.mock.calls).toContainEqual(['space run tools could not be removed', failure])
  f.owner.withdraw = () => {}
})

it('answers the owner from the stored run and surfaces an unexpected failure', async () => {
  const f = await fixture()
  const run = await paused(f)
  const isOpen = f.owner.grants[0]!
  expect(isOpen()).toBe(false)
  vi.spyOn(f.space, 'getRun').mockImplementationOnce(() => ({ ...run, sessionId: 'another' }))
  expect(isOpen()).toBe(false)
  vi.spyOn(f.space, 'assertDirectoryRunOpen').mockImplementationOnce(() => { throw new TypeError('storage closed') })
  expect(isOpen).toThrow('storage closed')
})

/** Bind a running directory run to a Session that is not open yet. */
async function boundRun(f: Fixture, sessionId: string) {
  const { run } = await f.space.startRun({ ...f.request, hold: true }, undefined, { personStartsDirectoryRun: true })
  await f.space.attachRunSession(run.id, sessionId)
  await f.space.activateRun(run.id)
  return run
}

const spaceTools = (f: Fixture, sessionId: string) => ['space_read', 'space_write']
  .filter(name => f.ctx.tools.get(name, f.ctx.agents.get(SessionId(sessionId))) !== undefined)

it('returns the run tools to a reopened Session, and none to its helpers', async () => {
  const f = await fixture()
  await boundRun(f, 'reopened')
  const agent = await f.create('reopened')
  await expect.poll(() => spaceTools(f, 'reopened')).toEqual(['space_read', 'space_write'])
  await f.ctx.agentLoop.create(SessionId('helper'), { provider: 'fixture', model: 'fixture' },
    { cwd: f.root, origin: 'subagent', parentSession: agent.id, delegationDepth: 1 })
  expect(f.space.getSessionWorkSet('helper')).toBeUndefined()
  expect(spaceTools(f, 'helper')).toEqual([])
})

it('gives a reopened Session no run tools once the runtime is gone or the run ended', async () => {
  const f = await fixture()
  const run = await boundRun(f, 'orphan')
  f.unregister()
  await f.create('orphan')
  await f.create('after')
  expect(spaceTools(f, 'orphan')).toEqual([])
  const ended = await fixture()
  const finished = await boundRun(ended, 'finished')
  await ended.space.setRunPhase(finished.id, 'cancelled', null, null)
  await ended.create('finished')
  expect(spaceTools(ended, 'finished')).toEqual([])
  expect(ended.owner.grants).toEqual([])
  expect(run.id).not.toBe(finished.id)
})

it('fails only the interrupted runs a restarted Host still finds executing', async () => {
  const f = await fixture()
  const { run: held } = await f.space.startRun({ ...f.request, hold: true }, undefined, { personStartsDirectoryRun: true })
  const restart = async (previous: Context) => {
    await previous.fiber.dispose()
    resources.splice(resources.findIndex(item => item.ctx === previous), 1)
    const ctx = new Context()
    resources.push({ ctx, root: f.root })
    await ctx.plugin(Storage)
    await ctx.plugin(Sqlite, { path: join(f.root, 'space.sqlite'), journalMode: 'wal' })
    await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
    await ctx.plugin(Persistence, { root: join(f.root, 'sessions'), compression: 'none' })
    await ctx.plugin(WorkspaceRegistry)
    await ctx.plugin(SpaceRegistry)
    await ctx.plugin(DataTree)
    await ctx.plugin(ProjectGraph)
    await ctx.plugin(DataFiles)
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin(CantiluneToolRegistry)
    await ctx.plugin(SpaceController, { autoReview: false })
    return ctx
  }
  const second = await restart(f.ctx)
  // A run that never reached a Session has nothing to cancel and is still reported as interrupted.
  await expect.poll(() => second.spaceRegistry.getRun(held.id))
    .toMatchObject({ phase: 'failed', failure: { code: 'directory-run-interrupted' } })
  const revision = second.spaceRegistry.getRun(held.id).revision
  const stale = vi.spyOn(SpaceRegistry.prototype, 'executingDirectoryRuns')
    .mockReturnValueOnce([second.spaceRegistry.getRun(held.id)])
  const third = await restart(second)
  expect(stale).toHaveBeenCalled()
  expect(third.spaceRegistry.getRun(held.id)).toMatchObject({ phase: 'failed', revision })
})

it('assigns a page to a directory agent only when the person can see it, and binds conversations to Space members only',
  async () => {
    const f = await fixture()
    const member = await f.space.upsertAgent({ spaceId: f.spaceId, name: 'Builder', duty: '', instructions: 'Build.',
      modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const run = await boundRun(f, 'survey-conversation')
    await f.space.setRunPhase(run.id, 'failed', null, { code: 'test', message: 'stopped' })
    const stamp = vi.spyOn(f.space, 'stampAssignment')
    const head = () => f.space.getPage(f.taskId)!.headRevisionId
    const update = (assigneeAgentId: string | null) => f.controller.updatePage({ pageId: f.taskId, actorId: 'owner',
      expectedHeadId: head(), assigneeAgentId })
    await expect(update('ghost')).rejects.toThrow('this agent cannot own the record')
    await update(null)
    await update('scout')
    expect(stamp).not.toHaveBeenCalled()
    await update(member.id)
    expect(stamp).toHaveBeenLastCalledWith('survey-conversation', member.id, 0)
    await update(member.id)
    expect(stamp).toHaveBeenCalledTimes(1)

    const revision = () => f.space.snapshot(f.spaceId).taskMeta.find(meta => meta.pageId === f.taskId)!.revision
    const assign = (assigneePrincipalId: string | null, previewId: string | null = null) => f.controller.assignTask({
      pageId: f.taskId, assigneePrincipalId, expectedRevision: revision(), expectedHeadId: head(), previewId })
    await assign(null)
    await assign('scout')
    expect(stamp).toHaveBeenCalledTimes(1)
    await assign(member.id)
    expect(stamp).toHaveBeenCalledTimes(2)
    await assign(member.id)
    expect(stamp).toHaveBeenCalledTimes(2)

    const settings = f.space.getSpace(f.spaceId)!.settings
    await f.space.updateSettings(f.spaceId, settings.revision, { confirm: { ...settings.confirm, edit: 'confirm' } })
    const pending = await assign('scout')
    expect(pending.revision).toBeNull()
    expect(f.space.getPage(f.taskId)!.assigneeAgentId).toBe(member.id)
    await expect(assign('scout', pending.previewId)).resolves.toMatchObject({ previewId: null })
    expect(f.space.getPage(f.taskId)!.assigneeAgentId).toBe('scout')
  })

it('reports a project link its installed owner does not know', async () => {
  const f = await fixture()
  f.ctx.provide('org', { circle: () => undefined } as never)
  await expect(f.controller.applyProject({ spaceId: f.spaceId, requestId: 'linked', action: 'create',
    project: { title: 'Linked', teamId: ProjectTeamId('circle:gone') } }))
    .rejects.toMatchObject({ code: 'space-project-link/unknown', details: { link: 'team', linkId: 'circle:gone' } })
})

it('lists every task of a readable Space when no search text is given', async () => {
  const f = await fixture()
  const teams = await new Promise<TeamController>((resolve) => {
    f.ctx.inject(['teamController'], (ctx) => { resolve(ctx.teamController) })
  })
  const page = teams.tasks({ spaceId: f.spaceId, actorId: 'owner', group: 'notStarted' })
  expect(JSON.stringify(page)).toContain(f.taskId)
  expect(JSON.stringify(teams.tasks({ spaceId: f.spaceId, actorId: 'owner', group: 'notStarted', query: ' nothing ' })))
    .not.toContain(f.taskId)
})
