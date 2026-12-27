import ProjectGraph, { type ProjectGraphAccess } from '@moonweaveai/orsus-project-graph'
import DataTree from '@moonweaveai/orsus-data-tree'
import { spaceAdapter } from '@moonweaveai/orsus-data-sources/src/space.ts'
/** GUI Remote admission uses real SQLite, project, and review services with inert Session actors. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import SpaceRegistry from '@moonweaveai/orsus-space'
import { structuredPlan } from '@moonweaveai/orsus-space/types'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import SessionProjections from '@moonweaveai/orsus-session-projection'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import { SubagentRunId, type SubagentActivationSpec, type SubagentResult } from '@moonweaveai/orsus-subagent'
import AgentRegistry from '@moonweaveai/orsus-agent'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createScope } from '@moonweaveai/orsus-scope'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import OrsusTools, { createNativeWorkExecution, nativeTaskRevision } from '@moonweaveai/orsus-workspace-tools'
import * as Space from '@moonweaveai/orsus-workspace-tools/space'
import * as Content from '@moonweaveai/orsus-workspace-tools/content'
import * as Work from '@moonweaveai/orsus-workspace-tools/work'
import * as Agency from '@moonweaveai/orsus-workspace-tools/agency'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import PermissionPresets from '@moonweaveai/orsus-permission-presets'
import LlmRuntime, { LlmAdapter, createUserMessage, ToolCallId, type StreamChunk } from '@moonweaveai/orsus-llm'
import { workSessionId, type SessionCreateRequest, type SessionForWorkRequest, type SessionPromptRequest,
  type SessionSelectModelRequest, type SessionWork } from '@moonweaveai/orsus-api-session-controller'
import type { PeerId, Principal, RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import SpaceController from '../src/index.ts'
import { nativeReviewObservation } from '../src/native-review-observation.ts'

declare module '@moonweaveai/orsus-typert-protocol' {
  interface PrincipalMap {
    /** A remote space member cannot impersonate the authenticated product owner. */
    'native-gui-test-member': { readonly kind: 'native-gui-test-member'; readonly principalId: string }
  }
}

class MetadataOnlyAdapter extends LlmAdapter {
  override stream(): AsyncIterable<StreamChunk> { throw new Error('GUI service admission never invokes a model') }
}

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

