/** Automatic project verification retains accepted source authority and never executes unfinished business tasks. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { Context, Service } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import { z } from 'zod'
import SpaceRegistry, { currentRunArtifacts } from '@moonweaveai/orsus-space'
import { structuredPlan } from '@moonweaveai/orsus-space/types'
import AgentRegistry, { type Agent } from '@moonweaveai/orsus-agent'
import SessionStore, { SessionId, TOOL_OUTCOME_UNKNOWN, type UserMessage } from '@moonweaveai/orsus-session'
import SessionProjections from '@moonweaveai/orsus-session-projection'
import PermissionPresets from '@moonweaveai/orsus-permission-presets'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import { nativeTaskRevision } from '@moonweaveai/orsus-workspace-tools'
import { createContentCapabilities, type OrsusCallContext } from '@moonweaveai/orsus-workspace-tools'
import { ToolCallId, createAssistantMessage, createToolResultMessage } from '@moonweaveai/orsus-llm'
import { brandString } from '@moonweaveai/orsus-brand'
import { type NativeReviewRecord } from '../src/native-review.ts'
import NativeReviewController from './fixtures/review-runtime.ts'
import { NativeProjectRuns } from '../src/project-run.ts'
import type { ReplyRuntime } from '../src/reply.ts'
import type SpaceController from '../src/index.ts'
import { nativeReadObserver } from '../src/native-read-observation.ts'
import { coverageTestTimeoutOptions } from '../../../../scripts/coverage-partitions.ts'

const laneTestTimeout = coverageTestTimeoutOptions(process.env.ORSUS_COVERAGE_TEST_TIMEOUT_MS).testTimeout ?? 0
const verificationTimeout = Math.max(30_000, laneTestTimeout)
// This full closure includes serial durable stage/review/delivery commits (37s alone, longer under load); preserve larger CI budgets.
const closureTimeout = Math.max(120_000, laneTestTimeout)
const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  for (const { ctx, root } of resources.splice(0).reverse()) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

async function fixture(accepted = true, automatic = true, retainedPerson = false, partial = false,
  historicalAttempts = 0, includeRawSource = false, maxReviewDecisionContinuations = 0, includeFeedbackReport = false) {
  const root = await mkdtemp(join(tmpdir(), 'orsus-automatic-project-verification-'))
  const ctx = new Context(); resources.push({ ctx, root })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresets, { presets: {
    'read-only': { sandbox: 'read-only', approval: 'ask' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
  } })
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Automatic verification')
  const human = retainedPerson ? await registry.inviteMember(space.id, null, 'Actual authorizer', 'member', 'secret') : null
  const actorId = human?.principalId ?? 'owner'
  const project = await registry.applyProject({ spaceId: space.id, actorId, requestId: 'project', action: 'create',
    project: { title: 'Verified report' } })
  const members = await Promise.all(['Researcher', 'Verifier'].map(name => registry.upsertAgent({ spaceId: space.id,
    name, duty: '', instructions: '', modelId: 'fixture/model', toolPreset: 'workspace-write',
    mayOwnTasks: true, avatar: { kind: 'monogram' } })))
  const [producer, verifier] = members
  if (producer === undefined || verifier === undefined) throw new Error('The fixture requires two independent members')
  if (human !== null) for (const member of members) {
    const request = { pageId: member.pageId, actorId: 'owner', granteePrincipalId: actorId,
      actions: ['read', 'comment'] as const, expiresAt: null, previewId: null }
    const previewId = await registry.share(request)
    await registry.share({ ...request, previewId })
  }
  const business = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Business research',
    bodyKind: 'prose', mediaType: 'text/plain', text: '', actorId })
  await registry.updatePage(business.page.id, { assigneeAgentId: producer.id })
  await registry.saveTask(business.page.id, 1, { objective: 'Research the primary sources', acceptanceCriteria: 'Source calculations match',
    expectedOutputs: ['Research report'] })
  await registry.relateTask({ taskPageId: business.page.id, actorId, requestId: 'business-project', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId })
  const pending = partial ? await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Later business research',
    bodyKind: 'prose', mediaType: 'text/plain', text: '', actorId }) : null
  if (pending !== null) {
    await registry.updatePage(pending.page.id, { assigneeAgentId: producer.id })
    await registry.saveTask(pending.page.id, 1, { objective: 'Check a later source', acceptanceCriteria: 'Later evidence is correct',
      expectedOutputs: ['Later research'] })
    await registry.relateTask({ taskPageId: pending.page.id, actorId, requestId: 'later-project', expectedRevision: 0,
      projectIds: [project.projectId], primaryProjectId: project.projectId })
    await registry.transitionTask(pending.page.id, 'queued', actorId)
  }
  const plan = await registry.applyPlan({ ownerPageId: project.projectId, actorId, requestId: 'plan', expectedRevision: 0,
    action: 'create_draft', plan: structuredPlan.parse({ goal: 'Verified final result',
      phases: [{ id: 'research', title: 'Research', acceptance: ['Every calculation is reproducible'],
        taskIds: partial ? [business.page.id] : [] },
      ...(pending === null ? [] : [{ id: 'later', title: 'Later research', acceptance: ['Later calculations match'], taskIds: [pending.page.id] }])],
      milestones: [{ id: 'verified', title: 'Research verified', phaseId: 'research', acceptance: ['All evidence supports the conclusion'],
        taskIds: partial ? [business.page.id] : [] },
      ...(pending === null ? [] : [{ id: 'later-verified', title: 'Later verified', phaseId: 'later',
        acceptance: ['Later evidence supports the conclusion'], taskIds: [pending.page.id] }])],
      acceptanceRules: ['Final claims cite exact accepted evidence'] }) })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId, requestId: 'activate', expectedRevision: plan.revision,
    action: 'activate' })
  await registry.transitionTask(business.page.id, 'queued', 'owner')
  for (let index = 0; index < historicalAttempts; index++) {
    const old = await registry.startRun({ taskPageId: business.page.id, ownerPrincipalId: producer.id,
      actorId, readablePageIds: [business.page.id], toolPreset: 'workspace-write' })
    await registry.setRunPhase(old.run.id, 'cancelled', 'Historical explicitly stopped attempt', null)
    await registry.reopenTask(business.page.id, 'Explicitly authorize the next historical attempt', actorId)
  }
  const rawSource = includeRawSource ? await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Original primary source',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Original source calculations.', actorId: 'owner' }) : null
  if (rawSource !== null) {
    await registry.setAudience(rawSource.page.id, 'private', 'owner')
    await registry.appendRevision(rawSource.page.id, rawSource.revision.id, { text: 'Later source calculations.' })
    if (actorId !== 'owner') {
      const request = { pageId: rawSource.page.id, actorId: 'owner', granteePrincipalId: actorId,
        actions: ['read'] as const, pinRevisionId: rawSource.revision.id, expiresAt: null, previewId: null }
      const previewId = await registry.share(request)
      await registry.share({ ...request, previewId })
    }
  }
  const feedbackReport = includeFeedbackReport ? await registry.createPage({ spaceId: space.id, kind: 'content',
    title: 'Shared review report', bodyKind: 'prose', mediaType: 'text/plain', text: 'The original independent review record.', actorId }) : null
  const source = await registry.startRun({ taskPageId: business.page.id, ownerPrincipalId: producer.id,
    actorId, readablePageIds: [business.page.id, ...(rawSource === null ? [] : [rawSource.page.id]),
      ...(feedbackReport === null ? [] : [feedbackReport.page.id])],
    inputRevisionIds: [...(rawSource === null ? [] : [{ pageId: rawSource.page.id, revisionId: rawSource.revision.id }]),
      ...(feedbackReport === null ? [] : [{ pageId: feedbackReport.page.id, revisionId: feedbackReport.revision.id }])],
    toolPreset: 'workspace-write' })
  const output = await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Accepted research',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Retained source calculations.', actorId })
  await registry.registerRunArtifacts(source.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'source-v1', evidence: 'Calculations independently compared to the primary source.' }])
  await registry.submitRun(source.run.id)
  if (accepted) await registry.acceptRun(source.run.id, actorId, 'Original evidence independently checked')
  const launches: string[] = [], prompts: string[] = []
  let nextSession = 0
  const unused = (): never => { throw new Error('The verification lifecycle fixture never invokes a model') }
  const runtime: ReplyRuntime = {
    openSession: async (input) => {
      if (input.existingSessionId !== null) return input.existingSessionId
      const session = ctx.sessions.create(SessionId(`auto-verification-${++nextSession}`), { meta: { cwd: root } })
      const nextTurn: UserMessage[] = []
      const agent = { id: session.id, session, ctx, status: 'idle', options: {}, cancel: () => {},
        inbox: { nextTurn, nextStep: [], clear: unused, append: unused, prepend: unused, replace: unused,
          remove: (id: string) => {
            const index = nextTurn.findIndex(message => message.id === id)
            if (index < 0) return false
            nextTurn.splice(index, 1); return true
          }, splice: unused }, followup: (message: UserMessage) => { nextTurn.push(message) }, inject: unused, steer: unused, send: unused,
        runMaintenance: unused, whenIdle: async () => {} } as Agent
      await ctx.agents.register(agent)
      return String(session.id)
    },
    installPersona: async () => {}, prompt: async (_id, text) => { prompts.push(text) }, whenSettled: async () => '',
  }
  const reviewOptions = { runtime, autoReview: false, autoReviewMaxParallel: 2,
    maxReviewsPerTask: 4, reviewDecisionRetryDelayMs: 0,
    reviewDecisionRetryMaxDelayMs: 30_000, maxReviewDecisionContinuations }
  const reviewPlugin = await ctx.plugin(NativeReviewController, reviewOptions)
  ctx.provide('spaceController', { isSettling: () => false, dispatchDecisions: { decide: async () => ({ mode: 'spawn' as const, sessionId: null, reason: 'Fixture Agent selects isolated verification work.' }) }, executeHeldRun: async (started: Parameters<SpaceController['executeHeldRun']>[0]) => {
    const id = await runtime.openSession({ mountWorkspaceId: null, existingSessionId: null, unmountedCwd: root })
    await registry.attachRunSession(started.run.id, id)
    await registry.activateRun(started.run.id)
    launches.push(started.run.taskPageId)
    return { run: registry.getRun(started.run.id), workSet: registry.getRunWorkSet(started.run.id) }
  } })
  const limits = { maxParallel: 1, maxAttemptsPerTask: 2, maxTasks: 6, autoVerifyCompletedProjects: automatic }
  const plugin = await ctx.plugin(NativeProjectRuns, limits)
  const completeVerification = async (taskId: string) => {
    const run = registry.snapshot(space.id).runs.find(item => item.taskPageId === taskId && item.endedAt === null)
    if (run === undefined) throw new Error('The verification worker is unavailable')
    const before = registry.getPage(taskId)
    if (before === undefined) throw new Error('The canonical report task is unavailable')
    const revision = await registry.appendRevision(taskId, before.headRevisionId,
      { text: 'Fixture evidence for each original criterion.' }, { authorPrincipalId: 'owner' })
    const candidate = { page: before, revision }
    await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: candidate.page.id,
      revisionId: candidate.revision.id, version: candidate.revision.id, evidence: 'Independent fixture evidence retained.' }])
    await registry.submitRun(run.id)
    await vi.waitFor(() => { expect(ctx.nativeReviews.list(taskId).some(item => item.phase === 'reviewing')).toBe(true) })
    const review = ctx.nativeReviews.list(taskId).find(item => item.phase === 'reviewing')
    const page = registry.getPage(taskId)
    if (review?.reviewerSessionId == null || page === undefined) throw new Error('The independent reviewer is unavailable')
    expect(review.reviewerAgentId).not.toBe(run.ownerPrincipalId)
    await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id,
      decision: 'approve', criterionResults: passedCriterionResults(review), comment: 'Independently checked every fixture criterion against retained evidence.',
      expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), requestId: `approve-${taskId}` }, new AbortController().signal)
  }
  return { root, ctx, registry, space, project, business, pending, source, rawSource, feedbackReport, output, members, producer, verifier,
    actorId, launches, prompts,
    limits, plugin, reviewPlugin, reviewOptions, completeVerification }
}



async function canonicalReport(registry: SpaceRegistry, taskId: string, text: string) {
  const page = registry.getPage(taskId)
  if (page === undefined) throw new Error('The canonical verification page is required')
  const revision = await registry.appendRevision(taskId, page.headRevisionId, { text }, { authorPrincipalId: 'owner' })
  return { page, revision }
}


function passedCriterionResults(review: NativeReviewRecord) {
  const artifact = review.artifacts[0]
  if (artifact === undefined) throw new Error('An exact admitted candidate is required for criterion evidence')
  return review.criterionRequirements.map(requirement => ({ criterionId: requirement.id, status: 'passed' as const,
    evidence: [{ pageId: artifact.pageId, revisionId: artifact.revisionId }], comment: 'Independently checked this required criterion.' }))
}

async function selectWorkingEvidence(registry: SpaceRegistry, taskId: string, actorId = 'owner') {
  const page = registry.getPage(taskId)
  if (page === undefined) throw new Error('The selected task is required')
  const meta = registry.snapshot(page.spaceId, actorId).taskMeta.find(item => item.pageId === taskId)
  if (meta?.acceptedRunId == null) throw new Error('The historical accepted task is required')
  const run = registry.getRun(meta.acceptedRunId)
  const candidate = registry.getTaskEvidenceCandidate(taskId, actorId)
  const artifacts = currentRunArtifacts(registry.getAcceptanceDecision(run.id)?.artifacts ?? run.artifacts).map((artifact) => {
    const revision = registry.resolveReadableRevision(artifact.pageId, actorId)
    if (revision === undefined) throw new Error('The explicit working candidate must be readable')
    return { ...artifact, revisionId: revision.id, mediaType: revision.mediaType,
      digest: revision.digest ?? (revision.text === null ? null : createHash('sha256').update(revision.text).digest('hex')) }
  })
  return registry.selectTaskEvidenceCandidate(run.id, actorId, { expectedCandidateId: candidate?.id ?? null, artifacts })
}

it('associates actual tool reads with the producer and freezes their immutable identities only at submission', async () => {
  const test = await fixture()
  const { ctx, registry, space, output, launches } = test
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const run = registry.snapshot(space.id).runs.find(item => item.taskPageId === launches[0] && item.endedAt === null)
  if (run?.sessionId == null) throw new Error('The actual producer Session is required')
  const agent = ctx.agents.get(SessionId(run.sessionId)), workSet = registry.getRunWorkSet(run.id)
  if (agent === undefined) throw new Error('The actual producer is required')
  const onRead = nativeReadObserver(ctx, agent.session, () => ({ actorId: 'owner',
    scopes: [{ sourceKind: 'space', scopeId: space.id }], sessionId: String(agent.session.id), runId: run.id, workSetId: workSet.id }))
  const content = createContentCapabilities(registry, { spaceId: space.id, actorId: 'owner', onRead,
    assertRead: (pageId) => { registry.assertWorkSetPage(workSet.id, pageId, 'read') },
    assertWrite: () => { throw new Error('The evidence-read fixture does not write content') },
    assertSpace: () => {}, assertDestination: () => {},
    readRevision: (pageId, revisionId) => {
      const revision = registry.resolveWorkSetRevision(workSet.id, pageId, revisionId)
      if (revision === undefined) throw new Error('The exact producer input is unavailable')
      return revision
    } })
  const call = { callId: brandString<OrsusCallContext['callId']>('actual-producer-source-read'), name: 'canti_content_read' }
  const args = { refs: [{ spaceId: space.id, nodeId: output.page.id, revision: output.revision.id, range: { start: 0, end: 10 } }],
    view: 'content' as const, limit: 5 }
  await content.contentRead(args, new AbortController().signal, call)
  await content.contentRead(args, new AbortController().signal, call)
  const reads = registry.getTaskEvidenceReads(run.id, 'owner')
  expect(reads).toHaveLength(1)
  expect(reads[0]).toMatchObject({ runId: run.id, sessionId: run.sessionId, toolCallId: call.callId, toolName: call.name,
    reference: { target: { sourceKind: 'space', scopeId: space.id, objectId: output.page.id },
      selection: { mode: 'pinned', versionId: output.revision.id } },
    range: { unit: 'characters', start: 0, end: 5 }, truncated: true, retention: 'source', availability: 'readable' })
  expect(registry.getTaskEvidenceCandidate(run.taskPageId, 'owner')).toBeUndefined()
  await test.completeVerification(run.taskPageId)
  expect(registry.getTaskEvidenceCandidate(run.taskPageId, 'owner')?.observedReadIds).toEqual(reads.map(read => read.id))
  await expect(content.contentRead(args, new AbortController().signal, { ...call,
    callId: brandString<OrsusCallContext['callId']>('ended-producer-cannot-read') })).rejects.toThrow('not running')
  expect(registry.getTaskEvidenceReads(run.id, 'owner')).toEqual(reads)
}, verificationTimeout)

it('inherits exact original source revisions for automatic verification without source writes or unrelated reads', async () => {
  const { ctx, registry, project, rawSource, space, launches, actorId, source } = await fixture(true, true, true, false, 0, true)
  if (rawSource === null) throw new Error('The original source is required')
  await vi.waitFor(() => { expect(launches, JSON.stringify(ctx.nativeProjectRuns.autoState(project.projectId))).toHaveLength(1) })
  const stage = registry.snapshot(space.id).runs.find(run => run.taskPageId === launches[0])
  if (stage === undefined) throw new Error('The verification attempt is required')
  expect(stage.inputPins).toContainEqual({ pageId: rawSource.page.id, revisionId: rawSource.revision.id, anchor: null })
  expect(registry.getRun(source.run.id).inputPins).toContainEqual({
    pageId: rawSource.page.id, revisionId: rawSource.revision.id, anchor: null,
  })
  expect(registry.getPage(rawSource.page.id)?.headRevisionId).not.toBe(rawSource.revision.id)
  const work = registry.getRunWorkSet(stage.id)
  expect(work.authorizedBy).toBe(actorId)
  expect(registry.resolveWorkSetRevision(work.id, rawSource.page.id)?.id).toBe(rawSource.revision.id)
  expect(() => { registry.assertWorkSetPage(work.id, rawSource.page.id, 'write') }).toThrow('scope')
  const unrelated = await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Unrelated source',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Unrelated', actorId })
  expect(() => { registry.assertWorkSetPage(work.id, unrelated.page.id, 'read') }).toThrow('scope')
}, verificationTimeout)

it('leaves automatic verification pending when the retained authorizer loses an original source revision', async () => {
  const { ctx, registry, project, rawSource, actorId, launches, limits, plugin } = await fixture(true, false, true, false, 0, true)
  if (rawSource === null) throw new Error('The original source is required')
  await plugin.dispose()
  expect(await registry.revoke(rawSource.page.id, actorId)).toBe(true)
  await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: true })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.autoState(project.projectId)?.reason).toContain('page grant') })
  expect(ctx.nativeProjectRuns.list(project.projectId, actorId)).toEqual([])
  expect(launches).toEqual([])
  expect(() => { registry.assertPageAction(rawSource.page.id, actorId, 'read', rawSource.revision.id) }).toThrow('page grant')
}, verificationTimeout)

it('automatically verifies an already accepted legacy project and independently accepts its milestone and delivery without GUI reads', async () => {
  const test = await fixture()
  const { ctx, registry, project, business, space, launches } = test
  await vi.waitFor(() => { expect(launches, JSON.stringify(ctx.nativeProjectRuns.autoState(project.projectId))).toHaveLength(1) })
  const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (record === undefined) throw new Error('The project verification was not retained')
  expect(record).toMatchObject({ verificationOnly: true, taskIds: [business.page.id], phase: 'running' })
  expect(launches[0]).not.toBe(business.page.id)
  const milestoneTask = record.milestoneTasks['verified']
  if (milestoneTask === undefined) throw new Error('The milestone verification task was not recorded')
  const agreement = registry.snapshot(space.id).taskMeta.find(item => item.pageId === milestoneTask)
  expect(agreement?.objective).toContain('every accepted business task and its exact artifacts')
  expect(agreement?.acceptanceCriteria).toContain('Every calculation is reproducible')
  await test.completeVerification(milestoneTask)
  await vi.waitFor(() => { expect(launches, JSON.stringify(ctx.nativeProjectRuns.get(record.id))).toHaveLength(2) })
  const delivery = ctx.nativeProjectRuns.get(record.id).deliveryTaskId
  if (delivery === null) throw new Error('The final delivery verification task was not recorded')
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === delivery)?.acceptanceCriteria)
    .toContain('Every calculation is reproducible')
  await test.completeVerification(delivery)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase, JSON.stringify(ctx.nativeProjectRuns.get(record.id))).toBe('completed') })
  expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances).toHaveLength(1)
  expect(registry.structuredPlan(project.projectId, 'owner').versions[0]?.plan.phases[0]?.taskIds).toEqual([])
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id)).toHaveLength(1)
  for (let i = 0; i < 8; i++) ctx.emit('space/changed', { spaceId: space.id, reason: 'verification-test' })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.autoState(project.projectId)?.phase).toBe('completed') })
  expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toHaveLength(1)
  expect(launches, JSON.stringify(ctx.nativeProjectRuns.get(record.id))).toHaveLength(2)
}, verificationTimeout)

it.each([true, false])('projects archived delivery completion=%s before automatic admission and never starts archived work', async (delivered) => {
  const test = await fixture(true, delivered)
  const { ctx, registry, project, space, business, launches, plugin, limits } = test
  if (delivered) {
    await vi.waitFor(() => { expect(launches).toHaveLength(1) })
    const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
    const milestone = record?.milestoneTasks['verified']
    if (record === undefined || milestone === undefined) throw new Error('The automatic stage is retained')
    await test.completeVerification(milestone)
    await vi.waitFor(() => { expect(launches).toHaveLength(2) })
    const delivery = ctx.nativeProjectRuns.get(record.id).deliveryTaskId
    if (delivery === null) throw new Error('The final verification is retained')
    await test.completeVerification(delivery)
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('completed') })
  }
  const receipts = registry.deliveryBaselineState(project.projectId, 'owner').acceptances
  await registry.applyProject({ spaceId: space.id, projectId: project.projectId, actorId: 'owner', requestId: 'archive-auto-state',
    action: 'archive', expectedRevision: registry.projectOverview(project.projectId, 'owner').revision })
  await plugin.dispose()
  await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: true })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.autoState(project.projectId)?.phase).toBe(delivered ? 'completed' : 'pending') })
  if (delivered) {
    expect(ctx.nativeProjectRuns.autoState(project.projectId)?.reason).toBeNull()
    const meta = registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.page.id)
    if (meta === undefined) throw new Error('The source agreement is retained')
    await registry.saveTask(business.page.id, meta.revision, { acceptanceCriteria: 'Additional independent evidence is required' })
    expect(ctx.nativeProjectRuns.autoState(project.projectId)?.phase).not.toBe('completed')
  } else {
    expect(ctx.nativeProjectRuns.autoState(project.projectId)?.reason).toContain('archived')
  }
  expect(registry.deliveryBaselineState(project.projectId, 'owner').acceptances).toEqual(receipts)
  expect(launches).toHaveLength(delivered ? 2 : 0)
}, verificationTimeout)

it('waits for real business acceptance and never dispatches a submitted original task', async () => {
  const { ctx, registry, project, source, launches } = await fixture(false)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.autoState(project.projectId)?.reason).toContain('independent acceptance') })
  expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toEqual([])
  expect(launches).toEqual([])
  await registry.acceptRun(source.run.id, 'owner', 'Independent source acceptance')
  await vi.waitFor(() => { expect(launches, JSON.stringify(ctx.nativeProjectRuns.autoState(project.projectId))).toHaveLength(1) })
  expect(launches).not.toContain(source.run.taskPageId)
})

it('blocks changed accepted source evidence without reexecuting business tasks or automatically retrying the plan', async () => {
  const { ctx, registry, project, business, output, source, space, launches } = await fixture()
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (record === undefined) throw new Error('The project verification was not retained')
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'Changed accepted evidence' })
  await selectWorkingEvidence(registry, business.page.id)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
  expect(ctx.nativeProjectRuns.get(record.id).reason).toContain('evidence changed')
  for (let i = 0; i < 8; i++) ctx.emit('space/changed', { spaceId: space.id, reason: 'verification-test' })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.autoState(project.projectId)?.reason).toContain('evidence changed') })
  expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toHaveLength(1)
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === source.run.taskPageId)).toHaveLength(1)
  expect(launches).toHaveLength(1)
})

it('resumes retained verification on service reload without creating duplicate workers', async () => {
  const { ctx, plugin, project, launches, limits } = await fixture()
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const initial = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (initial === undefined) throw new Error('The project verification was not retained')
  await plugin.dispose()
  await ctx.plugin(NativeProjectRuns, limits)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.autoState(project.projectId)?.projectRunId).toBe(initial.id) })
  expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toHaveLength(1)
  expect(launches).toHaveLength(1)
})

it('retains the actual source authorizer and blocks when that person loses current project access', async () => {
  const { ctx, registry, project, actorId, space, launches } = await fixture(true, true, true)
  await vi.waitFor(() => { expect(launches, JSON.stringify(ctx.nativeProjectRuns.autoState(project.projectId))).toHaveLength(1) })
  const record = ctx.nativeProjectRuns.list(project.projectId, actorId)[0]
  if (record === undefined) throw new Error('The project verification was not retained')
  expect(record.authorizer).toBe(actorId)
  expect(record.authorizer).not.toBe('owner')
  await registry.removeMember(space.id, 'owner', actorId)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
  expect(launches).toHaveLength(1)
})

it('does not dispatch business work after a source task is reopened', async () => {
  const { ctx, registry, project, business, launches, space } = await fixture()
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (record === undefined) throw new Error('The project verification was not retained')
  await registry.reopenTask(business.page.id, 'Recheck a changed input')
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id)).toHaveLength(1)
  expect(launches).toHaveLength(1)
})

it('leaves an existing explicit project execution in control when automatic verification is enabled on reload', async () => {
  const test = await fixture(true, false)
  const { ctx, registry, project, space, members, producer, verifier, business, output, launches, plugin, limits } = test
  await registry.addReference({ fromPageId: business.page.id, fromSpaceId: space.id, toPageId: output.page.id, toSpaceId: space.id,
    kind: 'output', pin: output.revision.id, anchor: null, createdBy: 'owner' })
  const work = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', runId: null, sessionId: null,
    aiMemberId: null, readablePageIds: [project.projectId, business.page.id, output.page.id, ...members.map(member => member.pageId)],
    writablePageIds: [project.projectId, business.page.id, output.page.id], searchRootIds: [project.projectId],
    includeChildren: true, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const manual = await ctx.nativeProjectRuns.startProject({ projectId: project.projectId, reviewerAgentId: producer.id,
    deliveryAgentId: verifier.id, requestId: 'explicit-project' }, {
    authorizer: 'owner', initiatorSessionId: null, initiatorRequestId: null, workSetId: work.id, cwd: null,
    toolPreset: 'workspace-write' }, () => {})
  await vi.waitFor(() => { expect(launches, JSON.stringify(ctx.nativeProjectRuns.get(manual.id))).toHaveLength(1) })
  await plugin.dispose()
  await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: true })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.autoState(project.projectId)?.projectRunId).toBe(manual.id) })
  expect(ctx.nativeProjectRuns.get(manual.id).verificationOnly).toBe(false)
  expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toHaveLength(1)
  expect(launches).toHaveLength(1)
})

it('keeps the project running while an unloaded worker still has its last turn recorded', async () => {
  const { ctx, plugin, project, launches, limits } = await fixture()
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (record === undefined) throw new Error('The project verification was not retained')
  await plugin.dispose()
  const unavailable = vi.spyOn(ctx.agents, 'get').mockReturnValue(undefined)
  const settling = vi.spyOn(ctx.spaceController, 'isSettling').mockReturnValue(true)
  try {
    await ctx.plugin(NativeProjectRuns, limits)
    await vi.waitFor(() => { expect(settling).toHaveBeenCalled() })
    expect(ctx.nativeProjectRuns.get(record.id).phase).not.toBe('blocked')
    expect(launches).toHaveLength(1)
  } finally { unavailable.mockRestore(); settling.mockRestore() }
})

it('blocks restored verification with a missing worker instead of creating another Session', async () => {
  const { ctx, plugin, project, launches, limits } = await fixture()
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (record === undefined) throw new Error('The project verification was not retained')
  await plugin.dispose()
  const unavailable = vi.spyOn(ctx.agents, 'get').mockReturnValue(undefined)
  try {
    await ctx.plugin(NativeProjectRuns, limits)
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
    expect(ctx.nativeProjectRuns.get(record.id).reason).toContain('worker is unavailable')
    expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toHaveLength(1)
    expect(launches).toHaveLength(1)
  } finally { unavailable.mockRestore() }
})

it('exposes the exact stopped producer diagnosis in project state while preserving accepted business evidence', async () => {
  const { ctx, registry, project, business, source, space, launches } = await fixture()
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const projectRun = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  const stage = registry.snapshot(space.id).runs.find(run => run.taskPageId === launches[0])
  if (projectRun === undefined || stage === undefined) throw new Error('The verification attempt is required')
  await registry.setRunPhase(stage.id, 'waiting', 'Output-token limit reached before candidate submission', {
    code: 'max-tokens', message: 'The model reached its response output-token limit before submitting a candidate.',
  })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(projectRun.id).phase).toBe('blocked') })
  expect(ctx.nativeProjectRuns.get(projectRun.id).reason).toContain('max-tokens: The model reached its response output-token limit')
  expect(ctx.nativeProjectRuns.get(projectRun.id).reason).not.toContain('accepted evidence changed')
  expect(registry.getRun(stage.id)).toMatchObject({ artifacts: [], endedAt: null })
  expect(registry.getPage(business.page.id)?.status).toBe('done')
  expect(registry.getRun(source.run.id).endedAt).not.toBeNull()
  expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances).toEqual([])
  expect(launches).toHaveLength(1)
})

it('reads retained execution rows without automatic-verification fields using manual defaults', async () => {
  const { ctx, plugin, project, launches, limits } = await fixture()
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (record === undefined) throw new Error('The project verification was not retained')
  await plugin.dispose()
  const legacy = await ctx.storageDomain.open(Domain.defineDomain({ name: 'native_project_runs', version: 1,
    tables: { runs: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  try {
    const { verificationOnly: _mode, verificationSourceDigest: _source, verificationSources: _sources,
      taskAttemptBaselines: _baselines, ...row } = record
    await legacy.table('runs').put(record.id, row)
  } finally { await legacy.close() }
  await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: false })
  expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({
    verificationOnly: false, verificationSourceDigest: null, verificationSources: {}, taskAttemptBaselines: {},
  })
  expect(launches).toHaveLength(1)
})

// Two milestone reviews and the final delivery review commit in sequence.
it('verifies accepted mapped stages while awaiting other business acceptance without dispatching that business', async () => {
  const test = await fixture(true, true, false, true)
  const { ctx, registry, project, business, pending, producer, space, launches } = test
  if (pending === null) throw new Error('The second business task was not created')
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (record === undefined) throw new Error('The incremental verification was not retained')
  expect(record.taskIds).toEqual(expect.arrayContaining([business.page.id, pending.page.id]))
  const stage = record.milestoneTasks['verified']
  if (stage === undefined) throw new Error('The accepted stage did not receive verification')
  await test.completeVerification(stage)
  await vi.waitFor(() => { expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances).toHaveLength(1) })
  expect(ctx.nativeProjectRuns.get(record.id).deliveryTaskId).toBeNull()
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === pending.page.id)).toEqual([])
  const source = await registry.startRun({ taskPageId: pending.page.id, ownerPrincipalId: producer.id,
    actorId: 'owner', readablePageIds: [pending.page.id], toolPreset: 'workspace-write' })
  const output = await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Later evidence',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Exact accepted later calculations.' })
  await registry.registerRunArtifacts(source.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'later-v1', evidence: 'Independent later calculations retained.' }])
  await registry.submitRun(source.run.id)
  await registry.acceptRun(source.run.id, 'owner', 'Independently checked later evidence')
  await vi.waitFor(() => { expect(launches, JSON.stringify(ctx.nativeProjectRuns.get(record.id))).toHaveLength(2) })
  const second = ctx.nativeProjectRuns.get(record.id).milestoneTasks['later-verified']
  if (second === undefined) throw new Error('The later accepted stage did not receive verification')
  await test.completeVerification(second)
  await vi.waitFor(() => { expect(launches, JSON.stringify(ctx.nativeProjectRuns.get(record.id))).toHaveLength(3) })
  const delivery = ctx.nativeProjectRuns.get(record.id).deliveryTaskId
  if (delivery === null) throw new Error('The final report was not created after all business acceptance')
  await test.completeVerification(delivery)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase, JSON.stringify(ctx.nativeProjectRuns.get(record.id))).toBe('completed') })
  expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances).toHaveLength(2)
  expect(launches).not.toContain(pending.page.id)
  expect(Object.keys(ctx.nativeProjectRuns.get(record.id).verificationSources ?? {})).toHaveLength(2)
}, closureTimeout)

it('does not restart cancelled project verification from the same accepted source cohort', async () => {
  const { ctx, project, launches, plugin, limits } = await fixture()
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (record === undefined) throw new Error('The verification was not retained')
  await ctx.nativeProjectRuns.control(record.id, 'cancel', record.revision, () => {})
  await plugin.dispose()
  await ctx.plugin(NativeProjectRuns, limits)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.autoState(project.projectId)?.phase).toBe('settled') })
  expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('cancelled')
  expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toHaveLength(1)
  expect(launches).toHaveLength(1)
})

it('lets an admitted sibling review finish after another business task exhausts its attempt budget', async () => {
  const { root, ctx, registry, project, business, pending, output, producer, verifier, members, space, plugin, limits } =
    await fixture(false, false, false, true)
  if (pending === null) throw new Error('The sibling task was not created')
  await plugin.dispose()
  await ctx.plugin(NativeProjectRuns, { ...limits, maxParallel: 2, maxAttemptsPerTask: 1, autoVerifyCompletedProjects: true })
  await registry.addReference({ fromPageId: business.page.id, fromSpaceId: space.id, toPageId: output.page.id, toSpaceId: space.id,
    kind: 'output', pin: output.revision.id, anchor: null, createdBy: 'owner' })
  const work = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', runId: null, sessionId: null,
    aiMemberId: null, readablePageIds: [project.projectId, business.page.id, pending.page.id, output.page.id,
      ...members.map(member => member.pageId)], writablePageIds: [project.projectId, business.page.id, pending.page.id, output.page.id],
    searchRootIds: [project.projectId], includeChildren: true, followReferences: false,
    toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const record = await ctx.nativeProjectRuns.startProject({ projectId: project.projectId, reviewerAgentId: verifier.id,
    deliveryAgentId: producer.id, requestId: 'sibling-budget' }, {
    authorizer: 'owner', initiatorSessionId: null, initiatorRequestId: null, workSetId: work.id, cwd: null,
    toolPreset: 'workspace-write' }, () => {})
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(item => item.phase === 'reviewing')).toBe(true) })
  const sibling = registry.snapshot(space.id).runs.find(item => item.taskPageId === pending.page.id && item.endedAt === null)
  if (sibling === undefined) throw new Error('The sibling business attempt was not started')
  await registry.registerRunArtifacts(sibling.id, 'owner', [{ kind: 'page', pageId: pending.page.id,
    revisionId: pending.page.headRevisionId, version: 'sibling-first', evidence: 'Actual candidate requiring independent correction.' }])
  await registry.submitRun(sibling.id)
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(pending.page.id).some(item => item.phase === 'reviewing')).toBe(true) })
  const siblingReview = ctx.nativeReviews.list(pending.page.id).find(item => item.phase === 'reviewing')
  const siblingPage = registry.getPage(pending.page.id)
  if (siblingReview?.reviewerSessionId == null || siblingPage === undefined) throw new Error('The sibling review was not admitted')
  await ctx.nativeReviews.decideForSession(siblingReview.reviewerSessionId, { reviewId: siblingReview.id, decision: 'request_changes',
    comment: 'The sibling candidate needs a concrete correction.', findings: [{ code: 'fix', message: 'Correct the sibling result.' }],
    expectedRevision: nativeTaskRevision(siblingPage, registry.snapshot(space.id)), requestId: 'sibling-needs-correction' }, new AbortController().signal)
  expect(ctx.nativeReviews.get(siblingReview.id)).toMatchObject({ phase: 'changes_requested', pendingDecision: null,
    findings: [{ code: 'fix', message: 'Correct the sibling result.' }] })
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === pending.page.id)).toHaveLength(1)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
  expect(ctx.nativeProjectRuns.get(record.id).reason).toContain('attempt limit')
  const retainedBlock = ctx.nativeProjectRuns.get(record.id)
  const review = ctx.nativeReviews.list(business.page.id).find(item => item.phase === 'reviewing')
  if (review?.reviewerSessionId == null) throw new Error('The sibling review was not admitted')
  expect(() => { ctx.nativeProjectRuns.assertReviewAuthorization(record.id, business.page.id, verifier.id) }).toThrow()
  expect(() => { ctx.nativeProjectRuns.assertReviewAuthorization(record.id, business.page.id, verifier.id, review.id) }).not.toThrow()
  const page = registry.getPage(business.page.id)
  if (page === undefined) throw new Error('The submitted business task is unavailable')
  await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve',
    criterionResults: passedCriterionResults(review),
    comment: 'Independently verified the retained business evidence despite a sibling task budget issue.',
    expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), requestId: 'finish-admitted-sibling' }, new AbortController().signal)
  expect(registry.getPage(business.page.id)?.status).toBe('done')
  const database = new DatabaseSync(join(root, 'space.sqlite'), { readOnly: true })
  try {
    const decision = registry.getAcceptanceDecision(review.sourceRunId)
    if (decision === undefined) throw new Error('The exact accepted sibling receipt is required')
    await vi.waitFor(() => { expect(database.prepare('SELECT key FROM u_space_acceptance_event_acks WHERE key = ?')
      .get(JSON.stringify(['native-project-runs', decision.id]))).toBeDefined() })
    expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'blocked', reason: retainedBlock.reason,
      revision: retainedBlock.revision, pending: null })
  } finally { database.close() }
  await registry.transitionTask(pending.page.id, 'queued', 'owner')
  const later = await registry.startRun({ taskPageId: pending.page.id, ownerPrincipalId: producer.id,
    actorId: 'owner', readablePageIds: [pending.page.id], toolPreset: 'workspace-write' })
  const evidence = await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Corrected sibling evidence',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'New explicitly authorized business result.' })
  await registry.registerRunArtifacts(later.run.id, 'owner', [{ kind: 'page', pageId: evidence.page.id,
    revisionId: evidence.revision.id, version: 'corrected', evidence: 'Corrected independently reproducible evidence.' }])
  await registry.submitRun(later.run.id)
  const last = await ctx.nativeReviews.request({ taskId: pending.page.id, reviewerAgentId: verifier.id,
    requestId: 'independently-check-corrected-sibling', authorizer: 'owner', initiatorSessionId: null,
    projectId: project.projectId, toolPreset: 'workspace-write' }, () => {})
  if (last.reviewerSessionId === null) throw new Error('The corrected sibling reviewer was not admitted')
  const lastPage = registry.getPage(pending.page.id)
  if (lastPage === undefined) throw new Error('The corrected sibling is unavailable')
  await ctx.nativeReviews.decideForSession(last.reviewerSessionId, { reviewId: last.id, decision: 'approve',
    criterionResults: passedCriterionResults(last),
    comment: 'Independently checked the corrected explicit business attempt.',
    expectedRevision: nativeTaskRevision(lastPage, registry.snapshot(space.id)), requestId: 'accept-corrected-sibling' }, new AbortController().signal)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).verificationOnly).toBe(true) })
  await vi.waitFor(() => { expect(Object.keys(ctx.nativeProjectRuns.get(record.id).milestoneTasks).length).toBeGreaterThan(0) })
  expect(ctx.nativeProjectRuns.get(record.id).phase).not.toBe('blocked')
  expect(() => { registry.assertWorkSetPage(ctx.nativeProjectRuns.get(record.id).workSetId, business.page.id, 'write') }).toThrow()
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === pending.page.id)).toHaveLength(2)
}, verificationTimeout)

it('retries a failed project reviewer only with the other authorized independent member and stops after both fail', async () => {
  const { ctx, registry, project, business, output, producer, verifier, space, prompts } = await fixture(false, false)
  const backup = await registry.upsertAgent({ spaceId: space.id, name: 'Backup verifier', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await registry.addReference({ fromPageId: business.page.id, fromSpaceId: space.id, toPageId: output.page.id, toSpaceId: space.id,
    kind: 'output', pin: output.revision.id, anchor: null, createdBy: 'owner' })
  const work = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', runId: null, sessionId: null, aiMemberId: null,
    readablePageIds: [project.projectId, business.page.id, output.page.id, producer.pageId, verifier.pageId, backup.pageId],
    writablePageIds: [project.projectId, business.page.id, output.page.id], searchRootIds: [project.projectId],
    includeChildren: true, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const record = await ctx.nativeProjectRuns.startProject({ projectId: project.projectId, reviewerAgentId: verifier.id,
    deliveryAgentId: backup.id, requestId: 'bounded-independent-review-retry' }, {
    authorizer: 'owner', initiatorSessionId: null, initiatorRequestId: null, workSetId: work.id, cwd: null,
    toolPreset: 'workspace-write' }, () => {})
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id)).toHaveLength(1) })
  const first = ctx.nativeReviews.list(business.page.id)[0]
  if (first?.reviewerSessionId == null) throw new Error('The primary reviewer was not admitted')
  const session = ctx.agents.get(SessionId(first.reviewerSessionId))?.session
  if (session === undefined) throw new Error('The primary reviewer Session is unavailable')
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id)).toHaveLength(2) })
  const second = ctx.nativeReviews.list(business.page.id).find(review => review.phase === 'reviewing')
  if (second?.reviewerSessionId == null) throw new Error('The independent backup reviewer was not admitted')
  expect(second.reviewerAgentId).toBe(backup.id)
  const secondSession = ctx.agents.get(SessionId(second.reviewerSessionId))?.session
  if (secondSession === undefined) throw new Error('The backup reviewer Session is unavailable')
  secondSession.append('turn/start', { turn: 1 })
  secondSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
  expect(ctx.nativeProjectRuns.get(record.id).pending).toBeNull()
  expect(registry.getPage(business.page.id)?.status).toBe('review')
  expect(registry.snapshot(space.id).acceptances).toEqual([])
  expect(prompts).toHaveLength(2)
  for (let i = 0; i < 4; i++) ctx.emit('space/changed', { spaceId: space.id, reason: 'bounded-review-test' })
  expect(ctx.nativeReviews.list(business.page.id)).toHaveLength(2)
})

it('cancels only generated verification workers while an independently authorized business attempt continues', async () => {
  const { ctx, registry, project, pending, producer, launches } = await fixture(true, true, false, true)
  if (pending === null) throw new Error('The later business task was not created')
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const business = await registry.startRun({ taskPageId: pending.page.id, ownerPrincipalId: producer.id,
    actorId: 'owner', readablePageIds: [pending.page.id], toolPreset: 'workspace-write' })
  const record = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  if (record === undefined) throw new Error('The verification was not retained')
  await ctx.nativeProjectRuns.control(record.id, 'cancel', record.revision, () => {})
  expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('cancelled')
  expect(registry.getRun(business.run.id).phase).toBe(business.run.phase)
  expect(registry.getRun(business.run.id).endedAt).toBeNull()
  expect(launches).not.toContain(pending.page.id)
})

it('waits for the atomic submission commit before admitting sibling review', async () => {
  const { ctx, registry, project, business, pending, output, producer, verifier, members, space, plugin, limits, launches } =
    await fixture(false, false, false, true)
  if (pending === null) throw new Error('The sibling task was not created')
  await plugin.dispose()
  await ctx.plugin(NativeProjectRuns, { ...limits, maxParallel: 2 })
  await registry.addReference({ fromPageId: business.page.id, fromSpaceId: space.id, toPageId: output.page.id, toSpaceId: space.id,
    kind: 'output', pin: output.revision.id, anchor: null, createdBy: 'owner' })
  const work = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', runId: null, sessionId: null, aiMemberId: null,
    readablePageIds: [project.projectId, business.page.id, pending.page.id, output.page.id, ...members.map(member => member.pageId)],
    writablePageIds: [project.projectId, business.page.id, pending.page.id, output.page.id], searchRootIds: [project.projectId],
    includeChildren: true, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const record = await ctx.nativeProjectRuns.startProject({ projectId: project.projectId, reviewerAgentId: verifier.id,
    deliveryAgentId: producer.id, requestId: 'submission-state-barrier' }, {
    authorizer: 'owner', initiatorSessionId: null, initiatorRequestId: null, workSetId: work.id, cwd: null,
    toolPreset: 'workspace-write' }, () => {})
  await vi.waitFor(() => {
    expect(launches).toContain(pending.page.id)
    expect(ctx.nativeProjectRuns.get(record.id).pending).toBeNull()
  })
  const run = registry.snapshot(space.id).runs.find(item => item.taskPageId === pending.page.id && item.endedAt === null)
  if (run === undefined) throw new Error('The sibling worker was not admitted')
  await registry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: pending.page.id,
    revisionId: pending.page.headRevisionId, version: 'sibling-candidate', evidence: 'Actual sibling candidate evidence retained.' }])
  const entered = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>()
  const submit = registry.submitRun.bind(registry)
  const barrier = vi.spyOn(registry, 'submitRun').mockImplementation(async (...args) => {
    if (args[0] === run.id) { entered.resolve(true); await release.promise }
    return submit(...args)
  })
  const submission = registry.submitRun(run.id)
  try {
    await entered.promise
    expect(registry.getRun(run.id).phase).toBe('running')
    expect(registry.getPage(pending.page.id)?.status).toBe('running')
    ctx.emit('space/changed', { spaceId: space.id, reason: 'sibling-submission-barrier' })
    const current = ctx.nativeProjectRuns.get(record.id)
    const paused = await ctx.nativeProjectRuns.control(record.id, 'pause', current.revision, () => {})
    expect(paused.pending).toBeNull()
    expect(ctx.nativeReviews.list(pending.page.id)).toEqual([])
  } finally { release.resolve(true); barrier.mockRestore(); await submission }
  expect(registry.getRun(run.id).phase).toBe('submitted')
  expect(registry.getPage(pending.page.id)?.status).toBe('review')
  const paused = ctx.nativeProjectRuns.get(record.id)
  await ctx.nativeProjectRuns.control(record.id, 'resume', paused.revision, () => {})
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(pending.page.id).some(review => review.phase === 'reviewing')).toBe(true) })
  expect(ctx.nativeProjectRuns.get(record.id).phase).not.toBe('blocked')
})

async function explicitStarter(test: Awaited<ReturnType<typeof fixture>>) {
  const { ctx, registry, project, business, output, producer, verifier, space } = test
  await registry.addReference({ fromPageId: business.page.id, fromSpaceId: space.id, toPageId: output.page.id, toSpaceId: space.id,
    kind: 'output', pin: output.revision.id, anchor: null, createdBy: 'owner' })
  const work = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', runId: null, sessionId: null, aiMemberId: null,
    readablePageIds: [project.projectId, business.page.id, output.page.id, producer.pageId, verifier.pageId],
    writablePageIds: [project.projectId, business.page.id, output.page.id], searchRootIds: [project.projectId],
    includeChildren: true, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  return (requestId: string) => ctx.nativeProjectRuns.startProject({ projectId: project.projectId, reviewerAgentId: verifier.id,
    deliveryAgentId: producer.id, requestId }, { authorizer: 'owner', initiatorSessionId: null, initiatorRequestId: null,
    workSetId: work.id, cwd: null, toolPreset: 'workspace-write' }, () => {})
}

it('excludes historical accepted, invalidated, and cancelled verification tasks from an explicit restart', async () => {
  const test = await fixture()
  const { ctx, registry, project, business, source, space, launches, plugin, limits } = test
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const first = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  const milestoneId = first?.milestoneTasks['verified']
  if (first === undefined || milestoneId === undefined) throw new Error('The historical milestone is unavailable')
  await test.completeVerification(milestoneId)
  await vi.waitFor(() => { expect(launches).toHaveLength(2) })
  const previous = ctx.nativeProjectRuns.get(first.id), cancelledDeliveryId = previous.deliveryTaskId
  if (cancelledDeliveryId === null) throw new Error('The historical delivery is unavailable')
  await ctx.nativeProjectRuns.control(previous.id, 'cancel', previous.revision, () => {})
  await plugin.dispose()
  const evidence = registry.snapshot(space.id).runs.find(run => run.taskPageId === milestoneId)?.artifacts[0]
  if (evidence === undefined) throw new Error('The historical milestone evidence is unavailable')
  await registry.appendRevision(evidence.pageId, evidence.revisionId, { text: 'A later revision invalidates the old verification evidence.' })
  await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: false })
  const start = await explicitStarter(test), restarted = await start('fresh-after-generated-history')
  expect(restarted.taskIds).toEqual([business.page.id])
  expect(Object.keys(restarted.contractDigests)).toEqual([business.page.id])
  expect(restarted.taskAttemptBaselines).toEqual({ [business.page.id]: 1 })
  await vi.waitFor(() => { expect(launches).toHaveLength(3) })
  const current = ctx.nativeProjectRuns.get(restarted.id)
  if (current.deliveryTaskId === null) throw new Error('The restarted delivery is unavailable')
  expect(current.deliveryTaskId).toBe(cancelledDeliveryId)
  expect((await start('fresh-after-generated-history')).id).toBe(restarted.id)
  await test.completeVerification(current.deliveryTaskId)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(restarted.id).phase).toBe('completed') })
  const runs = registry.snapshot(space.id).runs
  expect(runs.filter(run => run.taskPageId === business.page.id).map(run => run.id)).toEqual([source.run.id])
  expect(runs.filter(run => run.taskPageId === milestoneId)).toHaveLength(1)
  expect(runs.filter(run => run.taskPageId === cancelledDeliveryId)).toHaveLength(2)
  expect(runs.filter(run => run.taskPageId === cancelledDeliveryId)[0]?.phase).toBe('cancelled')
  expect(ctx.nativeProjectRuns.get(first.id).phase).toBe('cancelled')
}, verificationTimeout)

it.each([false, true])('reconciles a retained polluted cohort on reload while preserving unknown effects=%s', async (unresolved) => {
  const test = await fixture()
  const { ctx, registry, project, business, space, launches, plugin, limits } = test
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const historical = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
  const historicalId = historical?.milestoneTasks['verified']
  if (historical === undefined || historicalId === undefined) throw new Error('The historical milestone is unavailable')
  await ctx.nativeProjectRuns.control(historical.id, 'cancel', historical.revision, () => {})
  const start = await explicitStarter(test), restarted = await start('retained-polluted-cohort')
  await vi.waitFor(() => { expect(launches).toHaveLength(2) })
  const current = ctx.nativeProjectRuns.get(restarted.id)
  if (current.deliveryTaskId === null) throw new Error('The current generated delivery is unavailable')
  const paused = await ctx.nativeProjectRuns.control(current.id, 'pause', current.revision, () => {})
  await plugin.dispose()
  const legacy = await ctx.storageDomain.open(Domain.defineDomain({ name: 'native_project_runs', version: 1,
    tables: { runs: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  try {
    await legacy.table('runs').put(paused.id, { ...paused, phase: 'blocked',
      reason: 'Old cancelled generated attempt: obsolete verification. Business task needs current matching accepted evidence.',
      pending: unresolved ? { kind: 'execute', taskId: historicalId, key: 'retained-unknown-operation' } : null,
      taskIds: [...paused.taskIds, historicalId],
      taskAttemptBaselines: { ...paused.taskAttemptBaselines, [historicalId]: 1 },
      contractDigests: { ...paused.contractDigests, [historicalId]: historical.contractDigests[historicalId] } })
  } finally { await legacy.close() }
  const reloaded = await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: false })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(paused.id).taskIds).toEqual([business.page.id]) })
  const resumed = ctx.nativeProjectRuns.get(paused.id)
  expect(resumed.taskAttemptBaselines).toEqual(paused.taskAttemptBaselines)
  expect(resumed.contractDigests).toEqual(paused.contractDigests)
  expect(resumed.deliveryTaskId).toBe(current.deliveryTaskId)
  if (unresolved) {
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(paused.id).phase).toBe('blocked') })
    expect(ctx.nativeProjectRuns.get(paused.id).pending).toEqual({ kind: 'execute', taskId: historicalId, key: 'retained-unknown-operation' })
    expect(launches).toHaveLength(2)
    return
  }
  expect(resumed.phase).not.toBe('blocked')
  const recoveredRevision = resumed.revision
  await reloaded.dispose()
  await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: false })
  expect(ctx.nativeProjectRuns.get(resumed.id).taskIds).toEqual([business.page.id])
  expect(ctx.nativeProjectRuns.get(resumed.id).revision).toBe(recoveredRevision)
  await test.completeVerification(current.deliveryTaskId)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(resumed.id).phase).toBe('completed') })
  expect(launches).toHaveLength(2)
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id)).toHaveLength(1)
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === historicalId)).toHaveLength(1)
}, verificationTimeout)

it('recovers a committed atomic verifier allocation after response loss without another page or producer', async () => {
  const test = await fixture(true, false)
  const { ctx, registry, business, launches, plugin, limits, space } = test
  const start = await explicitStarter(test), ensure = registry.ensureVerificationCase.bind(registry)
  let orphanId: string | undefined
  const interrupted = vi.spyOn(registry, 'ensureVerificationCase').mockImplementation(async (...args) => {
    const receipt = await ensure(...args)
    orphanId = receipt.taskId
    throw new Error('The exact allocation committed before its response was lost')
  })
  let first: Awaited<ReturnType<typeof start>>
  try {
    first = await start('interrupted-generated-identity')
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(first.id).phase).toBe('blocked') })
  } finally { interrupted.mockRestore() }
  const blocked = ctx.nativeProjectRuns.get(first.id)
  expect(blocked.deliveryTaskId).toBeNull()
  expect(blocked.pending?.kind).toBe('delivery')
  expect(registry.verificationAllocationReceipt(blocked.id, blocked.authorizer, blocked.pending?.key ?? ''))
    .toMatchObject({ state: 'active', taskId: orphanId })
  const before = registry.snapshot(space.id).pages.map(page => page.id)
  await plugin.dispose()
  await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: false })
  await vi.waitFor(() => { expect(launches).toEqual([orphanId]) })
  const recovered = ctx.nativeProjectRuns.get(first.id)
  expect(recovered.taskIds).toEqual([business.page.id])
  expect(recovered.deliveryTaskId).toBe(orphanId)
  expect(recovered.pending).toBeNull()
  expect(registry.snapshot(space.id).pages.map(page => page.id)).toEqual(before)
  if (orphanId === undefined) throw new Error('The committed verifier task is required')
  await test.completeVerification(orphanId)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(first.id).phase).toBe('completed') })
}, verificationTimeout)

it.each(['unreserved', 'pending'] as const)('distinguishes %s generated task outcomes before a fresh cohort', async (state) => {
  const test = await fixture(true, false)
  const { ctx, registry, business, launches } = test
  const start = await explicitStarter(test), command = registry.runNativeCommand.bind(registry)
  const interrupted = vi.spyOn(registry, 'ensureVerificationCase').mockImplementation(async (input) => {
    if (state === 'pending') return command({ spaceId: registry.getPage(input.projectId)?.spaceId ?? '', actorId: input.actorId,
      requestId: input.requestId, operation: 'task.apply', input: { legacy: true } }, () => {},
    async () => { throw new Error('Unknown legacy verification creation outcome') }).then(() => { throw new Error('Unreachable') })
    throw new Error('Scheduler stopped before any atomic allocation')
  })
  let first: Awaited<ReturnType<typeof start>>
  try {
    first = await start(`interrupted-${state}-verification`)
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(first.id).phase).toBe('blocked') })
  } finally { interrupted.mockRestore() }
  const blocked = ctx.nativeProjectRuns.get(first.id)
  await ctx.nativeProjectRuns.control(blocked.id, 'cancel', blocked.revision, () => {})
  if (state === 'pending') {
    await expect(start('fresh-after-pending-verification')).rejects.toThrow('exact native command receipt')
    expect(launches).toEqual([])
  } else {
    expect(registry.nativeCommandReceipt({ spaceId: blocked.spaceId, actorId: blocked.authorizer,
      requestId: blocked.pending?.key ?? '' })).toBeUndefined()
    const next = await start('fresh-after-unreserved-verification')
    expect(next.taskIds).toEqual([business.page.id])
    await vi.waitFor(() => { expect(launches).toHaveLength(1) })
    expect(ctx.nativeProjectRuns.get(next.id).phase).not.toBe('blocked')
  }
  expect(ctx.nativeProjectRuns.get(first.id).taskIds).toEqual([business.page.id])
})

it('starts a fresh bounded project budget after four historical attempts and retains that budget on replay and cancellation', async () => {
  const test = await fixture(false, false, false, false, 3)
  const { ctx, registry, project, business, output, space, launches } = test
  const start = await explicitStarter(test), record = await start('new-explicit-budget')
  expect(record.taskAttemptBaselines).toEqual({ [business.page.id]: 3 })
  expect((await start('new-explicit-budget')).id).toBe(record.id)
  const requestChanges = async () => {
    await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(item => item.phase === 'reviewing')).toBe(true) })
    const review = ctx.nativeReviews.list(business.page.id).find(item => item.phase === 'reviewing')
    const page = registry.getPage(business.page.id)
    if (review?.reviewerSessionId == null || page === undefined) throw new Error('The current independent review is unavailable')
    await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'request_changes',
      comment: 'The actual candidate needs another independently checked correction.',
      findings: [{ code: 'correct-result', message: 'Correct the reported fixture result.' }],
      expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), requestId: `correct-${review.id}` }, new AbortController().signal)
  }
  await requestChanges()
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const corrected = registry.snapshot(space.id).runs.find(run => run.taskPageId === business.page.id && run.endedAt === null)
  if (corrected === undefined) throw new Error('The newly authorized rework attempt was not dispatched')
  expect(corrected.attempt).toBe(5)
  const candidate = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Newly checked result under the fresh project budget.' })
  await registry.registerRunArtifacts(corrected.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: candidate.id, version: candidate.id, evidence: 'Fresh candidate verification evidence.' }])
  await registry.submitRun(corrected.id)
  await requestChanges()
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
  expect(ctx.nativeProjectRuns.get(record.id).reason).toContain('attempt limit')
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id)).toHaveLength(5)
  expect(ctx.nativeProjectRuns.get(record.id).taskAttemptBaselines).toEqual({ [business.page.id]: 3 })
  const blocked = ctx.nativeProjectRuns.get(record.id)
  await ctx.nativeProjectRuns.control(record.id, 'cancel', blocked.revision, () => {})
  const replay = await start('new-explicit-budget')
  expect(replay.phase).toBe('cancelled')
  expect(replay.taskAttemptBaselines).toEqual({ [business.page.id]: 3 })
  await expect(ctx.nativeProjectRuns.control(replay.id, 'resume', replay.revision, () => {})).rejects.toThrow('has ended')
  const next = await start('newer-explicit-budget')
  expect(next.id).not.toBe(record.id)
  expect(next.taskAttemptBaselines).toEqual({ [business.page.id]: 5 })
  await vi.waitFor(() => { expect(launches).toHaveLength(2) })
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id)).toHaveLength(6)
  expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('cancelled')
  expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')).toHaveLength(2)
}, verificationTimeout)

it('does not reset an interrupted project budget or resume its unknown review effect', async () => {
  const test = await fixture(false, false, false, false, 3)
  const { ctx, business } = test
  const start = await explicitStarter(test)
  const request = vi.spyOn(ctx.nativeReviews, 'request').mockRejectedValue(new Error('The review backend outcome is unknown'))
  try {
    const record = await start('interrupted-explicit-budget')
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
    const blocked = ctx.nativeProjectRuns.get(record.id)
    expect(blocked.pending?.kind).toBe('review')
    expect(blocked.taskAttemptBaselines).toEqual({ [business.page.id]: 3 })
    await expect(ctx.nativeProjectRuns.control(record.id, 'resume', blocked.revision, () => {})).rejects.toThrow('unknown outcome')
    const replay = await start('interrupted-explicit-budget')
    expect(replay.taskAttemptBaselines).toEqual(blocked.taskAttemptBaselines)
    expect(replay.pending).toEqual(blocked.pending)
    expect(request).toHaveBeenCalledTimes(1)
  } finally { request.mockRestore() }
})

it('routes a delivery defect to its original business task once, then re-verifies after repaired acceptance', async () => {
  const test = await fixture(true, false)
  const { ctx, registry, space, business, output, launches } = test
  const start = await explicitStarter(test), record = await start('repair-upstream')
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const delivery = ctx.nativeProjectRuns.get(record.id).deliveryTaskId
  if (delivery === null) throw new Error('The delivery task is required')
  const attempt = registry.snapshot(space.id).runs.find(run => run.taskPageId === delivery && run.endedAt === null)
  if (attempt === undefined) throw new Error('The delivery attempt is required')
  const report = await canonicalReport(registry, delivery, 'The original calculation omitted a source term.')
  await registry.registerRunArtifacts(attempt.id, 'owner', [{ kind: 'page', pageId: report.page.id,
    revisionId: report.revision.id, version: 'v1', evidence: 'Compared the original source term with the candidate.' }])
  await registry.submitRun(attempt.id)
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(delivery).some(review => review.phase === 'reviewing')).toBe(true) })
  const review = ctx.nativeReviews.list(delivery).find(item => item.phase === 'reviewing')
  const page = registry.getPage(delivery)
  if (review?.reviewerSessionId == null || page === undefined) throw new Error('The delivery reviewer is required')
  await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'request_changes',
    findings: [{ code: 'SOURCE_TERM_MISSING', message: 'Restore the omitted term in the original business output.', sourceTaskId: business.page.id }],
    comment: 'The report cannot repair the original source; the assigned source producer must correct it.',
    expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), requestId: 'source-defect' }, new AbortController().signal)
  await vi.waitFor(() => { expect(launches, JSON.stringify(ctx.nativeProjectRuns.get(record.id))).toEqual([delivery, business.page.id]) })
  expect(ctx.nativeProjectRuns.get(record.id).sourceRepairReceipts).toEqual([review.id])
  const repair = registry.snapshot(space.id).runs.find(run => run.taskPageId === business.page.id && run.endedAt === null)
  if (repair === undefined) throw new Error('The original source repair must be dispatched')
  expect(registry.getRunWorkSet(repair.id).instruction).toContain('SOURCE_TERM_MISSING')
  expect(registry.getRunWorkSet(repair.id).instruction).toContain('original business output')
  const fixed = await registry.appendRevision(output.page.id, output.revision.id, { text: 'Corrected calculation includes the omitted source term.' })
  await registry.registerRunArtifacts(repair.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: fixed.id, version: 'v2', evidence: 'Recomputed the missing term and compared the full result.' }])
  await registry.submitRun(repair.id)
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(item => item.phase === 'reviewing')).toBe(true) })
  const sourceReview = ctx.nativeReviews.list(business.page.id).find(item => item.phase === 'reviewing')
  const sourcePage = registry.getPage(business.page.id)
  if (sourceReview?.reviewerSessionId == null || sourcePage === undefined) throw new Error('Source independent review is required')
  await ctx.nativeReviews.decideForSession(sourceReview.reviewerSessionId, { reviewId: sourceReview.id, decision: 'approve',
    criterionResults: passedCriterionResults(sourceReview),
    comment: 'Independently recomputed the fixed source term.', findings: [],
    expectedRevision: nativeTaskRevision(sourcePage, registry.snapshot(space.id)), requestId: 'source-fixed' }, new AbortController().signal)
  await vi.waitFor(() => {
    expect(launches, JSON.stringify(ctx.nativeProjectRuns.get(record.id))).toEqual([delivery, business.page.id, delivery])
  })
  expect(ctx.nativeProjectRuns.get(record.id).sourceRepairReceipts).toEqual([review.id])
  await test.completeVerification(delivery)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase, JSON.stringify(ctx.nativeProjectRuns.get(record.id))).toBe('completed') })
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.page.id)?.currentAcceptance?.current).toBe(true)
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === delivery)?.currentAcceptance?.current).toBe(true)
}, 20000)

it('independently revalidates changed business acceptance without dispatching or reopening the accepted task', async () => {
  const test = await fixture(true, false)
  const { registry, business, output, launches, ctx, space, source } = test
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'A changed calculation needs independent verification.' })
  await selectWorkingEvidence(registry, business.page.id)
  const start = await explicitStarter(test), record = await start('refresh-stale-acceptance')
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(review => review.phase === 'reviewing')).toBe(true) })
  expect(launches).toEqual([])
  expect(registry.getPage(business.page.id)?.status).toBe('done')
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id)).toEqual([registry.getRun(source.run.id)])
  const review = ctx.nativeReviews.list(business.page.id).find(item => item.phase === 'reviewing')
  for (let index = 0; index < 5; index++) ctx.emit('space/changed', { spaceId: space.id, reason: 'unchanged-review-evidence' })
  await approveRevalidation(test, business.page.id)
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  expect(launches).not.toContain(business.page.id)
  expect(ctx.nativeReviews.list(business.page.id).map(item => item.id)).toEqual([review?.id])
  expect(ctx.nativeProjectRuns.get(record.id).pending).toBeNull()
}, verificationTimeout)

async function approveRevalidation(test: Awaited<ReturnType<typeof fixture>>, taskId: string) {
  const { ctx, registry, space } = test
  await vi.waitFor(() => {
    expect(ctx.nativeReviews.list(taskId).some(item => item.phase === 'reviewing'), JSON.stringify({ taskId, task: registry.getPage(taskId)?.title,
      current: registry.snapshot(space.id).taskMeta.find(item => item.pageId === taskId)?.currentAcceptance,
      runs: ctx.nativeProjectRuns.list(test.project.projectId, 'owner').map(item => ({ phase: item.phase, pending: item.pending, reason: item.reason })),
      reviews: ctx.nativeReviews.list(taskId).map(item => ({ phase: item.phase, error: item.error })) })).toBe(true)
  })
  const review = ctx.nativeReviews.list(taskId).find(item => item.phase === 'reviewing')
  const page = registry.getPage(taskId)
  if (review?.reviewerSessionId == null || page === undefined) throw new Error('The independent revalidation is required')
  await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve',
    criterionResults: passedCriterionResults(review),
    comment: 'Independently verified the current candidate against every current criterion and source.', findings: [],
    expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), requestId: `revalidate-${review.id}` }, new AbortController().signal)
}

async function rejectDeliveryForSource(test: Awaited<ReturnType<typeof fixture>>, delivery: string) {
  const { ctx, registry, space, business } = test
  const attempt = registry.snapshot(space.id).runs.find(run => run.taskPageId === delivery && run.endedAt === null)
  if (attempt === undefined) throw new Error('The delivery attempt is required')
  const report = await canonicalReport(registry, delivery, 'The original source calculation omits a term.')
  await registry.registerRunArtifacts(attempt.id, 'owner', [{ kind: 'page', pageId: report.page.id,
    revisionId: report.revision.id, version: 'source-defect', evidence: 'The source and report were independently compared.' }])
  await registry.submitRun(attempt.id)
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(delivery).some(item => item.phase === 'reviewing')).toBe(true) })
  const review = ctx.nativeReviews.list(delivery).find(item => item.phase === 'reviewing')
  const page = registry.getPage(delivery)
  if (review?.reviewerSessionId == null || page === undefined) throw new Error('The delivery review is required')
  await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'request_changes',
    findings: [{ code: 'REPAIR_SOURCE', message: 'Restore the omitted source term.', sourceTaskId: business.page.id }],
    comment: 'The original business output requires correction before this report can pass.',
    expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), requestId: `reject-${delivery}` }, new AbortController().signal)
  return review
}

it('revalidates an accepted mapped milestone after delivery sends its source back for repair', async () => {
  const test = await fixture(true, false)
  const { ctx, registry, space, project, business, output, launches } = test
  const plan = registry.structuredPlan(project.projectId, 'owner')
  const current = plan.versions.find(item => item.version === plan.activeVersion)
  if (current === undefined) throw new Error('The current plan is required')
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'mapped-repair-plan',
    expectedRevision: plan.revision, action: 'create_draft', plan: { ...current.plan,
      phases: current.plan.phases.map(phase => ({ ...phase, taskIds: [business.page.id] })),
      milestones: current.plan.milestones.map(milestone => ({ ...milestone, taskIds: [business.page.id] })) } })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'activate-mapped-repair-plan',
    expectedRevision: draft.revision, action: 'activate' })
  const start = await explicitStarter(test), record = await start('mapped-milestone-source-repair')
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const milestone = ctx.nativeProjectRuns.get(record.id).milestoneTasks['verified']
  if (milestone === undefined) throw new Error('The mapped milestone task is required')
  await test.completeVerification(milestone)
  await vi.waitFor(() => { expect(launches).toHaveLength(2) })
  const delivery = ctx.nativeProjectRuns.get(record.id).deliveryTaskId
  if (delivery === null) throw new Error('The delivery task is required')
  const milestoneHistory = registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances
  const acceptedMilestone = registry.snapshot(space.id).taskMeta.find(item => item.pageId === milestone)?.acceptedRunId
  const review = await rejectDeliveryForSource(test, delivery)
  await vi.waitFor(() => { expect(launches).toEqual([milestone, delivery, business.page.id]) })
  const repair = registry.snapshot(space.id).runs.find(run => run.taskPageId === business.page.id && run.endedAt === null)
  if (repair === undefined) throw new Error('The business source repair is required')
  const fixed = await registry.appendRevision(output.page.id, output.revision.id, { text: 'The corrected source includes the missing term.' })
  await registry.registerRunArtifacts(repair.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: fixed.id, version: fixed.id, evidence: 'Independently recomputed the corrected source.' }])
  await registry.submitRun(repair.id)
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(item => item.phase === 'reviewing')).toBe(true) })
  const sourceReview = ctx.nativeReviews.list(business.page.id).find(item => item.phase === 'reviewing')
  const source = registry.getPage(business.page.id)
  if (sourceReview?.reviewerSessionId == null || source === undefined) throw new Error('The source independent review is required')
  await ctx.nativeReviews.decideForSession(sourceReview.reviewerSessionId, { reviewId: sourceReview.id, decision: 'approve',
    criterionResults: passedCriterionResults(sourceReview),
    comment: 'The corrected original calculation passes independent verification.', findings: [],
    expectedRevision: nativeTaskRevision(source, registry.snapshot(space.id)), requestId: 'accept-mapped-source-repair' }, new AbortController().signal)
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(milestone).some(item => item.phase === 'reviewing')).toBe(true) })
  expect(launches).toEqual([milestone, delivery, business.page.id])
  expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === milestone)?.currentAcceptance?.current).toBe(false)
  await approveRevalidation(test, milestone)
  await vi.waitFor(() => { expect(launches).toEqual([milestone, delivery, business.page.id, delivery]) })
  await test.completeVerification(delivery)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('completed') })
  expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances).toEqual(milestoneHistory)
  expect(registry.snapshot(space.id).acceptances.some(item => item.runId === acceptedMilestone)).toBe(true)
  const repairedReport = registry.snapshot(space.id).taskMeta.find(item => item.pageId === milestone)
  if (repairedReport?.acceptedRunId == null) throw new Error('The repaired milestone report requires independent acceptance')
  expect(repairedReport.currentAcceptance?.current).toBe(true)
  expect(repairedReport.acceptedRunId).toBe(acceptedMilestone)
  const repairedAttempt = registry.getRun(repairedReport.acceptedRunId)
  expect(repairedAttempt).toMatchObject({ attempt: 1, phase: 'submitted' })
  expect(typeof repairedAttempt.endedAt).toBe('string')
  expect(registry.projectOverview(project.projectId, 'owner').milestones.every(item => item.state === 'accepted')).toBe(true)
  expect(registry.projectOverview(project.projectId, 'owner').progress.ratio).toBe(1)
  expect(ctx.nativeProjectRuns.get(record.id).sourceRepairReceipts).toEqual([review.id])
}, 45000)

it.each(['write', 'scope'] as const)('rejects revoked source %s authority inside the queued repair metadata write', async (denial) => {
  const test = await fixture(true, false)
  const { ctx, registry, business, space, launches } = test
  const start = await explicitStarter(test), record = await start(`queued-source-${denial}-revocation`)
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const delivery = ctx.nativeProjectRuns.get(record.id).deliveryTaskId
  if (delivery === null) throw new Error('The delivery task is required')
  let revoked = false
  const assertPageAction = registry.assertPageAction.bind(registry), assertWorkSetPage = registry.assertWorkSetPage.bind(registry)
  const saveTask = registry.saveTask.bind(registry)
  const pageCheck = vi.spyOn(registry, 'assertPageAction').mockImplementation((...args) => {
    if (revoked && denial === 'write' && args[0] === business.page.id && args[2] === 'write') throw new Error('Source write access was revoked.')
    assertPageAction(...args)
  })
  const scopeCheck = vi.spyOn(registry, 'assertWorkSetPage').mockImplementation((...args) => {
    if (revoked && denial === 'scope' && args[1] === business.page.id && args[2] === 'write') throw new Error('Source write scope was revoked.')
    assertWorkSetPage(...args)
  })
  const queuedWrite = vi.spyOn(registry, 'saveTask').mockImplementation(async (...args) => {
    if (args[0] === business.page.id && args[2].failedChecks?.some(item => item.code === 'REPAIR_SOURCE')) revoked = true
    return saveTask(...args)
  })
  try {
    await rejectDeliveryForSource(test, delivery)
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'blocked', pending: { kind: 'repair' } }) })
    expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === business.page.id)?.failedChecks).toEqual([])
    expect(registry.getPage(business.page.id)?.status).toBe('done')
    expect(launches).toEqual([delivery])
    expect(ctx.nativeProjectRuns.get(record.id).sourceRepairReceipts ?? []).toEqual([])
  } finally { queuedWrite.mockRestore(); pageCheck.mockRestore(); scopeCheck.mockRestore() }
}, verificationTimeout)

it.each(['completed', 'cancelled', 'blocked'] as const)('admits one successor verifier after %s verification receives a newly accepted business version', async (phase) => {
  const test = await fixture()
  const { ctx, registry, project, space, business, output, source, verifier, launches, actorId } = test
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const original = ctx.nativeProjectRuns.list(project.projectId, actorId)[0]
  if (original === undefined) throw new Error('The original automatic verifier is required')
  if (phase === 'completed') {
    const milestone = original.milestoneTasks['verified']
    if (milestone === undefined) throw new Error('The milestone verification is required')
    await test.completeVerification(milestone)
    await vi.waitFor(() => { expect(launches).toHaveLength(2) })
    const delivery = ctx.nativeProjectRuns.get(original.id).deliveryTaskId
    if (delivery === null) throw new Error('The final verification is required')
    await test.completeVerification(delivery)
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(original.id).phase).toBe('completed') })
  } else if (phase === 'cancelled') {
    const active = ctx.nativeProjectRuns.get(original.id)
    await ctx.nativeProjectRuns.control(active.id, 'cancel', active.revision, () => {})
  } else {
    const attempt = registry.snapshot(space.id).runs.find(run => run.taskPageId === launches[0] && run.endedAt === null)
    if (attempt === undefined) throw new Error('The stalled verification attempt is required')
    await registry.setRunPhase(attempt.id, 'waiting', 'The verifier stopped before submitting a report.', null)
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(original.id).phase).toBe('blocked') })
  }
  const before = launches.length
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'A new independently reviewable business calculation.' })
  await selectWorkingEvidence(registry, business.page.id)
  await ctx.nativeReviews.request({ taskId: business.page.id, sourceRunId: source.run.id,
    reviewerAgentId: verifier.id, requestId: `accept-new-version-${phase}`, authorizer: actorId,
    initiatorSessionId: null, toolPreset: 'workspace-write', projectId: project.projectId }, () => {})
  await approveRevalidation(test, business.page.id)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.list(project.projectId, actorId)).toHaveLength(2) })
  const successor = ctx.nativeProjectRuns.list(project.projectId, actorId).find(row => row.id !== original.id)
  expect(successor).toMatchObject({ verificationOnly: true, taskIds: [business.page.id], planVersion: original.planVersion })
  expect(successor?.verificationSourceDigest).not.toBe(original.verificationSourceDigest)
  if (phase === 'completed') {
    const completed = ctx.nativeProjectRuns.get(original.id)
    const milestone = completed.milestoneTasks['verified']
    if (milestone === undefined || completed.deliveryTaskId === null) throw new Error('The canonical verification targets are required')
    await approveRevalidation(test, milestone)
    await approveRevalidation(test, completed.deliveryTaskId)
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(successor?.id ?? '').phase).toBe('completed') })
    expect(ctx.nativeProjectRuns.get(successor?.id ?? '').milestoneTasks['verified']).toBe(milestone)
    expect(ctx.nativeProjectRuns.get(successor?.id ?? '').deliveryTaskId).toBe(completed.deliveryTaskId)
  } else {
    await vi.waitFor(() => { expect(launches).toHaveLength(before + 1) })
  }
  for (let index = 0; index < 5; index++) ctx.emit('space/changed', { spaceId: space.id, reason: 'unchanged-successor' })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.autoState(project.projectId)?.projectRunId).toBe(successor?.id) })
  expect(ctx.nativeProjectRuns.list(project.projectId, actorId)).toHaveLength(2)
  expect(ctx.nativeProjectRuns.get(original.id).phase).toBe(phase === 'blocked' ? 'cancelled' : phase)
  expect(launches).toHaveLength(before + (phase === 'completed' ? 0 : 1))
  expect(launches).not.toContain(business.page.id)
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id)).toHaveLength(1)
}, verificationTimeout)

it('retains a cancelled required business task as a visible block instead of excluding or redispatching it', async () => {
  const test = await fixture(false, false)
  const { ctx, registry, business, source, launches } = test
  await registry.setRunPhase(source.run.id, 'cancelled', 'The required business attempt was cancelled.', null)
  const start = await explicitStarter(test), record = await start('required-business-cancellation')
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('blocked') })
  expect(ctx.nativeProjectRuns.get(record.id).taskIds).toEqual([business.page.id])
  expect(registry.getPage(business.page.id)?.status).toBe('cancelled')
  expect(launches).toEqual([])
  expect(ctx.nativeReviews.list(business.page.id)).toEqual([])
})

it('opens correction work only after revalidation identifies a concrete business output defect', async () => {
  const test = await fixture(true, false, false, false, 3)
  const { ctx, registry, business, output, source, space, launches } = test
  await test.plugin.dispose()
  await ctx.plugin(NativeProjectRuns, { ...test.limits, maxAttemptsPerTask: 3 })
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'The changed calculation contains an independently observable defect.' })
  await selectWorkingEvidence(registry, business.page.id)
  const start = await explicitStarter(test), record = await start('review-before-business-repair')
  expect(source.run.attempt).toBe(4)
  expect(record.taskAttemptBaselines).toEqual({ [business.page.id]: 4 })
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(item => item.phase === 'reviewing')).toBe(true) })
  expect(launches).toEqual([])
  const review = ctx.nativeReviews.list(business.page.id).find(item => item.phase === 'reviewing')
  const page = registry.getPage(business.page.id)
  if (review?.reviewerSessionId == null || page === undefined) throw new Error('The independent revalidation is required')
  await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'request_changes',
    comment: 'The current result omits the documented source term.',
    findings: [{ code: 'CURRENT_RESULT_MISSING_TERM', message: 'Restore the term in the current result.' }],
    expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), requestId: 'record-current-business-defect' },
  new AbortController().signal)
  await vi.waitFor(() => { expect(launches).toEqual([business.page.id]) })
  expect(ctx.nativeProjectRuns.get(record.id).sourceRepairReceipts).toEqual([review.id])
  expect(registry.getRun(source.run.id).endedAt).not.toBeNull()
  const correction = registry.snapshot(space.id).runs.find(run => run.taskPageId === business.page.id && run.endedAt === null)
  if (correction === undefined) throw new Error('The independently justified correction attempt is required')
  expect(correction.attempt).toBe(5)
  expect(ctx.nativeProjectRuns.get(record.id).taskAttemptBaselines).toEqual({ [business.page.id]: 4 })
  expect(ctx.nativeProjectRuns.get(record.id).limits.maxAttemptsPerTask).toBe(3)
  expect(registry.getRunWorkSet(correction.id).instruction).toContain('CURRENT_RESULT_MISSING_TERM')
}, verificationTimeout)

it('acknowledges committed acceptance only after automatic project advancement is durably settled', async () => {
  const test = await fixture(false)
  const { root, ctx, registry, project, business, source } = test
  let release: () => void = () => {}, entered = false
  const blocked = new Promise<void>((resolve) => { release = resolve })
  const dispatch = ctx.spaceController.executeHeldRun.bind(ctx.spaceController)
  const hold = vi.spyOn(ctx.spaceController, 'executeHeldRun').mockImplementation(async (...args) => {
    entered = true
    await blocked
    return dispatch(...args)
  })
  const database = new DatabaseSync(join(root, 'space.sqlite'), { readOnly: true })
  try {
    const decision = await registry.acceptRun(source.run.id, 'owner', 'Independently checked every current business criterion.')
    const acknowledged = () => database.prepare('SELECT key FROM u_space_acceptance_event_acks WHERE key = ?')
      .get(JSON.stringify(['native-project-runs', decision.id])) !== undefined
    await vi.waitFor(() => { expect(entered).toBe(true) })
    expect(acknowledged()).toBe(false)
    expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]?.pending?.kind).toBe('execute')
    release()
    await vi.waitFor(() => { expect(acknowledged()).toBe(true) })
    expect(ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]).toMatchObject({ taskIds: [business.page.id], pending: null })
  } finally { release(); hold.mockRestore(); database.close() }
}, verificationTimeout)

it('revalidates an already cleaned legacy blocked cohort despite obsolete cancellation reasons without restarting business work', async () => {
  const test = await fixture(true, false)
  const { ctx, registry, space, business, output, source, launches, plugin, limits } = test
  const start = await explicitStarter(test), record = await start('legacy-blocked-cleaned-cohort')
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const current = ctx.nativeProjectRuns.get(record.id)
  const paused = await ctx.nativeProjectRuns.control(current.id, 'pause', current.revision, () => {})
  const delivery = registry.snapshot(space.id).runs.find(run => run.taskPageId === current.deliveryTaskId && run.endedAt === null)
  if (delivery === undefined) throw new Error('The previously cancelled verification attempt is required')
  await registry.setRunPhase(delivery.id, 'cancelled', 'A previous verification worker was stopped.', null)
  await plugin.dispose()
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'A current source result needing independent revalidation.' })
  await selectWorkingEvidence(registry, business.page.id)
  const legacy = await ctx.storageDomain.open(Domain.defineDomain({ name: 'native_project_runs', version: 1,
    tables: { runs: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  try {
    await legacy.table('runs').put(paused.id, { ...paused, phase: 'blocked',
      reason: 'ab75796d: cancelled obsolete verification\n9a00bb5e: The task has no current matching accepted evidence.' })
  } finally { await legacy.close() }
  await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: true })
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(review => review.phase === 'reviewing')).toBe(true) })
  expect(ctx.nativeProjectRuns.get(record.id).taskIds).toEqual([business.page.id])
  expect(ctx.nativeProjectRuns.get(record.id).reason).toBeNull()
  expect(registry.getPage(business.page.id)?.status).toBe('done')
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id).map(run => run.id)).toEqual([source.run.id])
  expect(launches).toEqual([delivery.taskPageId])
  expect(ctx.nativeProjectRuns.get(record.id).phase).not.toBe('completed')
}, verificationTimeout)

it('reconciles a committed review before resuming a blocked explicit project when automatic verification is disabled', async () => {
  const test = await fixture(false, false)
  const { ctx, registry, space, business, source, launches } = test
  const start = await explicitStarter(test), record = await start('acceptance-outbox-project-recovery')
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(item => item.phase === 'reviewing')).toBe(true) })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).pending).toBeNull() })
  const review = ctx.nativeReviews.list(business.page.id).find(item => item.phase === 'reviewing')
  const page = registry.getPage(business.page.id)
  if (review?.reviewerSessionId == null || page === undefined) throw new Error('The admitted independent review is required')
  let release: () => void = () => {}
  const blocked = new Promise<void>((resolve) => { release = resolve })
  const reconcile = ctx.nativeReviews.reconcileCommittedAcceptance.bind(ctx.nativeReviews)
  const held = vi.spyOn(ctx.nativeReviews, 'reconcileCommittedAcceptance').mockImplementation(async (event) => {
    await blocked
    await reconcile(event)
  })
  const accept = registry.acceptRun.bind(registry)
  const lostReply = vi.spyOn(registry, 'acceptRun').mockImplementation(async (...args) => {
    await accept(...args)
    throw new Error('Committed acceptance acknowledgement was lost')
  })
  try {
    await expect(ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve',
      criterionResults: passedCriterionResults(review),
      comment: 'Independently checked every current business criterion.', findings: [],
      expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)), requestId: 'approve-before-lost-ack' },
    new AbortController().signal)).rejects.toThrow('acknowledgement was lost')
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'blocked', pending: null }) })
    expect(ctx.nativeReviews.get(review.id)?.phase).toBe('failed')
    expect(launches).toEqual([])
    lostReply.mockRestore()
    release()
    await vi.waitFor(() => { expect(ctx.nativeReviews.get(review.id)?.phase).toBe('approved') })
    await vi.waitFor(() => { expect(launches).toHaveLength(1) })
    expect(launches).not.toContain(business.page.id)
    expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id).map(run => run.id)).toEqual([source.run.id])
    expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'running', pending: null })
  } finally { release(); held.mockRestore(); lostReply.mockRestore() }
}, verificationTimeout)

it.each(['absent', 'admitted', 'approved'] as const)('recovers an %s review reservation only after the project service is publicly active', async (admission) => {
  const test = await fixture(admission === 'absent', false)
  const { ctx, registry, business, output, launches, plugin, limits, space } = test
  const start = await explicitStarter(test), record = await start(`publication-review-${admission}`)
  if (admission === 'absent') await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  else await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(review => review.phase === 'reviewing')).toBe(true) })
  if (admission === 'approved') {
    const review = ctx.nativeReviews.list(business.page.id).find(item => item.phase === 'reviewing')
    const page = registry.getPage(business.page.id)
    if (review?.reviewerSessionId == null || page === undefined) throw new Error('The current review is required')
    await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'approve',
      criterionResults: passedCriterionResults(review), findings: [],
      comment: 'Independently checked every required business result.', requestId: 'retained-committed-review',
      expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)) }, new AbortController().signal)
    await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  }
  const current = ctx.nativeProjectRuns.get(record.id)
  const paused = await ctx.nativeProjectRuns.control(current.id, 'pause', current.revision, () => {})
  if (admission === 'absent' || admission === 'approved') {
    const delivery = registry.snapshot(space.id).runs.find(run => run.taskPageId === current.deliveryTaskId && run.endedAt === null)
    if (delivery === undefined) throw new Error('The retained verification worker is required')
    await registry.setRunPhase(delivery.id, 'cancelled', 'The previous verification worker stopped.', null)
  }
  await plugin.dispose()
  if (admission === 'absent') {
    await registry.appendRevision(output.page.id, output.revision.id, { text: 'Current evidence requiring independent revalidation.' })
    await selectWorkingEvidence(registry, business.page.id)
  }
  const reviewsBefore = ctx.nativeReviews.list(business.page.id)
  const attempts = registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id).length
  const key = `${record.id}:review:${business.page.id}:${attempts - (paused.taskAttemptBaselines?.[business.page.id] ?? 0)}`
  const legacy = await ctx.storageDomain.open(Domain.defineDomain({ name: 'native_project_runs', version: 1,
    tables: { runs: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  try {
    await legacy.table('runs').put(paused.id, { ...paused, phase: 'blocked',
      pending: { kind: 'review', taskId: business.page.id, key },
      reason: 'the project review authorization controller is unavailable' })
  } finally { await legacy.close() }
  let release: () => void = () => {}, loaded = false
  const publication = new Promise<void>((resolve) => { release = resolve })
  class HeldProjectStartup extends NativeProjectRuns {
    protected override async [Service.init](): Promise<void> {
      await super[Service.init]()
      loaded = true
      await publication
    }
  }
  const request = ctx.nativeReviews.request.bind(ctx.nativeReviews)
  const requests = vi.spyOn(ctx.nativeReviews, 'request').mockImplementation(async (...args) => {
    expect(ctx.get('nativeProjectRuns')?.get(record.id).id).toBe(record.id)
    return request(...args)
  })
  const restored = ctx.plugin(HeldProjectStartup, { ...limits, autoVerifyCompletedProjects: false })
  try {
    await vi.waitFor(() => { expect(loaded).toBe(true) })
    expect(ctx.get('nativeProjectRuns')).toBeUndefined()
    expect(requests).not.toHaveBeenCalled()
    release()
    await restored
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).pending).toBeNull() })
    const reviews = ctx.nativeReviews.list(business.page.id)
    expect(reviews.filter(review => review.phase === (admission === 'approved' ? 'approved' : 'reviewing'))).toHaveLength(1)
    if (admission === 'approved') expect(requests).not.toHaveBeenCalled()
    if (admission === 'admitted') expect(reviews.map(review => review.reviewerSessionId)).toEqual(reviewsBefore.map(review => review.reviewerSessionId))
    else expect(reviews).toHaveLength(1)
    expect(ctx.nativeProjectRuns.get(record.id).taskAttemptBaselines).toEqual(paused.taskAttemptBaselines)
    expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id)).toHaveLength(attempts)
    expect(launches).not.toContain(business.page.id)
  } finally { release(); requests.mockRestore(); await restored }
}, verificationTimeout)

it.each(['read', 'unknown-write'] as const)('restores a project reviewer %s only after project service publication', async (kind) => {
  const test = await fixture(false, false, false, false, 0, false, 1)
  const { ctx, registry, business, space, launches, limits, reviewOptions } = test
  const start = await explicitStarter(test), record = await start(`project-review-crash-${kind}`)
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(review => review.phase === 'reviewing')).toBe(true) })
  const review = ctx.nativeReviews.list(business.page.id).find(review => review.phase === 'reviewing')
  if (review?.reviewerSessionId == null) throw new Error('The original reviewer is required')
  const agent = ctx.agents.get(review.reviewerSessionId)
  if (agent === undefined) throw new Error('The original reviewer Agent is required')
  const callId = ToolCallId('project-crash-tail'), name = kind === 'read' ? 'project_graph_overview' : 'canti_task_apply'
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('step/start', { turn: 1, step: 1 })
  agent.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
    source: { provider: 'fixture', model: 'reviewer' }, content: [{ type: 'tool-call', id: callId, name, arguments: '{}' }] }) },
  { surfaceOp: 'append' })
  agent.session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: '{}' })
  await test.plugin.dispose()
  await test.reviewPlugin.dispose()
  agent.session.append('tool/result', { turn: 1, step: 1,
    error: { name: 'ToolOutcomeUnknownError', code: TOOL_OUTCOME_UNKNOWN },
    message: createToolResultMessage({ callId, isError: true, content: [{ type: 'text', text: 'The process was interrupted.' }] }) },
  { surfaceOp: 'append' })
  agent.session.append('step/end', { turn: 1, step: 1 })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
  const attempts = registry.snapshot(space.id).runs.length
  await ctx.plugin(NativeReviewController, reviewOptions)
  expect(ctx.get('nativeProjectRuns')).toBeUndefined()
  expect(ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'reviewing', continuationCount: 0, pendingRecovery: null })
  let release: () => void = () => {}, loaded = false
  const publication = new Promise<void>((resolve) => { release = resolve })
  class HeldProjectStartup extends NativeProjectRuns {
    protected override async [Service.init](): Promise<void> {
      await super[Service.init](); loaded = true; await publication
    }
  }
  const restored = ctx.plugin(HeldProjectStartup, limits)
  try {
    await vi.waitFor(() => { expect(loaded).toBe(true) })
    expect(ctx.get('nativeProjectRuns')).toBeUndefined()
    expect(agent.inbox.nextTurn).toEqual([])
    release(); await restored
    if (kind === 'read') {
      await vi.waitFor(() => { expect(ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'reviewing',
        reviewerSessionId: review.reviewerSessionId, continuationCount: 1, pendingRecovery: { turn: 1 } }) })
      await vi.waitFor(() => { expect(agent.inbox.nextTurn).toHaveLength(1) })
    } else {
      await vi.waitFor(() => { expect(ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'failed',
        failureDetail: { code: TOOL_OUTCOME_UNKNOWN }, continuationCount: 0, pendingDecision: null }) })
      await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'blocked', pending: null }) })
      expect(ctx.nativeProjectRuns.get(record.id).reason).toContain('unknown outcome')
      expect(agent.inbox.nextTurn).toEqual([])
    }
    expect(ctx.nativeReviews.list(business.page.id)).toHaveLength(1)
    expect(ctx.nativeProjectRuns.get(record.id).taskAttemptBaselines).toEqual(record.taskAttemptBaselines)
    expect(registry.snapshot(space.id).runs).toHaveLength(attempts)
    expect(launches).toEqual([])
  } finally { release(); await restored }
}, verificationTimeout)

it('resumes the exact rejected reviewer once and spends project repair budget only after its concrete verdict', async () => {
  const test = await fixture(true, false, false, false, 3, false, 1)
  const { ctx, registry, business, output, source, space, launches, limits } = test
  await test.plugin.dispose()
  const projectPlugin = await ctx.plugin(NativeProjectRuns, { ...limits, maxAttemptsPerTask: 3 })
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'A changed result omits a required source term.' })
  await selectWorkingEvidence(registry, business.page.id)
  const start = await explicitStarter(test), record = await start('bounded-original-review-recovery')
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(review => review.phase === 'reviewing')).toBe(true) })
  const current = ctx.nativeProjectRuns.get(record.id)
  const paused = await ctx.nativeProjectRuns.control(record.id, 'pause', current.revision, () => {})
  const review = ctx.nativeReviews.list(business.page.id).find(item => item.phase === 'reviewing')
  const page = registry.getPage(business.page.id)
  if (review?.reviewerSessionId == null || page === undefined) throw new Error('The original independent reviewer is required')
  const reviewer = ctx.agents.get(review.reviewerSessionId)
  if (reviewer === undefined) throw new Error('The original reviewer Session is required')
  await expect(ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'request_changes',
    findings: [{ code: 'SOURCE_TERM_MISSING', message: 'Include the omitted term in the original result.' }],
    comment: 'The current result does not include every required term.',
    expectedRevision: nativeTaskRevision(page, registry.snapshot(space.id)) + 1,
    requestId: 'locally-rejected-concrete-verdict' }, new AbortController().signal)).rejects.toThrow('read its current revision')
  reviewer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await vi.waitFor(() => { expect(reviewer.inbox.nextTurn).toHaveLength(1) })
  const queued = reviewer.inbox.nextTurn[0]
  if (queued === undefined) throw new Error('The bounded original continuation is required')
  expect(reviewer.inbox.remove(queued.id)).toBe(true)
  reviewer.session.append('user/message', queued, { surfaceOp: 'append' })
  await vi.waitFor(() => { expect(ctx.nativeReviews.get(review.id)?.pendingRecovery).toBeNull() })
  reviewer.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  await vi.waitFor(() => { expect(ctx.nativeReviews.get(review.id)).toMatchObject({ phase: 'failed', failureCode: 'decision_rejected' }) })
  await projectPlugin.dispose()
  const key = `${record.id}:review:${business.page.id}:0`
  const legacy = await ctx.storageDomain.open(Domain.defineDomain({ name: 'native_project_runs', version: 1,
    tables: { runs: Domain.domainTable(z.record(z.string(), z.unknown())) } }))
  try {
    await legacy.table('runs').put(record.id, { ...paused, phase: 'blocked',
      pending: { kind: 'review', taskId: business.page.id, key }, reason: 'The fixed review baseline needs a durable decision.' })
  } finally { await legacy.close() }
  await ctx.plugin(NativeProjectRuns, { ...limits, maxAttemptsPerTask: 3 })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).pending).toBeNull() })
  const resumed = ctx.nativeReviews.get(review.id)
  expect(resumed).toMatchObject({ phase: 'reviewing', reviewerSessionId: review.reviewerSessionId, continuationCount: 2 })
  expect(resumed?.recoveryRequestIds).toEqual([`${key}:decision-recovery:${review.id}:v1`])
  expect(ctx.nativeReviews.list(business.page.id)).toHaveLength(1)
  expect(launches).toEqual([])
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === business.page.id)).toHaveLength(4)
  const retry = reviewer.inbox.nextTurn[0]
  if (retry === undefined) throw new Error('The explicitly authorized same-Session continuation is required')
  expect(reviewer.inbox.remove(retry.id)).toBe(true)
  reviewer.session.append('user/message', retry, { surfaceOp: 'append' })
  await vi.waitFor(() => { expect(ctx.nativeReviews.get(review.id)?.pendingRecovery).toBeNull() })
  const task = registry.getPage(business.page.id)
  if (task === undefined) throw new Error('The current business task is required')
  await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'request_changes',
    findings: [{ code: 'SOURCE_TERM_MISSING', message: 'Include the omitted term in the original result.' }],
    comment: 'Resubmitted the retained independently verified finding against the unchanged current evidence.',
    expectedRevision: nativeTaskRevision(task, registry.snapshot(space.id)), requestId: 'resubmitted-original-verdict' },
  new AbortController().signal)
  await vi.waitFor(() => { expect(launches).toEqual([business.page.id]) })
  const correction = registry.snapshot(space.id).runs.find(run => run.taskPageId === business.page.id && run.endedAt === null)
  expect(correction?.attempt).toBe(5)
  expect(source.run.attempt).toBe(4)
  expect(ctx.nativeProjectRuns.get(record.id).taskAttemptBaselines).toEqual({ [business.page.id]: 4 })
  expect(ctx.nativeProjectRuns.get(record.id).limits.maxAttemptsPerTask).toBe(3)
  expect(ctx.nativeProjectRuns.get(record.id).sourceRepairReceipts).toEqual([review.id])
}, verificationTimeout)

it.each(['accepted', 'submitted', 'phase', 'phase-milestone'] as const)('gates downstream %s revalidation', async (state) => {
  const test = await fixture(true, false, false, true)
  const { ctx, registry, project, business, pending, output, producer, verifier, space, launches, limits } = test
  if (pending === null) throw new Error('The explicit downstream task is required')
  await test.plugin.dispose()
  await ctx.plugin(NativeProjectRuns, { ...limits, maxParallel: 2 })
  if (state === 'phase' || state === 'phase-milestone') {
    const current = registry.structuredPlan(project.projectId, 'owner')
    const active = current.versions.find(item => item.version === current.activeVersion)
    if (active === undefined) throw new Error('The active phase DAG is required')
    const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'declare-phase-prerequisite',
      expectedRevision: current.revision, action: 'create_draft', plan: { ...active.plan, milestones: state === 'phase' ? [] : active.plan.milestones,
        phases: active.plan.phases.map(phase => phase.id === 'later' ? { ...phase, dependsOn: ['research'] } : phase) } })
    await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'activate-phase-prerequisite',
      expectedRevision: draft.revision, action: 'activate' })
    expect(registry.taskRelations(pending.page.id, 'owner').dependencies).toEqual([])
  } else {
    const relation = registry.taskRelations(pending.page.id, 'owner')
    await registry.relateTask({ taskPageId: pending.page.id, actorId: 'owner', expectedRevision: relation.revision,
      requestId: 'declare-current-accepted-prerequisite', dependencies: [{ taskId: business.page.id, requires: 'accepted' }] })
  }
  const upstreamArtifact = registry.getRun(test.source.run.id).artifacts[0]
  if (upstreamArtifact === undefined) throw new Error('The upstream accepted artifact is required')
  const downstream = await registry.startRun({ taskPageId: pending.page.id, actorId: 'owner', ownerPrincipalId: producer.id,
    readablePageIds: [pending.page.id, output.page.id], inputBindings: [{ kind: 'task-output', producerTaskId: business.page.id,
      pageId: output.page.id, revisionId: output.revision.id, digest: upstreamArtifact.digest, mediaType: upstreamArtifact.mediaType }],
    toolPreset: 'workspace-write' })
  const result = await registry.createPage({ spaceId: space.id, title: 'Downstream report', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'A conclusion based on the upstream result.' })
  await registry.registerRunArtifacts(downstream.run.id, 'owner', [{ kind: 'page', pageId: result.page.id,
    revisionId: result.revision.id, version: 'v1', evidence: 'Independently checked the upstream conclusion.' }])
  await registry.submitRun(downstream.run.id)
  if (state !== 'submitted') await registry.acceptRun(downstream.run.id, 'owner', 'Independently verified the original downstream result.')
  await registry.appendRevision(output.page.id, output.revision.id, { text: 'A current upstream result requiring new independent acceptance.' })
  await selectWorkingEvidence(registry, business.page.id)
  const work = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', runId: null, sessionId: null,
    aiMemberId: null, readablePageIds: [project.projectId, business.page.id, pending.page.id, output.page.id, result.page.id,
      producer.pageId, verifier.pageId],
    writablePageIds: [project.projectId, business.page.id, pending.page.id, output.page.id, result.page.id],
    searchRootIds: [project.projectId], includeChildren: true, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const record = await ctx.nativeProjectRuns.startProject({ projectId: project.projectId, reviewerAgentId: verifier.id,
    deliveryAgentId: producer.id, requestId: `dependency-revalidation-${state}` }, { authorizer: 'owner', initiatorSessionId: null,
    initiatorRequestId: null, workSetId: work.id, cwd: null, toolPreset: 'workspace-write' }, () => {})
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(business.page.id).some(review => review.phase === 'reviewing')).toBe(true) })
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).pending).toBeNull() })
  const current = ctx.nativeProjectRuns.get(record.id)
  const paused = await ctx.nativeProjectRuns.control(record.id, 'pause', current.revision, () => {})
  expect(ctx.nativeReviews.list(pending.page.id)).toHaveLength(state === 'submitted' ? 1 : 0)
  await ctx.nativeProjectRuns.control(record.id, 'resume', paused.revision, () => {})
  await approveRevalidation(test, business.page.id)
  if (state === 'phase-milestone') {
    await vi.waitFor(() => {
      const id = ctx.nativeProjectRuns.get(record.id).milestoneTasks.verified
      expect(id).toBeDefined()
      expect(launches).toContain(id)
    })
    const milestone = ctx.nativeProjectRuns.get(record.id).milestoneTasks.verified
    if (milestone === undefined) throw new Error('The upstream phase verification task is required')
    expect(registry.snapshot(space.id).taskMeta.find(item => item.pageId === pending.page.id)?.currentAcceptance?.current).toBe(false)
    expect(ctx.nativeReviews.list(pending.page.id)).toHaveLength(0)
    expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances).not.toContainEqual(expect.objectContaining({
      version: record.planVersion, milestoneId: 'verified',
    }))
    await test.completeVerification(milestone)
    await vi.waitFor(() => {
      expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances).toContainEqual(expect.objectContaining({
        version: record.planVersion, milestoneId: 'verified',
      }))
    })
  }
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(pending.page.id).some(review => review.phase === 'reviewing')).toBe(true) })
  for (let index = 0; index < 5; index++) ctx.emit('space/changed', { spaceId: space.id, reason: 'unchanged-accepted-prerequisite' })
  expect(ctx.nativeReviews.list(pending.page.id)).toHaveLength(1)
  expect(registry.snapshot(space.id).runs.filter(run => run.taskPageId === pending.page.id)).toHaveLength(1)
  expect(launches).not.toContain(business.page.id)
  expect(launches).not.toContain(pending.page.id)
}, verificationTimeout)

it('converges shared-report closure while preserving upstream feedback and independently accepted earlier report versions', async () => {
  const test = await fixture(true, false, false, true, 0, false, 0, true)
  const { ctx, registry, space, project, business, pending, feedbackReport, output, producer, verifier, launches } = test
  if (pending === null || feedbackReport === null) throw new Error('The closure task and shared report are required')
  await test.plugin.dispose()
  await ctx.plugin(NativeProjectRuns, { ...test.limits, maxParallel: 2 })
  const earlier = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Earlier independent report',
    bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await registry.updatePage(earlier.page.id, { assigneeAgentId: producer.id })
  await registry.saveTask(earlier.page.id, 1, { objective: 'Independently inspect the original result',
    acceptanceCriteria: 'The earlier review remains an exact retained contribution', expectedOutputs: ['Earlier review'] })
  await registry.relateTask({ taskPageId: earlier.page.id, actorId: 'owner', requestId: 'earlier-review-project', expectedRevision: 0,
    projectIds: [project.projectId], primaryProjectId: project.projectId })
  const state = registry.structuredPlan(project.projectId, 'owner')
  const active = state.versions.find(item => item.version === state.activeVersion)
  if (active === undefined) throw new Error('The formal stage plan is required')
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'shared-report-phase-draft',
    expectedRevision: state.revision, action: 'create_draft', plan: { ...active.plan,
      phases: active.plan.phases.map(phase => phase.id === 'later'
        ? { ...phase, taskIds: [earlier.page.id, pending.page.id], dependsOn: ['research'] } : phase) } })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'shared-report-phase-activate',
    expectedRevision: draft.revision, action: 'activate' })
  const binding = { kind: 'task-output' as const, producerTaskId: business.page.id, pageId: output.page.id,
    revisionId: output.revision.id, digest: registry.getRun(test.source.run.id).artifacts[0]?.digest ?? null, mediaType: 'text/plain' }
  for (const taskId of [earlier.page.id, pending.page.id]) {
    if (taskId === earlier.page.id) await registry.transitionTask(taskId, 'queued', 'owner')
    for (const pin of [{ pageId: output.page.id, revisionId: output.revision.id },
      { pageId: feedbackReport.page.id, revisionId: feedbackReport.revision.id }]) {
      await registry.addReference({ fromPageId: taskId, fromSpaceId: space.id, toPageId: pin.pageId, toSpaceId: space.id,
        kind: 'input', pin: pin.revisionId, anchor: null, createdBy: 'owner' })
    }
    await registry.addReference({ fromPageId: taskId, fromSpaceId: space.id, toPageId: feedbackReport.page.id, toSpaceId: space.id,
      kind: 'output', pin: 'head', anchor: null, createdBy: 'owner' })
    const source = await registry.startRun({ taskPageId: taskId, actorId: 'owner', ownerPrincipalId: producer.id,
      readablePageIds: [taskId, output.page.id, feedbackReport.page.id], writablePageIds: [feedbackReport.page.id],
      inputRevisionIds: [{ pageId: output.page.id, revisionId: output.revision.id },
        { pageId: feedbackReport.page.id, revisionId: feedbackReport.revision.id }], inputBindings: [binding], toolPreset: 'workspace-write' })
    await registry.registerRunArtifacts(source.run.id, 'owner', [{ kind: 'page', pageId: feedbackReport.page.id,
      revisionId: feedbackReport.revision.id, version: 'earlier-shared-report', evidence: 'Independently retained original report evidence.' }])
    await registry.submitRun(source.run.id)
    await registry.acceptRun(source.run.id, 'owner', 'Independently accepted the original exact report contribution.')
  }
  const revisedSource = await registry.appendRevision(output.page.id, output.revision.id, { text: 'The corrected formula includes every term.' })
  await selectWorkingEvidence(registry, business.page.id)
  const work = await registry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', runId: null, sessionId: null, aiMemberId: null,
    readablePageIds: [project.projectId, business.page.id, earlier.page.id, pending.page.id, output.page.id, feedbackReport.page.id,
      producer.pageId, verifier.pageId],
    writablePageIds: [project.projectId, business.page.id, earlier.page.id, pending.page.id, output.page.id, feedbackReport.page.id],
    searchRootIds: [project.projectId], includeChildren: true, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
  const record = await ctx.nativeProjectRuns.startProject({ projectId: project.projectId, reviewerAgentId: verifier.id,
    deliveryAgentId: producer.id, requestId: 'shared-report-convergence' }, { authorizer: 'owner', initiatorSessionId: null,
    initiatorRequestId: null, workSetId: work.id, cwd: null, toolPreset: 'workspace-write' }, () => {})
  await approveRevalidation(test, business.page.id)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).milestoneTasks.verified).toBeDefined() })
  const upstreamMilestone = ctx.nativeProjectRuns.get(record.id).milestoneTasks.verified
  if (upstreamMilestone === undefined) throw new Error('The independently verified upstream stage is required')
  await vi.waitFor(() => { expect(launches).toContain(upstreamMilestone) })
  expect(ctx.nativeReviews.list(pending.page.id)).toHaveLength(0)
  await test.completeVerification(upstreamMilestone)
  await approveRevalidation(test, earlier.page.id)
  await vi.waitFor(() => { expect(ctx.nativeReviews.list(pending.page.id).some(review => review.phase === 'reviewing')).toBe(true) })
  const review = ctx.nativeReviews.list(pending.page.id).find(item => item.phase === 'reviewing')
  const task = registry.getPage(pending.page.id)
  if (review?.reviewerSessionId == null || task === undefined) throw new Error('The closure delta review is required')
  expect(review.currentInputPins).toContainEqual(expect.objectContaining({ pageId: output.page.id, revisionId: revisedSource.id }))
  expect(review.currentInputPins).toContainEqual(expect.objectContaining({ pageId: feedbackReport.page.id,
    revisionId: feedbackReport.revision.id }))
  await ctx.nativeReviews.decideForSession(review.reviewerSessionId, { reviewId: review.id, decision: 'request_changes',
    findings: [{ code: 'CLOSURE_SOURCE_TERM', message: 'Update the closing interpretation to include the newly accepted source term.' }],
    comment: 'The earlier review record remains retained; the closing interpretation needs the accepted correction.',
    expectedRevision: nativeTaskRevision(task, registry.snapshot(space.id)), requestId: 'shared-report-concrete-closure-defect' },
  new AbortController().signal)
  await vi.waitFor(() => { expect(launches).toContain(pending.page.id) })
  const repair = registry.snapshot(space.id).runs.find(run => run.taskPageId === pending.page.id && run.endedAt === null)
  if (repair === undefined) throw new Error('The concrete closure repair is required')
  expect(repair.inputBindings).toContainEqual(expect.objectContaining({ producerTaskId: business.page.id,
    pageId: output.page.id, revisionId: revisedSource.id }))
  expect(repair.inputPins.filter(pin => pin.pageId === output.page.id)[0]?.revisionId).toBe(revisedSource.id)
  expect(repair.inputPins).toContainEqual(expect.objectContaining({ pageId: feedbackReport.page.id,
    revisionId: feedbackReport.revision.id }))
  const finalReport = await registry.appendRevision(feedbackReport.page.id, feedbackReport.revision.id,
    { text: 'The retained earlier review and final closing interpretation include every newly accepted source term.' })
  await registry.registerRunArtifacts(repair.id, 'owner', [{ kind: 'page', pageId: feedbackReport.page.id,
    revisionId: finalReport.id, version: 'final-shared-report', evidence: 'The closing interpretation was independently checked against the accepted source.' }])
  await registry.submitRun(repair.id)
  await approveRevalidation(test, pending.page.id)
  const assertContributions = () => {
    const current = registry.snapshot(space.id)
    for (const taskId of [business.page.id, earlier.page.id, pending.page.id, upstreamMilestone]) {
      expect(current.taskMeta.find(item => item.pageId === taskId)?.currentAcceptance?.current).toBe(true)
    }
    expect(registry.getTaskEvidenceCandidate(earlier.page.id, 'owner')?.artifacts[0]?.revisionId).toBe(feedbackReport.revision.id)
    expect(registry.getTaskEvidenceCandidate(pending.page.id, 'owner')?.artifacts[0]?.revisionId).toBe(finalReport.id)
  }
  assertContributions()
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).milestoneTasks['later-verified']).toBeDefined() })
  const closingMilestone = ctx.nativeProjectRuns.get(record.id).milestoneTasks['later-verified']
  if (closingMilestone === undefined) throw new Error('The final mapped stage is required')
  await vi.waitFor(() => { expect(launches).toContain(closingMilestone) })
  await test.completeVerification(closingMilestone)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).deliveryTaskId).not.toBeNull() })
  const delivery = ctx.nativeProjectRuns.get(record.id).deliveryTaskId
  if (delivery === null) throw new Error('The immutable delivery baseline review is required')
  await vi.waitFor(() => { expect(launches).toContain(delivery) })
  const finalVerification = registry.snapshot(space.id).runs.find(run => run.taskPageId === delivery && run.endedAt === null)
  if (finalVerification === undefined) throw new Error('The final exact-evidence verifier is required')
  expect(finalVerification.inputBindings).toEqual(expect.arrayContaining([
    expect.objectContaining({ producerTaskId: earlier.page.id, pageId: feedbackReport.page.id, revisionId: feedbackReport.revision.id }),
    expect.objectContaining({ producerTaskId: pending.page.id, pageId: feedbackReport.page.id, revisionId: finalReport.id }),
  ]))
  expect(finalVerification.inputPins.filter(pin => pin.pageId === feedbackReport.page.id).map(pin => pin.revisionId))
    .toEqual(expect.arrayContaining([feedbackReport.revision.id, finalReport.id]))
  await test.completeVerification(delivery)
  await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).phase).toBe('completed') })
  assertContributions()
  expect(launches.filter(id => id === pending.page.id)).toHaveLength(1)
  expect(launches).not.toContain(business.page.id)
  expect(launches).not.toContain(earlier.page.id)
}, closureTimeout)

it.each(['committed', 'absent'] as const)('reconciles completion only with an exact %s immutable delivery receipt', async (receiptState) => {
  const test = await fixture(true, false)
  const { ctx, registry, project, business, launches, plugin, limits } = test
  const start = await explicitStarter(test), record = await start(`completion-receipt-${receiptState}`)
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const delivery = ctx.nativeProjectRuns.get(record.id).deliveryTaskId
  if (delivery === null) throw new Error('The final report is required')
  const accept = registry.acceptDeliveryBaseline.bind(registry)
  const interruption = vi.spyOn(registry, 'acceptDeliveryBaseline').mockImplementation(async (...args) => {
    if (receiptState === 'committed') await accept(...args)
    throw new Error('Completion interrupted before project state was saved')
  })
  try {
    await test.completeVerification(delivery)
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'blocked', pending: { kind: 'complete' } }) })
  } finally { interruption.mockRestore() }
  const blocked = ctx.nativeProjectRuns.get(record.id)
  const accepted = registry.deliveryBaselineState(project.projectId, 'owner').accepted
  expect(accepted === null).toBe(receiptState === 'absent')
  await plugin.dispose()
  const activity = vi.spyOn(registry, 'recordTeamActivity')
  try {
    await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: false })
    if (receiptState === 'committed') {
      await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'completed', pending: null }) })
      expect(registry.deliveryBaselineState(project.projectId, 'owner').acceptances).toEqual([accepted])
      expect(registry.projectOverview(project.projectId, 'owner').milestones.every(item => item.acceptedAt !== null)).toBe(true)
    } else {
      expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'blocked', pending: blocked.pending })
    }
    expect(activity.mock.calls.some(call => call[2] === 'project-delivered')).toBe(false)
    expect(ctx.nativeProjectRuns.get(record.id).taskAttemptBaselines).toEqual(blocked.taskAttemptBaselines)
    expect(launches).toHaveLength(1)
    expect(launches).not.toContain(business.page.id)
  } finally { activity.mockRestore() }
}, verificationTimeout)

it.each(['committed', 'absent', 'different'] as const)('reconciles milestone acceptance only from its exact %s retained command', async (receiptState) => {
  const test = await fixture(true, false)
  const { ctx, registry, project, business, launches, plugin, limits } = test
  const plan = registry.structuredPlan(project.projectId, 'owner')
  const active = plan.versions.find(item => item.version === plan.activeVersion)
  if (active === undefined) throw new Error('The active plan is required')
  const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'mapped-receipt-plan',
    expectedRevision: plan.revision, action: 'create_draft', plan: { ...active.plan,
      phases: active.plan.phases.map(item => ({ ...item, taskIds: [business.page.id] })),
      milestones: active.plan.milestones.map(item => ({ ...item, taskIds: [business.page.id] })) } })
  await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', requestId: 'activate-receipt-plan',
    expectedRevision: draft.revision, action: 'activate' })
  const start = await explicitStarter(test), record = await start(`milestone-receipt-${receiptState}`)
  await vi.waitFor(() => { expect(launches).toHaveLength(1) })
  const milestone = ctx.nativeProjectRuns.get(record.id).milestoneTasks['verified']
  if (milestone === undefined) throw new Error('The independently checked milestone report is required')
  const apply = registry.applyPlan.bind(registry)
  const interruption = vi.spyOn(registry, 'applyPlan').mockImplementation(async (input, authorize) => {
    if (input.action !== 'accept_milestone') return apply(input, authorize)
    if (receiptState !== 'absent') await apply(receiptState === 'different' ? { ...input, basis: 'A different owner acceptance.' } : input, authorize)
    throw new Error('Milestone response was interrupted before project state was saved')
  })
  try {
    await test.completeVerification(milestone)
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'blocked', pending: { kind: 'milestone_accept' } }) })
  } finally { interruption.mockRestore() }
  const blocked = ctx.nativeProjectRuns.get(record.id)
  const state = registry.structuredPlan(project.projectId, 'owner')
  await plugin.dispose()
  await ctx.plugin(NativeProjectRuns, { ...limits, autoVerifyCompletedProjects: false })
  if (receiptState === 'committed') {
    await vi.waitFor(() => { expect(ctx.nativeProjectRuns.get(record.id).deliveryTaskId).not.toBeNull() })
    expect(ctx.nativeProjectRuns.get(record.id).pending?.kind).not.toBe('milestone_accept')
    expect(registry.structuredPlan(project.projectId, 'owner').revision).toBe(state.revision)
    expect(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances).toEqual(state.milestoneAcceptances)
    expect(launches.filter(id => id === milestone)).toHaveLength(1)
    expect(ctx.nativeReviews.list(milestone)).toHaveLength(1)
  } else {
    expect(ctx.nativeProjectRuns.get(record.id)).toMatchObject({ phase: 'blocked', pending: blocked.pending })
    expect(launches).toHaveLength(1)
  }
  expect(launches).not.toContain(business.page.id)
  expect(ctx.nativeProjectRuns.get(record.id).taskAttemptBaselines).toEqual(blocked.taskAttemptBaselines)
}, verificationTimeout)
