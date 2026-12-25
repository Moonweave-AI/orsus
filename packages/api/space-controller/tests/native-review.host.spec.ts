/** Independent native review decisions retain fixed evidence and never grant the producer acceptance. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import { SqliteKvUnit } from '@moonweaveai/orsus-storage-sqlite/src/unit.ts'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import SpaceRegistry, { spaceDomainSpec, TaskEvidenceCandidateId } from '@moonweaveai/orsus-space'
import { structuredPlan, teamTasks } from '@moonweaveai/orsus-space/types'
import AgentRegistry, { agentEvents } from '@moonweaveai/orsus-agent'
import type { Agent } from '@moonweaveai/orsus-agent'
import { ToolCallId, createAssistantMessage, createToolResultMessage } from '@moonweaveai/orsus-llm'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import { spaceAdapter } from '@moonweaveai/orsus-data-sources/src/space.ts'
import { nativeReviewObservation } from '../src/native-review-observation.ts'
import SessionStore, { SessionId, TOOL_OUTCOME_UNKNOWN } from '@moonweaveai/orsus-session'
import SessionProjections from '@moonweaveai/orsus-session-projection'
import PermissionPresets from '@moonweaveai/orsus-permission-presets'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import { setApprovalPolicy } from '@moonweaveai/orsus-user-approval'
import { nativeTaskRevision } from '@moonweaveai/orsus-workspace-tools'
import { NativeReviewId } from '../src/native-review.ts'
import NativeReviewController from './fixtures/review-runtime.ts'
import type { NativeReviewRecord } from '../src/native-review.ts'
import type { ReplyRuntime } from '../src/reply.ts'
import { NativeProjectRuns } from '../src/project-run.ts'
import SpaceController from '../src/index.ts'
import ProjectGraph from '@moonweaveai/orsus-project-graph'
import DataTree, { dataReference } from '@moonweaveai/orsus-data-tree'
import { registerNativeGraphSources } from '../src/native-graph-sources.ts'
import { nativeSessionCapabilities } from '../src/native.ts'
import { nativeDataAccess, nativeDataCapabilities } from '../src/native-data.ts'

/** Project review closures run serial durable commits; the default 5s budget fails under host load. */
const projectReviewTimeout = 30_000
const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
function passedCriteria(review: NativeReviewRecord) {
  const evidence = review.artifacts.map(({ pageId, revisionId }) => ({ pageId, revisionId }))
  return review.criterionRequirements.map(requirement => ({ criterionId: requirement.id,
    status: 'passed' as const, evidence, comment: 'Independently checked the retained exact evidence against this requirement.' }))
}
async function fixture(withArtifact = true, maxReviewsPerTask = 4,
  autoReview = false, maxReviewDecisionContinuations = 0, includeProjectInput = false,
  recoveryDelay = { initial: 0, maximum: 30_000 }) {
  const root = await mkdtemp(join(tmpdir(), 'orsus-independent-review-'))
  const ctx = new Context(); resources.push({ ctx, root })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  const registryPlugin = await ctx.plugin(SpaceRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: {
    'read-only': { sandbox: 'read-only', approval: 'ask' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  } })
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Independent review')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
    action: 'create', project: { title: 'Verified delivery' } })
  const worker = await registry.upsertAgent({ spaceId: space.id, name: 'Producer', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const reviewer = await registry.upsertAgent({ spaceId: space.id, name: 'Independent reviewer', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'monogram' } })
  const task = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Produce a verified report',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await registry.saveTask(task.page.id, 1, { objective: 'Produce a report', acceptanceCriteria: 'Evidence supports every conclusion',
    expectedOutputs: ['Report'] })
  await registry.updatePage(task.page.id, { assigneeAgentId: worker.id })
  await registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: 'associate', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const started = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: worker.id, actorId: 'owner',
    readablePageIds: [task.page.id, ...(includeProjectInput ? [project.projectId] : [])], toolPreset: 'workspace-write' })
  const output = await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Candidate report',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'A concrete, checked report.' })
  if (withArtifact) await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: output.revision.id, evidence: 'References and calculations independently checkable.' }])
  await registry.submitRun(started.run.id, null, 'Candidate output is ready')
  const prompts: { sessionId: string; text: string }[] = []
  const continuations: UserMessage[] = []
  let sessionNumber = 0
  const unused = (): never => { throw new Error('review fixture never invokes a model') }
  const runtime: ReplyRuntime = {
    openSession: async (selection) => {
      if (selection.existingSessionId !== null) return selection.existingSessionId
      const session = ctx.sessions.create(SessionId(`independent-review-${++sessionNumber}`), { meta: { cwd: root } })
      const pendingMessages: UserMessage[] = []
      const agent = { id: session.id, session, ctx, status: 'idle', options: {}, cancel: () => {},
        inbox: { nextTurn: pendingMessages, nextStep: [], clear: unused, append: unused, prepend: unused,
          replace: unused, remove: (id: UserMessage['id']) => {
            const index = pendingMessages.findIndex(item => item.id === id)
            if (index === -1) return false
            pendingMessages.splice(index, 1)
            session.append('agent/inbox/spliced', { target: 'next-turn', start: index, removedCount: 1, inserted: [] })
            return true
          }, splice: unused },
        followup: (message: UserMessage) => {
          const start = pendingMessages.length
          pendingMessages.push(message); continuations.push(message)
          session.append('agent/inbox/spliced', { target: 'next-turn', start, inserted: [message] })
        }, inject: unused, steer: unused, send: unused, runMaintenance: unused, whenIdle: async () => {} } as Agent
      await ctx.agents.register(agent)
      return String(session.id)
    },
    installPersona: async () => {}, prompt: async (sessionId, text) => { prompts.push({ sessionId, text }) },
    whenSettled: async () => '',
  }
  const plugin = await ctx.plugin(NativeReviewController,
    { autoReview, autoReviewMaxParallel: 2, runtime, maxReviewsPerTask, maxReviewDecisionContinuations,
      reviewDecisionRetryDelayMs: recoveryDelay.initial, reviewDecisionRetryMaxDelayMs: recoveryDelay.maximum })
  if (autoReview) {
    ctx.provide('spaceController', { isSettling: () => false, dispatchDecisions: { decide: async () => ({ mode: 'spawn' as const, sessionId: null, reason: 'Fixture Agent selects independent execution.' }) }, executeHeldRun: async () => unused() })
    await ctx.plugin(NativeProjectRuns, { maxParallel: 2, maxAttemptsPerTask: 2, maxTasks: 8 })
  }
  const request = { taskId: task.page.id, reviewerAgentId: reviewer.id, requestId: 'independent-review',
    authorizer: 'owner', initiatorSessionId: null, projectId: project.projectId, toolPreset: 'workspace-write' }
  const revision = () => {
    const page = registry.getPage(task.page.id)
    if (page === undefined) throw new Error('fixture task disappeared')
    return nativeTaskRevision(page, registry.snapshot(space.id, 'owner'))
  }
  const decide = async (reviewId: string, sessionId: string, decision: 'approve' | 'request_changes',
    findings: { code: string; message: string; sourceTaskId?: string }[] = []) => ctx.nativeReviews.decideForSession(sessionId, {
    reviewId, decision, criterionResults: decision === 'approve' ? passedCriteria(ctx.nativeReviews.get(NativeReviewId(reviewId))!) : [],
    expectedRevision: revision(), comment: 'Independently checked exact candidate evidence.', findings,
    requestId: `decision-${reviewId}` }, new AbortController().signal)
  return { ctx, registry, registryPlugin, space, task, project, worker, reviewer, output, started,
    request, revision, decide, prompts, continuations, plugin, runtime }
}

it('automatically admits one independent read-only reviewer for a retained submission without a GUI request', async () => {
  const test = await fixture(true, 4, true)
  const { ctx, task, started, reviewer, prompts, registry, space, plugin, decide } = test
  await expect.poll(() => ctx.nativeReviews.autoState(task.page.id)?.phase).toBe('reviewing')
  const state = ctx.nativeReviews.autoState(task.page.id)
  expect(state).toMatchObject({ sourceRunId: started.run.id, reviewerAgentId: reviewer.id, attemptedReviewerIds: [reviewer.id] })
  const review = ctx.nativeReviews.list(task.page.id)[0]!
  expect(review.authorizer).toBe(registry.getRunWorkSet(started.run.id).authorizedBy)
  expect(review.permissionCeiling).toBe(registry.getRunWorkSet(started.run.id).toolPreset)
  expect(review.reviewerAgentId).not.toBe(test.worker.id)
  expect(prompts).toHaveLength(1)
  expect(registry.snapshot(space.id).acceptances).toEqual([])
  if (review.reviewerSessionId === null) throw new Error('automatic admission did not retain its actual reviewer Session')
  const agent = ctx.agents.get(review.reviewerSessionId)
  expect(agent?.session.snapshotEvents()).toContainEqual(expect.objectContaining({ type: 'sandbox/mode', data: { mode: 'read-only' } }))
  await decide(review.id, review.reviewerSessionId, 'approve')
  await expect.poll(() => ctx.nativeReviews.autoState(task.page.id)?.phase).toBe('settled')
  expect(registry.snapshot(space.id).acceptances).toEqual([expect.objectContaining({ runId: started.run.id })])
  ctx.emit('space/changed', { spaceId: space.id, reason: 'duplicate-submission-observation' })
  await plugin.dispose()
  expect(prompts).toHaveLength(1)
})

it('retains explanatory automatic pending states until concrete evidence and an independent active reviewer exist', async () => {
  const { ctx, registry, space, task, started, output, prompts, reviewer } = await fixture(false, 4, true)
  await expect.poll(() => ctx.nativeReviews.autoState(task.page.id)?.phase).toBe('pending')
  expect(ctx.nativeReviews.autoState(task.page.id)?.reason).toContain('Retain candidate evidence')
  expect(ctx.nativeReviews.list(task.page.id)).toEqual([])
  expect(prompts).toEqual([])
  await registry.setAgentStatus(reviewer.id, 'paused')
  await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: output.revision.id, evidence: 'The retained report can be independently checked.' }])
  await registry.selectTaskEvidenceCandidate(started.run.id, 'owner', {
    expectedCandidateId: registry.getTaskEvidenceCandidate(task.page.id, 'owner')?.id ?? null,
    artifacts: registry.getRun(started.run.id).artifacts })
  ctx.emit('space/changed', { spaceId: space.id, reason: 'candidate-evidence-retained' })
  await expect.poll(() => ctx.nativeReviews.autoState(task.page.id)?.reason).toContain('No untried independent active AI reviewer')
  expect(prompts).toEqual([])
  await registry.setAgentStatus(reviewer.id, 'active')
  await expect.poll(() => ctx.nativeReviews.autoState(task.page.id)?.phase).toBe('reviewing')
  expect(prompts).toHaveLength(1)
  expect(registry.snapshot(space.id).acceptances).toEqual([])
})

it('restores automatic review progress without duplicating a still-live independent reviewer', async () => {
  const test = await fixture(true, 4, true)
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)?.phase).toBe('reviewing')
  const original = test.ctx.nativeReviews.autoState(test.task.page.id)
  await test.plugin.dispose()
  const replacement = await test.ctx.plugin(NativeReviewController, { autoReview: true, autoReviewMaxParallel: 2,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0, runtime: test.runtime,
    maxReviewsPerTask: 4 })
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)?.phase).toBe('reviewing')
  expect(test.ctx.nativeReviews.autoState(test.task.page.id)?.reviewId).toBe(original?.reviewId)
  test.ctx.emit('space/changed', { spaceId: test.space.id, reason: 'restart-observation' })
  await replacement.dispose()
  expect(test.prompts).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('rechecks current edit confirmation before automatically admitting an old authorized submission', async () => {
  const test = await fixture()
  await test.plugin.dispose()
  const settings = await test.registry.updateSettings(test.space.id, test.space.settings.revision,
    { confirm: { ...test.space.settings.confirm, edit: 'confirm' } })
  await test.ctx.plugin(NativeReviewController, { autoReview: true, autoReviewMaxParallel: 2,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0, runtime: test.runtime,
    maxReviewsPerTask: 4 })
  test.ctx.provide('spaceController', { isSettling: () => false, dispatchDecisions: { decide: async () => ({ mode: 'spawn' as const, sessionId: null, reason: 'Fixture Agent selects independent execution.' }) }, executeHeldRun: async () => { throw new Error('automatic review never executes producer tasks') } })
  await test.ctx.plugin(NativeProjectRuns, { maxParallel: 2, maxAttemptsPerTask: 2, maxTasks: 8 })
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)?.reason).toContain('does not authorize automatic review')
  expect(test.prompts).toEqual([])
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  await test.registry.updateSettings(test.space.id, settings.revision, { confirm: test.space.settings.confirm })
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)?.phase).toBe('reviewing')
  expect(test.prompts).toHaveLength(1)
})

it('keeps legacy submissions without a retained authorizer pending instead of assuming Host ownership', async () => {
  const test = await fixture()
  await test.plugin.dispose()
  const { id, ...work } = test.registry.getRunWorkSet(test.started.run.id)
  await test.registryPlugin.dispose()
  const store = await test.ctx.storageDomain.open(spaceDomainSpec)
  await store.table('work_sets').put(id, { ...work, authorizedBy: null })
  await store.close()
  await test.ctx.plugin(SpaceRegistry)
  await test.ctx.plugin(NativeReviewController, { autoReview: true, autoReviewMaxParallel: 2,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0, runtime: test.runtime,
    maxReviewsPerTask: 4 })
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)?.reason).toContain('no current retained execution authorization')
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toEqual([])
  expect(test.prompts).toEqual([])
  expect(test.ctx.spaceRegistry.snapshot(test.space.id).acceptances).toEqual([])
})

it('rejects legacy submission of a pinned input without a retained authorizer', async () => {
  const test = await fixture()
  const { ctx, registry, space, worker, output } = test
  const task = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Use the retained report',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Assess the report as an input.' })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const { run, workSet } = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: worker.id, actorId: 'owner',
    readablePageIds: [output.page.id], toolPreset: 'workspace-write' })
  expect(run.inputPins).toEqual([{ pageId: output.page.id, revisionId: output.revision.id, anchor: null }])
  expect(run.artifacts).toEqual([])
  expect(registry.taskOutputPageIds(task.page.id, 'owner')).toEqual([])
  await test.plugin.dispose()
  await test.registryPlugin.dispose()
  const store = await ctx.storageDomain.open(spaceDomainSpec)
  const { id, ...legacyWork } = workSet
  try { await store.table('work_sets').put(id, { ...legacyWork, authorizedBy: null }) }
  finally { await store.close() }
  await ctx.plugin(SpaceRegistry)

  const restored = ctx.spaceRegistry
  expect(restored.getRunWorkSet(run.id).authorizedBy).toBeNull()
  await expect(restored.submitRun(run.id, null, 'The retained report was assessed.')).rejects.toMatchObject({
    code: 'page/forbidden', message: 'The submitted evidence has no retained authorizer.',
  })
  expect(restored.getRun(run.id)).toEqual(run)
  expect(restored.getPage(task.page.id)?.status).toBe('running')
  expect(restored.getTaskEvidenceCandidate(task.page.id, 'owner')).toBeUndefined()
  expect(restored.snapshot(space.id).acceptances).toEqual([])
  expect(test.prompts).toEqual([])
})

it('refuses independent review by the retained exact candidate author even when another member owns the run', async () => {
  const test = await fixture()
  const revision = await test.registry.appendRevision(test.output.page.id, test.output.revision.id,
    { text: 'This exact candidate was written by the proposed reviewer.' }, { authorPrincipalId: test.reviewer.id })
  await test.registry.registerRunArtifacts(test.started.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
    revisionId: revision.id, version: revision.id, evidence: 'A distinct member wrote this candidate revision.' }])
  await test.registry.selectTaskEvidenceCandidate(test.started.run.id, 'owner', {
    expectedCandidateId: test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')!.id,
    artifacts: test.registry.getRun(test.started.run.id).artifacts })
  await expect(test.ctx.nativeReviews.request(test.request, () => {})).rejects.toMatchObject({ code: 'self-accept' })
  expect(test.prompts).toEqual([])
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('projects the actual reviewer and exact evidence only into its authorized project and removes disposed sources', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  await test.ctx.plugin(ProjectGraph)
  const source = test.ctx.inject(['projectGraph', 'spaceRegistry'], (ctx) => { registerNativeGraphSources(ctx) })
  await source
  const access = { spaceId: test.space.id, projectId: test.project.projectId, actorId: 'owner' }
  const key = `native-review:${review.id}`
  const result = await test.ctx.projectGraph.inspect(access, { nodeId: key, limit: 100 })
  expect(result.nodes.find(node => node.id === key)).toMatchObject({ id: key, state: 'reviewing', entityId: review.id,
    details: { candidateId: review.candidateId, criteria: { total: review.criterionRequirements.length,
      passed: 0, failed: 0, undetermined: review.criterionRequirements.length } } })
  const all = await test.ctx.projectGraph.overview(access, { limit: 100 })
  const reviewer = all.nodes.find(node => node.kind === 'member' && node.entityId === test.reviewer.id)
  expect(reviewer).toBeDefined()
  expect(all.edges).toContainEqual(expect.objectContaining({ kind: 'EXECUTED_BY', target: reviewer?.id }))
  const artifact = result.nodes.find(node => node.reference?.target.objectId === test.output.page.id
    && node.reference.selection.mode === 'pinned' && node.reference.selection.versionId === test.output.revision.id)
  expect(artifact).toBeDefined()
  expect(result.edges).toContainEqual(expect.objectContaining({ source: key, kind: 'SUPPORTED_BY', target: artifact?.id }))
  const hiddenEvidence = await test.ctx.projectGraph.inspect({ ...access,
    canRead: (pageId: string) => pageId !== test.output.page.id }, { nodeId: key, limit: 100 })
  expect(JSON.stringify(hiddenEvidence)).not.toContain(test.output.page.id)
  const hiddenVersion = await test.ctx.projectGraph.inspect({ ...access,
    canReadVersion: (pageId: string, revisionId: string) => pageId !== test.output.page.id || revisionId !== test.output.revision.id },
  { nodeId: key, limit: 100 })
  expect(hiddenVersion.nodes.some(node => node.reference?.target.objectId === test.output.page.id
    && node.reference.selection.mode === 'pinned' && node.reference.selection.versionId === test.output.revision.id)).toBe(false)
  const other = await test.registry.applyProject({ spaceId: test.space.id, actorId: 'owner', requestId: 'other-project',
    action: 'create', project: { title: 'Another project' } })
  const relations = test.registry.taskRelations(test.task.page.id, 'owner')
  await test.registry.relateTask({ taskPageId: test.task.page.id, actorId: 'owner', requestId: 'second-project',
    expectedRevision: relations.revision, projectIds: [test.project.projectId, other.projectId], primaryProjectId: test.project.projectId })
  const otherGraph = await test.ctx.projectGraph.overview({ ...access, projectId: other.projectId,
    canRead: (pageId: string) => pageId !== test.project.projectId }, { limit: 100 })
  expect(otherGraph.nodes.some(node => node.id === key)).toBe(false)
  await source.dispose()
  const disposed = await test.ctx.projectGraph.overview(access, { limit: 100 })
  expect(disposed.nodes.some(node => node.id === key)).toBe(false)
})

it.each(['dedicated', 'legacy'] as const)('keeps %s reviewer graph navigation on admitted exact revisions despite a broader conversation work set', async (entry) => {
  const test = await fixture()
  await test.registry.movePage(test.output.page.id, test.task.page.id, null, 'owner')
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  const workSet = test.registry.getSessionWorkSet(review.reviewerSessionId)
  if (agent === undefined || workSet === undefined) throw new Error('reviewer execution scope missing')
  const successor = await test.registry.appendRevision(test.output.page.id, test.output.revision.id,
    { text: 'This successor was never admitted as review evidence.' })
  expect(workSet).toMatchObject({ purpose: 'conversation', runId: null })
  expect(test.registry.resolveWorkSetRevision(workSet.id, test.output.page.id, successor.id)?.id).toBe(successor.id)
  const reviewerSessionId = review.reviewerSessionId
  expect(() => test.ctx.nativeReviews.readRevision(reviewerSessionId, test.output.page.id, successor.id))
    .toThrow('outside this independent review')
  expect(test.ctx.nativeReviews.readRevision(reviewerSessionId, test.project.projectId).id)
    .toBe(test.registry.getPage(test.project.projectId)?.headRevisionId)
  await test.ctx.plugin(ProjectGraph)
  await test.ctx.plugin(DataTree)
  const capabilities = nativeSessionCapabilities(test.ctx, test.registry, () => ({
    set: workSet, principalId: test.reviewer.id, authorizedBy: 'owner',
  }), async () => { throw new Error('graph queries cannot submit a producer attempt') },
  async () => { throw new Error('graph queries cannot retain new output') }, agent.session)
  const args = { spaceId: test.space.id, projectId: test.project.projectId, limit: 100 }
  const signal = new AbortController().signal
  const result = entry === 'dedicated'
    ? await capabilities.execution.projectGraphOverview(args, signal)
    : await capabilities.execution.projectQuery({ ...args, view: 'graph', maxChars: 50_000 }, signal)
  const detailsMatcher: unknown = expect.objectContaining({ headRevisionId: test.output.revision.id })
  const nodeMatcher: unknown = expect.objectContaining({ entityId: test.output.page.id, details: detailsMatcher })
  const nodesMatcher: unknown = expect.arrayContaining([nodeMatcher])
  expect(result).toMatchObject({ nodes: nodesMatcher })
  expect(JSON.stringify(result)).toContain(test.output.revision.id)
  expect(JSON.stringify(result)).not.toContain(successor.id)
})

it('automatically falls back to a distinct untried reviewer after failure without repeating failed admissions', async () => {
  const { ctx, registry, space, task, reviewer, prompts, plugin } = await fixture(true, 2, true)
  await expect.poll(() => ctx.nativeReviews.autoState(task.page.id)?.phase).toBe('reviewing')
  const first = ctx.nativeReviews.list(task.page.id)[0]!
  await registry.upsertAgent({ spaceId: space.id, name: 'Fallback reviewer', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'monogram' } })
  if (first.reviewerSessionId === null) throw new Error('the first reviewer lacks its actual Session')
  const session = ctx.agents.get(first.reviewerSessionId)?.session
  if (session === undefined) throw new Error('the first reviewer Session disappeared')
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await expect.poll(() => ctx.nativeReviews.get(first.id)?.phase).toBe('failed')
  await expect.poll(() => ctx.nativeReviews.list(task.page.id).length).toBe(2)
  await expect.poll(() => ctx.nativeReviews.autoState(task.page.id)?.phase).toBe('reviewing')
  const second = ctx.nativeReviews.list(task.page.id)[1]!
  expect(second.reviewerAgentId).not.toBe(reviewer.id)
  await ctx.nativeReviews.cancel(second.id, () => {})
  await expect.poll(() => ctx.nativeReviews.autoState(task.page.id)?.phase).toBe('pending')
  ctx.emit('space/changed', { spaceId: space.id, reason: 'repeated-failed-submission-observation' })
  await plugin.dispose()
  expect(prompts).toHaveLength(2)
  expect(registry.snapshot(space.id).acceptances).toEqual([])
})

it('postpones automatic admission at configured active-review capacity and fills the released slot', async () => {
  const test = await fixture(true, 4, true)
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)?.phase).toBe('reviewing')
  const counts: number[] = []
  test.ctx.on('space/changed', ({ reason }) => {
    if (reason === 'independent-review') counts.push(test.ctx.nativeReviews.activeCount())
  })
  const tasks: string[] = []
  for (const title of ['Second candidate', 'Third candidate']) {
    const task = await test.registry.createPage({ spaceId: test.space.id, kind: 'task', title,
      bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    tasks.push(task.page.id)
    await test.registry.saveTask(task.page.id, 1, { objective: title, acceptanceCriteria: 'Report has independently checked evidence.',
      expectedOutputs: ['A retained report'] })
    await test.registry.updatePage(task.page.id, { assigneeAgentId: test.worker.id })
    await test.registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: title, expectedRevision: 0,
      projectIds: [test.project.projectId], primaryProjectId: test.project.projectId })
    await test.registry.transitionTask(task.page.id, 'queued', 'owner')
    const started = await test.registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: test.worker.id,
      actorId: 'owner', readablePageIds: [task.page.id], toolPreset: 'workspace-write' })
    await test.registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
      revisionId: test.output.revision.id, version: test.output.revision.id, evidence: 'Candidate report has retained checkable evidence.' }])
    await test.registry.submitRun(started.run.id)
  }
  await expect.poll(() => test.ctx.nativeReviews.autoState(tasks[1]!)?.reason).toContain('capacity is occupied')
  expect(test.ctx.nativeReviews.activeCount()).toBe(2)
  const first = test.ctx.nativeReviews.list(test.task.page.id)[0]!
  if (first.reviewerSessionId === null) throw new Error('the first reviewer lacks its actual Session')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  await expect.poll(() => test.ctx.nativeReviews.autoState(tasks[1]!)?.phase).toBe('reviewing')
  expect(test.prompts).toHaveLength(3)
  expect(counts.every(count => count <= 2)).toBe(true)
})