async function fixture(submit = true, includeReadonlyInput = false) {
  const root = await mkdtemp(join(tmpdir(), 'orsus-native-gui-'))
  const ctx = new Context(); resources.push({ ctx, root })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  ctx.effect(() => ctx.dataTree.register(spaceAdapter(ctx)))
  await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['fixture'], new MetadataOnlyAdapter())
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(OrsusTools)
  for (const provider of [Space, Content, Work, Agency]) await ctx.plugin(provider)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: {
    'read-only': { sandbox: 'read-only', approval: 'ask' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
  } })
  let ordinal = 0
  const prompts: { sessionId: string; text: string }[] = []
  const cancelled: string[] = []
  const unused = (): never => { throw new Error('GUI service admission never invokes a model') }
  const append = (agent: Agent, message: Parameters<Agent['inject']>[0], record: boolean): void => {
    agent.session.append('user/message', message, { surfaceOp: 'append' })
    if (record) prompts.push({ sessionId: String(agent.id),
      text: message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n') })
  }
  const createActor = async (request: SessionCreateRequest, parent?: Agent) => {
    const session = ctx.sessions.create(request.sessionId ?? SessionId(`native-gui-reviewer-${++ordinal}`), {
      meta: { cwd: request.cwd ?? root, ...(parent === undefined ? {} : {
        origin: 'subagent' as const, parentSession: parent.id, delegationDepth: (parent.session.header.delegationDepth ?? 0) + 1,
      }) },
    })
    const agent = { id: session.id, session, ctx, status: 'idle', options: {},
      inbox: { nextTurn: [], nextStep: [], clear: unused, append: unused, prepend: unused,
        replace: unused, remove: unused, splice: unused },
      cancel: () => { cancelled.push(String(session.id)) },
      followup: (message: Parameters<Agent['followup']>[0]) => { append(agent, message, false) },
      inject: (message: Parameters<Agent['inject']>[0]) => { append(agent, message, true) }, steer: unused,
      send: unused, runMaintenance: unused, whenIdle: async () => {} } as Agent
    const scope = ctx.plugin(Object.assign((inner: Context) => { Object.assign(agent, { ctx: createScope(inner, agent).ctx }) },
      { inject: ['systemPrompt', 'tools'] }))
    await scope
    const detach = ctx.agents.enter(agent, parent)
    ctx.effect(() => detach)
    try { await ctx.agents.announce(agent, 'startup') } catch (error) { detach(); await scope.dispose(); throw error }
    return { agent, detach, scope }
  }
  ctx.provide('sessionController', {
    create: async (request: SessionCreateRequest) => ({ sessionId: (await createActor(request)).agent.id }),
    workSessionIdFor: (work: SessionWork) => workSessionId(work.kind, work.ref),
    forWork: async (request: SessionForWorkRequest) => {
      const sessionId = request.keep ?? workSessionId(request.kind, request.ref)
      const existing = ctx.agents.get(sessionId) !== undefined || await ctx.sessionPersistence.stat(sessionId) !== undefined
      if (!existing) await createActor({ sessionId, ...(request.cwd === undefined ? {} : { cwd: request.cwd }) })
      return { sessionId, created: !existing }
    },
    markWork: () => {},
    resolveAgent: async (id: SessionId) => {
      const agent = ctx.agents.get(id)
      if (agent === undefined) throw new Error('the admitted reviewer Session disappeared')
      return agent
    },
    rename: () => Promise.resolve(),
    selectModel: async (request: SessionSelectModelRequest) => {
      const agent = ctx.agents.get(request.sessionId)
      if (agent === undefined) throw new Error('the admitted reviewer Session disappeared')
      Object.assign(agent, { options: { provider: request.provider, model: request.model } })
      return { provider: request.provider, model: request.model }
    },
    prompt: async (request: SessionPromptRequest) => {
      const agent = ctx.agents.get(request.sessionId)
      if (agent === undefined) throw new Error('the admitted reviewer Session disappeared')
      const content = request.content.flatMap(part => part.type === 'text' ? [part] : [])
      append(agent, createUserMessage({ content, source: { kind: 'user', rpcId: request.requestId } }), true)
      return { requestId: request.requestId }
    },
  })
  // This admission fixture keeps actors inert; ExecutionSessions' own suite exercises the real child manager.
  ctx.provide('subagents', {
    resolveMaxDepth: () => undefined,
    startActivation: async (spec: SubagentActivationSpec) => {
      spec.signal.throwIfAborted()
      if (spec.childId === undefined) throw new Error('Native GUI admission must reserve its child identity')
      const child = await createActor({ sessionId: spec.childId,
        ...(spec.request.cwd === undefined ? {} : { cwd: spec.request.cwd }) }, spec.request.parent)
      const result = Promise.withResolvers<SubagentResult>()
      let closing: Promise<void> | undefined
      const identity = { runId: SubagentRunId(`native-gui:${spec.childId}`), provider: spec.provider, id: spec.childId, local: true }
      const dispose = (): Promise<void> => closing ??= (async () => {
        spec.signal.removeEventListener('abort', abort)
        await child.scope.dispose()
        child.detach()
        ctx.emit('subagent/end', { ...identity, stopReason: 'aborted' })
        result.resolve({ output: [], stopReason: 'aborted' })
      })()
      const abort = (): void => { void dispose().catch(result.reject) }
      const cancel = child.agent.cancel.bind(child.agent)
      Object.assign(child.agent, { cancel: (...args: Parameters<Agent['cancel']>) => { cancel(...args); abort() } })
      ctx.effect(() => dispose)
      if (spec.signal.aborted) { await dispose(); spec.signal.throwIfAborted() }
      spec.signal.addEventListener('abort', abort, { once: true })
      ctx.emit('subagent/start', identity)
      const message = createUserMessage({ content: spec.request.prompt, source: { kind: 'user' } })
      child.agent.followup(message)
      return { childId: spec.childId, messageId: message.id, result: result.promise, dispose }
    },
  })
  await ctx.plugin(SpaceController, { trashSweepIntervalMs: 0, autoReview: false })
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Native GUI admissions')
  const owner = await registry.inviteMember(space.id, null, 'Local owner', 'owner', 'fixture-password')
  const editor = await registry.inviteMember(space.id, owner.principalId, 'Remote editor', 'admin', 'fixture-password')
  const members = []
  for (const name of ['Producer', 'Independent reviewer', 'Delivery']) {
    members.push(await registry.upsertAgent({ spaceId: space.id, name, duty: '', instructions: '', modelId: 'fixture/model',
      toolPreset: 'workspace-write', mayOwnTasks: name !== 'Independent reviewer', avatar: { kind: 'monogram' } }))
  }
  const worker = members[0]!, reviewer = members[1]!, delivery = members[2]!
  const project = await registry.applyProject({ spaceId: space.id, actorId: owner.principalId, action: 'create',
    project: { title: 'Retained GUI delivery' }, requestId: 'project' })
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: owner.principalId, action: 'create_draft',
    expectedRevision: 0, requestId: 'plan', plan: structuredPlan.parse({ goal: 'Retain a checked report',
      phases: [{ id: 'report', title: 'Report' }], acceptanceRules: ['The candidate report is independently checked.'] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: owner.principalId, action: 'activate',
    expectedRevision: draft.revision, requestId: 'active-plan' })
  const task = await registry.createPage({ spaceId: space.id, actorId: owner.principalId, kind: 'task', title: 'Check a report',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await registry.saveTask(task.page.id, 1, { objective: 'Retain a checked report', acceptanceCriteria: 'The report states 3 ms.',
    expectedOutputs: ['A retained report'] })
  await registry.updatePage(task.page.id, { assigneeAgentId: worker.id })
  await registry.relateTask({ taskPageId: task.page.id, actorId: owner.principalId, expectedRevision: 0, requestId: 'relate',
    projectIds: [project.projectId], primaryProjectId: project.projectId })
  await registry.transitionTask(task.page.id, 'queued', owner.principalId)
  const source = includeReadonlyInput ? await registry.createPage({ spaceId: space.id, actorId: owner.principalId, kind: 'content',
    title: 'Fixed source', bodyKind: 'prose', mediaType: 'text/plain', text: 'Original fixed producer input.' }) : null
  const started = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: worker.id,
    actorId: owner.principalId, readablePageIds: [task.page.id, ...(source === null ? [] : [source.page.id])],
    toolPreset: 'workspace-write', hold: !submit })
  const output = await registry.createPage({ spaceId: space.id, actorId: owner.principalId, kind: 'content', title: 'Checked report',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The independently checkable result is 3 ms.' })
  await registry.registerRunArtifacts(started.run.id, owner.principalId, [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: output.revision.id, evidence: 'The retained report states its unit-bearing result.' }])
  await registry.addReference({ fromPageId: task.page.id, fromSpaceId: space.id, toPageId: output.page.id, toSpaceId: space.id,
    kind: 'output', pin: output.revision.id, anchor: null, createdBy: owner.principalId })
  if (submit) await registry.submitRun(started.run.id, null, 'Exact candidate is retained for independent review.')
  const remote = (method: string, principal: Principal = { kind: 'owner' }): SpaceController => {
    const signal = new AbortController().signal
    const invocation: RemoteInvocation = {
      request: { namespace: 'space', method, args: {} }, service: 'spaceController', signal,
      uplink: <In>(): AsyncIterable<In> => ({
        [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }),
      }),
      peer: { id: 'native-gui-peer' as PeerId, ctx, principal, signal, interactions: 'none', dispose: async () => {} },
    }
    return ctx.extend({ invocation }).spaceController
  }
  const snapshot = () => registry.snapshot(space.id, owner.principalId)
  return { ctx, registry, space, owner, editor, worker, reviewer, delivery, project, task, output, source, started,
    prompts, cancelled, remote, snapshot }
}

it('reads owner GUI state without admitting a reviewer, starting a project, or accepting submitted evidence', async () => {
  const test = await fixture()
  const review = test.remote('nativeReviewState').nativeReviewState({ taskId: test.task.page.id })
  expect(review).toMatchObject({ submitted: true, items: [] })
  expect(review.reviewerIds).toContain(test.reviewer.id)
  expect(review.reviewerIds).not.toContain(test.worker.id)
  const project = test.remote('nativeProjectState').nativeProjectState({ projectId: test.project.projectId })
  expect(project.items).toEqual([])
  expect(project.deliveryIds).toContain(test.delivery.id)
  expect(project.reviewerIds).toContain(test.reviewer.id)
  expect(project.deliveryIds).not.toContain(test.reviewer.id)
  expect(test.prompts).toEqual([])
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toEqual([])
  expect(test.ctx.nativeProjectRuns.list(test.project.projectId, test.owner.principalId)).toEqual([])
  expect(test.snapshot().acceptances).toEqual([])
  expect(test.registry.getPage(test.task.page.id)?.status).toBe('review')
})

it('admits one real independent reviewer from the owner GUI and leaves acceptance to its exact reviewer Session', async () => {
  const test = await fixture()
  const request = { taskId: test.task.page.id, reviewerAgentId: test.reviewer.id, requestId: 'gui-review' }
  const controller = test.remote('requestNativeReview')
  await expect(controller.requestNativeReview({ ...request, reviewerAgentId: test.worker.id, requestId: 'gui-self-review' }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(test.prompts).toEqual([])
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toEqual([])
  const result = await controller.requestNativeReview(request)
  expect(await controller.requestNativeReview(request)).toEqual(result)
  expect(result.items).toHaveLength(1)
  const review = test.ctx.nativeReviews.get(result.items[0]!.id)
  if (review?.reviewerSessionId === null || review === undefined) throw new Error('GUI review admission did not retain a Session')
  expect(review.authorizer).toBe(test.owner.principalId)
  expect(review.sourceRunId).toBe(test.started.run.id)
  expect(review.phase).toBe('reviewing')
  expect(result.items[0]).toMatchObject({ candidateId: review.candidateId, criterionSummary: {
    total: review.criterionRequirements.length, passed: 0, failed: 0, undetermined: review.criterionRequirements.length } })
  expect(test.prompts).toHaveLength(1)
  expect(test.prompts[0]?.text).toContain(test.output.revision.id)
  expect(test.ctx.agents.get(SessionId(review.reviewerSessionId))).toBeDefined()
  expect(test.snapshot().acceptances).toEqual([])
  expect(test.registry.getPage(test.task.page.id)?.status).toBe('review')
  const page = test.registry.getPage(test.task.page.id)
  if (page === undefined) throw new Error('the submitted task disappeared')
  expect(test.registry.resolveReadableRevision(test.output.page.id, test.owner.principalId, test.output.revision.id)?.text)
    .toBe('The independently checkable result is 3 ms.')
  await test.ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve',
    criterionResults: review.criterionRequirements.map(item => ({ criterionId: item.id, status: 'passed',
      evidence: review.artifacts.map(({ pageId, revisionId }) => ({ pageId, revisionId })), comment: 'Verified this criterion against exact retained evidence.' })),
    expectedRevision: nativeTaskRevision(page, test.snapshot()), requestId: 'gui-reviewer-decision', comment: 'Read the exact candidate and checked 3 ms.' },
  new AbortController().signal)
  expect(test.remote('nativeReviewState').nativeReviewState({ taskId: page.id }).items[0]).toMatchObject({ phase: 'approved',
    criterionSummary: { total: review.criterionRequirements.length,
      passed: review.criterionRequirements.length, failed: 0, undetermined: 0 } })
  expect(test.registry.getPage(page.id)?.status).toBe('done')
  expect(test.snapshot().acceptances).toHaveLength(1)
})

it('shows review admissions for the current submitted attempt without reusing a previous changes request', async () => {
  const test = await fixture()
  const first = await test.remote('requestNativeReview').requestNativeReview({ taskId: test.task.page.id,
    reviewerAgentId: test.reviewer.id, requestId: 'original-review' })
  const review = test.ctx.nativeReviews.get(first.items[0]!.id)
  if (review === undefined || review.reviewerSessionId === null) throw new Error('the original reviewer lacks its Session')
  const page = test.registry.getPage(test.task.page.id)
  if (page === undefined) throw new Error('the submitted task disappeared')
  await test.ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'request_changes',
    expectedRevision: nativeTaskRevision(page, test.snapshot()), findings: [{ code: 'units', message: 'Check the measurement units.' }],
    comment: 'Retain explicit verification of units.', requestId: 'request-units' }, new AbortController().signal)
  expect(test.remote('nativeReviewState').nativeReviewState({ taskId: page.id }).items[0]).toMatchObject({
    phase: 'changes_requested', basis: 'Retain explicit verification of units.',
    findings: [{ code: 'units', message: 'Check the measurement units.' }], failureCode: null, recoveryPending: false,
  })
  await test.registry.transitionTask(page.id, 'queued', test.owner.principalId)
  const next = await test.registry.startRun({ taskPageId: page.id, ownerPrincipalId: test.worker.id,
    actorId: test.owner.principalId, readablePageIds: [page.id], toolPreset: 'workspace-write' })
  expect(test.remote('nativeReviewState').nativeReviewState({ taskId: page.id })).toMatchObject({ submitted: false, items: [] })
  await test.registry.registerRunArtifacts(next.run.id, test.owner.principalId, [{ kind: 'page', pageId: test.output.page.id,
    revisionId: test.output.revision.id, version: test.output.revision.id, evidence: 'Verified the retained result uses ms.' }])
  await test.registry.submitRun(next.run.id, null, 'Corrected verification is retained.')
  expect(test.remote('nativeReviewState').nativeReviewState({ taskId: page.id })).toMatchObject({ submitted: true, items: [] })
  const current = await test.remote('requestNativeReview').requestNativeReview({ taskId: page.id,
    reviewerAgentId: test.reviewer.id, requestId: 'corrected-review' })
  expect(current.items).toHaveLength(1)
  expect(current.items[0]?.id).not.toBe(review.id)
  expect(test.ctx.nativeReviews.get(current.items[0]!.id)?.sourceRunId).toBe(next.run.id)
  expect(test.ctx.nativeReviews.list(page.id)).toHaveLength(2)
  expect(test.snapshot().acceptances).toEqual([])
})

