/** Real Web-profile review recovery with a deterministic external model adapter. */
import type { Context } from '@moonweaveai/cordis'
import { LlmAdapter } from '@moonweaveai/orsus-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@moonweaveai/orsus-llm'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import { nativeTaskRevision } from '@moonweaveai/orsus-workspace-tools'
import type {} from '../../src/index.ts'

/** Test-only Loader plugin identity. */
export const name = 'native-review-lifecycle-test'
/** Real services used by the review and model/tool loop. */
export const inject = ['spaceController', 'spaceRegistry', 'nativeReviews', 'nativeProjectRuns', 'agents', 'llm']

type Mode = 'approve' | 'changes' | 'missing' | 'revoked' | 'stale' | 'no_reviewer'
interface Scenario { mode: Mode; reviewerId: string; outputId: string; outputRevision: string; calls: number }

class ReviewModel extends LlmAdapter {
  constructor(private readonly ctx: Context, private readonly scenarios: Map<string, Scenario>) { super() }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: 'review', name: 'Deterministic review' }])
  }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    const review = this.ctx.nativeReviews.forSession(String(options.sessionId))
    const scenario = review === undefined ? undefined : this.scenarios.get(review.taskId)
    if (review === undefined || scenario === undefined) throw new Error('The model request has no admitted independent review.')
    const call = scenario.calls++
    const history = JSON.stringify(options.messages)
    if (call === 0) {
      yield* tool('canti_content_read', { refs: [{ spaceId: this.ctx.spaceRegistry.getRun(review.sourceRunId).spaceId,
        nodeId: scenario.outputId, revision: scenario.outputRevision }], view: 'content' }, call)
      return
    }
    if (!history.includes('Evidence: 7 + 11 = 18.')) throw new Error('The reviewer did not receive the actual candidate read result.')
    if (call === 1 && scenario.mode === 'revoked') await this.ctx.spaceRegistry.setAgentStatus(scenario.reviewerId, 'paused')
    if (call === 1 && scenario.mode === 'stale') {
      await this.ctx.spaceRegistry.appendRevision(scenario.outputId, scenario.outputRevision, { text: 'Evidence was replaced.' })
    }
    if (call === 1 || scenario.mode === 'missing') {
      yield* text('I checked the candidate, but this text does not record a decision.')
      return
    }
    if (call === 2) {
      if (!history.includes('Continuation 1/1.')) throw new Error('The reviewer resumed without its durable recovery instruction.')
      yield* tool('canti_task_query', { spaceId: this.ctx.spaceRegistry.getRun(review.sourceRunId).spaceId,
        taskId: review.taskId, view: 'get' }, call)
      return
    }
    if (call === 3) {
      const registry = this.ctx.spaceRegistry, task = registry.getPage(review.taskId)
      if (task === undefined) throw new Error('The review task disappeared.')
      yield* tool('canti_review_decide', { reviewId: review.id,
        decision: scenario.mode === 'changes' ? 'request_changes' : 'approve',
        expectedRevision: nativeTaskRevision(task, registry.snapshot(task.spaceId, 'owner')),
        requestId: `decision:${review.id}`, comment: 'Independently read the exact candidate and checked 7 + 11 = 18.',
        findings: scenario.mode === 'changes' ? [{ code: 'missing-source', message: 'Include the underlying measurement source.' }] : [],
        criterionResults: scenario.mode === 'changes' ? [] : review.criterionRequirements.map(requirement => ({
          criterionId: requirement.id, status: 'passed', comment: 'The exact candidate states 7 + 11 = 18.',
          evidence: [{ pageId: scenario.outputId, revisionId: scenario.outputRevision }] })) }, call)
      return
    }
    if (call !== 4) throw new Error('The independent reviewer exceeded its expected request sequence.')
    yield* text('The structured decision is retained.')
  }
}