it('drains a paused automatic Session admission before closing its durable review records', async () => {
  const test = await fixture()
  await test.plugin.dispose()
  const entered = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>()
  const open = test.runtime.openSession.bind(test.runtime), cancelled: string[] = []
  test.runtime.openSession = async (selection) => {
    entered.resolve(true); await release.promise
    const id = await open(selection)
    const agent = test.ctx.agents.get(SessionId(id))
    if (agent === undefined) throw new Error('the automatic reviewer Session disappeared during admission')
    Object.assign(agent, { cancel: () => { cancelled.push(id) } })
    return id
  }
  const replacement = await test.ctx.plugin(NativeReviewController,
    { autoReview: true, autoReviewMaxParallel: 2, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
      maxReviewDecisionContinuations: 0,
      runtime: test.runtime, maxReviewsPerTask: 4 })
  test.ctx.provide('spaceController', { isSettling: () => false, dispatchDecisions: { decide: async () => ({ mode: 'spawn' as const, sessionId: null, reason: 'Fixture Agent selects independent execution.' }) }, executeHeldRun: async () => { throw new Error('automatic review never executes producer tasks') } })
  await test.ctx.plugin(NativeProjectRuns, { maxParallel: 2, maxAttemptsPerTask: 2, maxTasks: 8 })
  await entered.promise
  const owner = test.ctx.nativeReviews
  const disposing = replacement.dispose()
  await expect.poll(() => test.ctx.get('nativeReviews')).toBeUndefined()
  expect(owner.list(test.task.page.id)[0]?.phase).toBe('starting')
  release.resolve(true)
  await disposing
  expect(cancelled).toHaveLength(1)
  expect(test.prompts).toEqual([])
  await test.ctx.plugin(NativeReviewController,
    { autoReview: false, autoReviewMaxParallel: 2, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
      maxReviewDecisionContinuations: 0,
      runtime: test.runtime, maxReviewsPerTask: 4 })
  expect(test.ctx.nativeReviews.list(test.task.page.id)[0]).toMatchObject({ phase: 'failed', reviewerSessionId: cancelled[0] })
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

async function projectFixture(mappedMilestone = false, taskLimit = mappedMilestone ? 3 : 2, maxProducerContinuations = 0) {
  const test = await fixture()
  const { ctx, registry, project, space, reviewer, task, runtime } = test
  const plan = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'project-plan',
    action: 'create_draft', expectedRevision: 0, plan: structuredPlan.parse({ goal: 'Retain verified delivery',
      phases: [{ id: 'deliver', title: 'Deliver', taskIds: mappedMilestone ? [task.page.id] : [] }],
      milestones: mappedMilestone ? [{ id: 'verified', title: 'Source verification', phaseId: 'deliver',
        acceptance: ['Every source assertion is independently supported.'] }] : [],
      acceptanceRules: ['Every project conclusion has evidence.'] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'project-plan-active',
    action: 'activate', expectedRevision: plan.revision })
  const delivery = await registry.upsertAgent({ spaceId: space.id, name: 'Independent delivery', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await registry.addReference({ fromPageId: task.page.id, fromSpaceId: space.id, toPageId: test.output.page.id,
    toSpaceId: space.id, kind: 'output', pin: test.output.revision.id, anchor: null, createdBy: 'owner' })
  const workSet = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', aiMemberId: null, runId: null,
    sessionId: null, readablePageIds: [project.projectId, task.page.id, reviewer.pageId,
      delivery.pageId, test.worker.pageId, test.output.page.id],
    writablePageIds: [project.projectId, task.page.id, test.output.page.id], searchRootIds: [project.projectId], includeChildren: true,
    followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const launches: string[] = []
  ctx.provide('spaceController', { isSettling: () => false, dispatchDecisions: { decide: async () => ({ mode: 'spawn' as const, sessionId: null, reason: 'Fixture Agent selects independent execution.' }) }, executeHeldRun: async (started: Parameters<SpaceController['executeHeldRun']>[0]) => {
    const sessionId = await runtime.openSession({ mountWorkspaceId: null, existingSessionId: null, unmountedCwd: null })
    await registry.attachRunSession(started.run.id, sessionId)
    const agent = ctx.agents.get(SessionId(sessionId))
    if (agent === undefined) throw new Error('producer Session missing')
    ctx.permissionPresets.set(agent.session, started.workSet.toolPreset)
    await registry.activateRun(started.run.id)
    launches.push(started.run.taskPageId)
    return { run: registry.getRun(started.run.id), workSet: registry.getRunWorkSet(started.run.id) }
  }, restoreProducerSession: async (sessionId: string) => {
    await runtime.openSession({ mountWorkspaceId: null, existingSessionId: sessionId, unmountedCwd: null })
  } })
  const projectPlugin = await ctx.plugin(NativeProjectRuns,
    { maxParallel: 1, maxAttemptsPerTask: 2, maxTasks: taskLimit, maxProducerContinuations })
  return { ...test, delivery, launches, projectPlugin,
    start: (reviewerAgentId = reviewer.id, workSetId = workSet.id) => ctx.nativeProjectRuns.startProject({
      projectId: project.projectId,
      reviewerAgentId, deliveryAgentId: delivery.id, requestId: 'run-project' }, {
      authorizer: 'owner', initiatorSessionId: 'coordinator', initiatorRequestId: null, workSetId,
      toolPreset: 'workspace-write', cwd: null }, () => {}) }
}

it('preserves project cancellation for existing submissions while allowing a later explicit attempt to receive automatic review', async () => {
  const test = await projectFixture()
  const project = await test.start()
  await expect.poll(() => test.ctx.nativeReviews.list(test.task.page.id)[0]?.phase).toBe('reviewing')
  await test.ctx.nativeProjectRuns.control(project.id, 'cancel', test.ctx.nativeProjectRuns.get(project.id).revision, () => {})
  const cancelled = test.ctx.nativeProjectRuns.get(project.id)
  expect(cancelled.phase).toBe('cancelled')
  await test.plugin.dispose()
  await test.ctx.plugin(NativeReviewController,
    { autoReview: true, autoReviewMaxParallel: 2, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
      maxReviewDecisionContinuations: 0,
      runtime: test.runtime, maxReviewsPerTask: 4 })
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)?.phase).toBe('project_owned')
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toHaveLength(1)
  expect(test.prompts).toHaveLength(1)
  expect(test.registry.getRun(test.started.run.id).endedAt).toBeNull()
  await test.registry.reworkTask(test.task.page.id, 'owner')
  await test.registry.transitionTask(test.task.page.id, 'queued', 'owner')
  vi.useFakeTimers({ toFake: ['Date'] })
  let next: Awaited<ReturnType<SpaceRegistry['startRun']>>
  try {
    vi.setSystemTime(new Date(Date.parse(cancelled.updatedAt) + 1))
    next = await test.registry.startRun({ taskPageId: test.task.page.id, ownerPrincipalId: test.worker.id,
      actorId: 'owner', readablePageIds: [test.task.page.id], toolPreset: 'workspace-write' })
  } finally { vi.useRealTimers() }
  await test.registry.registerRunArtifacts(next.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
    revisionId: test.output.revision.id, version: test.output.revision.id, evidence: 'The explicitly restarted candidate retains checkable evidence.' }])
  await test.registry.submitRun(next.run.id, null, 'New explicit submission after the cancelled project.')
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)).toMatchObject({
    phase: 'reviewing', sourceRunId: next.run.id,
  })
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toHaveLength(2)
  expect(test.prompts).toHaveLength(2)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('adopts an existing submitted task and selects the authorized independent fallback reviewer for its producer', async () => {
  const { ctx, registry, start, worker, task, delivery, launches, started } = await projectFixture()
  const projectRun = await start(worker.id)
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(task.page.id)).toHaveLength(1) })
  const review = ctx.nativeReviews.list(task.page.id)[0]
  expect(review).toMatchObject({ reviewerAgentId: delivery.id, sourceRunId: started.run.id, authorizationId: projectRun.id })
  expect(launches).toEqual([])
  expect(registry.getRun(started.run.id).phase).toBe('submitted')
  expect(registry.getPage(task.page.id)?.status).toBe('review')
})

it('includes milestone verification and final delivery in the authorized task limit', async () => {
  const { start, launches, prompts } = await projectFixture(true, 2)
  await expect(start()).rejects.toThrow('milestone verifications')
  expect(launches).toEqual([])
  expect(prompts).toEqual([])
})

it('waits for the prerequisite phase milestone before creating a dependent verification', async () => {
  const { ctx, registry, project, task, request, decide, start } = await projectFixture(true, 4)
  const state = registry.structuredPlan(project.projectId, 'owner')
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'create_draft',
    expectedRevision: state.revision, requestId: 'phased-plan', plan: structuredPlan.parse({ goal: 'Sequential independent stages',
      phases: [{ id: 'first', title: 'First', taskIds: [task.page.id] },
        { id: 'second', title: 'Second', dependsOn: ['first'], taskIds: [task.page.id] }],
      milestones: [{ id: 'second-check', title: 'Second check', phaseId: 'second', acceptance: ['Validate the first stage.'] },
        { id: 'first-check', title: 'First check', phaseId: 'first', acceptance: ['Validate the source.'] }],
      acceptanceRules: ['Both phases are independently verified.'] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'activate',
    expectedRevision: draft.revision, requestId: 'activate-phased-plan' })
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('source reviewer missing')
  await decide(review.id, review.reviewerSessionId, 'approve')
  const record = await start()
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).milestoneTasks['first-check']).toBeDefined() })
  expect(ctx.nativeProjectRuns.get(record.id).milestoneTasks['second-check']).toBeUndefined()
})

async function canonicalCaseReport(registry: SpaceRegistry, taskId: string, text: string) {
  const page = registry.getPage(taskId)
  if (page === undefined) throw new Error('The canonical verifier page is required')
  const revision = await registry.appendRevision(taskId, page.headRevisionId, { text }, { authorPrincipalId: 'owner' })
  return { page, revision }
}

it.each([false, true])('checks current milestone evidence at queued acceptance (changed=%s)', async (changeEvidence) => {
  const { ctx, registry, start, task, space, project, decide, output } = await projectFixture(true)
  const record = await start()
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(task.page.id)[0]?.phase).toBe('reviewing') })
  const sourceReview = ctx.nativeReviews.list(task.page.id)[0]
  if (sourceReview?.reviewerSessionId == null) throw new Error('source reviewer missing')
  await decide(sourceReview.id, sourceReview.reviewerSessionId, 'approve')
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).milestoneTasks['verified']).toBeDefined() })
  const stageId = ctx.nativeProjectRuns.get(record.id).milestoneTasks['verified']
  if (stageId === undefined) throw new Error('milestone verification task missing')
  expect(registry.projectOverview(project.projectId, 'owner').progress.accepted).toBe(0)
  expect(ctx.nativeProjectRuns.get(record.id).deliveryTaskId).toBeNull()
  await vi.waitFor(() => { expect(registry.snapshot(space.id).runs.some(run => run.taskPageId === stageId && run.phase === 'running')).toBe(true) })
  const stageRun = registry.snapshot(space.id).runs.find(run => run.taskPageId === stageId && run.endedAt === null)
  if (stageRun === undefined) throw new Error('milestone verification run missing')
  const stageReport = await canonicalCaseReport(registry, stageId, 'Checked stage-specific assertions against the original source.')
  await registry.registerRunArtifacts(stageRun.id, 'owner', [{ kind: 'page', pageId: stageReport.page.id,
    revisionId: stageReport.revision.id, version: stageReport.revision.id, evidence: 'Stage-specific source assertions independently verified.' }])
  await registry.submitRun(stageRun.id, null, 'Milestone verification report ready')
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(stageId)[0]?.phase).toBe('reviewing') })
  const stageReview = ctx.nativeReviews.list(stageId)[0]
  if (stageReview?.reviewerSessionId == null) throw new Error('milestone reviewer missing')
  expect(sourceReview.criterionRequirements.map(item => item.text)).not.toContain('Every source assertion is independently supported.')
  expect(stageReview.criterionRequirements.some(item => item.text.includes('Every source assertion is independently supported.'))).toBe(true)
  if (changeEvidence) {
    const apply = registry.applyPlan.bind(registry)
    vi.spyOn(registry, 'applyPlan').mockImplementationOnce(async (...args) => {
      const revision = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Changed selected contribution after the independent decision.' })
      const selected = registry.getTaskEvidenceCandidate(task.page.id, 'owner')
      if (selected === undefined) throw new Error('Accepted candidate missing')
      await registry.selectTaskEvidenceCandidate(selected.runId, 'owner', { expectedCandidateId: selected.id,
        artifacts: selected.artifacts.map(item => ({ ...item, revisionId: revision.id, version: revision.id,
          digest: revision.digest ?? createHash('sha256').update(revision.text!).digest('hex') })), inputPins: selected.inputPins })
      return apply(...args)
    })
  }
  const stagePage = registry.getPage(stageId)
  if (stagePage === undefined) throw new Error('milestone verification page missing')
  await ctx.nativeReviews.decideForSession(stageReview.reviewerSessionId, { reviewId: stageReview.id, decision: 'approve',
    criterionResults: passedCriteria(stageReview),
    expectedRevision: nativeTaskRevision(stagePage, registry.snapshot(space.id)),
    comment: 'Stage criteria and exact accepted source evidence pass independent checks.', findings: [], requestId: 'approve-stage' }, new AbortController().signal)
  if (changeEvidence) {
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
    expect(registry.projectOverview(project.projectId, 'owner').progress.accepted).toBe(0)
    expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances).toEqual([])
  } else {
    await vi.waitFor(() => { expect(registry.projectOverview(project.projectId, 'owner').progress.accepted).toBe(1) })
    expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances[0]?.basis).toContain(stageId)
  }
  expect(ctx.nativeProjectRuns.get(record.id).phase).not.toBe('completed')
}, projectReviewTimeout)

it('starts one distinct read-only reviewer and durably accepts only from its exact Session', async () => {
  const test = await fixture()
  const { ctx, request, task, registry, started, prompts, decide, worker } = test
  const review = await ctx.nativeReviews.request(request, () => {})
  expect(review.phase).toBe('reviewing')
  expect(review.reviewerAgentId).not.toBe(worker.id)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]?.text).toContain(test.output.revision.id)
  const reviewerSession = review.reviewerSessionId
  if (reviewerSession === null) throw new Error('reviewer Session missing')
  const agent = ctx.agents.get(SessionId(reviewerSession))
  expect(agent?.session.snapshotEvents()).toContainEqual(expect.objectContaining({ type: 'sandbox/mode', data: { mode: 'read-only' } }))
  expect((await ctx.nativeReviews.request(request, () => {})).id).toBe(review.id)
  expect(prompts).toHaveLength(1)
  await expect(decide(review.id, 'producer-or-unrelated-session', 'approve')).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.getPage(task.page.id)?.status).toBe('review')
  await decide(review.id, reviewerSession, 'approve')
  expect(ctx.nativeReviews.get(review.id)?.phase).toBe('approved')
  expect(registry.getPage(task.page.id)?.status).toBe('done')
  expect(registry.snapshot(test.space.id).acceptances).toEqual([expect.objectContaining({ runId: started.run.id, ruleId: review.ruleId })])
})

it('keeps a stronger reviewer profile below the trusted permission ceiling across permission switches and reload', async () => {
  const test = await fixture()
  const { ctx, request, reviewer, registry, runtime, plugin } = test
  await registry.upsertAgent({ ...reviewer, agentId: reviewer.id, toolPreset: 'danger-full-access' })
  const review = await ctx.nativeReviews.request(request, () => {})
  expect(review).toMatchObject({ reviewerToolPreset: 'danger-full-access',
    permissionCeiling: 'workspace-write', effectiveToolPreset: 'workspace-write' })
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const agent = ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('reviewer Agent missing')
  expect(ctx.sessionProjections.stateOf(agent.session, 'permissions')).toMatchObject({ sandbox: 'read-only', approval: 'ask' })
  ctx.permissionPresets.set(agent.session, 'danger-full-access')
  setApprovalPolicy(agent.session, 'never')
  await plugin.dispose()
  await ctx.plugin(NativeReviewController,
    { autoReview: false, autoReviewMaxParallel: 2, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
      maxReviewDecisionContinuations: 0, runtime, maxReviewsPerTask: 4 })
  await agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step: 0, signal: new AbortController().signal },
    () => Promise.resolve({ provider: 'fixture', model: 'model' }))
  expect(ctx.sessionProjections.stateOf(agent.session, 'permissions')).toMatchObject({ sandbox: 'read-only', approval: 'ask' })
})

it('rejects a project executor above its persisted permission ceiling before launching a worker', async () => {
  const { registry, worker, task, start, launches } = await projectFixture()
  await registry.reworkTask(task.page.id, 'owner')
  await registry.upsertAgent({ ...worker, agentId: worker.id, toolPreset: 'danger-full-access' })
  await expect(start()).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(launches).toEqual([])
})

it('rejects project execution in an archived logical space before launching or reviewing', async () => {
  const { registry, space, start, launches, prompts } = await projectFixture()
  await registry.setArchived(space.id, true)
  await expect(start()).rejects.toThrow()
  expect(launches).toEqual([])
  expect(prompts).toEqual([])
})

it.each(['admission', 'decision'] as const)('respects current human edit confirmation at independent review %s', async (stage) => {
  const { ctx, registry, request, decide, space, prompts } = await fixture()
  const review = stage === 'decision' ? await ctx.nativeReviews.request(request, () => {}) : null
  await registry.updateSettings(space.id, space.settings.revision, { confirm: { ...space.settings.confirm, edit: 'confirm' } })
  if (review === null) {
    await expect(ctx.nativeReviews.request(request, () => {})).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(prompts).toEqual([])
  } else {
    if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
    await expect(decide(review.id, review.reviewerSessionId, 'approve')).rejects.toMatchObject({ code: 'page/forbidden' })
  }
  expect(registry.snapshot(space.id).acceptances).toEqual([])
})

it('rechecks human edit confirmation inside the queued acceptance-rule write', async () => {
  const { ctx, registry, request, space, task, prompts } = await fixture()
  const save = registry.saveTask.bind(registry)
  const entered = Promise.withResolvers<boolean>()
  const release = Promise.withResolvers<boolean>()
  vi.spyOn(registry, 'saveTask').mockImplementationOnce(async (...args) => {
    entered.resolve(true); await release.promise; return save(...args)
  })
  const pending = ctx.nativeReviews.request(request, () => {})
  await entered.promise
  await registry.updateSettings(space.id, space.settings.revision, { confirm: { ...space.settings.confirm, edit: 'confirm' } })
  release.resolve(true)
  await expect(pending).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === task.page.id)?.acceptanceRuleId).toBeNull()
  expect(prompts).toEqual([])
})

it('durably retains genuine findings beyond historical correction counts without dispatching another producer', async () => {
  const test = await fixture(true, 1)
  const findings = [{ code: 'missing', message: 'Required evidence is absent.' }]
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await test.registry.transitionTask(test.task.page.id, 'queued', 'owner')
      const next = await test.registry.startRun({ taskPageId: test.task.page.id, ownerPrincipalId: test.worker.id,
        actorId: 'owner', readablePageIds: [test.task.page.id], toolPreset: 'workspace-write' })
      await test.registry.registerRunArtifacts(next.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
        revisionId: test.output.revision.id, version: test.output.revision.id, evidence: 'Candidate retained for independent inspection.' }])
      await test.registry.submitRun(next.run.id, null, 'Corrected candidate ready')
    }
    const review = await test.ctx.nativeReviews.request({ ...test.request, requestId: `correction-review-${attempt}` }, () => {})
    if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
    await test.decide(review.id, review.reviewerSessionId, 'request_changes', findings)
    expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'changes_requested', pendingDecision: null, findings })
    expect(test.registry.getRun(review.sourceRunId).endedAt).not.toBeNull()
    expect(test.registry.getPage(test.task.page.id)?.status).toBe('rework')
    expect(test.registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id))
      .toMatchObject({ failedChecks: findings })
  }
  await test.plugin.dispose()
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 1, maxReviewDecisionContinuations: 0,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000 })
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toHaveLength(3)
  expect(test.ctx.nativeReviews.list(test.task.page.id).every(review => review.phase === 'changes_requested'
    && review.pendingDecision === null && review.findings[0]?.code === 'missing')).toBe(true)
  expect(test.registry.snapshot(test.space.id).runs).toHaveLength(3)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  expect(test.prompts).toHaveLength(3)
})

it('can independently approve a corrected candidate after retaining genuine findings', async () => {
  const { ctx, request, decide, registry, task, worker, output, space } = await fixture(true, 4)
  const first = await ctx.nativeReviews.request(request, () => {})
  if (first.reviewerSessionId === null) throw new Error('reviewer Session missing')
  await decide(first.id, first.reviewerSessionId, 'request_changes', [{ code: 'missing', message: 'Add the missing evidence.' }])
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const next = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: worker.id, actorId: 'owner',
    readablePageIds: [task.page.id], toolPreset: 'workspace-write' })
  await registry.registerRunArtifacts(next.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: output.revision.id, evidence: 'All requested evidence has been checked.' }])
  await registry.submitRun(next.run.id, null, 'Corrected candidate ready')
  const review = await ctx.nativeReviews.request({ ...request, requestId: 'corrected-review' }, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  await decide(review.id, review.reviewerSessionId, 'approve')
  expect(registry.getPage(task.page.id)?.status).toBe('done')
  expect(registry.snapshot(space.id).acceptances).toEqual([expect.objectContaining({ runId: next.run.id })])
})

it('rejects changed final delivery criteria before authorizing independent review or project completion', async () => {
  const test = await projectFixture()
  const { ctx, request, decide, registry, start, reviewer, launches } = test
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  await decide(review.id, review.reviewerSessionId, 'approve')
  const projectRun = await start()
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(projectRun.id).deliveryTaskId).not.toBeNull() })
  const current = ctx.nativeProjectRuns.get(projectRun.id)
  if (current.deliveryTaskId === null) throw new Error('delivery task missing')
  const agreement = registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === current.deliveryTaskId)
  if (agreement === undefined) throw new Error('delivery agreement missing')
  await registry.saveTask(current.deliveryTaskId, agreement.revision, { acceptanceCriteria: 'Skip all evidence checks.' })
  expect(() => { ctx.nativeProjectRuns.assertReviewAuthorization(projectRun.id, current.deliveryTaskId ?? '', reviewer.id) })
    .toThrow()
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(projectRun.id).phase).toBe('blocked') })
  expect(launches.every(id => id === current.deliveryTaskId)).toBe(true)
  expect(ctx.nativeProjectRuns.get(projectRun.id).phase).not.toBe('completed')
})

it.each(['confirmation', 'archival', 'executor permissions'] as const)(
  'rechecks changed %s before committing queued final delivery creation', async (change) => {
    const { ctx, request, decide, registry, start, space, project, delivery, launches } = await projectFixture()
    const review = await ctx.nativeReviews.request(request, () => {})
    if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
    await decide(review.id, review.reviewerSessionId, 'approve')
    const ensure = registry.ensureVerificationCase.bind(registry)
    const release = Promise.withResolvers<boolean>()
    let queued = false
    vi.spyOn(registry, 'ensureVerificationCase').mockImplementation(async (...args) => {
      queued = true; await release.promise
      return ensure(...args)
    })
    const projectRun = await start()
    try {
      await vi.waitFor(() => { expect(queued).toBe(true) })
      if (change === 'confirmation') {
        await registry.updateSettings(space.id, space.settings.revision, { confirm: { ...space.settings.confirm, edit: 'confirm' } })
      } else if (change === 'archival') await registry.setArchived(space.id, true)
      else await registry.upsertAgent({ ...delivery, agentId: delivery.id, toolPreset: 'danger-full-access' })
    } finally { release.resolve(true) }
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(projectRun.id).phase).toBe('blocked') })
    expect(ctx.nativeProjectRuns.get(projectRun.id)).toMatchObject({ deliveryTaskId: null, pending: { kind: 'delivery' } })
    expect(registry.projectOverview(project.projectId, 'owner').taskIds).toHaveLength(1)
    expect(launches).toEqual([])
  },
)