it('starts project scheduling from the owner GUI, requires current revisions, and cancels the actual pending reviewer without accepting', async () => {
  const test = await fixture()
  const unrelated = await test.registry.createPage({ spaceId: test.space.id, actorId: test.owner.principalId,
    kind: 'content', title: 'Unrelated private material', bodyKind: 'prose', mediaType: 'text/plain', text: 'Unrelated.' })
  const revisions: number[] = []
  test.ctx.on('space/changed', ({ reason }) => {
    if (reason !== 'project-execution-state') return
    const current = test.ctx.nativeProjectRuns.list(test.project.projectId, test.owner.principalId)[0]
    if (current !== undefined) revisions.push(current.revision)
  })
  const request = { projectId: test.project.projectId, action: 'start' as const,
    reviewerAgentId: test.reviewer.id, deliveryAgentId: test.delivery.id, requestId: 'gui-project-start' }
  const controller = test.remote('controlNativeProject')
  await controller.controlNativeProject(request)
  await expect.poll(() => test.ctx.nativeReviews.list(test.task.page.id)[0]?.phase).toBe('reviewing')
  let state = test.remote('nativeProjectState').nativeProjectState({ projectId: test.project.projectId })
  expect(state.items).toHaveLength(1)
  const id = state.items[0]!.id
  const execution = test.ctx.nativeProjectRuns.get(id)
  expect(execution.authorizer).toBe(test.owner.principalId)
  const work = test.snapshot().workSets.find(item => item.id === execution.workSetId)
  expect(work).toBeDefined()
  expect(work?.readablePageIds).toContain(test.project.projectId)
  expect(work?.writablePageIds).toContain(test.task.page.id)
  expect(work?.readablePageIds).not.toContain(unrelated.page.id)
  expect(work?.writablePageIds).not.toContain(unrelated.page.id)
  expect(test.prompts).toHaveLength(1)
  expect(test.snapshot().acceptances).toEqual([])
  await expect(controller.controlNativeProject({ projectId: request.projectId, action: 'pause', projectRunId: id,
    requestId: 'missing-revision' })).rejects.toMatchObject({ code: 'forbidden' })
  state = await controller.controlNativeProject({ projectId: request.projectId, action: 'pause', projectRunId: id,
    expectedRevision: state.items[0]!.revision, requestId: 'gui-pause' })
  expect(state.items[0]?.phase).toBe('paused')
  await expect(controller.controlNativeProject({ projectId: request.projectId, action: 'resume', projectRunId: id,
    expectedRevision: state.items[0]!.revision - 1, requestId: 'stale-resume' })).rejects.toMatchObject({ code: 'page/revision-conflict' })
  state = await controller.controlNativeProject({ projectId: request.projectId, action: 'resume', projectRunId: id,
    expectedRevision: state.items[0]!.revision, requestId: 'gui-resume' })
  expect(state.items[0]?.phase).toBe('running')
  const foreign = await test.registry.applyProject({ spaceId: test.space.id, actorId: test.owner.principalId, action: 'create',
    project: { title: 'A different project' }, requestId: 'different-project' })
  await expect(controller.controlNativeProject({ projectId: foreign.projectId, action: 'cancel', projectRunId: id,
    expectedRevision: test.ctx.nativeProjectRuns.get(id).revision, requestId: 'wrong-project-control' }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  state = await controller.controlNativeProject({ projectId: request.projectId, action: 'cancel', projectRunId: id,
    expectedRevision: test.ctx.nativeProjectRuns.get(id).revision, requestId: 'gui-cancel' })
  expect(state.items[0]?.phase).toBe('cancelled')
  expect(test.ctx.nativeReviews.list(test.task.page.id)[0]?.phase).toBe('cancelled')
  expect(test.cancelled).toHaveLength(1)
  expect(test.snapshot().acceptances).toEqual([])
  expect(test.registry.getPage(test.task.page.id)?.status).toBe('review')
  expect(revisions).toEqual(Array.from({ length: state.items[0]!.revision }, (_, index) => index + 1))
})

it('limits delegated project observation to readable projects and five public fields while rejecting every execution control', async () => {
  const test = await fixture(false)
  await test.ctx.spaceController.executeHeldRun(test.started, { title: test.task.page.title,
    objective: 'Retain a checked report', acceptanceCriteria: 'The report states 3 ms.', owner: test.worker }, null)
  await test.remote('controlNativeProject').controlNativeProject({ projectId: test.project.projectId, action: 'start',
    reviewerAgentId: test.reviewer.id, deliveryAgentId: test.delivery.id, requestId: 'observe-project-start' })
  let record = test.ctx.nativeProjectRuns.list(test.project.projectId, test.owner.principalId)[0]!
  const sessionId = test.registry.getRun(test.started.run.id).sessionId
  if (sessionId === null) throw new Error('the delegated worker lacks its admitted Session')
  const agent = test.ctx.agents.get(SessionId(sessionId))
  if (agent === undefined) throw new Error('the delegated worker Session is unavailable')
  expect(test.registry.getRunWorkSet(test.started.run.id).readablePageIds).not.toContain(record.projectId)
  await expect(test.ctx.nativeProjectRuns.control(record.id, 'pause', -1, () => {}))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  const inspect = vi.spyOn(test.registry, 'projectOverview')
  test.ctx.emit('space/changed', { spaceId: test.space.id, reason: 'project-execution-state' })
  await expect(test.ctx.nativeProjectRuns.control(record.id, 'pause', -1, () => {}))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(inspect).not.toHaveBeenCalled()
  inspect.mockRestore()
  record = test.ctx.nativeProjectRuns.get(record.id)
  let ordinal = 0
  const run = (args: object) => test.ctx.tools.execute({ agent, callId: ToolCallId(`delegated-observe-${++ordinal}`),
    name: 'canti_project_run', arguments: args, signal: new AbortController().signal })
  const observed = await run({ action: 'observe', projectId: record.projectId, projectRunId: record.id, requestId: 'delegated-observe' })
  expect(observed.isError, JSON.stringify(observed.content)).not.toBe(true)
  const text = observed.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n')
  expect(JSON.parse(text)).toEqual({ items: [{ id: record.id, projectId: record.projectId, revision: record.revision,
    phase: record.phase, updatedAt: record.updatedAt }] })
  for (const action of ['start', 'pause', 'resume', 'cancel']) {
    const denied = await run({ action, projectId: record.projectId, projectRunId: record.id,
      expectedRevision: record.revision, reviewerAgentId: test.reviewer.id, deliveryAgentId: test.delivery.id,
      requestId: `delegated-${action}` })
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied.content)).toContain('explicit project authorizer')
  }
  const foreign = await test.registry.applyProject({ spaceId: test.space.id, actorId: test.owner.principalId,
    action: 'create', project: { title: 'Unreadable to this delegation' }, requestId: 'unreadable-project' })
  const denied = await run({ action: 'observe', projectId: foreign.projectId, requestId: 'delegated-foreign-observe' })
  expect(denied.isError).toBe(true)
  await expect(test.ctx.nativeProjectRuns.control(record.id, 'pause', -1, () => {}))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(test.ctx.nativeProjectRuns.get(record.id).revision).toBe(record.revision)
  expect(test.snapshot().acceptances).toEqual([])
})