function* text(value: string): Iterable<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text: value }
  yield { type: 'block-end', index: 0, block: { type: 'text', text: value } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
function* tool(name: string, args: object, index: number): Iterable<StreamChunk> {
  const call = { type: 'tool-call' as const, id: ToolCallId(`review-lifecycle-${index}`), name, arguments: JSON.stringify(args) }
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id: call.id, name, argumentsDelta: call.arguments }
  yield { type: 'block-end', index: 0, block: call }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

function untilChanged(ctx: Context, ready: () => boolean): Promise<void> {
  if (ready()) return Promise.resolve()
  return new Promise((resolve) => {
    const dispose = ctx.on('space/changed', () => { if (ready()) { dispose(); resolve() } })
  })
}

/**
 * Exercise scoped model reads, missing-decision recovery, durable decisions, and admission denials.
 * @param ctx - Complete shipped Web profile with test-owned storage and model route.
 */
export async function apply(ctx: Context): Promise<void> {
  try {
    const scenarios = new Map<string, Scenario>()
    ctx.effect(() => ctx.llm.registerAdapter(['review-fixture'], new ReviewModel(ctx, scenarios)))
    const results = []
    for (const mode of ['approve', 'changes', 'missing', 'revoked', 'stale', 'no_reviewer'] as const) {
      const registry = ctx.spaceRegistry, space = await registry.createSpace(`Review lifecycle ${mode}`)
      const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'project',
        action: 'create', project: { title: `Independent ${mode}` } })
      const producer = await registry.upsertAgent({ spaceId: space.id, name: 'Producer', duty: '', instructions: '',
        modelId: 'review-fixture/review', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
      const reviewer = await registry.upsertAgent({ spaceId: space.id, name: 'Independent reviewer', duty: '',
        instructions: 'Read exact evidence and submit a structured independent decision.',
        modelId: 'review-fixture/review', toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'monogram' } })
      if (mode === 'no_reviewer') await registry.setAgentStatus(reviewer.id, 'paused')
      const task = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Verify measurements',
        bodyKind: 'prose', mediaType: 'text/plain', text: '' })
      await registry.saveTask(task.page.id, 1, { objective: 'Check the measurement sum', acceptanceCriteria: '7 + 11 equals 18',
        expectedOutputs: ['A checked sum'] })
      await registry.updatePage(task.page.id, { assigneeAgentId: producer.id })
      await registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: 'association', expectedRevision: 0,
        projectIds: [project.projectId], primaryProjectId: project.projectId })
      await registry.transitionTask(task.page.id, 'queued', 'owner')
      const started = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: producer.id, actorId: 'owner',
        readablePageIds: [task.page.id], toolPreset: 'workspace-write' })
      const output = await registry.createPage({ spaceId: space.id, kind: 'content', title: 'Exact candidate',
        bodyKind: 'prose', mediaType: 'text/plain', text: 'Evidence: 7 + 11 = 18.' })
      const scenario = { mode, reviewerId: reviewer.id, outputId: output.page.id, outputRevision: output.revision.id, calls: 0 }
      scenarios.set(task.page.id, scenario)
      await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
        revisionId: output.revision.id, version: output.revision.id, evidence: 'Read and calculate the measurement sum independently.' }])
      await registry.submitRun(started.run.id)
      if (mode === 'no_reviewer') {
        await untilChanged(ctx, () => ctx.nativeReviews.autoState(task.page.id)?.reason?.includes('No untried independent') === true)
      } else {
        await untilChanged(ctx, () => ctx.nativeReviews.list(task.page.id).some(item =>
          item.phase === 'approved' || item.phase === 'changes_requested' || item.phase === 'failed'))
      }
      const review = ctx.nativeReviews.list(task.page.id)[0]
      const agent = review?.reviewerSessionId == null ? undefined : ctx.agents.get(SessionId(review.reviewerSessionId))
      await agent?.whenIdle()
      const events = agent?.session.snapshotEvents() ?? []
      const decisionCalls = new Set(events.flatMap(event => event.type === 'tool/call' && event.data.name === 'canti_review_decide'
        ? [event.data.callId] : []))
      results.push({ mode, phase: review?.phase ?? null, failureCode: review?.failureCode ?? null,
        continuationCount: review?.continuationCount ?? 0, calls: scenario.calls,
        taskStatus: registry.getPage(task.page.id)?.status,
        independent: review === undefined ? null : review.reviewerAgentId !== producer.id,
        readOnly: events.some(event => event.type === 'sandbox/mode' && event.data.mode === 'read-only'),
        accepted: registry.snapshot(space.id).acceptances.length,
        reviewedSubmittedRevision:
          review?.pins.some(pin => pin.pageId === output.page.id && pin.revisionId === output.revision.id) ?? false,
        outputEditedLater: registry.getPage(output.page.id)?.headRevisionId !== output.revision.id,
        tools: events.filter(event => event.type === 'tool/call').map(event => event.data.name),
        decisions: events.filter(event => event.type === 'tool/result' && !event.data.message.isError
          && decisionCalls.has(event.data.message.toolCallId)).length,
        automaticReason: ctx.nativeReviews.autoState(task.page.id)?.reason ?? null })
    }
    process.stdout.write(`NATIVE_REVIEW_LIFECYCLE_RESULT ${JSON.stringify(results)}\n`)
  } catch (error) {
    process.stdout.write(`NATIVE_REVIEW_LIFECYCLE_FAILURE ${JSON.stringify(error instanceof Error ? error.message : String(error))}\n`)
    throw error
  }
}