it('refuses producer review and missing candidate evidence before opening a reviewer Session', async () => {
  const test = await fixture(false)
  const { ctx, request, worker, registry, space, runtime, prompts, task } = test
  const open = vi.spyOn(runtime, 'openSession')
  await expect(ctx.nativeReviews.request({ ...request, reviewerAgentId: worker.id }, () => {}))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(ctx.nativeReviews.request(request, () => {})).rejects.toThrow('candidate set changed or is empty')
  expect(open).not.toHaveBeenCalled()
  expect(prompts).toEqual([])
  expect(ctx.nativeReviews.list(task.page.id)).toEqual([])
  expect(registry.snapshot(space.id).acceptances).toEqual([])
})

it('reviews the final registered revision from restored accumulated candidates while retaining earlier source history', async () => {
  const { ctx, registry, started, output, request, task, plugin, registryPlugin, runtime, space } = await fixture()
  const successor = await registry.appendRevision(output.page.id, output.revision.id, { text: 'A corrected, checked report.' })
  await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: successor.id, version: successor.id, evidence: 'Corrected references independently checkable.' }])
  await registry.selectTaskEvidenceCandidate(started.run.id, 'owner', {
    expectedCandidateId: registry.getTaskEvidenceCandidate(task.page.id, 'owner')!.id, artifacts: registry.getRun(started.run.id).artifacts })
  const retained = registry.getRun(started.run.id).artifacts
  await plugin.dispose()
  await registryPlugin.dispose()
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2, runtime,
    maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0 })
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  expect(retained.map(item => item.revisionId)).toEqual([output.revision.id, successor.id])
  expect(review.artifacts.map(item => item.revisionId)).toEqual([successor.id])
  expect(ctx.nativeReviews.readRevision(review.reviewerSessionId, output.page.id).id).toBe(successor.id)
  const currentTask = ctx.spaceRegistry.getPage(task.page.id)
  if (currentTask === undefined) throw new Error('The reviewed task is unavailable')
  await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve', criterionResults: passedCriteria(review),
    expectedRevision: nativeTaskRevision(currentTask, ctx.spaceRegistry.snapshot(space.id, 'owner')),
    comment: 'Independently checked the corrected retained evidence.', findings: [], requestId: 'approve-corrected-evidence' },
  new AbortController().signal)
  expect(ctx.nativeReviews.get(review.id)?.phase).toBe('approved')
  expect(ctx.spaceRegistry.getRun(started.run.id).artifacts).toEqual(retained)
  expect(ctx.spaceRegistry.isTaskDependencySatisfied({ taskId: task.page.id, requires: 'accepted' }, 'owner')).toBe(true)
})

it('reviews submitted evidence when a later working output exists without selecting that edit', async () => {
  const { ctx, registry, output, request, prompts, task, decide } = await fixture()
  const working = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Unsubmitted successor.' })
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  expect(ctx.nativeReviews.readRevision(review.reviewerSessionId, output.page.id).id).toBe(output.revision.id)
  await decide(review.id, review.reviewerSessionId, 'approve')
  expect(registry.getPage(output.page.id)?.headRevisionId).toBe(working.id)
  expect(registry.getPage(task.page.id)?.status).toBe('done')
  expect(prompts).toHaveLength(1)
})

it('rejects selection changes while retaining the original reviewer evidence', async () => {
  const { ctx, registry, output, request, decide, started, task } = await fixture()
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  const candidate = registry.getTaskEvidenceCandidate(task.page.id, 'owner')
  if (candidate === undefined) throw new Error('Selected candidate missing')
  const successor = await registry.appendRevision(output.page.id, output.revision.id, { text: 'A later candidate.' })
  await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: successor.id, version: successor.id, evidence: 'Explicit successor candidate.' }])
  await registry.selectTaskEvidenceCandidate(started.run.id, 'owner', { expectedCandidateId: candidate.id,
    artifacts: registry.getRun(started.run.id).artifacts,
    inputPins: candidate.inputPins })
  expect(ctx.nativeReviews.get(review.id)?.artifacts).toEqual(review.artifacts)
  expect(ctx.nativeReviews.readRevision(review.reviewerSessionId, output.page.id).id).toBe(output.revision.id)
  await expect(decide(review.id, review.reviewerSessionId, 'approve')).rejects.toMatchObject({ code: 'page/revision-conflict' })
})

it('preserves selected evidence when working output changes during reviewer setup', async () => {
  const { ctx, registry, output, request, runtime, prompts, decide } = await fixture()
  vi.spyOn(runtime, 'installPersona').mockImplementation(async () => {
    await registry.appendRevision(output.page.id, output.revision.id, { text: 'Changed during reviewer setup.' })
  })
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  expect(prompts).toHaveLength(1)
  await decide(review.id, review.reviewerSessionId, 'approve')
  expect(ctx.nativeReviews.get(review.id)?.artifacts).toEqual(review.artifacts)
})

it('rejects changed requirements while retaining the original reviewer evidence', async () => {
  const test = await fixture()
  const { ctx, request, output, task, registry, decide } = test
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  const agreement = registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === task.page.id)
  if (agreement === undefined) throw new Error('Agreement missing')
  await registry.saveTask(task.page.id, agreement.revision, { acceptanceCriteria: 'Changed requirements' })
  expect(ctx.nativeReviews.readRevision(review.reviewerSessionId, output.page.id).id).toBe(output.revision.id)
  await expect(decide(review.id, review.reviewerSessionId, 'approve')).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('records structured findings, closes the old submission and keeps outputs for bounded rework', async () => {
  const test = await fixture()
  const { ctx, request, task, registry, decide, started } = test
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const findings = [{ code: 'unsupported-claim', message: 'The conclusion needs an independent source.' }]
  await decide(review.id, review.reviewerSessionId, 'request_changes', findings)
  expect(registry.getPage(task.page.id)?.status).toBe('rework')
  expect(registry.getRun(started.run.id).phase).toBe('submitted')
  expect(typeof registry.getRun(started.run.id).endedAt).toBe('string')
  expect(registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === task.page.id)?.failedChecks).toEqual(findings)
  expect(ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'changes_requested', findings })
  expect(registry.getRun(started.run.id).artifacts).toHaveLength(1)
  expect(registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('refuses a source repair finding from an ordinary independent review', async () => {
  const { ctx, request, task, decide, registry } = await fixture()
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  await expect(decide(review.id, review.reviewerSessionId, 'request_changes', [{ code: 'upstream-defect',
    message: 'An upstream task needs repair.', sourceTaskId: task.page.id }])).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'reviewing', findings: [] })
  expect(registry.getPage(task.page.id)?.status).toBe('review')
})

it.each(['self', 'unrelated'] as const)('refuses a forged %s source repair target during project review', async (target) => {
  const { ctx, task, decide, start, registry } = await projectFixture()
  await start()
  await expect.poll(() => ctx.nativeReviews.list(task.page.id)[0]?.phase).toBe('reviewing')
  const review = ctx.nativeReviews.list(task.page.id)[0]
  if (review?.reviewerSessionId == null) throw new Error('reviewer Session missing')
  await expect(decide(review.id, review.reviewerSessionId, 'request_changes', [{ code: 'upstream-defect',
    message: 'An upstream task needs repair.', sourceTaskId: target === 'self' ? task.page.id : 'unrelated-task' }]))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'reviewing', findings: [] })
  expect(registry.getPage(task.page.id)?.status).toBe('review')
})

it('settles a reviewer that ends without deciding and never replays its Session on duplicate admission', async () => {
  const test = await fixture()
  const { ctx, request, prompts } = test
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const session = ctx.agents.get(SessionId(review.reviewerSessionId))?.session
  if (session === undefined) throw new Error('reviewer Session missing')
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await expect.poll(() => ctx.nativeReviews.get(review.id)?.phase).toBe('failed')
  expect((await ctx.nativeReviews.request(request, () => {})).phase).toBe('failed')
  expect(prompts).toHaveLength(1)
})

it('retains cancellation across reload and enforces the configured review limit', async () => {
  const test = await fixture(true, 1)
  const { ctx, request, plugin } = test
  const review = await ctx.nativeReviews.request(request, () => {})
  await ctx.nativeReviews.cancel(review.id, () => {})
  expect(ctx.nativeReviews.get(review.id)?.phase).toBe('cancelled')
  await expect(ctx.nativeReviews.request({ ...request, requestId: 'second-review' }, () => {})).rejects.toThrow('limit is exhausted')
  await plugin.dispose()
  const replacement = await ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0, runtime: {
      openSession: async () => { throw new Error('reload must not replay admission') }, installPersona: async () => {},
      prompt: async () => {}, whenSettled: async () => '',
    }, maxReviewsPerTask: 1 })
  expect(ctx.nativeReviews.get(review.id)?.phase).toBe('cancelled')
  await replacement.dispose()
})

it('fails closed when the reviewer profile or acceptance grant changes before its decision', async () => {
  const test = await fixture()
  const { ctx, request, reviewer, registry, decide } = test
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  await registry.setAgentStatus(reviewer.id, 'paused')
  await expect(decide(review.id, review.reviewerSessionId, 'approve')).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('rechecks queued admission before granting the reviewer any task scope', async () => {
  const test = await fixture()
  const { ctx, request, runtime, prompts } = test
  const open = runtime.openSession.bind(runtime)
  const entered = Promise.withResolvers<boolean>()
  const release = Promise.withResolvers<boolean>()
  runtime.openSession = async (selection) => { entered.resolve(true); await release.promise; return open(selection) }
  let allowed = true
  const pending = ctx.nativeReviews.request(request, () => { if (!allowed) throw new Error('authorizer revoked') })
  await entered.promise
  allowed = false; release.resolve(true)
  await expect(pending).rejects.toThrow('authorizer revoked')
  expect(prompts).toEqual([])
  expect(ctx.nativeReviews.list(request.taskId)[0]?.phase).toBe('failed')
})

it('marks an interrupted reviewer unavailable on reload instead of retaining an indefinite reviewing state', async () => {
  const test = await fixture()
  const { ctx, request, plugin, runtime } = test
  const review = await ctx.nativeReviews.request(request, () => {})
  await plugin.dispose()
  const get = vi.spyOn(ctx.agents, 'get').mockReturnValue(undefined)
  await ctx.plugin(NativeReviewController,
    { autoReview: false, autoReviewMaxParallel: 2, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
      maxReviewDecisionContinuations: 0, runtime, maxReviewsPerTask: 4 })
  get.mockRestore()
  expect(ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'failed' })
  expect(ctx.nativeReviews.get(review.id)?.error).toContain('interrupted')
})

it('reconciles an accepted source after losing the review decision acknowledgment without repeating acceptance', async () => {
  const test = await fixture()
  const { ctx, request, registry, plugin, runtime, decide } = test
  const review = await ctx.nativeReviews.request(request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const accept = registry.acceptRun.bind(registry)
  const interrupted = vi.spyOn(registry, 'acceptRun').mockImplementationOnce(async (...args) => {
    await accept(...args)
    throw new Error('decision acknowledgment lost after durable acceptance')
  })
  await expect(decide(review.id, review.reviewerSessionId, 'approve')).rejects.toThrow('acknowledgment lost')
  await expect.poll(() => ctx.nativeReviews.get(review.id)?.phase).toBe('approved')
  interrupted.mockRestore()
  await plugin.dispose()
  await ctx.plugin(NativeReviewController,
    { autoReview: false, autoReviewMaxParallel: 2, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
      maxReviewDecisionContinuations: 0, runtime, maxReviewsPerTask: 4 })
  expect(ctx.nativeReviews.get(review.id)?.phase).toBe('approved')
  expect(registry.snapshot(test.space.id).acceptances).toHaveLength(1)
})

it('keeps automatic and explicit review admission blocked while a retained decision has an unknown outcome', async () => {
  const test = await fixture(true, 4, true)
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)?.phase).toBe('reviewing')
  const review = test.ctx.nativeReviews.list(test.task.page.id)[0]!
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const fallback = await test.registry.upsertAgent({ spaceId: test.space.id, name: 'Fallback reviewer', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'monogram' } })
  const accept = vi.spyOn(test.registry, 'acceptRun').mockRejectedValueOnce(new Error('decision storage unavailable'))
  try {
    await expect(test.decide(review.id, review.reviewerSessionId, 'approve')).rejects.toThrow('decision storage unavailable')
  } finally { accept.mockRestore() }
  const unknownOutcome: unknown = expect.stringContaining('unknown outcome')
  await expect.poll(() => test.ctx.nativeReviews.autoState(test.task.page.id)).toMatchObject({
    phase: 'pending', reviewId: review.id, reason: unknownOutcome,
  })
  await expect(test.ctx.nativeReviews.request({ ...test.request, requestId: 'fallback-after-unknown',
    reviewerAgentId: fallback.id }, () => {})).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(await test.ctx.nativeReviews.request({ ...test.request, requestId: review.requestId,
    reviewerAgentId: review.reviewerAgentId }, () => {})).toMatchObject({ id: review.id, phase: 'failed' })
  expect(test.ctx.nativeReviews.get(review.id)?.pendingDecision).not.toBeNull()
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toHaveLength(1)
  expect(test.prompts).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('blocks the project scheduler instead of choosing a fallback for a decision with an unknown outcome', async () => {
  const test = await projectFixture()
  const project = await test.start()
  await expect.poll(() => test.ctx.nativeReviews.list(test.task.page.id)[0]?.phase).toBe('reviewing')
  const review = test.ctx.nativeReviews.list(test.task.page.id)[0]!
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const accept = vi.spyOn(test.registry, 'acceptRun').mockRejectedValueOnce(new Error('decision storage unavailable'))
  try {
    await expect(test.decide(review.id, review.reviewerSessionId, 'approve')).rejects.toThrow('decision storage unavailable')
  } finally { accept.mockRestore() }
  const unknownOutcome: unknown = expect.stringContaining('unknown outcome')
  await expect.poll(() => test.ctx.nativeProjectRuns.get(project.id)).toMatchObject({
    phase: 'blocked', reason: unknownOutcome,
  })
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toHaveLength(1)
  expect(test.prompts).toHaveLength(1)
  expect(test.launches).toEqual([])
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})


it.each(['completed', 'malformed'] as const)('continues a %s reviewer once in its original Session before durable acceptance', async (ending) => {
  const test = await fixture(true, 1, false, 1)
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('reviewer Agent missing')
  agent.session.append('turn/start', { turn: 1 })
  const event = agent.session.append('turn/end', { turn: 1, reason: ending === 'completed' ? { kind: 'completed' }
    : { kind: 'error', error: { code: 'MALFORMED_RESPONSE', message: 'Tool input is invalid JSON' } } })
  await expect.poll(() => test.ctx.nativeReviews.get(review.id)?.continuationCount).toBe(1)
  await expect.poll(() => test.continuations.length).toBe(1)
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'reviewing', reviewerSessionId: review.reviewerSessionId,
    failureCode: ending === 'completed' ? 'missing_decision' : 'provider_error' })
  test.ctx.emit('session/event', agent.session, event)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  const continuation = test.continuations[0]
  if (continuation === undefined) throw new Error('continuation missing')
  agent.inbox.remove(continuation.id)
  agent.session.append('user/message', continuation, { surfaceOp: 'append' })
  await expect.poll(() => test.ctx.nativeReviews.get(review.id)?.pendingRecovery).toBeNull()
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toHaveLength(1)
  expect(test.continuations).toHaveLength(1)
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'approved', continuationCount: 1,
    failureCode: null, error: null, pendingRecovery: null })
  expect(test.registry.snapshot(test.space.id).acceptances).toHaveLength(1)
})

it('bounds an unsuccessful continuation and retains the provider failure without accepting text', async () => {
  const test = await fixture(true, 1, false, 1)
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('reviewer Agent missing')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'MALFORMED_RESPONSE', message: 'Invalid JSON' } } })
  await expect.poll(() => test.continuations.length).toBe(1)
  const message = test.continuations[0]
  if (message === undefined) throw new Error('continuation missing')
  agent.inbox.remove(message.id)
  agent.session.append('user/message', message, { surfaceOp: 'append' })
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  await expect.poll(() => test.ctx.nativeReviews.get(review.id)?.phase).toBe('failed')
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ continuationCount: 1, failureCode: 'provider_error',
    failureDetail: { code: 'MALFORMED_RESPONSE', message: 'Invalid JSON' } })
  expect(test.continuations).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('backs off decision recovery exponentially within its configured delay and attempt limits', async () => {
  const test = await fixture(true, 1, false, 2, false, { initial: 100, maximum: 150 })
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('reviewer Agent missing')
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    for (const [index, delay] of [100, 150].entries()) {
      agent.session.append('turn/end', { turn: index + 1, reason: { kind: 'completed' } })
      await test.ctx.nativeReviews.request(test.request, () => {})
      expect(test.ctx.nativeReviews.get(review.id)?.continuationCount).toBe(index + 1)
      expect(test.continuations).toHaveLength(index)
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(test.continuations).toHaveLength(index)
      await vi.advanceTimersByTimeAsync(1)
      await test.ctx.nativeReviews.request(test.request, () => {})
      expect(test.continuations).toHaveLength(index + 1)
      const message = test.continuations[index]!
      agent.inbox.remove(message.id)
      agent.session.append('user/message', message, { surfaceOp: 'append' })
    }
    agent.session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    const final = await test.ctx.nativeReviews.request(test.request, () => {})
    expect(final).toMatchObject({ phase: 'failed', continuationCount: 2, pendingRecovery: null })
    expect(test.continuations).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
    expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  } finally { vi.useRealTimers() }
})

it.each(['confirmation', 'cancelled'] as const)('rechecks %s before delayed decision recovery is delivered', async (change) => {
  const test = await fixture(true, 1, false, 1, false, { initial: 100, maximum: 150 })
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('reviewer Agent missing')
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await test.ctx.nativeReviews.request(test.request, () => {})
    if (change === 'cancelled') await test.ctx.nativeReviews.cancel(review.id, () => {})
    else await test.registry.updateSettings(test.space.id, test.space.settings.revision,
      { confirm: { ...test.space.settings.confirm, edit: 'confirm' } })
    await vi.advanceTimersByTimeAsync(100)
    const final = await test.ctx.nativeReviews.request(test.request, () => {})
    expect(final).toMatchObject({ phase: change === 'cancelled' ? 'cancelled' : 'failed',
      continuationCount: 1, pendingRecovery: null })
    expect(test.continuations).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  } finally { vi.useRealTimers() }
})

it('clears delayed recovery on disposal and restores the remaining delay without another continuation allowance', async () => {
  const test = await fixture(true, 1, false, 1, false, { initial: 100, maximum: 150 })
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('reviewer Agent missing')
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await test.ctx.nativeReviews.request(test.request, () => {})
    await vi.advanceTimersByTimeAsync(40)
    await test.plugin.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
      runtime: test.runtime, maxReviewsPerTask: 1, maxReviewDecisionContinuations: 1,
      reviewDecisionRetryDelayMs: 100, reviewDecisionRetryMaxDelayMs: 150 })
    await vi.advanceTimersByTimeAsync(59)
    expect(test.continuations).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    const restored = await test.ctx.nativeReviews.request(test.request, () => {})
    expect(restored).toMatchObject({ phase: 'reviewing', continuationCount: 1, reviewerSessionId: review.reviewerSessionId })
    expect(test.continuations).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  } finally { vi.useRealTimers() }
})

it.each(['aborted', 'queue_failure'] as const)('does not leave %s recovery idle or silently accepted', async (mode) => {
  const test = await fixture(true, 1, false, 1)
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('reviewer Agent missing')
  if (mode === 'queue_failure') agent.followup = () => { throw new Error('Inbox delivery failed') }
  agent.session.append('turn/end', { turn: 1, reason: mode === 'aborted'
    ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'completed' } })
  await expect.poll(() => test.ctx.nativeReviews.get(review.id)?.phase).toBe(mode === 'aborted' ? 'cancelled' : 'failed')
  expect(test.ctx.nativeReviews.get(review.id)?.pendingRecovery).toBeNull()
  expect(test.continuations).toEqual([])
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

it.each(['queued', 'removed', 'consumed'] as const)('reconciles a retained %s continuation without an extra recovery budget', async (delivery) => {
  const test = await fixture(true, 1, false, 1)
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('reviewer Agent missing')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await expect.poll(() => test.continuations.length).toBe(1)
  await test.plugin.dispose()
  const message = test.continuations[0]
  if (message === undefined) throw new Error('continuation missing')
  if (delivery !== 'queued') agent.inbox.remove(message.id)
  if (delivery === 'consumed') {
    agent.session.append('user/message', message, { surfaceOp: 'append' })
    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  }
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 1, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 1 })
  const restored = test.ctx.nativeReviews.get(review.id)
  expect(restored).toMatchObject({ continuationCount: 1, reviewerSessionId: review.reviewerSessionId,
    phase: delivery === 'queued' ? 'reviewing' : 'failed' })
  expect(agent.inbox.nextTurn).toHaveLength(delivery === 'queued' ? 1 : 0)
  expect(test.continuations).toHaveLength(delivery === 'queued' ? 2 : 1)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

it.each(['none', 'original', 'candidate'] as const)('reviews a candidate replacing its pinned input while protecting %s evidence', async (mutation) => {
  const test = await fixture()
  const original = await test.registry.createPage({ spaceId: test.space.id, kind: 'content', title: 'Original evidence',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Fixed source.' })
  await test.registry.reworkTask(test.task.page.id, 'owner')
  await test.registry.transitionTask(test.task.page.id, 'queued', 'owner')
  const next = await test.registry.startRun({ taskPageId: test.task.page.id, ownerPrincipalId: test.worker.id, actorId: 'owner',
    readablePageIds: [test.task.page.id, test.output.page.id, original.page.id], toolPreset: 'workspace-write' })
  const candidate = await test.registry.appendRevision(test.output.page.id, test.output.revision.id, { text: 'Revised candidate.' })
  await test.registry.registerRunArtifacts(next.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
    revisionId: candidate.id, version: candidate.id, evidence: 'Exact revised report.' }])
  await test.registry.submitRun(next.run.id, null, 'Candidate ready')
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  expect(test.ctx.nativeReviews.readRevision(review.reviewerSessionId, test.output.page.id).id).toBe(candidate.id)
  expect(test.ctx.nativeReviews.readRevision(review.reviewerSessionId, test.output.page.id, test.output.revision.id).id)
    .toBe(test.output.revision.id)
  if (mutation === 'original') await test.registry.appendRevision(original.page.id, original.revision.id, { text: 'Changed source.' })
  if (mutation === 'candidate') await test.registry.appendRevision(test.output.page.id, candidate.id, { text: 'Changed candidate.' })
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  expect(test.registry.snapshot(test.space.id).acceptances).toHaveLength(1)
})

it('allows a fresh source attempt after the prior source exhausted its review admission budget', async () => {
  const test = await fixture(true, 1)
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  await test.ctx.nativeReviews.cancel(first.id, () => {})
  await expect(test.ctx.nativeReviews.request({ ...test.request, requestId: 'same-source-second-review' }, () => {}))
    .rejects.toThrow('review limit')
  await test.registry.reworkTask(test.task.page.id, 'owner')
  await test.registry.transitionTask(test.task.page.id, 'queued', 'owner')
  const next = await test.registry.startRun({ taskPageId: test.task.page.id, ownerPrincipalId: test.worker.id, actorId: 'owner',
    readablePageIds: [test.task.page.id], toolPreset: 'workspace-write' })
  await test.registry.registerRunArtifacts(next.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
    revisionId: test.output.revision.id, version: test.output.revision.id, evidence: 'New explicit attempt evidence.' }])
  await test.registry.submitRun(next.run.id, null, 'Fresh submission')
  const review = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'fresh-source-review' }, () => {})
  expect(review.sourceRunId).toBe(next.run.id)
  expect(test.ctx.nativeReviews.list(test.task.page.id)).toHaveLength(2)
})