it('rejects every GUI native Remote for a non-owner peer before resolving even a forged page identity', async () => {
  const test = await fixture()
  for (const principalId of [test.editor.principalId, test.owner.principalId]) {
    const principal: Principal = { kind: 'native-gui-test-member', principalId }
    for (const call of [
      () => test.remote('nativeReviewState', principal).nativeReviewState({ taskId: 'unavailable-task' }),
      () => test.remote('requestNativeReview', principal).requestNativeReview({ taskId: test.task.page.id,
        reviewerAgentId: test.reviewer.id, requestId: 'denied-review' }),
      () => test.remote('nativeProjectState', principal).nativeProjectState({ projectId: 'unavailable-project' }),
      () => test.remote('controlNativeProject', principal).controlNativeProject({ projectId: test.project.projectId,
        action: 'start', reviewerAgentId: test.reviewer.id, deliveryAgentId: test.delivery.id, requestId: 'denied-project' }),
    ]) await expect(Promise.resolve().then(async () => { await call() })).rejects.toMatchObject({ code: 'space/forbidden' })
  }
  expect(test.prompts).toEqual([])
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toEqual([])
  expect(test.ctx.nativeProjectRuns.list(test.project.projectId, test.owner.principalId)).toEqual([])
  expect(test.snapshot().acceptances).toEqual([])
})

it('returns actual independent receipts and failures through task queries without confusing submission identities', async () => {
  const test = await fixture()
  const observer = await test.registry.bindWorkSet({ spaceId: test.space.id, authorizedBy: test.owner.principalId,
    runId: null, sessionId: 'independent-review-observer', purpose: 'conversation', aiMemberId: null,
    spaceReadable: true, spaceWritable: false, readablePageIds: [], writablePageIds: [], searchRootIds: [],
    includeChildren: false, followReferences: false, toolPreset: 'read-only', maxTokens: null, instruction: null })
  const work = createNativeWorkExecution({ registry: test.registry, spaceId: test.space.id,
    actorId: test.owner.principalId, workSetId: observer.id,
    executingAgentId: null, reviewAuthority: 'none', assertDestination: () => {},
    reviewStatus: (taskId, sourceRunId) => nativeReviewObservation(test.ctx, test.owner.principalId, taskId, sourceRunId) })
  const read = () => work.taskQuery({ spaceId: test.space.id, view: 'get', taskId: test.task.page.id }, new AbortController().signal)
  expect(await read()).toMatchObject({ submittedAttemptId: test.started.run.id, reviewId: null, independentReview: null })
  const admitted = await test.remote('requestNativeReview').requestNativeReview({ taskId: test.task.page.id,
    reviewerAgentId: test.reviewer.id, requestId: 'model-observation' })
  const review = test.ctx.nativeReviews.get(admitted.items[0]!.id)
  if (review?.reviewerSessionId == null) throw new Error('Review Session missing')
  expect(await read()).toMatchObject({ reviewId: review.id, submittedAttemptId: test.started.run.id,
    independentReview: { reviewId: review.id, sourceRunId: test.started.run.id, phase: 'reviewing' } })
  expect(nativeReviewObservation(test.ctx, test.editor.principalId, test.task.page.id, test.started.run.id)).toBeNull()
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('Review Agent missing')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'TEST_PROVIDER_UNAVAILABLE',
    message: 'Review provider could not complete this request.' } } })
  await vi.waitFor(() => { expect(test.ctx.nativeReviews.get(review.id)?.phase).toBe('failed') })
  expect(await read()).toMatchObject({ independentReview: { reviewId: review.id, phase: 'failed',
    failureCode: 'provider_error', failureDetail: { code: 'TEST_PROVIDER_UNAVAILABLE',
      message: 'Review provider could not complete this request.' }, continuationCount: 0, recoveryPending: false } })
  expect(await work.taskQuery({ spaceId: test.space.id, view: 'list' }, new AbortController().signal))
    .toMatchObject({ items: [{ reviewId: review.id, independentReview: { phase: 'failed' } }] })
})