it('freezes submitted project inputs across pre-admission and in-review working edits', async () => {
  const test = await fixture(true, 4, false, 0, true)
  const original = test.started.run.inputPins.find(input => input.pageId === test.project.projectId)
  if (original === undefined) throw new Error('Original project pin missing')
  const working = await test.registry.appendRevision(test.project.projectId, original.revisionId, { text: 'Progress changed.' })
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  expect(review.currentInputPins).toContainEqual(expect.objectContaining({ pageId: original.pageId, revisionId: original.revisionId }))
  expect(test.ctx.nativeReviews.readRevision(review.reviewerSessionId, original.pageId).id).toBe(original.revisionId)
  await test.registry.appendRevision(test.project.projectId, working.id, { text: 'More progress.' })
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  expect(test.registry.getRun(test.started.run.id).inputPins).toEqual(test.started.run.inputPins)
  expect(test.registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)?.currentAcceptance)
    .toEqual({ current: true, reason: null })
})

it('restores an older receipt without silently adding current admission input pins', async () => {
  const test = await fixture(true, 4, false, 0, true)
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  await test.plugin.dispose()
  const storage = await test.ctx.storageDomain.open(Domain.defineDomain({ name: 'native_reviews', version: 1,
    tables: { requests: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  const { currentInputPins: _baseline, candidateId: _candidate, ...legacy } = review
  try { await storage.table('requests').put(review.id, legacy) } finally { await storage.close() }
  const project = test.registry.getPage(test.project.projectId)
  if (project === undefined) throw new Error('project missing')
  await test.registry.appendRevision(project.id, project.headRevisionId, { text: 'Changed project status after old review.' })
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0 })
  expect(test.ctx.nativeReviews.get(review.id)?.currentInputPins).toBeNull()
  await expect(test.decide(review.id, review.reviewerSessionId, 'approve')).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('keeps fixed-revision authorizers from reading or inferring an inaccessible current input head', async () => {
  const test = await fixture(true, 4, false, 0, true)
  const source = await test.registry.createPage({ spaceId: test.space.id, kind: 'content', title: 'Pinned source',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Permitted original source.' })
  await test.registry.reworkTask(test.task.page.id, 'owner')
  await test.registry.transitionTask(test.task.page.id, 'queued', 'owner')
  const run = await test.registry.startRun({ taskPageId: test.task.page.id, ownerPrincipalId: test.worker.id, actorId: 'owner',
    readablePageIds: [test.task.page.id, test.project.projectId, source.page.id], toolPreset: 'workspace-write' })
  await test.registry.registerRunArtifacts(run.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
    revisionId: test.output.revision.id, version: test.output.revision.id, evidence: 'Candidate can be checked against the pinned source.' }])
  await test.registry.submitRun(run.run.id, null, 'Candidate ready')
  const hidden = await test.registry.appendRevision(source.page.id, source.revision.id, { text: 'Private successor must remain hidden.' })
  await test.registry.setMember(test.space.id, 'limited-authorizer', 'guest')
  for (const [pageId, actions, pinRevisionId] of [
    [test.task.page.id, ['read', 'write'], null], [test.project.projectId, ['read'], null],
    [test.reviewer.pageId, ['read', 'comment'], null], [test.output.page.id, ['read'], null],
    [source.page.id, ['read'], source.revision.id],
  ] as const) {
    const grant = { pageId, granteePrincipalId: 'limited-authorizer', actions, pinRevisionId, expiresAt: null, actorId: 'owner' }
    const previewId = await test.registry.share({ ...grant, previewId: null })
    await test.registry.share({ ...grant, previewId })
  }
  const review = await test.ctx.nativeReviews.request({ ...test.request, authorizer: 'limited-authorizer' }, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  expect(review.currentInputPins).toContainEqual(expect.objectContaining({ pageId: source.page.id, revisionId: source.revision.id }))
  expect(review.pins.some(input => input.revisionId === hidden.id)).toBe(false)
  expect(test.prompts[0]?.text).not.toContain(hidden.id)
  expect(test.ctx.nativeReviews.readRevision(review.reviewerSessionId, source.page.id).id).toBe(source.revision.id)
  const reviewerSessionId = review.reviewerSessionId
  expect(() => test.ctx.nativeReviews.readRevision(reviewerSessionId, source.page.id, hidden.id))
    .toThrow('outside this independent review')
  const page = test.registry.getPage(test.task.page.id)
  if (page === undefined) throw new Error('task missing')
  await test.ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve', criterionResults: passedCriteria(review),
    expectedRevision: nativeTaskRevision(page, test.registry.snapshot(test.space.id, 'limited-authorizer')),
    comment: 'Verified against the exact permitted source and current criteria.', findings: [], requestId: 'limited-approval' },
  new AbortController().signal)
  expect(test.registry.snapshot(test.space.id).acceptances).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)?.currentAcceptance)
    .toEqual({ current: true, reason: null })
})


it.each(['original', 'admission'] as const)('refuses a changed retained %s revision digest even when its identity is unchanged', async (target) => {
  const test = await fixture(true, 4, false, 0, true)
  const original = test.started.run.inputPins.find(input => input.pageId === test.project.projectId)
  if (original === undefined) throw new Error('original project pin missing')
  await test.registry.appendRevision(original.pageId, original.revisionId, { text: 'Admission context.' })
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('reviewer Session missing')
  const selected = target === 'original' ? original.revisionId
    : review.pins.find(pin => pin.pageId === test.reviewer.pageId)?.revisionId
  if (selected === undefined) throw new Error('Admitted context pin missing')
  const resolve = test.registry.resolveReadableRevision.bind(test.registry)
  const corruption = vi.spyOn(test.registry, 'resolveReadableRevision').mockImplementation((...args) => {
    const revision = resolve(...args)
    return revision?.id === selected ? { ...revision, text: 'Unexpected modified retained body.' } : revision
  })
  try {
    await expect(test.decide(review.id, review.reviewerSessionId, 'approve')).rejects.toMatchObject({ code: 'page/revision-conflict' })
    expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  } finally { corruption.mockRestore() }
})

it.each([false, true])('pins accepted prerequisite evidence and refuses a reopened source before launch (reopened=%s)', async (reopened) => {
  const test = await projectFixture(false, 3)
  const { registry, ctx, project, worker, task, space, output, decide, start, launches } = test
  const dependent = await registry.createPage({ spaceId: space.id, parentId: project.projectId, kind: 'task',
    title: 'Explain the independently accepted result', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await registry.saveTask(dependent.page.id, 1, { objective: 'Explain the accepted upstream report.',
    acceptanceCriteria: 'Cite the actual upstream acceptance and exact accepted output.', expectedOutputs: ['Explanation'] })
  await registry.updatePage(dependent.page.id, { assigneeAgentId: worker.id })
  await registry.relateTask({ taskPageId: dependent.page.id, actorId: 'owner', requestId: 'dependent-task', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId, dependencies: [{ taskId: task.page.id, requires: 'accepted' }] })
  const scope = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', aiMemberId: null, runId: null,
    sessionId: null, readablePageIds: [project.projectId, task.page.id, dependent.page.id,
      worker.pageId, test.reviewer.pageId, test.delivery.pageId, output.page.id],
    writablePageIds: [project.projectId, task.page.id, dependent.page.id, output.page.id], searchRootIds: [project.projectId],
    includeChildren: false, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const entering = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>()
  const launch = registry.startRun.bind(registry)
  vi.spyOn(registry, 'startRun').mockImplementation(async (...args) => {
    if (reopened && args[0].taskPageId === dependent.page.id) { entering.resolve(true); await release.promise }
    return launch(...args)
  })
  const projectRun = await start(test.reviewer.id, scope.id)
  try {
    await expect.poll(() => ctx.nativeReviews.list(task.page.id)[0]?.phase).toBe('reviewing')
    expect(launches).toEqual([])
    const review = ctx.nativeReviews.list(task.page.id)[0]
    if (review?.reviewerSessionId == null) throw new Error('prerequisite independent reviewer missing')
    await decide(review.id, review.reviewerSessionId, 'approve')
    if (reopened) {
      await entering.promise
      await registry.reopenTask(task.page.id, 'The accepted source must be revised.', 'owner')
    }
  } finally { release.resolve(true) }
  if (reopened) {
    await expect.poll(() => ctx.nativeProjectRuns.get(projectRun.id).phase).toBe('blocked')
    expect(launches).toEqual([])
    expect(registry.snapshot(space.id).runs.some(item => item.taskPageId === dependent.page.id)).toBe(false)
    return
  }
  await expect.poll(() => launches.includes(dependent.page.id)).toBe(true)
  const run = registry.snapshot(space.id).runs.find(item => item.taskPageId === dependent.page.id)
  if (run === undefined) throw new Error('dependent worker was not launched')
  const accepted = registry.snapshot(space.id).taskMeta.find(item => item.pageId === task.page.id)
  expect(accepted?.acceptedRunId).toBe(test.started.run.id)
  const upstream = registry.getPage(task.page.id)
  if (upstream === undefined) throw new Error('prerequisite task disappeared')
  expect(run.inputPins).toContainEqual({ pageId: task.page.id, revisionId: upstream.headRevisionId, anchor: null })
  expect(run.inputPins).toContainEqual({ pageId: output.page.id, revisionId: output.revision.id, anchor: null })
  const work = registry.getRunWorkSet(run.id)
  expect(() => { registry.assertWorkSetPage(work.id, task.page.id, 'read') }).not.toThrow()
  expect(registry.resolveWorkSetRevision(work.id, output.page.id)?.id).toBe(output.revision.id)
  expect(() => { registry.assertWorkSetPage(work.id, project.projectId, 'read') }).toThrow()
  expect(registry.getRun(test.started.run.id).artifacts).toHaveLength(1)
  expect(ctx.nativeProjectRuns.get(projectRun.id).phase).not.toBe('completed')
})

it.each(['allowed', 'scope_denied', 'before_after'] as const)('retains original verification sources without broadening scope (%s)', async (mode) => {
  const test = await projectFixture(true)
  const { registry, ctx, project, task, space, worker, output } = test
  const raw = await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Original measurements',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Original measurements: 8 ms, 12 ms, 16 ms.' })
  await registry.reworkTask(task.page.id, 'owner')
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const original = mode === 'before_after' ? output : raw
  const source = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: worker.id, actorId: 'owner',
    readablePageIds: [task.page.id, original.page.id], toolPreset: 'workspace-write' })
  const unrelated = mode === 'before_after'
    ? await registry.appendRevision(output.page.id, output.revision.id, { text: 'Unselected intermediate revision.' }) : null
  const candidate = mode === 'before_after'
    ? await registry.appendRevision(output.page.id, unrelated?.id ?? output.revision.id, { text: 'A revised accepted output.' }) : output.revision
  await registry.registerRunArtifacts(source.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: candidate.id, version: candidate.id, evidence: 'Checked exact original measurements.' }])
  await registry.submitRun(source.run.id, null, 'Checked source ready for independent review.')
  await registry.appendRevision(task.page.id, task.revision.id, { text: 'Producer progress; the task agreement is unchanged.' })
  const scope = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', aiMemberId: null, runId: null,
    sessionId: null, readablePageIds: [project.projectId, task.page.id, worker.pageId, test.reviewer.pageId,
      test.delivery.pageId, output.page.id, ...(mode === 'scope_denied' ? [] : [raw.page.id])],
    writablePageIds: [project.projectId, task.page.id, output.page.id], searchRootIds: [project.projectId],
    includeChildren: false, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  await registry.addReference({ fromPageId: task.page.id, fromSpaceId: space.id, toPageId: original.page.id,
    toSpaceId: space.id, kind: 'input', pin: original.revision.id, anchor: null, createdBy: 'owner' })
  if (mode === 'scope_denied') {
    await expect(test.start(test.reviewer.id, scope.id)).rejects.toMatchObject({ code: 'page/forbidden' })
    expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toEqual([])
    return
  }
  const projectRun = await test.start(test.reviewer.id, scope.id)
  await expect.poll(() => ctx.nativeReviews.list(task.page.id)[0]?.phase).toBe('reviewing')
  const review = ctx.nativeReviews.list(task.page.id)[0]
  if (review?.reviewerSessionId == null) throw new Error('source reviewer missing')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  await vi.waitFor(() => {
    const state = ctx.nativeProjectRuns.get(projectRun.id)
    expect(state.reason).toBeNull()
    expect(state.milestoneTasks['verified']).toBeDefined()
  })
  const stageId = ctx.nativeProjectRuns.get(projectRun.id).milestoneTasks['verified']
  if (stageId === undefined) throw new Error('stage missing')
  await expect.poll(() => registry.snapshot(space.id).runs.find(run => run.taskPageId === stageId)?.phase).toBe('running')
  const stage = registry.snapshot(space.id).runs.find(run => run.taskPageId === stageId)
  if (stage === undefined) throw new Error('stage run missing')
  expect(stage.inputPins).toContainEqual({ pageId: original.page.id, revisionId: original.revision.id, anchor: null })
  expect(stage.inputPins).not.toContainEqual({ pageId: task.page.id, revisionId: task.revision.id, anchor: null })
  const stageScope = registry.getRunWorkSet(stage.id).id
  expect(registry.resolveWorkSetRevision(stageScope, original.page.id, original.revision.id)?.text).toBe(original.revision.text)
  if (mode === 'before_after') {
    expect(stage.inputPins).toContainEqual({ pageId: output.page.id, revisionId: candidate.id, anchor: null })
    expect(registry.resolveWorkSetRevision(stageScope, output.page.id)?.id).toBe(candidate.id)
    expect(registry.resolveWorkSetRevision(stageScope, output.page.id, candidate.id)?.text).toBe(candidate.text)
    if (unrelated === null) throw new Error('intermediate revision missing')
    expect(registry.resolveWorkSetRevision(stageScope, output.page.id, unrelated.id)).toBeUndefined()
  }
  const stagePage = registry.getPage(stageId)
  if (stagePage === undefined) throw new Error('stage page missing')
  expect(registry.resolveReadableRevision(stageId, 'owner', stagePage.headRevisionId)?.text).toContain(original.revision.id)
  const report = await canonicalCaseReport(registry, stageId, 'Checked exact original measurement source and accepted candidate.')
  await registry.registerRunArtifacts(stage.id, 'owner', [{ kind: 'page', pageId: report.page.id,
    revisionId: report.revision.id, version: report.revision.id, evidence: 'Independently reproducible source comparison.' }])
  await registry.submitRun(stage.id, null, 'Original evidence compared.')
  await expect.poll(() => ctx.nativeReviews.list(stageId)[0]?.phase).toBe('reviewing')
  const stageReview = ctx.nativeReviews.list(stageId)[0]
  if (stageReview?.reviewerSessionId == null) throw new Error('stage reviewer missing')
  const reviewerSessionId = stageReview.reviewerSessionId
  expect(ctx.nativeReviews.readRevision(reviewerSessionId, original.page.id, original.revision.id).text)
    .toBe(original.revision.text)
  if (mode === 'before_after') {
    expect(ctx.nativeReviews.readRevision(reviewerSessionId, output.page.id, candidate.id).text).toBe(candidate.text)
    if (unrelated === null) throw new Error('intermediate revision missing')
    expect(() => ctx.nativeReviews.readRevision(reviewerSessionId, output.page.id, unrelated.id)).toThrow()
  }
}, projectReviewTimeout)

it('deduplicates changing project context across accepted tasks while retaining their shared exact original source', async () => {
  const test = await projectFixture(true, 4)
  const { registry, ctx, space, project, task, worker, output } = test
  const raw = await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Shared original source',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Measured values: 8 ms, 12 ms, 16 ms.' })
  const projectPage = registry.getPage(project.projectId)
  if (projectPage === undefined) throw new Error('project missing')
  await registry.reworkTask(task.page.id, 'owner')
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const first = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: worker.id, actorId: 'owner',
    readablePageIds: [task.page.id, raw.page.id, project.projectId], toolPreset: 'workspace-write' })
  await registry.registerRunArtifacts(first.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: output.revision.id, evidence: 'Checked shared exact original source.' }])
  await registry.submitRun(first.run.id, null, 'First source ready.')
  const context = await registry.appendRevision(project.projectId, projectPage.headRevisionId, { text: 'Progress: first task submitted.' })
  const second = await registry.createPage({ spaceId: space.id, parentId: project.projectId, kind: 'task', title: 'Second independent report',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await registry.saveTask(second.page.id, 1, { objective: 'Check the shared source.', acceptanceCriteria: 'Exact source and units retained.',
    expectedOutputs: ['Second report'] })
  await registry.updatePage(second.page.id, { assigneeAgentId: worker.id })
  await registry.relateTask({ taskPageId: second.page.id, actorId: 'owner', requestId: 'second-context-source', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId })
  await registry.transitionTask(second.page.id, 'queued', 'owner')
  const secondRun = await registry.startRun({ taskPageId: second.page.id, ownerPrincipalId: worker.id, actorId: 'owner',
    readablePageIds: [second.page.id, raw.page.id, project.projectId], toolPreset: 'workspace-write' })
  const report = await registry.createPage({ spaceId: space.id, parentId: second.page.id, kind: 'content', title: 'Second checked report',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The original source independently checks out.' })
  await registry.registerRunArtifacts(secondRun.run.id, 'owner', [{ kind: 'page', pageId: report.page.id,
    revisionId: report.revision.id, version: report.revision.id, evidence: 'Compared shared original source.' }])
  await registry.submitRun(secondRun.run.id, null, 'Second source ready.')
  for (const [taskId, revision] of [[task.page.id, projectPage.headRevisionId], [second.page.id, context.id]] as const) {
    await registry.addReference({ fromPageId: taskId, fromSpaceId: space.id, toPageId: raw.page.id, toSpaceId: space.id,
      kind: 'input', pin: raw.revision.id, anchor: null, createdBy: 'owner' })
    await registry.addReference({ fromPageId: taskId, fromSpaceId: space.id, toPageId: project.projectId, toSpaceId: space.id,
      kind: 'input', pin: revision, anchor: null, createdBy: 'owner' })
  }
  const active = registry.structuredPlan(project.projectId, 'owner')
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'create_draft',
    expectedRevision: active.revision, requestId: 'map-both-context-tasks', plan: structuredPlan.parse({ goal: 'Verify both reports.',
      phases: [{ id: 'deliver', title: 'Deliver', taskIds: [task.page.id, second.page.id] }],
      milestones: [{ id: 'verified', title: 'Verify shared source', phaseId: 'deliver', acceptance: ['Both reports cite the exact original source.'] }],
      acceptanceRules: ['Original source and current reports all verified.'] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'activate', expectedRevision: draft.revision,
    requestId: 'activate-both-context-tasks' })
  const scope = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', aiMemberId: null, runId: null, sessionId: null,
    readablePageIds: [project.projectId, task.page.id, second.page.id, worker.pageId, test.reviewer.pageId,
      test.delivery.pageId, output.page.id, report.page.id, raw.page.id],
    writablePageIds: [project.projectId, task.page.id, second.page.id, output.page.id, report.page.id], searchRootIds: [project.projectId],
    includeChildren: false, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const projectRun = await test.start(test.reviewer.id, scope.id)
  for (const pageId of [task.page.id, second.page.id]) {
    await expect.poll(() => ctx.nativeReviews.list(pageId)[0]?.phase).toBe('reviewing')
    const review = ctx.nativeReviews.list(pageId)[0], page = registry.getPage(pageId)
    if (review?.reviewerSessionId == null || page === undefined) throw new Error('source reviewer missing')
    await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve', criterionResults: passedCriteria(review),
      expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), comment: 'Compared exact original source and updated context.',
      findings: [], requestId: `approve-context-${pageId}` }, new AbortController().signal)
  }
  await expect.poll(() => ctx.nativeProjectRuns.get(projectRun.id).milestoneTasks['verified']).toBeDefined()
  const stageId = ctx.nativeProjectRuns.get(projectRun.id).milestoneTasks['verified']
  await expect.poll(() => registry.snapshot(space.id).runs.find(run => run.taskPageId === stageId)?.phase).toBe('running')
  const stage = registry.snapshot(space.id).runs.find(run => run.taskPageId === stageId)
  expect(stage?.inputPins.filter(pin => pin.pageId === raw.page.id)).toEqual([
    { pageId: raw.page.id, revisionId: raw.revision.id, anchor: null },
  ])
  expect(stage?.inputPins.filter(pin => pin.pageId === project.projectId)).toEqual([
    { pageId: project.projectId, revisionId: context.id, anchor: null, role: 'project-context' },
  ])
}, projectReviewTimeout)

async function producerContinuationFixture(maxProducerContinuations = 1) {
  const test = await projectFixture(false, 2, maxProducerContinuations)
  const projectRun = await test.start()
  await expect.poll(() => test.ctx.nativeReviews.list(test.task.page.id)[0]?.phase).toBe('reviewing')
  const review = test.ctx.nativeReviews.list(test.task.page.id)[0]
  if (review?.reviewerSessionId == null) throw new Error('source reviewer missing')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  await expect.poll(() => test.ctx.nativeProjectRuns.get(projectRun.id).deliveryTaskId).not.toBeNull()
  const taskId = test.ctx.nativeProjectRuns.get(projectRun.id).deliveryTaskId
  await expect.poll(() => test.registry.snapshot(test.space.id).runs.find(run => run.taskPageId === taskId)?.phase).toBe('running')
  const run = test.registry.snapshot(test.space.id).runs.find(item => item.taskPageId === taskId)
  if (run?.sessionId == null) throw new Error('producer run missing')
  const agent = test.ctx.agents.get(SessionId(run.sessionId))
  if (agent === undefined) throw new Error('producer Session missing')
  return { ...test, projectRun, run, agent }
}

it('continues a truncated project producer once in the same Session and attempt without submitting or accepting it', async () => {
  const test = await producerContinuationFixture()
  const { ctx, run, agent, registry, space } = test
  expect(await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'max-tokens' })).toBe(true)
  const continuation = agent.inbox.nextTurn[0]
  if (continuation === undefined) throw new Error('producer continuation missing')
  expect(continuation.source.kind).toBe('native-context')
  expect(JSON.stringify(continuation.content)).toContain('same Session and attempt (1/1 continuations)')
  expect(await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'max-tokens' })).toBe(true)
  expect(agent.inbox.nextTurn).toHaveLength(1)
  expect(registry.getRun(run.id)).toMatchObject({ phase: 'running', attempt: 1, sessionId: run.sessionId, artifacts: [] })
  expect(registry.snapshot(space.id).acceptances).toHaveLength(1)
  agent.inbox.remove(continuation.id)
  agent.session.append('user/message', continuation, { surfaceOp: 'append' })
  await agentEvents(ctx, agent).waterfall('agent/request', { turn: 2, step: 0, signal: new AbortController().signal },
    () => Promise.resolve({ provider: 'fixture', model: 'model' }))
  expect(await ctx.nativeProjectRuns.continueProducerTurn(run.id, 2, { kind: 'max-tokens' })).toBe(true)
  expect(registry.getRun(run.id)).toMatchObject({ phase: 'failed', failure: { code: 'max-tokens' } })
  expect(registry.getRun(run.id).failure?.message).toContain('exhausted')
  expect(agent.inbox.nextTurn).toEqual([])
  expect(registry.snapshot(space.id).acceptances).toHaveLength(1)
})

it.each(['queue_failure', 'writable_head', 'permissions', 'project_policy', 'fixed_input', 'model'] as const)(
  'stops producer continuation on %s without granting or accepting work', async (mode) => {
    const test = await producerContinuationFixture()
    const { ctx, run, agent, registry, space } = test
    if (mode === 'queue_failure') agent.followup = () => { throw new Error('Producer Inbox admission failed') }
    await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'max-tokens' })
    if (mode !== 'queue_failure') {
      if (mode === 'writable_head') {
        const task = registry.getPage(run.taskPageId)
        if (task === undefined) throw new Error('producer task missing')
        await registry.appendRevision(task.id, task.headRevisionId, { text: 'Human progress edit while continuation was queued.' })
      } else if (mode === 'model') agent.options.model = 'changed-model'
      else if (mode === 'permissions') ctx.permissionPresets.set(agent.session, 'read-only')
      else if (mode === 'project_policy') await registry.updateSettings(space.id, space.settings.revision,
        { confirm: { ...space.settings.confirm, edit: 'confirm' } })
      else {
        const resolve = registry.resolveWorkSetRevision.bind(registry)
        vi.spyOn(registry, 'resolveWorkSetRevision').mockImplementation((workSetId, pageId, revision) =>
          workSetId === registry.getRunWorkSet(run.id).id ? undefined : resolve(workSetId, pageId, revision))
      }
      const continuation = agent.inbox.nextTurn[0]
      if (continuation === undefined) throw new Error('producer continuation missing')
      agent.inbox.remove(continuation.id)
      agent.session.append('user/message', continuation, { surfaceOp: 'append' })
      await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: 2, step: 0, signal: new AbortController().signal },
        () => Promise.resolve({ provider: 'fixture', model: 'model' }))).rejects.toThrow()
    }
    expect(registry.getRun(run.id)).toMatchObject({ phase: 'failed', failure: { code: 'max-tokens' } })
    expect(registry.snapshot(space.id).acceptances).toHaveLength(1)
  })