it.each(['producer', 'reviewer'] as const)('forwards actual runtime read identities through the full controller installation (%s)', async (kind) => {
  const test = await fixture(kind === 'reviewer', true)
  let sessionId: string, reviewId: string | null = null
  if (kind === 'reviewer') {
    const state = await test.remote('requestNativeReview').requestNativeReview({ taskId: test.task.page.id,
      reviewerAgentId: test.reviewer.id, requestId: 'full-runtime-read-observer' })
    const review = test.ctx.nativeReviews.get(state.items[0]!.id)
    if (review?.reviewerSessionId == null) throw new Error('The installed reviewer Session is required')
    sessionId = review.reviewerSessionId; reviewId = review.id
  } else {
    await test.ctx.spaceController.executeHeldRun(test.started, { title: test.task.page.title,
      objective: 'Inspect the exact task input', acceptanceCriteria: 'The original evidence is retained', owner: test.worker }, null)
    const run = test.registry.getRun(test.started.run.id)
    if (run.sessionId === null) throw new Error('The installed producer Session is required')
    sessionId = run.sessionId
  }
  const agent = test.ctx.agents.get(SessionId(sessionId))
  if (agent === undefined) throw new Error('The installed actual Agent is required')
  if (test.source === null) throw new Error('The fixed source is required')
  await test.registry.appendRevision(test.source.page.id, test.source.revision.id, { text: 'Later working input; not the execution snapshot.' })
  const fixed = await test.ctx.tools.execute({ agent, callId: ToolCallId('full-controller-legacy-fixed-read'), name: 'space_read',
    arguments: { page_id: test.source.page.id }, signal: new AbortController().signal })
  expect(fixed.isError, JSON.stringify(fixed.content)).not.toBe(true)
  const fixedValue: unknown = JSON.parse(fixed.content.filter(part => part.type === 'text').map(part => part.text).join(''))
  expect(fixedValue).toMatchObject({ pageId: test.source.page.id, revisionId: test.source.revision.id,
    body: { kind: 'text', text: 'Original fixed producer input.' } })
  const pageId = kind === 'reviewer' ? test.output.page.id : test.task.page.id
  const revisionId = kind === 'reviewer' ? test.output.revision.id : test.task.revision.id
  const working = await test.registry.appendRevision(pageId, revisionId, { text: 'A later working revision.' })
  const legacy = await test.ctx.tools.execute({ agent, callId: ToolCallId('full-controller-legacy-read'), name: 'space_read',
    arguments: { page_id: pageId }, signal: new AbortController().signal })
  expect(legacy.isError, JSON.stringify(legacy.content)).not.toBe(true)
  const legacyValue: unknown = JSON.parse(legacy.content.filter(part => part.type === 'text').map(part => part.text).join(''))
  expect(legacyValue).toMatchObject({ pageId, revisionId: kind === 'reviewer' ? revisionId : working.id,
    body: { kind: 'text', text: kind === 'reviewer' ? 'The independently checkable result is 3 ms.' : 'A later working revision.' } })
  const content = await test.ctx.tools.execute({ agent, callId: ToolCallId('full-controller-content-read'), name: 'canti_content_read',
    arguments: { refs: [{ spaceId: test.space.id, nodeId: pageId, revision: revisionId }], view: 'content', limit: 1000 },
    signal: new AbortController().signal })
  expect(content.isError, JSON.stringify(content.content)).not.toBe(true)
  const data = await test.ctx.tools.execute({ agent, callId: ToolCallId('full-controller-data-read'), name: 'data_object_read',
    arguments: { reference: { target: { sourceKind: 'space', scopeId: test.space.id, objectId: pageId },
      selection: { mode: 'pinned', versionId: revisionId } }, maxBytes: 1000 }, signal: new AbortController().signal })
  expect(data.isError, JSON.stringify(data.content)).not.toBe(true)
  const reads = reviewId === null ? test.registry.getTaskEvidenceReads(test.started.run.id, test.owner.principalId)
    : test.ctx.nativeReviews.observedReads(reviewId, test.owner.principalId)
  expect(reads.map(read => read.toolCallId).sort()).toEqual(['full-controller-content-read', 'full-controller-data-read',
    'full-controller-legacy-fixed-read', 'full-controller-legacy-read'])
  expect(reads.every(read => read.sessionId === sessionId && read.reference.selection.versionId ===
    (read.toolCallId === 'full-controller-legacy-fixed-read' ? test.source?.revision.id
      : kind === 'producer' && read.toolName === 'space_read' ? working.id : revisionId))).toBe(true)
  expect(reads.find(read => read.toolCallId === 'full-controller-legacy-read')).toMatchObject({ range: { unit: 'characters', start: 0,
    end: kind === 'reviewer' ? test.output.revision.text!.length : 'A later working revision.'.length }, retention: 'source' })
  const failure = new Error('Read evidence storage failed')
  const fail = kind === 'reviewer' ? vi.spyOn(test.ctx.nativeReviews, 'recordEvidenceRead').mockRejectedValueOnce(failure)
    : vi.spyOn(test.registry, 'recordTaskEvidenceRead').mockRejectedValueOnce(failure)
  try {
    const rejected = await test.ctx.tools.execute({ agent, callId: ToolCallId('full-controller-legacy-read-failure'), name: 'space_read',
      arguments: { page_id: pageId }, signal: new AbortController().signal })
    expect(rejected.isError).toBe(true)
  } finally { fail.mockRestore() }
  if (reviewId !== null) expect(test.registry.getTaskEvidenceReads(test.started.run.id, test.owner.principalId)).toEqual([])
})

it.each(['project_graph_overview', 'canti_project_query'] as const)(
  'bounds %s authorization to two synchronous observations with a fresh post-persistence check', async (toolName) => {
    const test = await fixture()
    const state = await test.remote('requestNativeReview').requestNativeReview({ taskId: test.task.page.id,
      reviewerAgentId: test.reviewer.id, requestId: 'bounded-graph-review' })
    const review = test.ctx.nativeReviews.get(state.items[0]!.id)
    if (review?.reviewerSessionId == null) throw new Error('The reviewer Session is required')
    const agent = test.ctx.agents.get(SessionId(review.reviewerSessionId))
    if (agent === undefined) throw new Error('The reviewer Agent is required')
    const scopes = vi.spyOn(test.ctx.nativeReviews, 'withReadObservation')
    let retained: ProjectGraphAccess | undefined
    test.ctx.effect(() => test.ctx.projectGraph.registerSource('scope-lifetime', (access) => {
      retained = access
      return { nodes: [], edges: [], watermark: 'scope-lifetime' }
    }))
    const result = await test.ctx.tools.execute({ agent, callId: ToolCallId('bounded-graph-overview'), name: toolName,
      arguments: { spaceId: test.space.id, projectId: test.project.projectId, ...(toolName === 'canti_project_query' ? { view: 'graph' } : {}) }, signal: new AbortController().signal })
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
    expect(scopes).toHaveBeenCalledTimes(2)
    if (retained === undefined) throw new Error('The projection access is required')
    expect(() => retained?.canRead?.(test.task.page.id)).toThrow('authorization scope has ended')
  })