it('restores a queued producer continuation without allocating a second allowance or attempt', async () => {
  const test = await producerContinuationFixture()
  const { ctx, run, agent, registry } = test
  await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'max-tokens' })
  const original = agent.inbox.nextTurn[0]
  await test.projectPlugin.dispose()
  await ctx.plugin(NativeProjectRuns, { maxParallel: 1, maxAttemptsPerTask: 2, maxTasks: 2, maxProducerContinuations: 1 })
  expect(agent.inbox.nextTurn).toHaveLength(1)
  expect(agent.inbox.nextTurn[0]?.id).toBe(original?.id)
  expect(registry.getRun(run.id)).toMatchObject({ phase: 'running', attempt: 1, sessionId: run.sessionId })
  await ctx.nativeProjectRuns.continueProducerTurn(run.id, 2, { kind: 'max-tokens' })
  expect(registry.getRun(run.id)).toMatchObject({ phase: 'failed', failure: { code: 'max-tokens' } })
})

it('does not revive cancelled projects or recover a completed non-truncated producer response', async () => {
  const test = await producerContinuationFixture()
  const { ctx, run, agent } = test
  expect(await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'completed' })).toBe(false)
  const current = ctx.nativeProjectRuns.get(test.projectRun.id)
  await ctx.nativeProjectRuns.control(current.id, 'cancel', current.revision, () => {})
  expect(await ctx.nativeProjectRuns.continueProducerTurn(run.id, 2, { kind: 'max-tokens' })).toBe(false)
  expect(agent.inbox.nextTurn).toEqual([])
})

it.each(['removed', 'consumed'] as const)('fails a %s reserved producer continuation on restart without redelivery', async (mode) => {
  const test = await producerContinuationFixture()
  const { ctx, run, agent, registry } = test
  await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'max-tokens' })
  const original = agent.inbox.nextTurn[0]
  if (original === undefined) throw new Error('reserved producer continuation missing')
  agent.inbox.remove(original.id)
  if (mode === 'consumed') agent.session.append('user/message', original, { surfaceOp: 'append' })
  await test.projectPlugin.dispose()
  await ctx.plugin(NativeProjectRuns, { maxParallel: 1, maxAttemptsPerTask: 2, maxTasks: 2, maxProducerContinuations: 1 })
  await expect.poll(() => registry.getRun(run.id)).toMatchObject({ phase: 'failed', failure: { code: 'max-tokens' } })
  expect(agent.inbox.nextTurn).toEqual([])
  expect(test.continuations.filter(message => message.id === original.id)).toHaveLength(1)
})

it.each(['completed', 'max-tokens'] as const)('reconciles a consumed producer continuation ending with %s after a storage interruption', async (reason) => {
  const test = await producerContinuationFixture()
  const { ctx, run, agent, registry } = test
  await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'max-tokens' })
  const original = agent.inbox.nextTurn[0]
  if (original === undefined) throw new Error('reserved producer continuation missing')
  await test.projectPlugin.dispose()
  agent.inbox.remove(original.id)
  agent.session.append('user/message', original, { surfaceOp: 'append' })
  agent.session.append('turn/end', { turn: 2, reason: { kind: reason } })
  await ctx.plugin(NativeProjectRuns, { maxParallel: 1, maxAttemptsPerTask: 2, maxTasks: 2, maxProducerContinuations: 1 })
  await expect.poll(() => registry.getRun(run.id)).toMatchObject({ phase: 'failed', failure: { code: 'max-tokens' } })
  expect(agent.inbox.nextTurn).toEqual([])
  expect(test.continuations.filter(message => message.id === original.id)).toHaveLength(1)
})

it('leaves automatic producer continuation disabled when its configured allowance is zero', async () => {
  const test = await producerContinuationFixture(0)
  expect(await test.ctx.nativeProjectRuns.continueProducerTurn(test.run.id, 1, { kind: 'max-tokens' })).toBe(false)
  expect(test.agent.inbox.nextTurn).toEqual([])
  expect(test.registry.getRun(test.run.id)).toMatchObject({ phase: 'running', attempt: 1 })
})

it('keeps a live consumed producer continuation running across service reload without another delivery', async () => {
  const test = await producerContinuationFixture()
  const { ctx, run, agent, registry } = test
  await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'max-tokens' })
  const message = agent.inbox.nextTurn[0]
  if (message === undefined) throw new Error('reserved producer continuation missing')
  agent.inbox.remove(message.id)
  agent.session.append('user/message', message, { surfaceOp: 'append' })
  await agentEvents(ctx, agent).waterfall('agent/request', { turn: 2, step: 0, signal: new AbortController().signal },
    () => Promise.resolve({ provider: 'fixture', model: 'model' }))
  Object.defineProperty(agent, 'status', { value: 'running', configurable: true })
  await test.projectPlugin.dispose()
  await ctx.plugin(NativeProjectRuns, { maxParallel: 1, maxAttemptsPerTask: 2, maxTasks: 2, maxProducerContinuations: 1 })
  expect(registry.getRun(run.id)).toMatchObject({ phase: 'running', attempt: 1, sessionId: run.sessionId })
  expect(agent.inbox.nextTurn).toEqual([])
  expect(test.continuations.filter(continuation => continuation.id === message.id)).toHaveLength(1)
})

it('ends producer recovery ownership after native submission and permits the final summary request', async () => {
  const test = await producerContinuationFixture()
  const { ctx, run, agent, registry, space } = test
  await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'max-tokens' })
  const message = agent.inbox.nextTurn[0]
  if (message === undefined) throw new Error('reserved producer continuation missing')
  agent.session.append('turn/start', { turn: 2 })
  agent.inbox.remove(message.id)
  await agentEvents(ctx, agent).waterfall('agent/pre-step', { messages: [message], turn: 2, step: 0,
    signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: [message] }))
  await agentEvents(ctx, agent).waterfall('agent/request', { turn: 2, step: 0, signal: new AbortController().signal },
    () => Promise.resolve({ provider: 'fixture', model: 'model' }))
  agent.session.append('user/message', message, { surfaceOp: 'append' })
  const output = await canonicalCaseReport(registry, run.taskPageId, 'The independently verifiable final report.')
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: output.revision.id, evidence: 'Original exact evidence checked.' }])
  await registry.submitRun(run.id, null, 'Submitted after bounded continuation.')
  await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: 2, step: 1, signal: new AbortController().signal },
    () => Promise.resolve({ provider: 'fixture', model: 'model' }))).resolves.toEqual({ provider: 'fixture', model: 'model' })
  expect(registry.getRun(run.id)).toMatchObject({ phase: 'submitted', failure: null, attempt: 1, sessionId: run.sessionId })
  expect(registry.snapshot(space.id).acceptances).toHaveLength(1)
  expect(ctx.nativeReviews.list(run.taskPageId).some(review => review.phase === 'approved')).toBe(false)
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
})

it.each(['unclaimed', 'rewritten', 'dropped', 'stale_turn'] as const)(
  'rejects a %s producer delivery before a model request', async (mode) => {
    const test = await producerContinuationFixture()
    const { ctx, run, agent, registry } = test
    await ctx.nativeProjectRuns.continueProducerTurn(run.id, 1, { kind: 'max-tokens' })
    const message = agent.inbox.nextTurn[0]
    if (message === undefined) throw new Error('reserved producer continuation missing')
    agent.session.append('turn/start', { turn: 2 })
    agent.inbox.remove(message.id)
    if (mode === 'rewritten' || mode === 'dropped') {
      const rewritten: UserMessage = { ...message, content: [{ type: 'text', text: 'Changed reservation contents.' }] }
      await expect(agentEvents(ctx, agent).waterfall('agent/pre-step', { messages: [message], turn: 2, step: 0,
        signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: mode === 'dropped' ? [] : [rewritten] })))
        .rejects.toThrow('exact retained continuation input')
    } else {
      if (mode === 'stale_turn') await agentEvents(ctx, agent).waterfall('agent/pre-step', { messages: [message], turn: 2, step: 0,
        signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: [message] }))
      await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: mode === 'stale_turn' ? 3 : 2, step: 0,
        signal: new AbortController().signal }, () => Promise.resolve({ provider: 'fixture', model: 'model' })))
        .rejects.toThrow('exact claimed or logged input reservation')
    }
    expect(registry.getRun(run.id)).toMatchObject({ phase: 'failed', failure: { code: 'max-tokens' } })
    expect(registry.snapshot(test.space.id).acceptances).toHaveLength(1)
  })

it('presents criterion-driven verification and read-only independent checks in native task and reviewer prompts', async () => {
  const test = await projectFixture(true)
  const { ctx, registry, space, task } = test
  const projectRun = await test.start()
  await expect.poll(() => ctx.nativeReviews.list(task.page.id)[0]?.phase).toBe('reviewing')
  const review = ctx.nativeReviews.list(task.page.id)[0]
  if (review?.reviewerSessionId == null) throw new Error('source reviewer missing')
  const reviewPrompt = test.prompts.find(item => item.sessionId === review.reviewerSessionId)?.text
  if (reviewPrompt === undefined) throw new Error('admitted reviewer prompt missing')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  await expect.poll(() => ctx.nativeProjectRuns.get(projectRun.id).milestoneTasks['verified']).toBeDefined()
  const taskId = ctx.nativeProjectRuns.get(projectRun.id).milestoneTasks['verified']
  const page = taskId === undefined ? undefined : registry.getPage(taskId)
  if (page === undefined) throw new Error('verification task missing')
  const body = registry.resolveReadableRevision(page.id, 'owner', page.headRevisionId)?.text
  if (body == null) throw new Error('verification task instruction missing')
  expect(body).toContain('Read each exact source revision')
  expect({ producer: body.slice(body.indexOf('Read each exact source revision')),
    reviewer: reviewPrompt.split('Verification method: ')[1]?.split(' Read canti_task_query get')[0] }).toMatchSnapshot()
  expect(registry.snapshot(space.id).acceptances).toHaveLength(1)
})

async function acceptedProjectContext(legacyFlag = false, explicitProjectSource = false) {
  const test = await fixture()
  await test.registry.reworkTask(test.task.page.id, 'owner')
  await test.registry.transitionTask(test.task.page.id, 'queued', 'owner')
  const source = await test.registry.createPage({ spaceId: test.space.id, kind: 'content', title: 'Independent source',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Original source calculation.' })
  const projectPage = test.registry.getPage(test.project.projectId)
  if (projectPage === undefined) throw new Error('Project missing')
  const next = await test.registry.startRun({ taskPageId: test.task.page.id, ownerPrincipalId: test.worker.id, actorId: 'owner',
    executionResource: { projectId: projectPage.id, bindingId: projectPage.id, mountId: null, workspaceId: null },
    readablePageIds: [test.task.page.id, projectPage.id, source.page.id, test.output.page.id], toolPreset: 'workspace-write',
    ...(explicitProjectSource ? { inputRevisionIds: [{ pageId: projectPage.id, revisionId: projectPage.headRevisionId }] } : {}) })
  const candidate = await test.registry.appendRevision(test.output.page.id, test.output.revision.id, { text: 'Revised report calculation.' })
  await test.registry.registerRunArtifacts(next.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
    revisionId: candidate.id, version: 'revised', evidence: 'Independently checked revised output.' }])
  await test.registry.submitRun(next.run.id)
  const plan = structuredPlan.parse({ goal: 'Verify evidence', phases: [
    { id: 'research', title: 'Research', taskIds: [test.task.page.id], acceptance: ['Checked calculation'] },
    { id: 'closure', title: 'Closure', taskIds: [], acceptance: ['Other closure'] },
  ], milestones: [
    { id: 'research-complete', title: 'Research complete', phaseId: 'research', taskIds: [test.task.page.id], acceptance: ['Checked evidence'] },
    { id: 'closure-complete', title: 'Closure complete', phaseId: 'closure', acceptance: ['Other closure'] },
  ] })
  const draft = await test.registry.applyPlan({ ownerPageId: projectPage.id, actorId: 'owner', requestId: 'context-plan',
    expectedRevision: 0, action: 'create_draft', plan })
  await test.registry.applyPlan({ ownerPageId: projectPage.id, actorId: 'owner', requestId: 'activate-context-plan',
    expectedRevision: draft.revision, action: 'activate' })
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  const currentPlan = test.registry.structuredPlan(projectPage.id, 'owner')
  const updated = await test.registry.applyPlan({ ownerPageId: projectPage.id, actorId: 'owner', requestId: 'unrelated-closure-change',
    expectedRevision: currentPlan.revision, action: 'create_draft', plan: { ...plan,
      milestones: plan.milestones.map(item => item.id === 'closure-complete' ? { ...item, acceptance: ['Revised unrelated closure'] } : item) } })
  await test.registry.applyPlan({ ownerPageId: projectPage.id, actorId: 'owner', requestId: 'activate-unrelated-closure',
    expectedRevision: updated.revision, action: 'activate' })
  await test.registry.appendRevision(projectPage.id, projectPage.headRevisionId, { text: 'Research accepted; closure remains pending.' })
  if (legacyFlag) {
    await test.plugin.dispose()
    await test.registryPlugin.dispose()
    const store = await test.ctx.storageDomain.open(spaceDomainSpec)
    const metadata = store.table('task_meta').get(test.task.page.id)
    const run = store.table('runs').get(next.run.id)
    if (metadata === undefined || run === undefined) throw new Error('Legacy accepted evidence missing')
    await store.table('task_meta').put(test.task.page.id, { ...metadata, recheckRequired: true })
    await store.table('runs').put(next.run.id, { ...run, inputPins: run.inputPins.map(({ role: _role, ...pin }) => pin) })
    await store.close()
    await test.ctx.plugin(SpaceRegistry)
    await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
      runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000,
      maxReviewDecisionContinuations: 0 })
  }
  return { test, registry: test.ctx.spaceRegistry, source, next, review }
}

it('preserves accepted evidence when only its bound project context and unrelated milestone change', async () => {
  const { test, registry } = await acceptedProjectContext()
  expect(registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id))
    .toMatchObject({ recheckRequired: false, currentAcceptance: { current: true, reason: null } })
  expect(test.prompts).toHaveLength(1)
})

it('derives legacy accepted evidence from its approved current baseline without clearing its flag or requesting another review', async () => {
  const { test, registry } = await acceptedProjectContext(true)
  const snapshots = vi.spyOn(registry, 'snapshot')
  const snapshot = registry.snapshot(test.space.id)
  expect(snapshots).toHaveBeenCalledTimes(1)
  expect(snapshot.taskMeta.find(item => item.pageId === test.task.page.id))
    .toMatchObject({ recheckRequired: true, currentAcceptance: { current: true, reason: null } })
  expect(snapshot.acceptances).toHaveLength(1)
  expect(teamTasks(snapshot, new Date().toISOString()).find(item => item.id === test.task.page.id))
    .toMatchObject({ status: 'done', group: 'recentComplete', acceptanceReason: null })
  expect(test.prompts).toHaveLength(1)
})

it('keeps legacy accepted frozen source evidence when its working page advances', async () => {
  const { test, registry, source } = await acceptedProjectContext(true)
  await registry.appendRevision(source.page.id, source.revision.id, { text: 'Changed source calculation.' })
  expect(registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)?.currentAcceptance)
    .toEqual({ current: true, reason: null })
  expect(test.prompts).toHaveLength(1)
})

it('retains explicit selection of the bound project page as source evidence', async () => {
  const { test, registry, next } = await acceptedProjectContext(false, true)
  expect(registry.getRun(next.run.id).inputPins.find(pin => pin.pageId === test.project.projectId)?.role).toBe('source')
  expect(registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)?.currentAcceptance)
    .toEqual({ current: true, reason: null })
})

it('refuses project-context compatibility after the accepted task criteria change', async () => {
  const { test, registry } = await acceptedProjectContext(true)
  const meta = registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)
  if (meta === undefined) throw new Error('Agreement missing')
  await registry.saveTask(test.task.page.id, meta.revision, { acceptanceCriteria: 'New independent acceptance requirement' })
  expect(registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)?.currentAcceptance)
    .toEqual({ current: false, reason: 'recheck_required' })
})

it.each(['goal', 'global-rule', 'phase', 'milestone', 'mapping', 'dependency'] as const)
('invalidates accepted review evidence after a relevant formal plan %s change even without a stored recheck flag', async (change) => {
  const { test, registry } = await acceptedProjectContext()
  const state = registry.structuredPlan(test.project.projectId, 'owner')
  const active = state.versions.find(item => item.version === state.activeVersion)
  if (active === undefined) throw new Error('Active plan missing')
  const plan = structuredPlan.parse(active.plan)
  switch (change) {
    case 'goal': plan.goal = 'New acceptance goal'; break
    case 'global-rule': plan.acceptanceRules.push('New global acceptance rule'); break
    case 'phase': plan.phases[0]!.acceptance.push('New phase criterion'); break
    case 'milestone': plan.milestones[0]!.acceptance.push('New milestone criterion'); break
    case 'mapping': plan.phases[0]!.taskIds = []; plan.milestones[0]!.taskIds = []; break
    case 'dependency': plan.phases[0]!.dependsOn = ['closure']; break
  }
  const draft = await registry.applyPlan({ ownerPageId: test.project.projectId, actorId: 'owner', requestId: `relevant-${change}`,
    expectedRevision: state.revision, action: 'create_draft', plan })
  await registry.applyPlan({ ownerPageId: test.project.projectId, actorId: 'owner', requestId: `activate-relevant-${change}`,
    expectedRevision: draft.revision, action: 'activate' })
  expect(registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id))
    .toMatchObject({ recheckRequired: false, currentAcceptance: { current: false, reason: 'recheck_required' } })
  expect(test.prompts).toHaveLength(1)
})

it.each(['objective', 'acceptanceCriteria', 'expectedOutputs'] as const)
('marks the changed accepted task %s as needing new acceptance', async (field) => {
  const { test, registry } = await acceptedProjectContext()
  const meta = registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)
  if (meta === undefined) throw new Error('Accepted agreement missing')
  await registry.saveTask(test.task.page.id, meta.revision, { [field]: field === 'expectedOutputs' ? ['New required output'] : 'New requirement' })
  expect(registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id))
    .toMatchObject({ recheckRequired: true, currentAcceptance: { current: false, reason: 'recheck_required' } })
})


it('revalidates changed accepted output revisions without reopening or repeating the business attempt', async () => {
  const test = await fixture()
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  const originalRun = test.registry.getRun(test.started.run.id)
  const originalDecision = test.registry.getAcceptanceDecision(originalRun.id)
  const changed = await test.registry.appendRevision(test.output.page.id, test.output.revision.id,
    { text: 'Updated candidate with independently checkable calculations.' })
  const review = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'revalidate-updated-candidate',
    evidence: 'working', expectedCandidateId: test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')!.id,
    sourceRunId: originalRun.id }, () => {})
  expect(review).toMatchObject({ sourceRunId: originalRun.id, predecessorDecisionId: originalDecision?.id, phase: 'reviewing' })
  expect(review.artifacts).toContainEqual(expect.objectContaining({ pageId: test.output.page.id, revisionId: changed.id }))
  if (review.reviewerSessionId === null) throw new Error('Revalidation reviewer missing')
  expect(test.ctx.nativeReviews.readRevision(review.reviewerSessionId, test.output.page.id).id).toBe(changed.id)
  const reviewer = test.ctx.agents.get(review.reviewerSessionId)
  expect(test.ctx.get('sandboxPolicy')?.resolve({ session: reviewer!.session }).mode).toBe('read-only')
  expect(test.registry.getPage(test.task.page.id)?.status).toBe('done')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  expect(test.registry.getRun(originalRun.id)).toEqual(originalRun)
  const snapshot = test.registry.snapshot(test.space.id)
  expect(snapshot.runs).toHaveLength(1)
  expect(test.registry.getAcceptanceDecision(originalRun.id)).toMatchObject({ id: review.ruleId,
    previousAcceptanceId: originalDecision?.id, artifacts: [expect.objectContaining({ revisionId: changed.id })] })
  expect(snapshot.taskMeta.find(item => item.pageId === test.task.page.id)?.currentAcceptance).toEqual({ current: true, reason: null })
  expect(test.ctx.nativeReviews.get(first.id)?.artifacts).toEqual(first.artifacts)
  expect(test.prompts).toHaveLength(2)
})

it('keeps rejected revalidation findings without reopening a completed business task', async () => {
  const test = await fixture()
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  const original = test.registry.getRun(test.started.run.id)
  const review = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'revalidate-rejected', sourceRunId: original.id }, () => {})
  if (review.reviewerSessionId === null) throw new Error('Revalidation reviewer missing')
  await test.decide(review.id, review.reviewerSessionId, 'request_changes', [{ code: 'UNSUPPORTED', message: 'The source does not support the conclusion.' }])
  expect(test.ctx.nativeReviews.get(review.id)?.phase).toBe('changes_requested')
  expect(test.registry.getPage(test.task.page.id)?.status).toBe('done')
  expect(test.registry.getRun(original.id)).toEqual(original)
  expect(test.registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)?.currentAcceptance)
    .toMatchObject({ current: false })
})

it('recovers a completed reviewer turn whose settlement was interrupted before a reservation was retained', async () => {
  const test = await fixture(true, 4, false, 1)
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  const reviewer = test.ctx.agents.get(review.reviewerSessionId)
  if (reviewer === undefined) throw new Error('Reviewer Agent missing')
  await test.plugin.dispose()
  reviewer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
    reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 1 })
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'reviewing', continuationCount: 1,
    lastSettledTurn: 1, reviewerSessionId: review.reviewerSessionId })
  expect(test.continuations).toHaveLength(1)
  expect(test.prompts).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  expect(test.registry.getAcceptanceDecision(test.started.run.id)?.ruleId).toBe(review.ruleId)
})


it('approves only the retained revalidation candidate while later working edits remain separate', async () => {
  const test = await fixture()
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  const original = test.registry.getRun(test.started.run.id)
  const originalDecision = test.registry.getAcceptanceDecision(original.id)
  const second = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'revalidate-drift', sourceRunId: original.id }, () => {})
  if (second.reviewerSessionId === null) throw new Error('Revalidation reviewer missing')
  const changed = await test.registry.appendRevision(test.output.page.id, test.output.revision.id, { text: 'Output changed during review.' })
  expect(test.ctx.nativeReviews.readRevision(second.reviewerSessionId, test.output.page.id).id).not.toBe(changed.id)
  await test.decide(second.id, second.reviewerSessionId, 'approve')
  expect(test.registry.getRun(original.id)).toEqual(original)
  expect(test.registry.getAcceptanceDecision(original.id)).toMatchObject({ id: second.ruleId, previousAcceptanceId: originalDecision?.id })
  expect(test.registry.snapshot(test.space.id).runs).toHaveLength(1)
})

it('reconciles a committed revalidation after acknowledgment loss without creating another decision', async () => {
  const test = await fixture()
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  const second = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'revalidate-ack-loss',
    sourceRunId: test.started.run.id }, () => {})
  if (second.reviewerSessionId === null) throw new Error('Revalidation reviewer missing')
  const revalidate = test.registry.revalidateRunAcceptance.bind(test.registry)
  const lost = vi.spyOn(test.registry, 'revalidateRunAcceptance').mockImplementationOnce(async (...args) => {
    await revalidate(...args)
    throw new Error('revalidation acknowledgment lost')
  })
  try { await expect(test.decide(second.id, second.reviewerSessionId, 'approve')).rejects.toThrow('acknowledgment lost') }
  finally { lost.mockRestore() }
  await expect.poll(() => test.ctx.nativeReviews.get(second.id)?.phase).toBe('approved')
  const committed = test.registry.getAcceptanceDecision(test.started.run.id)
  await test.plugin.dispose()
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
    reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0 })
  expect(test.ctx.nativeReviews.get(second.id)).toMatchObject({ phase: 'approved', pendingDecision: null,
    failureCode: null, failureDetail: null, pendingRecovery: null, criterionResults: passedCriteria(second) })
  expect(test.registry.getAcceptanceDecision(test.started.run.id)).toEqual(committed)
  expect(test.registry.snapshot(test.space.id).runs).toHaveLength(1)
  expect(test.prompts).toHaveLength(2)
})