it.each(['progress', 'list'] as const)('shares one synchronous reviewer authorization for task %s projections', async (view) => {
  const test = await fixture()
  const state = await test.remote('requestNativeReview').requestNativeReview({ taskId: test.task.page.id,
    reviewerAgentId: test.reviewer.id, requestId: `bounded-task-${view}` })
  const review = test.ctx.nativeReviews.get(state.items[0]!.id)
  if (review?.reviewerSessionId == null) throw new Error('The reviewer Session is required')
  const agent = test.ctx.agents.get(SessionId(review.reviewerSessionId))
  if (agent === undefined) throw new Error('The reviewer Agent is required')
  const scopes = vi.spyOn(test.ctx.nativeReviews, 'withReadObservation')
  const result = await test.ctx.tools.execute({ agent, callId: ToolCallId(`bounded-task-${view}`), name: 'canti_task_query',
    arguments: { view, spaceId: test.space.id, projectId: test.project.projectId }, signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
  expect(scopes).toHaveBeenCalledTimes(1)
})

it.each(['list', 'overview'] as const)('shares one synchronous reviewer authorization for project %s projections', async (view) => {
  const test = await fixture()
  const state = await test.remote('requestNativeReview').requestNativeReview({ taskId: test.task.page.id,
    reviewerAgentId: test.reviewer.id, requestId: `bounded-project-${view}` })
  const review = test.ctx.nativeReviews.get(state.items[0]!.id)
  if (review?.reviewerSessionId == null) throw new Error('The reviewer Session is required')
  const agent = test.ctx.agents.get(SessionId(review.reviewerSessionId))
  if (agent === undefined) throw new Error('The reviewer Agent is required')
  const scopes = vi.spyOn(test.ctx.nativeReviews, 'withReadObservation')
  const result = await test.ctx.tools.execute({ agent, callId: ToolCallId(`bounded-project-${view}`), name: 'canti_project_query',
    arguments: { view, spaceId: test.space.id, projectId: test.project.projectId }, signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
  expect(scopes).toHaveBeenCalledTimes(1)
})

it('shares authority for a content batch while checking each exact pin and keeping read persistence outside projection scopes', async () => {
  const test = await fixture()
  const state = await test.remote('requestNativeReview').requestNativeReview({ taskId: test.task.page.id,
    reviewerAgentId: test.reviewer.id, requestId: 'bounded-content-batch' })
  const review = test.ctx.nativeReviews.get(state.items[0]?.id ?? '')
  if (review?.reviewerSessionId == null) throw new Error('The reviewer Session is required')
  const agent = test.ctx.agents.get(SessionId(review.reviewerSessionId))
  if (agent === undefined) throw new Error('The reviewer Agent is required')
  const snapshots = vi.spyOn(test.registry, 'snapshot'), projectionSnapshots: number[] = []
  const scopes = test.ctx.nativeReviews.withReadObservation.bind(test.ctx.nativeReviews)
  vi.spyOn(test.ctx.nativeReviews, 'withReadObservation').mockImplementation((sessionId, read) => {
    const before = snapshots.mock.calls.length
    const value = scopes(sessionId, read)
    projectionSnapshots.push(snapshots.mock.calls.length - before)
    return value
  })
  const recorded = vi.spyOn(test.ctx.nativeReviews, 'recordEvidenceRead')
  const refs = [test.output.page.id, test.task.page.id, test.project.projectId].map(nodeId => ({ spaceId: test.space.id, nodeId }))
  const result = await test.ctx.tools.execute({ agent, callId: ToolCallId('bounded-content-batch'), name: 'canti_content_read',
    arguments: { refs, view: 'content' }, signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
  expect(recorded).toHaveBeenCalledTimes(refs.length)
  expect(projectionSnapshots.length).toBeGreaterThan(0)
  expect(projectionSnapshots.every(count => count <= 1)).toBe(true)
  const before = snapshots.mock.calls.length
  test.ctx.nativeReviews.readRevision(review.reviewerSessionId, test.output.page.id, test.output.revision.id)
  expect(snapshots.mock.calls.length).toBe(before + 1)
  const denied = await test.ctx.tools.execute({ agent, callId: ToolCallId('unadmitted-content-pin'), name: 'canti_content_read',
    arguments: { refs: [...refs, { spaceId: test.space.id, nodeId: test.output.page.id, revision: 'unadmitted-revision' }], view: 'content' },
    signal: new AbortController().signal })
  expect(denied.isError).toBe(true)
  expect(recorded).toHaveBeenCalledTimes(refs.length)
  expect(JSON.stringify(denied.content)).not.toContain(test.output.revision.text)
})

it('returns no content batch when reviewer authority is revoked while read evidence acknowledgement is pending', async () => {
  const test = await fixture()
  const state = await test.remote('requestNativeReview').requestNativeReview({ taskId: test.task.page.id,
    reviewerAgentId: test.reviewer.id, requestId: 'revoked-content-batch' })
  const review = test.ctx.nativeReviews.get(state.items[0]?.id ?? '')
  if (review?.reviewerSessionId == null) throw new Error('The reviewer Session is required')
  const agent = test.ctx.agents.get(SessionId(review.reviewerSessionId))
  if (agent === undefined) throw new Error('The reviewer Agent is required')
  let release = () => {}, enter = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve }), entered = new Promise<void>((resolve) => { enter = resolve })
  const persist = test.ctx.nativeReviews.recordEvidenceRead.bind(test.ctx.nativeReviews)
  vi.spyOn(test.ctx.nativeReviews, 'recordEvidenceRead').mockImplementationOnce(async (...args) => {
    const id = await persist(...args)
    enter(); await gate
    return id
  })
  const pending = test.ctx.tools.execute({ agent, callId: ToolCallId('revoked-content-batch'), name: 'canti_content_read',
    arguments: { refs: [test.output.page.id, test.task.page.id].map(nodeId => ({ spaceId: test.space.id, nodeId })), view: 'content' },
    signal: new AbortController().signal })
  try {
    await entered
    await test.registry.setAgentStatus(test.reviewer.id, 'paused')
  } finally { release() }
  const result = await pending
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).not.toContain(test.output.revision.text)
  expect(test.ctx.nativeReviews.observedReads(review.id, test.owner.principalId)).toHaveLength(1)
  expect(test.registry.getRun(test.started.run.id).phase).toBe('submitted')
  const text = result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
  await expect(`${text}\n`).toMatchFileSnapshot('./fixtures/native-revoked-content-batch.expected.md')
})