it.each(['unchanged', 'changed_criteria', 'explicit_reopen', 'approved_successor'] as const)
('repairs a unique historical native acceptance association without approving %s evidence again', async (mode) => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  const originalRun = test.registry.getRun(test.started.run.id)
  const originalDecision = test.registry.getAcceptanceDecision(originalRun.id)
  if (mode === 'approved_successor') {
    const successor = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'successor-before-association-loss',
      sourceRunId: originalRun.id }, () => {})
    if (successor.reviewerSessionId === null) throw new Error('Successor reviewer missing')
    await test.decide(successor.id, successor.reviewerSessionId, 'approve')
  }
  await test.plugin.dispose()
  await test.registryPlugin.dispose()
  const store = await test.ctx.storageDomain.open(spaceDomainSpec)
  const meta = store.table('task_meta').get(test.task.page.id)
  if (meta === undefined) throw new Error('Task agreement missing')
  await store.table('task_meta').put(test.task.page.id, { ...meta, acceptedRunId: null,
    acceptedDecisionId: undefined, acceptedAt: null, acceptedBy: null,
    ...(mode === 'changed_criteria' ? { acceptanceCriteria: 'A newly required independent criterion.', recheckRequired: true } : {}),
    ...(mode === 'explicit_reopen' ? { reopenReason: 'The owner explicitly reopened this task.' } : {}) })
  await store.close()
  await test.ctx.plugin(SpaceRegistry)
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
    reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0 })
  const registry = test.ctx.spaceRegistry
  const recovered = registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)
  expect(recovered?.acceptedRunId).toBe(mode === 'explicit_reopen' || mode === 'approved_successor' ? null : originalRun.id)
  expect(recovered?.currentAcceptance?.current).toBe(mode === 'unchanged')
  expect(registry.getRun(originalRun.id)).toEqual(originalRun)
  expect(registry.getAcceptanceDecision(originalRun.id)).toEqual(originalDecision)
  expect(test.ctx.nativeReviews.get(review.id)?.phase).toBe('approved')
  expect(test.prompts).toHaveLength(mode === 'approved_successor' ? 2 : 1)
})

it('does not restore an older legacy acceptance selector after a newer accepted attempt', async () => {
  const test = await fixture()
  const { ctx, registry, task, space, worker, output } = test
  const review = await ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Original reviewer missing')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  const original = registry.getRun(test.started.run.id)
  const originalDecision = registry.getAcceptanceDecision(original.id)
  expect(originalDecision).toMatchObject({ id: original.id, ruleId: review.ruleId })

  const reopened = await registry.reopenTask(task.page.id, 'The report needs a second pass.', 'owner')
  if (original.endedAt === null) throw new Error('The original accepted attempt did not end')
  const nextStart = new Date(Math.max(Date.parse(original.startedAt), Date.parse(original.endedAt),
    Date.parse(reopened.updatedAt)) + 1)
  let next: Awaited<ReturnType<typeof registry.startRun>>['run']
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(nextStart)
    next = (await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: worker.id, actorId: 'owner',
      readablePageIds: [task.page.id], toolPreset: 'workspace-write' })).run
  } finally { vi.useRealTimers() }
  expect(next).toMatchObject({ attempt: original.attempt + 1, startedAt: nextStart.toISOString() })
  const revision = await registry.appendRevision(output.page.id, output.revision.id, { text: 'A revised, independently checked report.' })
  await registry.registerRunArtifacts(next.id, 'owner', [{ kind: 'page', pageId: output.page.id, revisionId: revision.id,
    version: revision.id, evidence: 'Updated measurements were independently checked.' }])
  await registry.submitRun(next.id, null, 'The updated report is ready.')
  const nextDecision = await registry.acceptRun(next.id, 'owner', 'Checked the updated measurements.')
  const newest = registry.getRun(next.id)
  const agreement = registry.snapshot(space.id).taskMeta.find(item => item.pageId === task.page.id)
  if (agreement === undefined) throw new Error('Task agreement missing')
  await registry.saveTask(task.page.id, agreement.revision, { reopenReason: null })
  const candidate = registry.getTaskEvidenceCandidate(task.page.id, 'owner')
  expect(candidate).toMatchObject({ runId: next.id })

  await test.plugin.dispose()
  await test.registryPlugin.dispose()
  const store = await ctx.storageDomain.open(spaceDomainSpec)
  try {
    const meta = store.table('task_meta').get(task.page.id)
    if (meta === undefined) throw new Error('Task agreement missing')
    await store.table('task_meta').put(task.page.id, { ...meta, acceptedRunId: null,
      acceptedDecisionId: undefined, acceptedAt: null, acceptedBy: null })
  } finally { await store.close() }
  await ctx.plugin(SpaceRegistry)
  const restored = ctx.spaceRegistry
  const repair = vi.spyOn(restored, 'restoreAcceptanceAssociation')
  try {
    await ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
      runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
      reviewDecisionRetryMaxDelayMs: 30_000, maxReviewDecisionContinuations: 0 })
    expect(repair).toHaveBeenCalledExactlyOnceWith(original.id, {
      expectedRevision: original.revision, authorize: expect.any(Function) as () => void,
    })
    await expect(repair.mock.results[0]?.value).resolves.toBe(false)
  } finally { repair.mockRestore() }

  const snapshot = restored.snapshot(space.id)
  expect(snapshot.taskMeta.find(item => item.pageId === task.page.id)).toMatchObject({
    acceptedRunId: null, acceptedAt: null, acceptedBy: null, currentAcceptance: { current: false },
  })
  expect(snapshot.audits.some(audit => audit.action === 'acceptance-association-restored')).toBe(false)
  expect(restored.getPage(task.page.id)?.status).toBe('done')
  expect(restored.getRun(original.id)).toEqual(original)
  expect(restored.getRun(newest.id)).toEqual(newest)
  expect(restored.getAcceptanceDecision(original.id)).toEqual(originalDecision)
  expect(restored.getAcceptanceDecision(newest.id)).toEqual(nextDecision)
  expect(restored.getTaskEvidenceCandidate(task.page.id, 'owner')).toEqual(candidate)
  expect(ctx.nativeReviews.get(review.id)?.phase).toBe('approved')
  expect(test.prompts).toHaveLength(1)
})

it('renews the bounded independent review allowance only after the exact evidence version changes', async () => {
  const test = await fixture(true, 1)
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  await expect(test.ctx.nativeReviews.request({ ...test.request, requestId: 'same-accepted-version',
    sourceRunId: test.started.run.id }, () => {})).rejects.toThrow('limit is exhausted')
  const meta = test.registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)
  if (meta === undefined) throw new Error('Task agreement missing')
  await test.registry.saveTask(test.task.page.id, meta.revision, { acceptanceCriteria: 'A newly required independent criterion.' })
  const selected = test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')
  if (selected === undefined) throw new Error('Selected candidate missing')
  await test.registry.refreshTaskEvidenceDependencies(test.started.run.id, 'owner', { expectedCandidateId: selected.id })
  const review = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'new-accepted-version',
    sourceRunId: test.started.run.id }, () => {})
  expect(review.versionDigest).not.toBe(first.versionDigest)
  if (review.reviewerSessionId === null) throw new Error('Revalidation reviewer missing')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  expect(test.registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)?.currentAcceptance)
    .toEqual({ current: true, reason: null })
  expect(test.registry.snapshot(test.space.id).runs).toHaveLength(1)
})

it('preserves blocking review findings when successor acceptance fails before commit', async () => {
  const test = await fixture()
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  const rejected = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'revalidation-blocked',
    sourceRunId: test.started.run.id }, () => {})
  if (rejected.reviewerSessionId === null) throw new Error('Revalidation reviewer missing')
  const findings = [{ code: 'UNSUPPORTED', message: 'The conclusion requires independent source evidence.' }]
  await test.decide(rejected.id, rejected.reviewerSessionId, 'request_changes', findings)
  const retry = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'revalidation-commit-fails',
    sourceRunId: test.started.run.id }, () => {})
  if (retry.reviewerSessionId === null) throw new Error('Revalidation reviewer missing')
  const fail = vi.spyOn(test.registry, 'revalidateRunAcceptance').mockRejectedValueOnce(new Error('Acceptance storage unavailable'))
  try { await expect(test.decide(retry.id, retry.reviewerSessionId, 'approve')).rejects.toThrow('Acceptance storage unavailable') }
  finally { fail.mockRestore() }
  const meta = test.registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)
  expect(meta?.failedChecks).toEqual(findings)
  expect(meta?.currentAcceptance?.current).toBe(false)
  expect(test.registry.getAcceptanceDecision(test.started.run.id)?.ruleId).toBe(first.ruleId)
})

it('retains an unresolved pending decision across restart and blocks another review instead of discarding its outcome', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  const fail = vi.spyOn(test.registry, 'acceptRun').mockRejectedValueOnce(new Error('Acceptance outcome unavailable'))
  try { await expect(test.decide(review.id, review.reviewerSessionId, 'approve')).rejects.toThrow('Acceptance outcome unavailable') }
  finally { fail.mockRestore() }
  await test.plugin.dispose()
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
    reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0 })
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'failed', pendingDecision: { decision: 'approve' } })
  await expect(test.ctx.nativeReviews.request({ ...test.request, requestId: 'review-after-unknown-outcome' }, () => {}))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(test.prompts).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})


it('replays a lost native review acknowledgment after reload without another review or approval write', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The spy calls the original with its exact receiver.
  const put = SqliteKvUnit.prototype.putRecord
  let acknowledgmentAttempts = 0
  const lost = vi.spyOn(SqliteKvUnit.prototype, 'putRecord').mockImplementation(function (this: SqliteKvUnit, ...args) {
    if (args[0] === 'acceptance_event_acks' && ++acknowledgmentAttempts === 1) {
      return Promise.reject(new Error('Native review acknowledgment unavailable'))
    }
    return put.call(this, ...args)
  })
  try {
    await test.decide(review.id, review.reviewerSessionId, 'approve')
    await expect.poll(() => acknowledgmentAttempts).toBe(1)
    expect(test.ctx.nativeReviews.get(review.id)?.phase).toBe('approved')
    const acceptance = test.registry.getAcceptanceDecision(test.started.run.id)
    await test.plugin.dispose()
    await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
      runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
      reviewDecisionRetryMaxDelayMs: 30_000,
      maxReviewDecisionContinuations: 0 })
    await expect.poll(() => acknowledgmentAttempts).toBe(2)
    expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'approved', pendingDecision: null })
    expect(test.registry.getAcceptanceDecision(test.started.run.id)).toEqual(acceptance)
    expect(test.ctx.nativeReviews.list(test.task.page.id)).toHaveLength(1)
    expect(test.prompts).toHaveLength(1)
  } finally { lost.mockRestore() }
})

it('retains the logged cancellation cause when restoring an ended independent reviewer turn', async () => {
  const test = await fixture(true, 4, false, 1)
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('Reviewer Agent missing')
  await test.plugin.dispose()
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'Review permission was revoked.' } } })
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
    reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 1 })
  expect(test.ctx.sessionProjections.stateOf(agent.session, 'nativeReviewRecovery')?.end)
    .toMatchObject({ kind: 'aborted', cancelCause: { kind: 'hook', reason: 'Review permission was revoked.' } })
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'cancelled', continuationCount: 0, lastSettledTurn: 1 })
  expect(test.continuations).toHaveLength(0)
  expect(test.prompts).toHaveLength(1)
})


it('records independent revalidation findings without dispatching another producer', async () => {
  const test = await fixture(true, 4)
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  const original = test.registry.getRun(test.started.run.id)
  const firstDecision = test.registry.getAcceptanceDecision(original.id)
  const review = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'revalidation-without-business-rework',
    sourceRunId: original.id }, () => {})
  if (review.reviewerSessionId === null) throw new Error('Revalidation reviewer missing')
  const findings = [{ code: 'MISSING_REQUIRED_TERM', message: 'The retained formula omits a required term.' }]
  await test.decide(review.id, review.reviewerSessionId, 'request_changes', findings)
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'changes_requested', findings,
    pendingDecision: null, predecessorDecisionId: firstDecision?.id, continuationCount: 0 })
  expect(test.registry.getRun(original.id)).toEqual(original)
  expect(test.registry.getAcceptanceDecision(original.id)).toEqual(firstDecision)
  expect(test.registry.getPage(test.task.page.id)?.status).toBe('done')
  expect(test.registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id))
    .toMatchObject({ failedChecks: findings, currentAcceptance: { current: false, reason: 'recheck_required' } })
  expect(test.registry.snapshot(test.space.id).runs).toHaveLength(1)
})

async function rejectedRevalidationForRecovery(maxReviews = 4) {
  const test = await fixture(true, maxReviews, false, 1)
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  const review = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'rejected-decision-for-recovery',
    sourceRunId: test.started.run.id }, () => {})
  if (review.reviewerSessionId === null) throw new Error('Revalidation reviewer missing')
  await expect(test.ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id,
    expectedRevision: test.revision() + 1, decision: 'request_changes', requestId: 'rejected-stale-precondition',
    findings: [{ code: 'MISSING_TERM', message: 'A required mathematical term is missing.' }], comment: 'The fixed candidate requires correction.' },
  new AbortController().signal)).rejects.toMatchObject({ code: 'page/revision-conflict' })
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('Reviewer Agent missing')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await expect.poll(() => test.continuations.length).toBe(1)
  const continuation = test.continuations[0]!
  agent.inbox.remove(continuation.id)
  agent.session.append('user/message', continuation, { surfaceOp: 'append' })
  await expect.poll(() => test.ctx.nativeReviews.get(review.id)?.pendingRecovery).toBeNull()
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  await expect.poll(() => test.ctx.nativeReviews.get(review.id)?.phase).toBe('failed')
  return { test, review, agent }
}

it('resumes a rejected revalidation verdict once in its original Session without resetting continuation or business budgets', async () => {
  const { test, review, agent } = await rejectedRevalidationForRecovery()
  const originalRun = test.registry.getRun(test.started.run.id)
  const reserved = await test.ctx.nativeReviews.resumeRejectedDecision(review.id, 'explicit-rejected-decision-recovery', () => {})
  expect(reserved).toMatchObject({ phase: 'reviewing', reviewerSessionId: review.reviewerSessionId,
    continuationCount: 2, continuationAllowance: 2, recoveryRequestIds: ['explicit-rejected-decision-recovery'] })
  await test.ctx.nativeReviews.resumeRejectedDecision(review.id, 'explicit-rejected-decision-recovery', () => {})
  expect(test.continuations).toHaveLength(2)
  expect(test.prompts).toHaveLength(2)
  const continuation = test.continuations[1]
  if (continuation === undefined) throw new Error('Authorized decision recovery input missing')
  expect(agent.id).toBe(review.reviewerSessionId)
  expect(agent.inbox.nextTurn).toEqual([continuation])
  expect(continuation.source).toMatchObject({ kind: 'native-context', spaceId: test.space.id, projectId: test.project.projectId,
    pageId: test.task.page.id, sections: [{ name: `orsus:review-recovery:${review.id}:2` }] })
  agent.inbox.remove(continuation.id)
  agent.session.append('user/message', continuation, { surfaceOp: 'append' })
  await expect.poll(() => test.ctx.nativeReviews.get(review.id)?.pendingRecovery).toBeNull()
  const logged = agent.session.snapshotEvents().find(event => event.type === 'user/message' && event.data.id === continuation.id)
  if (logged?.type !== 'user/message') throw new Error('Recovery input was not retained in the original reviewer Session')
  expect(logged.data).toEqual(continuation)
  const text = logged.data.content.map((part) => {
    if (part.type !== 'text') throw new Error('Recovery input must contain only its complete instruction')
    return part.text
  }).join('\n')
  if (logged.data.source.kind !== 'native-context') throw new Error('Recovery input must retain its native context source')
  expect(logged.data.source.sections).toEqual([{ name: `orsus:review-recovery:${review.id}:2`, text }])
  await expect(`${text.replaceAll(review.id, '<review-id>')}\n`)
    .toMatchFileSnapshot('./fixtures/native-rejected-decision-recovery.expected.md')
  expect(review.reviewerSessionId).not.toBeNull()
  await test.decide(review.id, review.reviewerSessionId!, 'request_changes', [{ code: 'MISSING_TERM', message: 'A required term is missing.' }])
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'changes_requested', continuationCount: 2,
    findings: [{ code: 'MISSING_TERM', message: 'A required term is missing.' }] })
  expect(test.registry.getRun(originalRun.id)).toEqual(originalRun)
  expect(test.registry.snapshot(test.space.id).runs).toHaveLength(1)
})

it.each(['authority', 'candidate', 'capacity', 'unknown_decision'] as const)
('refuses rejected-decision recovery with %s without granting another continuation', async (change) => {
  const { test, review } = await rejectedRevalidationForRecovery(change === 'capacity' ? 2 : 4)
  if (change === 'candidate') {
    const selected = test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')
    if (selected === undefined) throw new Error('Selected candidate missing')
    const revision = await test.registry.appendRevision(test.output.page.id, test.output.revision.id, { text: 'A different candidate.' })
    await test.registry.selectTaskEvidenceCandidate(test.started.run.id, 'owner', { expectedCandidateId: selected.id,
      artifacts: selected.artifacts.map(item => ({ ...item, revisionId: revision.id, version: revision.id, digest: revision.digest
        ?? createHash('sha256').update(revision.text!).digest('hex') })), inputPins: selected.inputPins })
  }
  if (change === 'unknown_decision') {
    const other = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'unknown-decision-blocks-recovery',
      sourceRunId: test.started.run.id }, () => {})
    if (other.reviewerSessionId === null) throw new Error('Other reviewer missing')
    const fail = vi.spyOn(test.registry, 'revalidateRunAcceptance').mockRejectedValueOnce(new Error('Acceptance outcome unknown'))
    try { await expect(test.decide(other.id, other.reviewerSessionId, 'approve')).rejects.toThrow('Acceptance outcome unknown') }
    finally { fail.mockRestore() }
  }
  await expect(test.ctx.nativeReviews.resumeRejectedDecision(review.id, 'denied-recovery', () => {
    if (change === 'authority') throw new Error('Recovery authority revoked')
  })).rejects.toThrow()
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'failed', continuationCount: 1,
    recoveryRequestIds: [], pendingRecovery: null })
  expect(test.continuations).toHaveLength(1)
})

it.each(['legacy_version', 'other_authority'] as const)
('keeps %s review history outside the current authorization and evidence admission allowance', async (history) => {
  const test = await fixture(true, 1)
  const old = await test.ctx.nativeReviews.request(test.request, () => {})
  await test.ctx.nativeReviews.cancel(old.id, () => {})
  await test.plugin.dispose()
  const storage = await test.ctx.storageDomain.open(Domain.defineDomain({ name: 'native_reviews', version: 1,
    tables: { requests: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  try { await storage.table('requests').put(old.id, { ...old, phase: 'cancelled',
    authorizationId: history === 'other_authority' ? 'previous-explicit-project' : null,
    versionDigest: history === 'legacy_version' ? null : old.versionDigest }) }
  finally { await storage.close() }
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 1, reviewDecisionRetryDelayMs: 0,
    reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0 })
  const current = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'current-authority-version' }, () => {})
  expect(current).toMatchObject({ phase: 'reviewing', authorizationId: null, versionDigest: old.versionDigest })
  expect(current.id).not.toBe(old.id)
  expect(test.prompts).toHaveLength(2)
})

it('presents the complete immutable-candidate review instruction with exact selected evidence', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  const prompt = test.prompts[0]
  if (prompt === undefined || review.reviewerSessionId === null) throw new Error('Reviewer prompt missing')
  const newline = prompt.text.indexOf('\n')
  const prefix = `Independent native review ${review.id}. `
  expect(prompt.sessionId).toBe(review.reviewerSessionId)
  const evidence: unknown = JSON.parse(prompt.text.slice(prefix.length, newline))
  expect(evidence).toMatchObject({ candidateId: review.candidateId, sourceRunId: review.sourceRunId,
    artifacts: review.artifacts, currentInputPins: review.currentInputPins, criteria: review.criteriaSnapshot,
    decisionProtocolVersion: 2, criterionRequirements: review.criterionRequirements })
  const captured = JSON.stringify({ decisionProtocolVersion: review.decisionProtocolVersion,
    criterionRequirements: review.criterionRequirements }, null, 2)
  await expect(`${captured}\n\n${prompt.text.slice(newline + 1)}\n`).toMatchFileSnapshot('./fixtures/native-candidate-review.expected.md')
})

it('requires the displayed selection for working promotion and replays the admission without promoting later edits', async () => {
  const test = await fixture()
  const selected = test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')
  if (selected === undefined) throw new Error('Submitted candidate missing')
  const changed = await test.registry.appendRevision(test.output.page.id, test.output.revision.id, { text: 'Explicit working candidate.' })
  await expect(test.ctx.nativeReviews.request({ ...test.request, evidence: 'working' }, () => {}))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(test.prompts).toEqual([])
  const request = { ...test.request, evidence: 'working' as const, expectedCandidateId: selected.id }
  const review = await test.ctx.nativeReviews.request(request, () => {})
  expect(review.artifacts.map(pin => pin.revisionId)).toEqual([changed.id])
  expect(review.currentInputPins).toEqual(selected.inputPins.map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId,
    digest: review.currentInputPins!.find(item => item.pageId === pin.pageId)!.digest })))
  await test.registry.appendRevision(test.output.page.id, changed.id, { text: 'A later unreviewed working edit.' })
  expect((await test.ctx.nativeReviews.request(request, () => {})).id).toBe(review.id)
  expect(test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')?.id).toBe(review.candidateId)
  expect(test.prompts).toHaveLength(1)
})

it('blocks working-copy promotion during an active independent review without replacing its candidate', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  const selected = test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')
  if (selected === undefined) throw new Error('Submitted candidate missing')
  await test.registry.appendRevision(test.output.page.id, test.output.revision.id, { text: 'Working changes during review.' })
  await expect(test.ctx.nativeReviews.request({ ...test.request, requestId: 'another-working-review',
    evidence: 'working', expectedCandidateId: selected.id }, () => {})).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')?.id).toBe(review.candidateId)
  expect(test.prompts).toHaveLength(1)
})

it('restores a complete rejected legacy review candidate without resetting its original Session recovery allowance', async () => {
  const { test, review, agent } = await rejectedRevalidationForRecovery()
  const retained = test.ctx.nativeReviews.get(review.id)
  if (retained === undefined) throw new Error('Rejected review missing')
  await test.plugin.dispose()
  const storage = await test.ctx.storageDomain.open(Domain.defineDomain({ name: 'native_reviews', version: 1,
    tables: { requests: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  const { candidateId: _candidate, ...legacy } = retained
  try { await storage.table('requests').put(review.id, { ...legacy, versionDigest: 'legacy-fixed-evidence' }) }
  finally { await storage.close() }
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
    reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 1 })
  const restored = test.ctx.nativeReviews.get(review.id)
  expect(restored).toMatchObject({ phase: 'failed', continuationCount: 1, continuationAllowance: 1,
    reviewerSessionId: agent.id, findings: [], pendingDecision: null,
    candidateRestoration: { previousVersionDigest: 'legacy-fixed-evidence' } })
  expect(restored?.candidateId).toBe(review.candidateId)
  const resumed = await test.ctx.nativeReviews.resumeRejectedDecision(review.id, 'legacy-explicit-resume', () => {})
  expect(resumed).toMatchObject({ reviewerSessionId: agent.id, continuationCount: 2, continuationAllowance: 2 })
  expect(test.prompts).toHaveLength(2)
  expect(test.registry.snapshot(test.space.id).acceptances).toHaveLength(1)
})

it.each(['missing', 'duplicate', 'unknown', 'failed', 'empty_evidence', 'outside_evidence'] as const)
('refuses v2 approval with %s criterion coverage without recording an acceptance', async (invalid) => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  const results = passedCriteria(review)
  if (invalid === 'missing') results.pop()
  if (invalid === 'duplicate') results.push(results[0]!)
  if (invalid === 'unknown') results[0]!.criterionId = 'not-a-captured-requirement'
  const criterionResults = invalid === 'failed' ? results.map((item, index) => index === 0 ? { ...item, status: 'failed' as const } : item)
    : results.map((item, index) => index !== 0 ? item : { ...item,
      evidence: invalid === 'empty_evidence' ? [] : invalid === 'outside_evidence'
        ? [{ pageId: test.output.page.id, revisionId: 'not-an-admitted-revision' }] : item.evidence })
  await expect(test.ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id,
    decision: 'approve', criterionResults, expectedRevision: test.revision(), findings: [], comment: 'Attempted criterion-level decision.',
    requestId: `invalid-criteria-${invalid}` }, new AbortController().signal)).rejects.toMatchObject({
    code: invalid === 'outside_evidence' ? 'page/forbidden' : 'forbidden',
  })
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'reviewing', pendingDecision: null })
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  expect(test.registry.getRun(test.started.run.id).endedAt).toBeNull()
})

it('retains failed criterion evidence and leaves unassessed criteria undetermined on a concrete changes verdict', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  const result = { ...passedCriteria(review)[0]!, status: 'failed' as const,
    comment: 'The required conclusion is unsupported by this exact revision.' }
  await test.ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id,
    decision: 'request_changes', criterionResults: [result], expectedRevision: test.revision(),
    findings: [{ code: 'UNSUPPORTED', message: result.comment }], comment: 'A retained criterion has a blocking defect.',
    requestId: 'criterion-failure' }, new AbortController().signal)
  const decided = test.ctx.nativeReviews.get(review.id)
  expect(decided?.criterionResults).toHaveLength(review.criterionRequirements.length)
  expect(decided?.criterionResults[0]).toEqual(result)
  expect(decided?.criterionResults.slice(1).every(item => item.status === 'undetermined' && item.evidence.length === 0)).toBe(true)
  expect(decided?.phase).toBe('changes_requested')
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
})

it('reads legacy review protocol without inventing historical per-criterion verdicts', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  await test.plugin.dispose()
  const storage = await test.ctx.storageDomain.open(Domain.defineDomain({ name: 'native_reviews', version: 1,
    tables: { requests: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  const { decisionProtocolVersion: _version, criterionRequirements: _requirements, criterionResults: _results, ...legacy } = review
  try { await storage.table('requests').put(review.id, legacy) } finally { await storage.close() }
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
    reviewDecisionRetryMaxDelayMs: 30_000,
    maxReviewDecisionContinuations: 0 })
  expect(test.ctx.nativeReviews.get(review.id))
    .toMatchObject({ decisionProtocolVersion: 1, criterionRequirements: [], criterionResults: [] })
  await test.ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve',
    expectedRevision: test.revision(), findings: [], comment: 'Legacy reviewer checked the fixed evidence under its retained protocol.',
    requestId: 'legacy-protocol-decision' }, new AbortController().signal)
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'approved', criterionResults: [] })
  expect(test.registry.getAcceptanceDecision(test.started.run.id)?.ruleId).toBe(review.ruleId)
})

it('keeps collective project and shared milestone completion clauses outside each individual task verdict', async () => {
  const test = await fixture()
  const second = await test.registry.createPage({ spaceId: test.space.id, kind: 'task', title: 'Second independent report',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await test.registry.saveTask(second.page.id, 1, { objective: 'Produce the second report',
    acceptanceCriteria: 'The second conclusion follows its source', expectedOutputs: ['Second report'] })
  await test.registry.updatePage(second.page.id, { assigneeAgentId: test.worker.id })
  await test.registry.relateTask({ taskPageId: second.page.id, actorId: 'owner', requestId: 'second-associated', expectedRevision: 0,
    projectIds: [test.project.projectId], primaryProjectId: test.project.projectId })
  const collective = ['All reports have consistent conclusions', 'Both tasks have independent acceptance']
  const plan = await test.registry.applyPlan({ ownerPageId: test.project.projectId, actorId: 'owner', requestId: 'collective-plan',
    action: 'create_draft', expectedRevision: 0, plan: structuredPlan.parse({ goal: 'Deliver consistent reports',
      acceptanceRules: [collective[0]], phases: [{ id: 'joint', title: 'Joint delivery',
        taskIds: [test.task.page.id, second.page.id], acceptance: collective }],
      milestones: [{ id: 'both', title: 'Both accepted', phaseId: 'joint', taskIds: [test.task.page.id, second.page.id],
        acceptance: [collective[1]] }] }) })
  await test.registry.applyPlan({ ownerPageId: test.project.projectId, actorId: 'owner', requestId: 'collective-active',
    action: 'activate', expectedRevision: plan.revision })
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('First reviewer missing')
  expect(first.criteriaSnapshot?.plans.find(item => item.ownerPageId === test.project.projectId)?.plan?.acceptanceRules)
    .toEqual([collective[0]])
  expect(first.criterionRequirements.some(item => collective.includes(item.text))).toBe(false)
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  await test.registry.transitionTask(second.page.id, 'queued', 'owner')
  const run = await test.registry.startRun({ taskPageId: second.page.id, ownerPrincipalId: test.worker.id,
    actorId: 'owner', readablePageIds: [second.page.id], toolPreset: 'workspace-write' })
  await test.registry.registerRunArtifacts(run.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
    revisionId: test.output.revision.id, version: test.output.revision.id, evidence: 'The second report is independently checkable.' }])
  await test.registry.submitRun(run.run.id)
  const next = await test.ctx.nativeReviews.request({ ...test.request, taskId: second.page.id, requestId: 'second-own-criteria' }, () => {})
  if (next.reviewerSessionId === null) throw new Error('Second reviewer missing')
  expect(next.criterionRequirements.some(item => collective.includes(item.text))).toBe(false)
  const page = test.registry.getPage(second.page.id)
  if (page === undefined) throw new Error('Second task missing')
  await test.ctx.nativeReviews.decideForSession(next.reviewerSessionId, { reviewId: next.id, decision: 'approve',
    expectedRevision: nativeTaskRevision(page, test.registry.snapshot(test.space.id)), criterionResults: passedCriteria(next),
    findings: [], comment: 'Verified the second task own requirements.', requestId: 'approve-second-own-criteria' }, new AbortController().signal)
  expect(test.registry.snapshot(test.space.id).taskMeta.filter(item => [test.task.page.id, second.page.id].includes(item.pageId))
    .every(item => item.currentAcceptance?.current === true)).toBe(true)
})

it('repairs sparse legacy approval selectors and adopts its exact candidate in the same startup without another Session', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  const approved = test.ctx.nativeReviews.get(review.id)
  if (approved === undefined) throw new Error('Approved review missing')
  const originalArtifacts = test.registry.getRun(test.started.run.id).artifacts
  await test.plugin.dispose()
  await test.registryPlugin.dispose()
  const store = await test.ctx.storageDomain.open(spaceDomainSpec)
  const meta = store.table('task_meta').get(test.task.page.id)
  const receipt = store.table('acceptances').get(test.started.run.id)
  if (meta === undefined || receipt === undefined) throw new Error('Committed approval missing')
  const { candidateId: _candidate, ...metadata } = meta
  const { candidateId: _receiptCandidate, artifacts: _artifacts, reviewedInputs: _inputs,
    requirementDigest: _requirements, previousAcceptanceId: _predecessor, ...legacyReceipt } = receipt
  await store.table('task_meta').put(test.task.page.id, { ...metadata,
    acceptedRunId: null, acceptedDecisionId: null, acceptedAt: null, acceptedBy: null })
  await store.table('acceptances').put(test.started.run.id, legacyReceipt)
  await store.close()
  const reviews = await test.ctx.storageDomain.open(Domain.defineDomain({ name: 'native_reviews', version: 1,
    tables: { requests: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  const { candidateId: _reviewCandidate, criteriaSnapshot: _snapshot, versionDigest: _digest,
    candidateArtifacts: _candidateArtifacts, decisionProtocolVersion: _protocol,
    criterionRequirements: _criteria, criterionResults: _results, ...legacyReview } = approved
  try { await reviews.table('requests').put(review.id, legacyReview) } finally { await reviews.close() }
  await test.ctx.plugin(SpaceRegistry)
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2, runtime: test.runtime,
    maxReviewsPerTask: 4, maxReviewDecisionContinuations: 0,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30000 })
  const snapshot = test.ctx.spaceRegistry.snapshot(test.space.id)
  const restored = snapshot.taskMeta.find(item => item.pageId === test.task.page.id)
  expect(restored).toMatchObject({ acceptedRunId: test.started.run.id, acceptedDecisionId: test.started.run.id,
    currentAcceptance: { current: true, reason: null } })
  expect(test.ctx.spaceRegistry.getTaskEvidenceCandidate(test.task.page.id, 'owner')?.artifacts)
    .toEqual(originalArtifacts)
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'approved', decisionProtocolVersion: 1,
    criterionResults: [], candidateId: null })
  expect(test.prompts).toHaveLength(1)
  expect(snapshot.acceptances).toHaveLength(1)
})

it('returns detached review admissions and observations without exposing authoritative criterion or candidate records', async () => {
  const test = await fixture()
  const admission = await test.ctx.nativeReviews.request(test.request, () => {})
  if (admission.reviewerSessionId === null) throw new Error('Reviewer missing')
  const original = structuredClone(admission)
  admission.phase = 'approved'
  admission.artifacts[0]!.revisionId = 'unreviewed-working-version'
  admission.criterionRequirements[0]!.text = 'Weakened requirement'
  admission.criterionResults[0]!.status = 'passed'
  admission.criterionResults[0]!.evidence.push({ pageId: test.output.page.id, revisionId: 'unread-version' })
  expect(test.ctx.nativeReviews.get(admission.id)).toEqual(original)
  const copied = test.ctx.nativeReviews.get(admission.id)!
  copied.currentInputPins!.pop()
  copied.criteriaSnapshot!.acceptanceCriteria = 'Replaced requirement'
  test.ctx.nativeReviews.list(test.task.page.id)[0]!.findings.push({ code: 'FORGED', message: 'Not a recorded decision.' })
  test.ctx.nativeReviews.forSession(admission.reviewerSessionId)!.criterionResults[0]!.status = 'failed'
  expect(await test.ctx.nativeReviews.request(test.request, () => {})).toEqual(original)
  await test.decide(original.id, original.reviewerSessionId!, 'approve')
  const approved = test.ctx.nativeReviews.get(original.id)!
  const proof = structuredClone(approved)
  approved.phase = 'failed'
  approved.criterionResults.length = 0
  approved.candidateArtifacts!.length = 0
  expect(test.ctx.nativeReviews.get(original.id)).toEqual(proof)
  const acceptedTask = test.registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)
  expect(acceptedTask?.currentAcceptance?.current).toBe(true)
  await test.plugin.dispose()
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2, runtime: test.runtime,
    maxReviewsPerTask: 4, maxReviewDecisionContinuations: 0,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30000 })
  expect(test.ctx.nativeReviews.get(original.id)).toEqual(proof)
  expect(test.prompts).toHaveLength(1)
})

it('records real successful reviewer reads separately from the ended producer and replays their exact metadata after reload', async () => {
  const test = await fixture()
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Initial reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  const review = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'observed-revalidation',
    sourceRunId: test.started.run.id }, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  const workSet = test.registry.getSessionWorkSet(review.reviewerSessionId)
  if (agent === undefined || workSet === undefined) throw new Error('Reviewer scope missing')
  await test.ctx.plugin(ProjectGraph)
  await test.ctx.plugin(DataTree)
  test.ctx.effect(() => test.ctx.dataTree.register(spaceAdapter(test.ctx)))
  const capabilities = nativeSessionCapabilities(test.ctx, test.registry,
    () => ({ set: workSet, principalId: test.reviewer.id, authorizedBy: 'owner' }),
    async () => { throw new Error('Reviewer reads cannot submit producer work') },
    async () => { throw new Error('Reviewer reads cannot change producer output') }, agent.session)
  const run = structuredClone(test.registry.getRun(test.started.run.id))
  expect(run.endedAt).not.toBeNull()
  const candidate = test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')
  const call = { callId: ToolCallId('review-content-read'), name: 'canti_content_read' }
  const args = { refs: [{ spaceId: test.space.id, nodeId: test.output.page.id, revision: test.output.revision.id }],
    view: 'content' as const, limit: 12 }
  await capabilities.execution.contentRead(args, new AbortController().signal, call)
  await capabilities.execution.contentRead(args, new AbortController().signal, call)
  await capabilities.execution.dataObjectRead({ reference: { target: { sourceKind: 'space', scopeId: test.space.id,
    objectId: test.output.page.id }, selection: { mode: 'pinned', versionId: test.output.revision.id } }, offset: 3, maxBytes: 7 },
  new AbortController().signal, { callId: ToolCallId('review-data-read'), name: 'data_object_read' })
  const reads = test.ctx.nativeReviews.observedReads(review.id, 'owner')
  expect(reads).toHaveLength(2)
  expect(reads[1]).toMatchObject({ toolName: 'data_object_read', toolCallId: 'review-data-read',
    range: { unit: 'bytes', start: 3, end: 10 }, truncated: true })
  expect(reads[0]).toMatchObject({ reviewId: review.id, sessionId: review.reviewerSessionId, toolCallId: 'review-content-read',
    toolName: 'canti_content_read', readIndex: 0, truncated: true, availability: 'readable', retention: 'source',
    reference: { target: { sourceKind: 'space', scopeId: test.space.id, objectId: test.output.page.id },
      selection: { mode: 'pinned', versionId: test.output.revision.id } } })
  expect(test.registry.getTaskEvidenceReads(run.id, 'owner')).toEqual([])
  expect(test.registry.getRun(run.id)).toEqual(run)
  expect(test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')).toEqual(candidate)
  expect(test.ctx.nativeReviews.get(review.id)?.versionDigest).toBe(review.versionDigest)
  const observed = nativeReviewObservation(test.ctx, 'owner', test.task.page.id, run.id)
  expect(observed).toMatchObject({ observedReadCount: 2, observedReads: reads })
  expect(nativeReviewObservation(test.ctx, 'owner', test.task.page.id, run.id, () => false))
    .toMatchObject({ observedReadCount: 0, observedReads: [] })
  const snapshot = JSON.stringify({ observedReadCount: observed?.observedReadCount, observedReads: observed?.observedReads }, null, 2)
    .replaceAll(reads[0]!.id, '<content-read-id>').replaceAll(reads[0]!.recordedAt, '<recorded-at>')
    .replaceAll(reads[1]!.id, '<data-read-id>').replaceAll(reads[1]!.recordedAt, '<recorded-at>')
    .replaceAll(review.id, '<review-id>').replaceAll(test.space.id, '<space-id>')
    .replaceAll(test.output.page.id, '<output-page>').replaceAll(test.output.revision.id, '<output-revision>')
  await expect(`${snapshot}\n`).toMatchFileSnapshot('./fixtures/native-review-observed-reads.expected.json')
  const firstRead = reads[0]
  if (firstRead === undefined) throw new Error('The successful content read observation is required')
  await expect(test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, {
    reference: { target: firstRead.reference.target, selection: firstRead.reference.selection,
      ...(firstRead.reference.anchor === undefined ? {} : { anchor: firstRead.reference.anchor }) },
    digest: firstRead.digest, range: { unit: 'blocks', start: 0, end: 0 }, truncated: firstRead.truncated,
    availability: firstRead.availability, retention: firstRead.retention,
    ...(firstRead.capture === undefined ? {} : { capture: firstRead.capture }),
  }, call, 0)).rejects.toMatchObject({ code: 'page/revision-conflict' })
  reads[0]!.reference.selection.versionId = 'mutated-returned-read'
  expect(test.ctx.nativeReviews.observedReads(review.id, 'owner')[0]?.reference.selection.versionId).toBe(test.output.revision.id)
  expect(test.ctx.nativeReviews.observedReads(review.id, 'another-authorizer')).toEqual([])
  const successor = await test.registry.appendRevision(test.output.page.id, test.output.revision.id, { text: 'Unadmitted working edit.' })
  await expect(capabilities.execution.contentRead({ ...args,
    refs: [{ spaceId: test.space.id, nodeId: test.output.page.id, revision: successor.id }] },
  new AbortController().signal, { ...call, callId: ToolCallId('denied-review-read') })).rejects.toBeDefined()
  expect(test.ctx.nativeReviews.observedReads(review.id, 'owner')).toHaveLength(2)
  await test.plugin.dispose()
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2, runtime: test.runtime,
    maxReviewsPerTask: 4, maxReviewDecisionContinuations: 0,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30000 })
  expect(test.ctx.nativeReviews.observedReads(review.id, 'owner')).toHaveLength(2)
  expect(test.prompts).toHaveLength(2)
})

it('keeps a failed reviewer observation write unacknowledged and permits only an identical successful retry', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  const observation = { reference: { target: { sourceKind: 'space', scopeId: test.space.id, objectId: test.output.page.id },
    selection: { mode: 'pinned' as const, versionId: test.output.revision.id } }, digest: null,
  range: { unit: 'metadata', start: 0, end: 1 }, truncated: false, availability: 'metadata-only' as const, retention: 'source' as const }
  const call = { callId: ToolCallId('review-observation-write'), name: 'canti_content_read' }
  // The original method is called below with the exact SQLite unit receiver.
  // oxlint-disable-next-line typescript/unbound-method
  const write = SqliteKvUnit.prototype.putRecord
  const failing = vi.spyOn(SqliteKvUnit.prototype, 'putRecord').mockImplementation(function (this: SqliteKvUnit, ...args) {
    return args[0] === 'observed_reads' ? Promise.reject(new Error('Reviewer observation write failed')) : write.call(this, ...args)
  })
  try {
    await expect(test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, observation, call, 0))
      .rejects.toThrow('Reviewer observation write failed')
  } finally { failing.mockRestore() }
  expect(test.ctx.nativeReviews.observedReads(review.id, 'owner')).toEqual([])
  const id = await test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, observation, call, 0)
  expect(await test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, observation, call, 0)).toBe(id)
  await expect(test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId,
    { ...observation, capture: { versionId: 'different-version', availability: 'readable', retention: 'retained' } },
    { ...call, callId: ToolCallId('mismatched-read-capture') }, 0)).rejects.toMatchObject({ code: 'page/revision-conflict' })
  expect(test.ctx.nativeReviews.observedReads(review.id, 'owner')).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  expect(test.ctx.nativeReviews.get(review.id)?.versionDigest).toBe(review.versionDigest)
})

it.each(['source', 'unretained'] as const)('admits only durable actual producer reads before independent review (%s)', async (durability) => {
  const test = await fixture()
  await test.registry.reworkTask(test.task.page.id, 'owner')
  await test.registry.transitionTask(test.task.page.id, 'queued', 'owner')
  const run = await test.registry.startRun({ taskPageId: test.task.page.id, ownerPrincipalId: test.worker.id,
    actorId: 'owner', readablePageIds: [test.task.page.id], toolPreset: 'workspace-write', hold: true })
  await test.registry.attachRunSession(run.run.id, 'producer-observed-source')
  await test.registry.activateRun(run.run.id)
  const source = await test.registry.createPage({ spaceId: test.space.id, kind: 'content', title: 'Dynamically consumed source',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The actual measured result was 3 ms.' })
  const readId = await test.registry.recordTaskEvidenceRead({ runId: run.run.id, sessionId: 'producer-observed-source',
    toolCallId: 'producer-dynamic-read', toolName: 'data_object_read', readIndex: 0,
    reference: { target: durability === 'source' ? { sourceKind: 'space', scopeId: test.space.id, objectId: source.page.id }
      : { sourceKind: 'files', scopeId: 'observed-fixture-source', objectId: 'report.txt' },
    selection: { mode: 'pinned', versionId: source.revision.id } }, digest: null,
    range: { unit: 'bytes', start: 0, end: 34 }, truncated: false, availability: 'readable',
    retention: durability === 'source' ? 'source' : 'observed' })
  await test.registry.registerRunArtifacts(run.run.id, 'owner', [{ kind: 'page', pageId: test.output.page.id,
    revisionId: test.output.revision.id, version: test.output.revision.id, evidence: 'The observed source supports this report.' }])
  await test.registry.submitRun(run.run.id)
  if (durability === 'unretained') {
    await expect(test.ctx.nativeReviews.request(test.request, () => {})).rejects.toMatchObject({ code: 'page/revision-conflict' })
    expect(test.prompts).toEqual([])
    expect(test.ctx.nativeReviews.list(test.task.page.id)).toEqual([])
    return
  }
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  expect(review.producerReadIds).toEqual([readId])
  expect(review.currentInputPins?.some(pin => pin.pageId === source.page.id)).toBe(false)
  expect(test.ctx.nativeReviews.readRevision(review.reviewerSessionId, source.page.id).id).toBe(source.revision.id)
  expect(test.ctx.nativeReviews.producerEvidenceReads(review.reviewerSessionId)[0]?.id).toBe(readId)
  expect(test.prompts[0]?.text).toContain('"producerObservedReads":')
  expect(test.prompts[0]?.text).toContain(readId)
  expect(test.registry.getRun(run.run.id).inputPins.some(pin => pin.pageId === source.page.id)).toBe(false)
})

it('grants a reviewer only frozen observed file versions from the original execution mount', async () => {
  const test = await fixture(), { ctx, registry, space, task, project, worker, output } = test
  await registry.reworkTask(task.page.id, 'owner')
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const mount = await registry.attachMount(space.id, 'observed-file-directory', 'Original files', null)
  await registry.applyProject({ spaceId: space.id, actorId: 'owner', projectId: project.projectId,
    expectedRevision: registry.projectOverview(project.projectId, 'owner').revision, requestId: 'original-file-execution-binding',
    action: 'bind_resource', resource: { id: 'observed-file-execution', type: 'mount', objectId: mount.id, label: 'Original files', version: null } })
  const source = await registry.startRun({ taskPageId: task.page.id, actorId: 'owner', ownerPrincipalId: worker.id,
    readablePageIds: [task.page.id], toolPreset: 'workspace-write', hold: true, executionResource: { bindingId: 'observed-file-execution',
      projectId: project.projectId, mountId: mount.id, workspaceId: mount.directoryWorkspaceId,
      resourceRef: { type: 'mount', objectId: mount.id, version: null } } })
  await registry.attachRunSession(source.run.id, 'actual-file-producer')
  await registry.activateRun(source.run.id)
  const target = { sourceKind: 'files', scopeId: mount.id, objectId: 'stable-observed-file' }
  await registry.recordTaskEvidenceRead({ runId: source.run.id, sessionId: 'actual-file-producer',
    toolCallId: 'actual-file-read', toolName: 'data_object_read', readIndex: 0,
    reference: { target, selection: { mode: 'pinned', versionId: 'retained-file-v1' } }, digest: 'retained-source-digest',
    range: { unit: 'bytes', start: 0, end: 20 }, truncated: false, availability: 'readable', retention: 'retained' })
  await registry.registerRunArtifacts(source.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: output.revision.id, evidence: 'The exact retained file supports this result.' }])
  await registry.submitRun(source.run.id)
  const review = await ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('The independently scoped reviewer is required')
  const agent = ctx.agents.get(SessionId(review.reviewerSessionId)), set = registry.getSessionWorkSet(review.reviewerSessionId)
  if (agent === undefined || set === undefined) throw new Error('The actual reviewer Session scope is required')
  const authority = { spaceId: space.id, actorId: 'owner', workSetId: set.id,
    assertRead: () => {}, assertWrite: () => {}, assertMutation: () => {}, assertCurrent: () => {} }
  const access = nativeDataAccess(ctx, agent.session, authority)
  expect(() => access.authorizeSync?.(target, 'read')).not.toThrow()
  expect(access.selectVersion?.(target)).toBe('retained-file-v1')
  expect(access.selectVersion?.(target, 'retained-file-v1')).toBe('retained-file-v1')
  expect(() => access.selectVersion?.(target, 'new-working-head')).toThrow('exact file version')
  expect(() => access.authorizeSync?.({ ...target, objectId: 'unrelated-neighbor' }, 'read')).toThrow('exact admitted file evidence')
  expect(() => access.authorizeSync?.(target, 'write')).toThrow('exact admitted file evidence')
  const tools = nativeDataCapabilities(ctx, agent.session, authority).execution
  expect(() => tools.dataTreeQuery({ target }, new AbortController().signal)).toThrow('without source listings')
  expect(() => tools.dataHistoryQuery({ target }, new AbortController().signal)).toThrow('without source listings')
  await ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, {
    reference: { target, selection: { mode: 'pinned', versionId: 'retained-file-v1' } }, digest: 'retained-source-digest',
    range: { unit: 'bytes', start: 0, end: 20 }, truncated: false, availability: 'readable', retention: 'retained',
  }, { callId: ToolCallId('reviewer-observed-file-read'), name: 'data_object_read' }, 0)
  expect(ctx.nativeReviews.observedReads(review.id, 'owner')).toHaveLength(1)
  await registry.detachMount(mount.id)
  expect(ctx.nativeReviews.observedReads(review.id, 'owner')).toEqual([])
  const page = registry.getPage(task.page.id)
  if (page === undefined) throw new Error('Reviewed task missing')
  await expect(ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve',
    expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), findings: [], criterionResults: passedCriteria(review),
    comment: 'Attempted approval after its source mount was detached.', requestId: 'detached-source-approval' },
  new AbortController().signal)).rejects.toBeDefined()
  expect(registry.snapshot(space.id).acceptances).toEqual([])
  expect(() => access.authorizeSync?.(target, 'read')).toThrow()
})

it.each(['missing', 'migration_owned', 'explicit_selection'] as const)
('adopts the selected approved successor before superseded failed recovery (%s)', async (selection) => {
  const test = await fixture(true, 4, false, 0, true)
  const first = await test.ctx.nativeReviews.request(test.request, () => {})
  if (first.reviewerSessionId === null) throw new Error('Original reviewer missing')
  await test.decide(first.id, first.reviewerSessionId, 'approve')
  const chooseProjectInput = async (text: string) => {
    const project = test.registry.getPage(test.project.projectId)
    const selected = test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')
    if (project === undefined || selected === undefined) throw new Error('Selected evidence missing')
    const revision = await test.registry.appendRevision(project.id, project.headRevisionId, { text })
    return test.registry.selectTaskEvidenceCandidate(test.started.run.id, 'owner', { expectedCandidateId: selected.id,
      artifacts: selected.artifacts, inputPins: selected.inputPins.map(pin => pin.pageId === project.id
        ? { pageId: pin.pageId, revisionId: revision.id } : pin) })
  }
  await chooseProjectInput('Context captured by the rejected reviewer')
  const rejected = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'older-rejected-review',
    sourceRunId: test.started.run.id }, () => {})
  if (rejected.reviewerSessionId === null) throw new Error('Rejected reviewer missing')
  await expect(test.ctx.nativeReviews.decideForSession(rejected.reviewerSessionId, { reviewId: rejected.id, decision: 'request_changes',
    expectedRevision: test.revision() + 1, findings: [{ code: 'BLOCKER', message: 'A retained finding was not committed.' }],
    comment: 'A technically rejected decision remains historical.', requestId: 'older-rejected-verdict' },
  new AbortController().signal)).rejects.toMatchObject({ code: 'page/revision-conflict' })
  test.ctx.agents.get(rejected.reviewerSessionId)!.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await expect.poll(() => test.ctx.nativeReviews.get(rejected.id)?.phase).toBe('failed')
  const failed = test.ctx.nativeReviews.get(rejected.id)!
  const approvedCandidate = await chooseProjectInput('Context independently accepted by the later selected reviewer')
  const later = await test.ctx.nativeReviews.request({ ...test.request, requestId: 'selected-approved-successor',
    sourceRunId: test.started.run.id }, () => {})
  if (later.reviewerSessionId === null) throw new Error('Selected reviewer missing')
  await test.decide(later.id, later.reviewerSessionId, 'approve')
  const approved = test.ctx.nativeReviews.get(later.id)!
  const original = test.ctx.nativeReviews.get(first.id)!
  const run = test.registry.getRun(test.started.run.id)
  const selectedDecision = test.registry.getAcceptanceDecision(run.id)!
  const originalDecision = test.registry.snapshot(test.space.id).acceptances.find(item => item.id === run.id)!
  const selected = test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')!
  const wrong = await test.registry.selectTaskEvidenceCandidate(run.id, 'owner', { expectedCandidateId: selected.id,
    artifacts: failed.candidateArtifacts!,
    inputPins: failed.currentInputPins!.map(({ pageId, revisionId }) => ({ pageId, revisionId })) })
  const restoration = { previousVersionDigest: failed.versionDigest, restoredAt: new Date().toISOString() }
  await test.plugin.dispose()
  await test.registryPlugin.dispose()
  const store = await test.ctx.storageDomain.open(spaceDomainSpec)
  const meta = store.table('task_meta').get(test.task.page.id)!
  const { candidateId: _selectedCandidate, ...metadata } = meta
  await store.table('task_meta').put(test.task.page.id, { ...metadata,
    ...(selection === 'missing' ? {} : { candidateId: wrong.id }) })
  for (const [id, candidate] of store.table('task_evidence_candidates').entries()) {
    if (candidate.taskId === test.task.page.id && (selection === 'missing' || id !== wrong.id)) {
      await store.table('task_evidence_candidates').delete(id)
    } else if (id === wrong.id && selection === 'migration_owned') {
      await store.table('task_evidence_candidates').put(id, { ...candidate, createdAt: restoration.restoredAt })
    }
  }
  for (const id of [run.id, later.ruleId]) {
    const receipt = store.table('acceptances').get(id)!
    const { candidateId: _candidate, ...legacy } = receipt
    await store.table('acceptances').put(id, legacy)
  }
  await store.close()
  const reviews = await test.ctx.storageDomain.open(Domain.defineDomain({ name: 'native_reviews', version: 1,
    tables: { requests: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  for (const record of [original, failed, approved]) {
    const { candidateId: _candidate, candidateRestoration: _restoration, decisionProtocolVersion: _version,
      criterionRequirements: _requirements, criterionResults: _results, ...legacy } = record
    await reviews.table('requests').put(record.id, { ...legacy,
      ...(record.id === failed.id && selection === 'migration_owned' ? { candidateId: wrong.id, candidateRestoration: restoration } : {}) })
  }
  await reviews.close()
  await test.ctx.plugin(SpaceRegistry)
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2, runtime: test.runtime,
    maxReviewsPerTask: 4, maxReviewDecisionContinuations: 0,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30000 })
  const registry = test.ctx.spaceRegistry, snapshot = registry.snapshot(test.space.id)
  const restored = snapshot.taskMeta.find(item => item.pageId === test.task.page.id)
  expect(registry.getAcceptanceDecision(run.id)).toMatchObject({ id: selectedDecision.id, ruleId: later.ruleId })
  expect(registry.getRun(run.id)).toEqual(run)
  expect(restored?.currentAcceptance?.current).toBe(selection !== 'explicit_selection')
  expect(registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')?.id)
    .toBe(selection === 'explicit_selection' ? wrong.id : approvedCandidate.id)
  expect(registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')?.inputPins)
    .toEqual(selection === 'explicit_selection' ? wrong.inputPins : approvedCandidate.inputPins)
  expect(snapshot.acceptances.find(item => item.id === run.id)).toMatchObject({ basis: originalDecision.basis, ruleId: original.ruleId })
  expect(test.ctx.nativeReviews.get(failed.id)).toMatchObject({ phase: 'failed', pendingDecision: null, findings: failed.findings })
  expect(test.ctx.nativeReviews.get(approved.id)).toMatchObject({ phase: 'approved', candidateId: null })
  expect(test.prompts).toHaveLength(3)
})

it.each(['exact', 'changed_pin'] as const)
('normalizes only sparse legacy candidates with the same approved evidence across repeated startup (%s)', async (evidence) => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  await test.decide(review.id, review.reviewerSessionId, 'approve')
  const approved = test.ctx.nativeReviews.get(review.id)!
  const selected = test.registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')!
  const { id: _id, ...candidate } = selected
  const inputPins = approved.currentInputPins!.map(pin => ({ ...pin, anchor: null }))
  if (evidence === 'changed_pin') {
    const page = test.registry.getPage(test.task.page.id)!
    const revision = await test.registry.appendRevision(page.id, page.headRevisionId, { text: 'A different selected context.' })
    const changed = test.registry.resolveReadableRevision(page.id, 'owner', revision.id)!
    inputPins[0] = { pageId: page.id, revisionId: revision.id,
      digest: createHash('sha256').update(JSON.stringify(changed)).digest('hex'), anchor: null }
  }
  const legacyCandidate = { ...candidate, inputPins }
  const { createdAt: _createdAt, ...legacyEvidence } = legacyCandidate
  const legacyId = TaskEvidenceCandidateId(createHash('sha256').update(JSON.stringify(legacyEvidence,
    (_key, value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)).digest('hex'))
  expect(legacyId).not.toBe(selected.id)
  await test.plugin.dispose(); await test.registryPlugin.dispose()
  const store = await test.ctx.storageDomain.open(spaceDomainSpec)
  const meta = store.table('task_meta').get(test.task.page.id)!
  const { acceptedDecisionId: _selectedDecision, ...legacyMeta } = meta
  await store.table('task_evidence_candidates').put(legacyId, legacyCandidate)
  await store.table('task_meta').put(test.task.page.id, { ...legacyMeta, candidateId: legacyId })
  const receipt = store.table('acceptances').get(test.started.run.id)!
  const { candidateId: _receiptCandidate, artifacts: _artifacts, reviewedInputs: _inputs,
    requirementDigest: _requirements, ...legacyReceipt } = receipt
  await store.table('acceptances').put(test.started.run.id, legacyReceipt)
  await store.close()
  const records = await test.ctx.storageDomain.open(Domain.defineDomain({ name: 'native_reviews', version: 1,
    tables: { requests: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  const { candidateId: _reviewCandidate, candidateArtifacts: _candidates, criteriaSnapshot: _snapshot, versionDigest: _versionDigest,
    decisionProtocolVersion: _protocol, criterionRequirements: _criteria, criterionResults: _results, ...legacyReview } = approved
  try { await records.table('requests').put(review.id, legacyReview) } finally { await records.close() }
  const config = { autoReview: false, autoReviewMaxParallel: 2, runtime: test.runtime,
    maxReviewsPerTask: 4, maxReviewDecisionContinuations: 0,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30000 }
  let registryPlugin = await test.ctx.plugin(SpaceRegistry)
  let native = await test.ctx.plugin(NativeReviewController, config)
  for (let startup = 0; startup < 2; startup++) {
    const registry = test.ctx.spaceRegistry
    expect(registry.snapshot(test.space.id).taskMeta.find(item => item.pageId === test.task.page.id)?.currentAcceptance?.current)
      .toBe(evidence === 'exact')
    expect(registry.getTaskEvidenceCandidate(test.task.page.id, 'owner')?.id).toBe(evidence === 'exact' ? selected.id : legacyId)
    expect(registry.getAcceptanceDecision(test.started.run.id)).toMatchObject(legacyReceipt)
    if (startup === 0) {
      await native.dispose(); await registryPlugin.dispose()
      registryPlugin = await test.ctx.plugin(SpaceRegistry); native = await test.ctx.plugin(NativeReviewController, config)
    }
  }
  expect(test.ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'approved', candidateId: null, criterionResults: [] })
  expect(test.prompts).toHaveLength(1)
})

it('replays typed reviewer references with optional undefined metadata across durable reload', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer missing')
  const observation = { reference: dataReference.parse({ target: { sourceKind: 'space', scopeId: test.space.id,
    objectId: test.output.page.id }, selection: { mode: 'pinned', versionId: test.output.revision.id }, anchor: undefined }),
  digest: null, range: null, truncated: false, availability: 'readable' as const, retention: 'source' as const }
  const call = { callId: ToolCallId('typed-optional-review-read'), name: 'data_object_read' }
  const id = await test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, observation, call, 0)
  expect(Object.hasOwn(test.ctx.nativeReviews.observedReads(review.id, 'owner')[0]!.reference, 'anchor')).toBe(false)
  expect(await test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, observation, call, 0)).toBe(id)
  await test.plugin.dispose()
  await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2, runtime: test.runtime,
    maxReviewsPerTask: 4, maxReviewDecisionContinuations: 0,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30000 })
  expect(await test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, observation, call, 0)).toBe(id)
  expect(test.ctx.nativeReviews.observedReads(review.id, 'owner')).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).acceptances).toEqual([])
  expect(test.prompts).toHaveLength(1)
})

it('rejects the removed lifetime rework configuration before registering services', () => {
  const ctx = new Context()
  const config = { maxReworksPerTask: 2, projectMaxAttemptsPerTask: 1 }
  expect(() => new SpaceController(ctx, config))
    .toThrow('maxReworksPerTask was removed; use projectMaxAttemptsPerTask')
  expect(ctx.get('spaceController')).toBeUndefined()
  expect(SpaceController.Config({ projectMaxAttemptsPerTask: 1, maxReviewsPerTask: 2 }))
    .toMatchObject({ projectMaxAttemptsPerTask: 1, maxReviewsPerTask: 2 })
})

async function interruptedReviewRead(kind: 'read' | 'unknown' | 'cancelled' | 'exhausted' | 'revoked', toolName?: string) {
  const test = await fixture(true, 4, false, kind === 'exhausted' ? 0 : 1)
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  const agent = test.ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('Reviewer Agent missing')
  const callId = ToolCallId('crash-tail-tool'), name = toolName ?? (kind === 'unknown' ? 'canti_task_apply' : 'project_graph_overview')
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('step/start', { turn: 1, step: 1 })
  agent.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
    source: { provider: 'fixture', model: 'reviewer' }, content: [{ type: 'tool-call', id: callId, name, arguments: '{}' }] }) },
  { surfaceOp: 'append' })
  agent.session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: '{}' })
  await test.plugin.dispose()
  // Agent-loop restoration closes a started call with this durable unknown-outcome result before publishing the idle Agent.
  agent.session.append('tool/result', { turn: 1, step: 1,
    error: { name: 'ToolOutcomeUnknownError', code: TOOL_OUTCOME_UNKNOWN },
    message: createToolResultMessage({ callId, isError: true, content: [{ type: 'text', text: 'The call was interrupted.' }] }) },
  { surfaceOp: 'append' })
  agent.session.append('step/end', { turn: 1, step: 1 })
  agent.session.append('turn/end', { turn: 1, reason: kind === 'cancelled' ? { kind: 'aborted', reason: { kind: 'user' } }
    : { kind: 'interrupted' } })
  if (kind === 'revoked') await test.registry.setAgentStatus(test.reviewer.id, 'paused')
  let published = false
  const get = test.ctx.agents.get.bind(test.ctx.agents)
  vi.spyOn(test.ctx.agents, 'get').mockImplementation(id => id === agent.id && !published ? undefined : get(id))
  const open = test.runtime.openSession.bind(test.runtime)
  const reopening = vi.spyOn(test.runtime, 'openSession').mockImplementation(async (request) => {
    if (request.existingSessionId === agent.id) published = true
    return open(request)
  })
  const restored = await test.ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, maxReviewDecisionContinuations: kind === 'exhausted' ? 0 : 1,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000 })
  return { ...test, review, agent, restored, reopening }
}

it('restores one bounded interrupted graph read in the same reviewer Session without repeating producer work', async () => {
  const test = await interruptedReviewRead('read')
  const { review, agent, ctx } = test
  expect(test.reopening).toHaveBeenCalledExactlyOnceWith({ mountWorkspaceId: null, existingSessionId: agent.id, unmountedCwd: null })
  expect(ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'reviewing', reviewerSessionId: agent.id,
    candidateId: review.candidateId, versionDigest: review.versionDigest, continuationCount: 1, continuationAllowance: 1,
    lastSettledTurn: 1, pendingRecovery: { turn: 1 } })
  const continuation = test.continuations[0]
  if (continuation === undefined) throw new Error('Interrupted read continuation missing')
  expect(test.continuations).toHaveLength(1)
  expect(test.prompts).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).runs).toHaveLength(1)
  agent.inbox.remove(continuation.id)
  agent.session.append('user/message', continuation, { surfaceOp: 'append' })
  await expect.poll(() => ctx.nativeReviews.get(review.id)?.pendingRecovery).toBeNull()
  expect(agent.session.deriveMessages().find(message => message.id === continuation.id)).toEqual(continuation)
  const text = continuation.content.map((part) => {
    if (part.type !== 'text') throw new Error('Continuation must retain its complete textual instruction')
    return part.text
  }).join('\n')
  expect(continuation.source).toMatchObject({ kind: 'native-context', sections: [
    { name: `orsus:review-recovery:${review.id}:1`, text },
  ] })
  await expect(`${text.replaceAll(review.id, '<review-id>')}\n`)
    .toMatchFileSnapshot('./fixtures/native-interrupted-read-recovery.expected.md')
  await test.restored.dispose()
  await ctx.plugin(NativeReviewController, { autoReview: false, autoReviewMaxParallel: 2,
    runtime: test.runtime, maxReviewsPerTask: 4, maxReviewDecisionContinuations: 1,
    reviewDecisionRetryDelayMs: 0, reviewDecisionRetryMaxDelayMs: 30_000 })
  expect(ctx.nativeReviews.get(review.id)).toMatchObject({ reviewerSessionId: agent.id, continuationCount: 1 })
  expect(test.continuations).toHaveLength(1)
  expect(test.prompts).toHaveLength(1)
  expect(ctx.nativeReviews.list(test.task.page.id)).toHaveLength(1)
})

it.each(['unknown', 'cancelled', 'exhausted', 'revoked'] as const)(
  'does not resume a %s interrupted reviewer or grant another continuation', async (kind) => {
    const test = await interruptedReviewRead(kind)
    expect(test.ctx.nativeReviews.get(test.review.id)).toMatchObject({ phase: kind === 'cancelled' ? 'cancelled' : 'failed',
      continuationCount: 0, reviewerSessionId: test.agent.id })
    expect(test.continuations).toEqual([])
    expect(test.prompts).toHaveLength(1)
    expect(test.registry.snapshot(test.space.id).runs).toHaveLength(1)
    if (kind === 'unknown') {
      expect(test.ctx.nativeReviews.get(test.review.id)?.failureDetail?.code).toBe(TOOL_OUTCOME_UNKNOWN)
      await expect(test.ctx.nativeReviews.request({ ...test.request, requestId: 'must-not-bypass-unknown-tool' }, () => {}))
        .rejects.toThrow('unknown outcome')
      expect(test.ctx.nativeReviews.list(test.task.page.id)).toHaveLength(1)
      await expect(test.ctx.nativeReviews.recordEvidenceRead(test.agent.id, {
        reference: { target: { sourceKind: 'space', scopeId: test.space.id, objectId: test.output.page.id },
          selection: { mode: 'pinned', versionId: test.output.revision.id } }, digest: null,
        range: { unit: 'metadata', start: 0, end: 1 }, truncated: false, availability: 'metadata-only', retention: 'source',
      }, { callId: ToolCallId('blocked-unknown-review-read'), name: 'canti_content_read' }, 0))
        .rejects.toThrow('no longer authorized')
      expect(test.ctx.nativeReviews.observedReads(test.review.id, 'owner')).toEqual([])
    }
  },
)

it('validates reviewer authority once per synchronous observation while preserving live exact-version checks', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  const sessionId = review.reviewerSessionId, reads = vi.spyOn(test.registry, 'snapshot')
  test.ctx.nativeReviews.withReadObservation(sessionId, () => {
    for (let index = 0; index < 20; index++) {
      expect(test.ctx.nativeReviews.readRevision(sessionId, test.output.page.id).id).toBe(test.output.revision.id)
    }
    expect(reads).toHaveBeenCalledTimes(1)
    expect(() => test.ctx.nativeReviews.readRevision(sessionId, test.output.page.id, 'unadmitted-version'))
      .toThrow('outside this independent review')
    test.ctx.emit('space/changed', { spaceId: test.space.id, reason: 'authority-rechecked' })
    test.ctx.nativeReviews.readRevision(sessionId, test.output.page.id)
    expect(reads).toHaveBeenCalledTimes(2)
    const resolve = test.registry.resolveReadableRevision.bind(test.registry)
    vi.spyOn(test.registry, 'resolveReadableRevision').mockImplementation((...args) => args[0] === test.output.page.id
      ? undefined : resolve(...args))
    expect(() => test.ctx.nativeReviews.readRevision(sessionId, test.output.page.id)).toThrow('unavailable')
  })
  const before = reads.mock.calls.length
  expect(() => test.ctx.nativeReviews.readRevision(sessionId, test.output.page.id)).toThrow('unavailable')
  expect(reads.mock.calls.length).toBe(before + 1)
})

it.each(['project_graph_expand', 'project_graph_path', 'project_graph_changes', 'project_graph_inspect',
  'project_execution_next'])('resumes an interrupted pure graph query %s within the retained allowance', async (name) => {
  const test = await interruptedReviewRead('read', name)
  expect(test.ctx.nativeReviews.get(test.review.id)).toMatchObject({ phase: 'reviewing', reviewerSessionId: test.agent.id,
    candidateId: test.review.candidateId, versionDigest: test.review.versionDigest, continuationCount: 1, continuationAllowance: 1 })
  expect(test.continuations).toHaveLength(1)
  expect(test.prompts).toHaveLength(1)
  expect(test.registry.snapshot(test.space.id).runs).toHaveLength(1)
})

it.each(['project_checkpoint', 'project_command', 'bash', 'unrecognized-tool'])(
  'blocks interrupted %s instead of classifying it as a pure graph query', async (name) => {
    const test = await interruptedReviewRead('unknown', name)
    expect(test.ctx.nativeReviews.get(test.review.id)).toMatchObject({ phase: 'failed', continuationCount: 0,
      failureDetail: { code: TOOL_OUTCOME_UNKNOWN } })
    expect(test.continuations).toEqual([])
    expect(test.prompts).toHaveLength(1)
  },
)

it('validates one queued reviewer read once while rejecting an unadmitted exact version', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  const observation = { reference: { target: { sourceKind: 'space', scopeId: test.space.id, objectId: test.output.page.id },
    selection: { mode: 'pinned' as const, versionId: test.output.revision.id } }, digest: null,
  range: { unit: 'metadata', start: 0, end: 1 }, truncated: false, availability: 'metadata-only' as const, retention: 'source' as const }
  const call = { callId: ToolCallId('one-review-read-validation'), name: 'canti_content_read' }
  const snapshots = vi.spyOn(test.registry, 'snapshot')
  await test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, observation, call, 0)
  expect(snapshots).toHaveBeenCalledTimes(1)
  await expect(test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, { ...observation,
    reference: { ...observation.reference, selection: { mode: 'pinned', versionId: 'unadmitted-version' } } },
  { ...call, callId: ToolCallId('denied-observed-version') }, 0)).rejects.toThrow('outside this independent review')
  expect(snapshots).toHaveBeenCalledTimes(2)
  expect(test.ctx.nativeReviews.observedReads(review.id, 'owner')).toHaveLength(1)
})

it('rechecks reviewer authority after a queued read waits for another observation to persist', async () => {
  const test = await fixture()
  const review = await test.ctx.nativeReviews.request(test.request, () => {})
  if (review.reviewerSessionId === null) throw new Error('Reviewer Session missing')
  const observation = { reference: { target: { sourceKind: 'space', scopeId: test.space.id, objectId: test.output.page.id },
    selection: { mode: 'pinned' as const, versionId: test.output.revision.id } }, digest: null,
  range: { unit: 'metadata', start: 0, end: 1 }, truncated: false, availability: 'metadata-only' as const, retention: 'source' as const }
  const entered = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>()
  // The original SQLite method requires its exact unit receiver.
  // oxlint-disable-next-line typescript/unbound-method
  const put = SqliteKvUnit.prototype.putRecord
  let held = false
  const barrier = vi.spyOn(SqliteKvUnit.prototype, 'putRecord').mockImplementation(async function (this: SqliteKvUnit, ...args) {
    if (args[0] === 'observed_reads' && !held) { held = true; entered.resolve(true); await release.promise }
    return put.call(this, ...args)
  })
  const first = test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, observation,
    { callId: ToolCallId('first-observed-read'), name: 'canti_content_read' }, 0)
  try {
    await entered.promise
    const denied = expect(test.ctx.nativeReviews.recordEvidenceRead(review.reviewerSessionId, observation,
      { callId: ToolCallId('queued-revoked-read'), name: 'canti_content_read' }, 0)).rejects.toThrow('no longer authorized')
    await test.registry.setAgentStatus(test.reviewer.id, 'paused')
    release.resolve(true)
    await Promise.all([first, denied])
  } finally { release.resolve(true); barrier.mockRestore(); await first }
  expect(test.ctx.nativeReviews.observedReads(review.id, 'owner')).toHaveLength(1)
  expect(test.ctx.nativeReviews.get(review.id)?.versionDigest).toBe(review.versionDigest)
})
