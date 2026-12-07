/** Fixed models exercise native project and review services through actual Sessions; this is not natural-language behavior evidence. */
import { randomUUID } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { LlmAdapter, ToolCallId } from '@moonweaveai/cantilune-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@moonweaveai/cantilune-llm'
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { SessionRequestId } from '@moonweaveai/cantilune-api-session-controller'
import { SessionId } from '@moonweaveai/cantilune-session'
import { structuredPlan } from '@moonweaveai/cantilune-space/types'
import type {} from '../../src/index.ts'
import type {} from '../../src/native-review.ts'
import type {} from '../../src/project-run.ts'

/** Fixture identity. */
export const name = 'native-lifecycle-test'
/** Production services own admission, Sessions, reviews, persistence, and advancement. */
export const inject = ['spaceController', 'spaceRegistry', 'sessionController', 'agents', 'llm', 'permissionPresets', 'nativeReviews', 'nativeProjectRuns', 'sessionPersistence']
const PROVIDER = 'native-lifecycle-fixed'
const MODEL = 'fixture'
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message) }
function object(value: unknown): Record<string, unknown> {
  check(value !== null && typeof value === 'object' && !Array.isArray(value), 'expected a native result object')
  return value as Record<string, unknown>
}
function text(value: unknown): string { check(typeof value === 'string', 'expected text'); return value }
function number(value: unknown): number { check(typeof value === 'number', 'expected revision'); return value }
function reply(options: GenerateOptions): Record<string, unknown> {
  const message = options.messages.findLast(item => item.role === 'tool')
  check(message?.role === 'tool', 'expected the actual preceding tool result')
  const value = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  check(!message.isError, `native lifecycle tool failed: ${value}`)
  return object(JSON.parse(value))
}
function words(options: GenerateOptions): string {
  return options.messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n')
}
function hasNewChildNotice(options: GenerateOptions): boolean {
  const sinceReply = options.messages.slice(options.messages.findLastIndex(message => message.role === 'assistant') + 1)
  const messages = sinceReply.flatMap(message => message.role === 'user'
    ? message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : [])
  const finished = /^Background subagent \S+ finished and will do no further work unless you send it more\.$/mu
  const exhausted = /^Background subagent \S+ ran out of room before it finished\.$/mu
  return messages.some(text => finished.test(text) || exhausted.test(text))
    && !messages.some(text => /^Native project execution .+ is (completed|blocked)\./mu.test(text))
}
async function retainedEvents(ctx: Context, sessionId: string) {
  const handle = await ctx.sessionPersistence.open(SessionId(sessionId), 'read')
  try { return (await handle.read()).events } finally { await handle.close() }
}

type Scenario = 'explicit' | 'automatic' | 'malformed-review' | 'no-decision-review' | 'blocked-review' | 'partial-stage' | 'changed-input' | 'fresh-start' | 'producer-max-tokens' | 'unchanged-plan' | 'scoped-planning' | 'task-planning'
function fixtureMode(): Scenario {
  const mode = process.env['CANTILUNE_NATIVE_LIFECYCLE_CASE'] ?? 'explicit'
  switch (mode) {
    case 'explicit': case 'automatic': case 'malformed-review': case 'no-decision-review': case 'blocked-review': case 'partial-stage': case 'changed-input': case 'fresh-start': case 'producer-max-tokens': case 'unchanged-plan': case 'scoped-planning': case 'task-planning': return mode
    default: throw new Error(`Unknown native lifecycle fixture: ${mode}`)
  }
}

interface ScriptState {
  phase: number
  taskId: string
  outputId: string
  attemptId: string
  reviewId: string | null
  defective: boolean
  revision: string
  blockId: string
  observedProject: boolean
  observationScope: string | null
  recoveryInjected: boolean
}
class LifecycleAdapter extends LlmAdapter {
  parentId: string | undefined
  projectId = ''
  spaceId = ''
  reviewerId = ''
  deliveryId = ''
  analysisId = ''
  dependentId = ''
  sourceId = ''
  runId = ''
  originalProjectRevision = ''
  currentProjectRevision = ''
  changedInputRead = false
  truncatedProducer: { runId: string; sessionId: string; taskId: string } | null = null
  producerContinuationSeen = false
  failure: string | null = null
  overviewSummary: string | null = null
  readonly observedWorkers = new Set<string>()
  private ordinal = 0
  private parentPhase = 0
  private readonly scripts = new Map<string, ScriptState>()
  readonly automatic: boolean
  constructor(private readonly ctx: Context, readonly mode: Scenario) {
    super(); this.automatic = mode !== 'explicit' && mode !== 'blocked-review' && mode !== 'fresh-start' && mode !== 'producer-max-tokens'
  }
  override async listModels(provider: string) { return [{ provider, id: MODEL, name: MODEL }] }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, contextWindow: 128_000 })
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    try {
      const sessionId = String(options.sessionId)
      const review = this.ctx.nativeReviews.forSession(sessionId)
      if (this.mode === 'producer-max-tokens' && review === undefined && sessionId !== this.parentId) {
        const producer = this.ctx.spaceRegistry.getSessionRun(sessionId)
        const execution = this.ctx.nativeProjectRuns.list(this.projectId, 'owner')[0]
        if (producer !== undefined && Object.values(execution?.milestoneTasks ?? {}).includes(producer.taskPageId)) {
          check(producer.artifacts.length === 0 || this.producerContinuationSeen, 'producer interruption occurred after candidate registration')
          if (this.truncatedProducer === null) {
            check(producer.attempt === 1 && producer.phase === 'running', 'the fixed interruption needs a live first verification attempt')
            const before = this.ctx.spaceRegistry.snapshot(this.spaceId)
            check(execution?.taskIds.length === 2 && before.acceptances.length === 2
              && execution.taskIds.every(taskId => before.taskMeta.some(task => task.pageId === taskId && task.acceptedRunId !== null)),
            'milestone producer started before the two business outputs were independently accepted')
            this.truncatedProducer = { runId: producer.id, sessionId, taskId: producer.taskPageId }
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Fixed producer response truncated before candidate submission.' } }
            yield { type: 'finish', reason: { kind: 'max-tokens' } }
            return
          }
          if (!this.producerContinuationSeen) {
            const marker = `cantilune:producer-continuation:${producer.id}:1`
            check(this.truncatedProducer.runId === producer.id && this.truncatedProducer.sessionId === sessionId
              && words(options).includes('same Session and attempt (1/1 continuations)')
              && this.ctx.agents.list().find(agent => String(agent.id) === sessionId)?.session.snapshotEvents().some(event =>
                event.type === 'user/message' && event.data.source.kind === 'native-context'
                && event.data.source.sections.some(section => section.name === marker)),
            'truncated verification did not resume its exact Session and attempt from the logged continuation marker')
            check(producer.phase === 'running' && producer.artifacts.length === 0
              && this.ctx.spaceRegistry.snapshot(this.spaceId).runs.filter(run => run.taskPageId === producer.taskPageId).length === 1,
            'producer continuation replaced the original attempt or fabricated its candidate')
            this.producerContinuationSeen = true
          }
        }
      }
      if (this.mode === 'blocked-review' && review?.taskId === this.analysisId && this.scripts.get(sessionId)?.phase === 2) {
        await waitForState(this.ctx, () => this.ctx.nativeProjectRuns.list(this.projectId, 'owner')[0]?.phase === 'blocked',
          'Sibling task did not exhaust its attempt budget while the independent review was admitted.')
      }
      const next = options.tools?.some(tool => tool.name === 'canti_dispatch_decide')
        ? this.dispatch(options)
        : this.mode === 'scoped-planning' ? this.planning(options)
          : this.mode === 'task-planning' ? this.taskPlanning(options)
            : sessionId === this.parentId ? this.parent(options) : this.child(options)
      if (next.type === 'text' && next.text === 'Fixed malformed reviewer response.') {
        const call = { type: 'tool-call' as const, id: ToolCallId(`native-lifecycle-${++this.ordinal}`),
          name: 'canti_review_decide', arguments: '{"comment":"unterminated' }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: call.id, name: call.name, argumentsDelta: call.arguments }
        yield { type: 'block-end', index: 0, block: call }
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'MALFORMED_RESPONSE', message: 'Fixed reviewer tool input is invalid JSON.' } } }
        return
      }
      yield { type: 'block-start', index: 0, blockType: next.type }
      if (next.type === 'tool-call') yield { type: 'tool-call-delta', index: 0, id: next.id, name: next.name, argumentsDelta: next.arguments }
      yield { type: 'block-end', index: 0, block: next }
      yield { type: 'finish', reason: { kind: next.type === 'tool-call' ? 'tool-calls' : 'stop' } }
    } catch (error) {
      this.failure = error instanceof Error ? error.message : String(error)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: this.failure } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  private dispatch(options: GenerateOptions) {
    const content = options.messages.filter(message => message.role === 'user')
      .map(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'))
      .findLast(text => /^Request: .+$/mu.test(text)) ?? ''
    const requestId = /^Request: (.+)$/mu.exec(content)?.[1]
    check(requestId !== undefined && /Available new-child providers: [^.]*\bspawn\b/u.test(content), 'the project coordinator did not offer a scoped spawn decision')
    return this.call('canti_dispatch_decide', { requestId, mode: 'spawn', reason: 'The fixed fixture uses independent fresh task context.' })
  }
  private planning(options: GenerateOptions) {
    const tool = 'canti_project_plan_draft'
    check(options.tools?.length === 1 && options.tools[0]?.name === tool, 'the planning request must expose exactly its native draft tool')
    const stage = this.parentPhase++
    if (stage === 0) return this.call(tool, {})
    if (stage === 1) return this.call(tool, { plan: {
      goal: 'Publish the research brief.', milestones: [{ title: 'Reviewed brief',
        tasks: [{ title: 'Draft the brief', objective: 'Write the first version.' }] }],
    } })
    check(reply(options)['draftVersion'] === 1, 'the draft was not saved')
    return { type: 'text' as const, text: 'The project plan is ready for review.' }
  }
  private taskPlanning(options: GenerateOptions) {
    const tool = 'canti_task_plan_draft'
    check(options.tools?.length === 1 && options.tools[0]?.name === tool, 'the task planner exposed another capability')
    const stage = this.parentPhase++
    if (stage === 0) {
      check(words(options).includes('Compare the three retained measurements.'), 'the authorized task agreement was omitted')
      return this.call(tool, { expectedRevision: 0, plan: { goal: 'Verify measurements',
        steps: [{ title: 'Extract reported values' }, { title: 'Re-run the measurements' }, { title: 'Compare the retained values' }] } })
    }
    check(reply(options)['draftVersion'] === 1, 'the task draft was not saved')
    return { type: 'text' as const, text: 'The task draft is ready for review.' }
  }
  private call(name: string, args: object) {
    return { type: 'tool-call' as const, id: ToolCallId(`native-lifecycle-${++this.ordinal}`), name, arguments: JSON.stringify(args) }
  }
  private parent(options: GenerateOptions) {
    if (hasNewChildNotice(options)) return { type: 'text' as const, text: 'Observed the child Session settling.' }
    const phase = this.parentPhase++
    if (this.mode === 'unchanged-plan') {
      if (phase === 0 || phase === 2) {
        const expectedRevision = phase === 0 ? 0 : number(reply(options)['revision'])
        return this.call('canti_project_plan', { action: 'create_draft', projectId: this.projectId, expectedRevision,
          requestId: `fixed-plan-draft-${phase}`, plan: { goal: 'Retain reviewed project guidance',
            phases: [{ id: 'verify', title: 'Verify', acceptance: ['Review evidence'] }] } })
      }
      if (phase === 1 || phase === 3) return this.call('canti_project_plan', { action: 'activate', projectId: this.projectId,
        expectedRevision: number(reply(options)['revision']), requestId: `fixed-plan-activate-${phase}` })
      reply(options)
      if (phase === 4) return this.call('canti_project_query', { view: 'overview', spaceId: this.spaceId, projectId: this.projectId })
      return { type: 'text' as const, text: 'The unchanged formal plan retains its active version.' }
    }
    if (this.automatic) {
      if (phase === 0) return this.call('canti_project_query', { view: 'overview', spaceId: this.spaceId, projectId: this.projectId })
      reply(options)
      return { type: 'text' as const, text: 'Read the actual project state; background independent verification owns acceptance.' }
    }
    if (phase === 0) {
      check(options.tools?.some(tool => tool.name === 'canti_project_run'), 'ordinary chat lacks project execution capability')
      return this.call('canti_project_run', { action: 'start', projectId: this.projectId, reviewerAgentId: this.reviewerId,
        deliveryAgentId: this.deliveryId, requestId: 'fixed-project-start' })
    }
    if (phase === 1) {
      this.runId = text(reply(options)['id'])
      return { type: 'text' as const, text: 'Project execution is recorded; independent review and delivery remain pending.' }
    }
    if (phase === 2 && this.mode === 'blocked-review') {
      check(words(options).includes(`Native project execution ${this.runId} is blocked.`), 'budget-blocked project notice was not retained')
      return { type: 'text' as const, text: 'The project budget is blocked; its already-admitted independent review may still settle.' }
    }
    if (phase === 2) {
      check(words(options).includes(`Native project execution ${this.runId} is completed.`), 'terminal project notice did not wake its coordinator')
      return this.call('canti_project_run', { action: 'observe', projectId: this.projectId,
        projectRunId: this.runId, requestId: 'fixed-project-observe' })
    }
    if (phase === 3) {
      const items = reply(options)['items']
      check(Array.isArray(items) && object(items[0])['phase'] === 'completed', 'coordinator readback did not retain project completion')
      return this.call('canti_project_query', { view: 'overview', spaceId: this.spaceId, projectId: this.projectId })
    }
    const overview = reply(options), tasks = object(overview['taskCounts']), people = object(overview['participantCounts'])
    const participants = overview['participants'], phases = overview['phases'], milestones = overview['milestones']
    check(tasks['total'] === 2 && tasks['completed'] === 2 && tasks['needsAttention'] === 0,
      'project overview lost its completed task counts')
    check(Array.isArray(overview['attentionTaskIds']) && overview['attentionTaskIds'].length === 0,
      'completed project overview retained attention task identities')
    check(people['total'] === 4 && people['ai'] === 4 && people['human'] === 0
      && Array.isArray(participants) && participants.length === 4,
    'project overview lost its real declared AI participants')
    check(Array.isArray(phases) && phases.length === 2 && phases.every(item => object(item)['state'] === 'completed'),
      'project overview did not report both mapped phases completed')
    check(Array.isArray(milestones) && milestones.length === 1 && object(milestones[0])['state'] === 'accepted',
      'project overview did not retain milestone acceptance')
    this.overviewSummary = `Project overview: ${number(tasks['completed'])} completed business tasks; ${number(people['ai'])} AI participants; ${phases.length} completed phases; accepted milestone`
    return { type: 'text' as const, text: 'Independent final project delivery is retained and verified.' }
  }
  private child(options: GenerateOptions) {
    const sessionId = String(options.sessionId)
    let script = this.scripts.get(sessionId)
    if (script === undefined) {
      const review = this.ctx.nativeReviews.forSession(sessionId)
      const run = review === undefined ? this.ctx.spaceRegistry.getSessionRun(sessionId) : this.ctx.spaceRegistry.getRun(review.sourceRunId)
      if (run === undefined && hasNewChildNotice(options)) return { type: 'text' as const, text: 'Observed the child Session settling.' }
      check(run !== undefined, 'the actual child has no native attempt or review')
      if (run.taskPageId === this.dependentId && this.mode !== 'blocked-review') {
        const state = this.ctx.spaceRegistry.snapshot(this.spaceId)
        check(state.taskMeta.find(item => item.pageId === this.analysisId)?.acceptedRunId != null,
          'dependent work started before independent acceptance')
      }
      const projectRun = this.ctx.nativeProjectRuns.list(this.projectId, 'owner')[0]
      if (projectRun?.deliveryTaskId === run.taskPageId) {
        check(this.ctx.spaceRegistry.structuredPlan(this.projectId, 'owner').milestoneAcceptances.length === 1,
          'final delivery started before independent milestone verification acceptance')
      }
      const content = words(options)
      check(content.includes(this.spaceId) && content.includes(this.projectId), 'actual child identity omitted space or project')
      if (review !== undefined) {
        check(content.includes('Verification method: Independently read the exact original sources and candidate revisions and verify each criterion;')
          && content.includes('This Session is read-only: prefer in-memory computation;'),
        'the logged independent review admission omitted its evidence and read-only verification guidance')
      } else if (projectRun !== undefined && (projectRun.deliveryTaskId === run.taskPageId
        || Object.values(projectRun.milestoneTasks).includes(run.taskPageId))) {
        check(content.includes('"verificationCaseId"') && content.includes('Required original execution sources:')
          && content.includes('Read each exact source revision and the accepted outputs before concluding.'),
        'the logged generated verification task omitted its bounded evidence guidance')
      }
      if (review === undefined && run.taskPageId === this.analysisId && run.attempt === (this.mode === 'fresh-start' ? 5 : 2)) {
        check(content.includes('missing-units'), 'rework admission lost the actual independent review findings')
      }
      const outputId = this.ctx.spaceRegistry.snapshot(this.spaceId).taskMeta.find(item => item.pageId === run.taskPageId)?.outputPageId
      script = { phase: 0, taskId: run.taskPageId, outputId: outputId ?? run.taskPageId, attemptId: run.id, reviewId: review?.id ?? null,
        defective: review === undefined && run.taskPageId === (this.mode === 'blocked-review' ? this.dependentId : this.analysisId) && run.attempt === 1,
        revision: '', blockId: '', observedProject: false, observationScope: null, recoveryInjected: false }
      this.scripts.set(sessionId, script)
    }
    return script.reviewId === null ? this.worker(options, script) : this.reviewer(options, script)
  }
  private worker(options: GenerateOptions, script: ScriptState) {
    if (!script.observedProject) {
      script.observedProject = true
      script.observationScope = JSON.stringify(this.ctx.spaceRegistry.getRunWorkSet(script.attemptId))
      const projectRunId = this.ctx.nativeProjectRuns.list(this.projectId, 'owner')[0]?.id
      check(projectRunId !== undefined, 'worker has no retained project execution')
      return this.call('canti_project_run', { action: 'observe', projectId: this.projectId,
        projectRunId, requestId: `observe-${script.attemptId}` })
    }
    if (script.phase === 0) {
      const items = reply(options)['items']
      check(Array.isArray(items) && items.length === 1, 'worker cannot observe its authorized project execution')
      const record = object(items[0])
      check(JSON.stringify(Object.keys(record).sort()) === JSON.stringify(['id', 'phase', 'projectId', 'revision', 'updatedAt']),
        'delegated project observation exposed authorization or task details')
      check(record['projectId'] === this.projectId
        && record['id'] === this.ctx.nativeProjectRuns.list(this.projectId, 'owner')[0]?.id,
      'worker observed a different project execution')
      const scope = this.ctx.spaceRegistry.getRunWorkSet(script.attemptId)
      check(JSON.stringify(scope) === script.observationScope, 'project lifecycle observation changed its worker work set')
      if (this.mode === 'changed-input') {
        const run = this.ctx.spaceRegistry.getRun(script.attemptId)
        const projectPins = run.inputPins.filter(pin => pin.pageId === this.projectId)
        check(scope.readablePageIds.includes(this.projectId) && projectPins.length > 0
          && projectPins.every(pin => pin.revisionId === this.originalProjectRevision || pin.revisionId === this.currentProjectRevision)
          && !scope.writablePageIds.includes(this.projectId) && !scope.spaceReadable && !scope.spaceWritable
          && !scope.includeChildren && !scope.followReferences
          && scope.readablePageIds.every(pageId => run.inputPins.some(pin => pin.pageId === pageId)),
        'changed-input worker project access exceeds its explicitly admitted fixed evidence')
      } else check(!scope.readablePageIds.includes(this.projectId),
        'fixture widened worker project page access to enable lifecycle observation')
      this.observedWorkers.add(script.attemptId)
    }
    switch (script.phase++) {
      case 0: return this.call('canti_content_read', { refs: [{ spaceId: this.spaceId, nodeId: script.outputId }], view: 'content' })
      case 1: {
        const result = reply(options), items = result['items']
        check(Array.isArray(items) && items.length === 1, 'the task body was not read')
        const item = object(items[0]), blocks = item['blocks']
        check(item['nodeId'] === script.outputId, 'the read returned a different output page')
        const first: unknown = Array.isArray(blocks) ? blocks[0] : undefined
        script.blockId = first === undefined ? randomUUID() : text(object(first)['id'])
        return this.call('canti_content_edit', { action: 'patch', spaceId: this.spaceId, nodeId: script.outputId,
          expectedRevision: text(item['expectedRevision']), requestId: `write-${script.attemptId}`, patches: [{ operation: first === undefined ? 'insert' : 'replace',
            blockId: script.blockId, block: { id: script.blockId, type: 'paragraph',
              text: script.defective ? 'Fixed defective fixture candidate: median = 12; source units omitted.'
                : 'Verified report: median = 12 ms. Source values are 8 ms, 12 ms, 16 ms; units and source references are retained.' } }] })
      }
      case 2:
        script.revision = text(reply(options)['revisionId'])
        return this.call('canti_artifact_submit', { taskId: script.taskId, attemptId: script.attemptId, requestId: `candidate-${script.attemptId}`,
          items: [{ kind: 'page', revision: script.revision, evidence: script.defective ? 'Fixed fixture contains a known units defect.' : 'Checked median and source units.',
            sourceRef: { spaceId: this.spaceId, nodeId: script.outputId, revision: script.revision } }] })
      case 3:
        return this.call('canti_task_transition', { taskId: script.taskId, transition: 'request_review', expectedRevision: number(reply(options)['taskRevision']),
          reason: 'Candidate body and concrete verification evidence are retained for independent review.', requestId: `submit-${script.attemptId}` })
      default:
        reply(options)
        return { type: 'text' as const, text: 'Candidate submitted; independent review has not been assumed.' }
    }
  }
  private reviewer(options: GenerateOptions, script: ScriptState) {
    switch (script.phase++) {
      case 0: {
        const review = this.ctx.nativeReviews.get(script.reviewId!)
        check(review !== undefined && review.artifacts.length === 1, 'independent review lacks its exact candidate')
        const pin = review.artifacts[0]!
        const original = review.pins.find(item => item.pageId === this.sourceId)
        const changed = this.mode === 'changed-input' && script.taskId === this.analysisId
        if (changed) {
          check(words(options).includes('originalInputs') && words(options).includes('currentInputPins')
            && words(options).includes('"inputChanges":[]') && words(options).includes(this.originalProjectRevision),
          'review prompt changed selected inputs when only the working head moved')
          check(review.inputs.some(item => item.pageId === this.projectId && item.revisionId === this.originalProjectRevision)
            && review.currentInputPins?.some(item => item.pageId === this.projectId && item.revisionId === this.originalProjectRevision),
          'review admission replaced fixed input evidence with the working revision')
          check(this.ctx.spaceRegistry.getPage(this.projectId)?.headRevisionId === this.currentProjectRevision,
            'the working revision was not retained separately from review evidence')
        }
        return this.call('canti_content_read', { refs: [{ spaceId: this.spaceId, nodeId: pin.pageId, revision: pin.revisionId },
          ...(original === undefined ? [] : [{ spaceId: this.spaceId, nodeId: original.pageId, revision: original.revisionId }]),
          ...(changed ? [{ spaceId: this.spaceId, nodeId: this.projectId, revision: this.originalProjectRevision },
            { spaceId: this.spaceId, nodeId: this.projectId }] : [])], view: 'content' })
      }
      case 1: {
        const result = JSON.stringify(reply(options))
        if (script.taskId === this.analysisId) check(result.includes('Measured latency values: 8 ms, 12 ms, 16 ms.'),
          'source review did not read the original pinned measurement values')
        if (this.mode === 'changed-input' && script.taskId === this.analysisId) {
          check(result.includes('Original project scope: retain the measured source and units.')
            && !result.includes('Current project progress: candidate submitted; independent acceptance remains pending.')
            && result.includes(this.originalProjectRevision) && !result.includes(this.currentProjectRevision),
          'default reviewer reads escaped the fixed selected input evidence')
          this.changedInputRead = true
        }
        script.defective = result.includes('source units omitted')
        return this.call('canti_task_query', { view: 'get', spaceId: this.spaceId, taskId: script.taskId })
      }
      case 2: {
        const task = reply(options), receipt = object(task['independentReview'])
        check(task['reviewId'] === script.reviewId && task['submittedAttemptId'] === script.attemptId
          && receipt['reviewId'] === script.reviewId && receipt['sourceRunId'] === script.attemptId
          && task['reviewId'] !== task['submittedAttemptId'] && receipt['phase'] === 'reviewing',
        'task query confused the independent review receipt with its submitted execution attempt')
        if ((this.mode === 'malformed-review' || this.mode === 'no-decision-review') && script.taskId === this.analysisId
          && !script.recoveryInjected) {
          script.recoveryInjected = true; script.phase = 0
          return { type: 'text' as const, text: this.mode === 'malformed-review'
            ? 'Fixed malformed reviewer response.' : 'The fixed reviewer completed its response without recording a decision.' }
        }
        const requirements: unknown = receipt['criterionRequirements'], reads: unknown = receipt['observedReads']
        check(Array.isArray(requirements) && requirements.length > 0 && Array.isArray(reads),
          'review query omitted its captured requirements or actual read evidence')
        const evidence = reads.flatMap((value: unknown) => {
          const reference = object(object(value)['reference']), target = object(reference['target']), selection = object(reference['selection'])
          return target['sourceKind'] === 'space' && selection['mode'] === 'pinned'
            ? [{ pageId: text(target['objectId']), revisionId: text(selection['versionId']) }] : []
        })
        check(evidence.length > 0, 'review query lost the exact sources returned by its actual read tool')
        return this.call('canti_review_decide', { reviewId: script.reviewId, decision: script.defective ? 'request_changes' : 'approve',
          expectedRevision: number(task['revision']), comment: script.defective ? 'Candidate omits the required source units.' : 'Exact candidate retains the median, units, and source evidence.',
          criterionResults: requirements.map((value: unknown) => ({ criterionId: text(object(value)['id']),
            status: script.defective ? 'failed' : 'passed', evidence,
            comment: script.defective ? 'The read candidate omits ms.' : 'The read exact candidate retains the measured median, ms, and source values.' })),
          findings: script.defective ? [{ code: 'missing-units', message: 'Retain ms for the measured values and reported median.' }] : [],
          requestId: `decision-${script.reviewId}` })
      }
      default:
        reply(options)
        return { type: 'text' as const, text: 'Independent decision recorded.' }
    }
  }
}

function waitForState(ctx: Context, ready: () => boolean, timeoutMessage: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(60_000)
    const cleanup = (): void => { offSpace(); offSession(); offStatus(); signal.removeEventListener('abort', abort) }
    const inspect = (): void => { if (ready()) { cleanup(); resolve() } }
    const abort = (): void => { cleanup(); reject(new Error(timeoutMessage)) }
    const offSpace = ctx.on('space/changed', inspect), offSession = ctx.on('session/event', inspect), offStatus = ctx.on('agent/status', inspect)
    signal.addEventListener('abort', abort, { once: true }); inspect()
  })
}

function completion(ctx: Context, adapter: LifecycleAdapter, projectId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(60_000)
    const cleanup = (): void => { offSpace(); offSession(); offStatus(); signal.removeEventListener('abort', abort) }
    const inspect = (): void => {
      try {
        check(adapter.failure === null, adapter.failure ?? '')
        const run = ctx.nativeProjectRuns.list(projectId, 'owner')[0]
        if (adapter.mode === 'blocked-review') {
          if (run?.phase !== 'blocked' || !ctx.nativeReviews.list(adapter.analysisId).some(review => review.phase === 'approved')) return
          cleanup(); resolve(); return
        }
        if (adapter.mode === 'partial-stage' && run?.phase === 'waiting'
          && ctx.spaceRegistry.structuredPlan(projectId, 'owner').milestoneAcceptances.length === 1) {
          cleanup(); resolve(); return
        }
        if (run?.phase === 'blocked') throw new Error(`project execution blocked: ${run.reason}`)
        if (run?.phase !== 'completed') return
        cleanup(); resolve()
      } catch (error) { cleanup(); reject(error instanceof Error ? error : new Error(String(error))) }
    }
    const abort = (): void => { cleanup(); reject(new Error('native project closure exceeded the fixture deadline')) }
    const offSpace = ctx.on('space/changed', inspect), offSession = ctx.on('session/event', inspect), offStatus = ctx.on('agent/status', inspect)
    signal.addEventListener('abort', abort, { once: true })
    inspect()
  })
}

/** Start an ordinary chat and wait for actual independently reviewed project closure. @param ctx - shipped native services. */
export async function apply(ctx: Context): Promise<void> {
  try {
    const mode = fixtureMode(), adapter = new LifecycleAdapter(ctx, mode), automatic = adapter.automatic
    ctx.effect(() => ctx.llm.registerAdapter([PROVIDER], adapter), 'fixed native lifecycle model')
    const api = ctx.spaceController, registry = ctx.spaceRegistry
    const space = (await api.createSpace({ title: 'Lifecycle verification' })).space
    adapter.spaceId = space.id
    const members = []
    for (const name of ['Analyst', 'Writer', 'Independent reviewer', 'Delivery verifier']) {
      members.push((await api.upsertAgent({ spaceId: space.id, actorId: 'owner', name, duty: name, instructions: name,
        modelId: `${PROVIDER}/${MODEL}`, toolPreset: ctx.permissionPresets.catalog().defaultPreset, mayOwnTasks: true,
        readableScope: 'selected', writableScope: 'selected', avatar: { kind: 'monogram' } })).agent)
    }
    adapter.reviewerId = members[2]!.id; adapter.deliveryId = members[3]!.id
    const project = (await api.applyProject({ spaceId: space.id, action: 'create', project: { title: 'Measured latency report',
      description: 'Compute a unit-bearing result, independently review it, and deliver a checked synthesis.',
      agentBindings: members.map(member => ({ agentId: member.id, role: member.name })) }, requestId: 'fixture-project' })).project
    adapter.projectId = project.projectId
    if (mode === 'task-planning') {
      const member = members[0]!
      const { page } = await api.createPage({ spaceId: space.id, actorId: 'owner', parentId: project.projectId,
        title: 'Verify reported measurements', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain',
        assigneeAgentId: member.id, taskAgreement: { requestId: 'measured-task', objective: 'Compare the three retained measurements.',
          acceptanceCriteria: 'Report a comparison of the retained values.' } })
      const signal = new AbortController().signal
      const kickoff = await api.startTaskPlanning({ taskId: page.id, plannerId: member.id, expectedRevision: 0, requestId: 'scoped-task-planning' }, signal)
      const agent = ctx.agents.get(SessionId(kickoff.sessionId))
      check(agent !== undefined, 'the task planner Session is missing')
      await agent.whenIdle()
      check(adapter.failure === null, adapter.failure ?? '')
      const draft = registry.structuredPlan(page.id, 'owner')
      const proposed = draft.versions.find(item => item.version === draft.draftVersion)
      check(proposed?.source === 'task_agent' && draft.activeVersion === null, 'the Agent did not save an unadopted task draft')
      const { plan } = await api.applyStructuredPlan({ ownerPageId: page.id, requestId: 'review-task-steps',
        expectedRevision: draft.revision, action: 'adopt_task_draft',
        taskSelection: { draftVersion: proposed.version, phaseIds: ['step-1', 'step-3'] } })
      const adopted = plan.versions.find(item => item.version === plan.activeVersion)
      check(adopted && plan.draftVersion === null, 'human adoption did not publish the selected steps')
      check(registry.snapshot(space.id).runs.length === 0, 'drafting or adoption admitted a run')
      await ctx.sessionPersistence.flush()
      const events = await retainedEvents(ctx, agent.id)
      const calls = events.filter(item => item.type === 'tool/call')
      check(calls.length === 1 && calls[0]?.data.name === 'canti_task_plan_draft', 'the draft invocation was not recorded')
      const summary = `Draft: ${proposed.plan.phases.map(item => item.title).join(' → ')}\nAdopted: ${adopted.plan.phases.map(item => item.title).join(' → ')}\n`
      process.stdout.write('NATIVE_LIFECYCLE_RESULT ' + JSON.stringify(summary) + '\n')
      return
    }
    if (mode === 'scoped-planning') {
      const input = { projectId: project.projectId, agentId: members[0]!.id, requestId: 'scoped-planning' }
      const kickoff = await api.startProjectPlanning(input)
      const agent = ctx.agents.list().find(candidate => candidate.id === kickoff.sessionId)
      check(agent !== undefined, 'the project planner Session is missing')
      await waitForState(ctx, () => adapter.failure !== null || agent.session.snapshotEvents().some(event => event.type === 'turn/end'),
        'the native planning turn did not settle')
      await agent.whenIdle()
      check(adapter.failure === null, adapter.failure ?? '')
      const draft = registry.structuredPlan(project.projectId, 'owner')
      check(draft.activeVersion === null && draft.revision === 1 && draft.draftVersion === 1, 'expected one unadopted draft')
      check(registry.snapshot(space.id).taskMeta.length === 0, 'planning created a task without human adoption')
      await ctx.sessionPersistence.flush()
      await using reader = await ctx.sessionPersistence.open(agent.id, 'read')
      const { events } = await reader.read()
      const calls = events.filter(event => event.type === 'tool/call')
      check(calls.length === 2 && calls.every(call => call.data.name === 'canti_project_plan_draft'
        && events.some(event => event.type === 'tool/result' && event.data.message.toolCallId === call.data.callId
          && !event.data.message.isError)), 'expected persisted successful draft read and write')
      const proposed = draft.versions[0]?.plan
      const milestone = proposed?.milestones[0]
      const task = proposed?.taskBlueprints[0]
      check(milestone !== undefined && task !== undefined && task.milestoneId === milestone.id,
        'the draft must retain the generated milestone and its task association')
      const adoption = { projectId: project.projectId, expectedRevision: draft.revision, draftVersion: 1,
        milestoneIds: [milestone.id], taskBlueprintIds: [task.id], requestId: 'accept-scoped-draft' }
      await api.adoptProjectPlan(adoption)
      await api.adoptProjectPlan(adoption)
      check(registry.snapshot(space.id).taskMeta.length === 1, 'retrying human adoption duplicated the task')
      process.stdout.write('NATIVE_LIFECYCLE_RESULT ' + JSON.stringify('Native planning read and saved a draft. Human adoption created one task across two requests.\n') + '\n')
      return
    }
    if (mode === 'unchanged-plan') {
      const workspace = process.env['CANTILUNE_NATIVE_LIFECYCLE_WORKSPACE']
      check(workspace !== undefined, 'the formal plan fixture needs its isolated chat directory')
      const parent = await ctx.sessionController.create({ cwd: workspace })
      adapter.parentId = parent.sessionId
      await ctx.sessionController.selectModel({ sessionId: parent.sessionId, provider: PROVIDER, model: MODEL })
      await ctx.sessionController.prompt({ sessionId: parent.sessionId, requestId: brandString<SessionRequestId>(randomUUID()),
        mode: 'queue', content: [{ type: 'text', text: 'Create and activate the project plan, then repeat those operations unchanged.' }] },
      new AbortController().signal)
      const coordinator = ctx.agents.list().find(agent => String(agent.id) === parent.sessionId)
      check(coordinator !== undefined, 'the formal plan coordinator is unavailable')
      await waitForState(ctx, () => adapter.failure !== null
        || coordinator.session.snapshotEvents().some(event => event.type === 'turn/end'), 'the formal plan turn did not settle')
      await coordinator.whenIdle()
      check(adapter.failure === null, adapter.failure ?? '')
      const state = registry.structuredPlan(project.projectId, 'owner')
      check(state.revision === 2 && state.activeVersion === 1 && state.draftVersion === null
        && state.versions.length === 1 && state.activations.length === 1 && state.milestoneAcceptances.length === 0,
      'unchanged plan submissions changed the revision, version or activation history')
      check(registry.snapshot(space.id).runs.length === 0 && ctx.nativeProjectRuns.list(project.projectId, 'owner').length === 0,
        'formal plan operations started execution')
      const events = coordinator.session.snapshotEvents()
      const trace = events.flatMap((event) => {
        if (event.type !== 'tool/call') return []
        const result = events.find(item => item.type === 'tool/result' && item.data.message.toolCallId === event.data.callId)
        check(result?.type === 'tool/result' && !result.data.message.isError, 'the formal plan tool did not retain a successful result')
        const args = object(JSON.parse(event.data.arguments))
        const response = object(JSON.parse(result.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')))
        const plan = event.data.name === 'canti_project_query' ? object(response['formalPlan']) : response
        check(Array.isArray(plan['versions']), 'formal plan result did not retain its content versions')
        return [JSON.stringify({ tool: event.data.name, action: args['action'] ?? args['view'], revision: plan['revision'],
          activeVersion: plan['activeVersion'], draftVersion: plan['draftVersion'], versionCount: plan['versionCount'],
          versions: plan['versions'].map((item: unknown) => {
            const version = object(item)
            return { version: version['version'], status: version['status'] }
          }) })]
      })
      check(trace.length === 5, 'the formal plan Session did not perform all five expected native tool operations')
      process.stdout.write(`NATIVE_LIFECYCLE_RESULT ${JSON.stringify(trace.join('\n') + '\n')}\n`)
      return
    }
    const draft = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'create_draft', expectedRevision: 0,
      requestId: 'fixture-plan', plan: structuredPlan.parse({ goal: 'Deliver an independently checked latency report with source units.',
        phases: automatic && mode !== 'partial-stage' ? [{ id: 'analysis', title: 'Analyze' }]
          : [{ id: 'analysis', title: 'Analyze' }, { id: 'delivery', title: 'Deliver', dependsOn: mode === 'blocked-review' ? [] : ['analysis'] }],
        milestones: [{ id: 'verified', title: 'Verified delivery', phaseId: automatic ? 'analysis' : 'delivery',
          acceptance: ['Independent acceptance is retained.'] }],
        acceptanceRules: ['The median is 12 ms and all claims preserve source units and references.'] }) })
    await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'activate', expectedRevision: draft.revision, requestId: 'fixture-activate' })
    const source = await api.createPage({ spaceId: space.id, title: 'Latency measurements', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
      text: 'Measured latency values: 8 ms, 12 ms, 16 ms. Every reported numerical result must retain ms and the measurement source.' })
    adapter.sourceId = source.page.id
    const titles = automatic && mode !== 'partial-stage' ? ['Analyze source latency'] : ['Analyze source latency', 'Write accepted evidence synthesis']
    for (const [index, title] of titles.entries()) {
      const task = await api.createPage({ spaceId: space.id, actorId: 'owner', title, kind: 'task', parentId: project.projectId,
        bodyKind: 'prose', mediaType: 'text/plain', text: '' })
      await registry.saveTask(task.page.id, 1, { objective: title,
        acceptanceCriteria: 'Report median 12 ms; retain source measurements and units.', expectedOutputs: ['A checked versioned report.'] })
      await registry.updatePage(task.page.id, { assigneeAgentId: members[index]!.id })
      await registry.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: `fixture-relation-${index}`, expectedRevision: 0,
        projectIds: [project.projectId], primaryProjectId: project.projectId,
        dependencies: index === 0 || mode === 'blocked-review' ? [] : [{ taskId: adapter.analysisId, requires: 'accepted' }] })
      await registry.addReference({ fromPageId: task.page.id, fromSpaceId: space.id, toPageId: source.page.id, toSpaceId: space.id,
        kind: 'input', pin: source.revision.id, anchor: null, createdBy: 'owner' })
      if (index === 0) adapter.analysisId = task.page.id
      else adapter.dependentId = task.page.id
    }
    const planned = registry.structuredPlan(project.projectId, 'owner')
    const active = planned.versions.find(version => version.version === planned.activeVersion)
    check(active !== undefined, 'fixture active plan was not retained')
    const linked = await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'create_draft',
      expectedRevision: planned.revision, requestId: 'fixture-linked-plan', plan: structuredPlan.parse({ ...active.plan,
        phases: active.plan.phases.map(phase => ({ ...phase,
          taskIds: [phase.id === 'analysis' ? adapter.analysisId : adapter.dependentId] })),
        milestones: active.plan.milestones.map(milestone => ({ ...milestone,
          taskIds: automatic ? [adapter.analysisId] : [adapter.analysisId, adapter.dependentId] })),
      }) })
    await registry.applyPlan({ ownerPageId: project.projectId, actorId: 'owner', action: 'activate',
      expectedRevision: linked.revision, requestId: 'fixture-linked-plan-active' })
    const workspace = process.env['CANTILUNE_NATIVE_LIFECYCLE_WORKSPACE']
    check(workspace !== undefined && process.cwd() !== workspace, 'fixture needs separate isolated Host and chat directories')
    const parent = await ctx.sessionController.create({ cwd: workspace })
    adapter.parentId = parent.sessionId
    await ctx.sessionController.selectModel({ sessionId: parent.sessionId, provider: PROVIDER, model: MODEL })
    const finished = completion(ctx, adapter, project.projectId)
    void finished.catch(() => undefined)
    const startCoordinator = () => ctx.sessionController.prompt({ sessionId: parent.sessionId, requestId: brandString<SessionRequestId>(randomUUID()), mode: 'queue',
      content: [{ type: 'text', text: automatic ? 'Read the current project status.'
        : 'Execute the latency project through independent review, any necessary rework, accepted prerequisites, and final project delivery.' }] },
    new AbortController().signal)
    if (mode !== 'fresh-start') await startCoordinator()
    if (automatic || mode === 'fresh-start') {
      const output = await api.createPage({ spaceId: space.id, title: 'Versioned latency report', kind: 'content',
        parentId: project.projectId, bodyKind: 'prose', mediaType: 'text/plain', text: 'Original report before the candidate revision.' })
      const agreement = registry.snapshot(space.id).taskMeta.find(item => item.pageId === adapter.analysisId)
      check(agreement !== undefined, 'the source task agreement is missing')
      await registry.saveTask(adapter.analysisId, agreement.revision, { outputPageId: output.page.id })
      await registry.addReference({ fromPageId: adapter.analysisId, fromSpaceId: space.id, toPageId: output.page.id,
        toSpaceId: space.id, kind: 'input', pin: output.revision.id, anchor: null, createdBy: 'owner' })
      if (mode === 'changed-input') {
        const page = registry.getPage(project.projectId)
        check(page !== undefined, 'original project page is unavailable')
        const original = await registry.appendRevision(page.id, page.headRevisionId,
          { text: 'Original project scope: retain the measured source and units.' }, { authorPrincipalId: 'owner' })
        adapter.originalProjectRevision = original.id
      }
      await registry.transitionTask(adapter.analysisId, 'queued', 'owner')
      if (mode === 'fresh-start') {
        for (let index = 0; index < 3; index++) {
          const historical = await registry.startRun({ taskPageId: adapter.analysisId, ownerPrincipalId: members[0]!.id, actorId: 'owner',
            readablePageIds: [adapter.analysisId, source.page.id, output.page.id],
            toolPreset: ctx.permissionPresets.catalog().defaultPreset })
          await registry.setRunPhase(historical.run.id, 'cancelled', 'Prior project authorization stopped this attempt.', null)
          await registry.reopenTask(adapter.analysisId, 'Explicit fixture preparation of the next independent attempt.', 'owner')
        }
      }
      const started = await registry.startRun({ taskPageId: adapter.analysisId, ownerPrincipalId: members[0]!.id, actorId: 'owner',
        readablePageIds: [adapter.analysisId, source.page.id, output.page.id, ...(mode === 'changed-input' ? [project.projectId] : [])], toolPreset: ctx.permissionPresets.catalog().defaultPreset })
      const task = registry.getPage(output.page.id)
      check(task !== undefined, 'the source output page is unavailable')
      const candidate = await registry.appendRevision(task.id, task.headRevisionId,
        { text: mode === 'fresh-start' ? 'Fixed defective fixture candidate: median = 12; source units omitted.'
          : 'Verified report: median = 12 ms. Source values are 8 ms, 12 ms, 16 ms; original units and source are retained.' },
        { authorPrincipalId: members[0]!.id })
      await registry.registerRunArtifacts(started.run.id, 'owner', [{ kind: 'page', pageId: task.id, revisionId: candidate.id,
        version: candidate.id, evidence: 'Ordered source values place 12 ms at the median; exact source measurements and units are retained.' }])
      await registry.submitRun(started.run.id, null, 'Candidate is ready for background independent review.')
      if (mode === 'changed-input') {
        check(ctx.nativeReviews.list(adapter.analysisId).length === 0, 'changed-input fixture admitted review before its explicit barrier')
        const page = registry.getPage(project.projectId)
        check(page !== undefined, 'submitted project page is unavailable')
        const current = await registry.appendRevision(page.id, page.headRevisionId,
          { text: 'Original project scope: retain the measured source and units.\nCurrent project progress: candidate submitted; independent acceptance remains pending.' },
          { authorPrincipalId: 'owner' })
        adapter.currentProjectRevision = current.id
        await api.requestNativeReview({ taskId: adapter.analysisId, reviewerAgentId: adapter.reviewerId, requestId: 'fixture-changed-input-review' })
      }
    }
    if (mode === 'fresh-start') await startCoordinator()
    await finished
    if (mode === 'explicit' || mode === 'fresh-start' || mode === 'producer-max-tokens') await waitForState(ctx, () => adapter.overviewSummary !== null || adapter.failure !== null,
      'The completed project did not produce a coordinator notice and authoritative overview readback.')
    await Promise.all(ctx.agents.list().map(agent => agent.whenIdle()))
    check(adapter.failure === null, adapter.failure ?? '')
    const run = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]!
    const state = registry.snapshot(space.id)
    const analysisRuns = state.runs.filter(item => item.taskPageId === adapter.analysisId)
    if (mode === 'blocked-review') {
      check(run.phase === 'blocked' && run.reason?.includes('attempt limit'), 'sibling task did not retain its budget block')
      check(ctx.nativeReviews.list(adapter.analysisId).some(review => review.phase === 'approved'), 'admitted independent review did not commit after the sibling block')
      check(state.runs.filter(item => item.taskPageId === adapter.dependentId).length === 1, 'budget-blocked sibling was dispatched again')
      check(state.acceptances.length === 1 && registry.getPage(adapter.analysisId)?.status === 'done', 'exact admitted review did not establish its own acceptance')
      check(run.deliveryTaskId === null && registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances.length === 0,
        'budget-blocked project falsely established delivery or milestone acceptance')
      const summary = ['Fixed-model shipped Web sibling budget regression (keyless)',
        'Two independent business attempts admitted under a one-attempt budget',
        'Defective sibling -> independent changes_requested -> project blocked at its attempt limit',
        'Other reviewer held at its decision until the actual durable project block',
        'Already-admitted exact review -> durable approved -> its task accepted',
        'No sibling redispatch, no milestone acceptance, no final project delivery', ''].join('\n')
      process.stdout.write(`NATIVE_LIFECYCLE_RESULT ${JSON.stringify(summary)}\n`); return
    }
    if (mode === 'partial-stage') {
      check(run.verificationOnly === true && run.taskIds.length === 2, 'incremental verification lost the complete business cohort')
      check(run.phase === 'waiting' && run.deliveryTaskId === null, 'partial stage incorrectly established project delivery')
      check(Object.values(run.milestoneTasks).length === 1 && registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances.length === 1,
        'accepted mapped stage did not receive an independently accepted milestone report')
      check(state.runs.filter(item => item.taskPageId === adapter.dependentId).length === 0, 'incremental verification dispatched unfinished business work')
      check(state.runs.length === 2 && state.acceptances.length === 2, 'partial-stage acceptance fabricated unrelated completion')
      const summary = ['Fixed-model shipped Web incremental milestone regression (keyless)',
        'Two business tasks remain in the frozen cohort; only the first has a submitted candidate',
        'First business candidate -> background independent approved',
        'Explicitly mapped first stage -> verification report -> independent approved -> milestone accepted',
        'Other business task has no attempt or execution Session; no implicit redispatch',
        'Project remains waiting; final delivery has not started', ''].join('\n')
      process.stdout.write(`NATIVE_LIFECYCLE_RESULT ${JSON.stringify(summary)}\n`); return
    }
    if (automatic) {
      check(run.verificationOnly === true && run.initiatorSessionId === null, 'automatic acceptance was replaced by a conversation project start')
      check(analysisRuns.length === 1 && analysisRuns[0]?.sessionId === null, 'automatic verification dispatched the submitted business task again')
      check(state.runs.length === 3 && state.acceptances.length === 3, 'automatic source, milestone, and delivery acceptance did not close')
      check(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances.length === 1, 'automatic milestone acceptance is missing')
      const reviews = state.runs.flatMap(item => ctx.nativeReviews.list(item.taskPageId))
      check(reviews.length === 3 && reviews.every(review => review.phase === 'approved'
        && review.reviewerAgentId !== registry.getRun(review.sourceRunId).ownerPrincipalId), 'automatic acceptance lost reviewer independence')
      check(adapter.observedWorkers.size === 2, 'generated automatic verification workers could not observe their project lifecycle')
      const overview = registry.projectOverview(project.projectId, 'owner')
      check(overview.taskCounts.completed === 1 && overview.attentionTaskIds.length === 0, 'automatic terminal overview is not complete')
      const coordinator = ctx.agents.list().find(agent => String(agent.id) === parent.sessionId)
      check(coordinator !== undefined, 'the read-only status conversation disappeared')
      const calls = coordinator.session.snapshotEvents().flatMap(event => event.type === 'assistant/message'
        ? event.data.message.content.filter(block => block.type === 'tool-call') : [])
      check(calls.length === 1 && calls[0]?.name === 'canti_project_query', 'a status read explicitly started automatic review or project execution')
      const summary = ['Fixed-model shipped Web automatic acceptance (keyless; no real-model behavior claim)',
        'Ordinary chat: one read-only project overview; no review request or project start',
        'Retained authorized candidate -> background independent read-only reviewer -> approved',
        'Accepted source -> automatic verification-only project execution',
        'Milestone report -> different independent reviewer -> milestone accepted',
        'Final delivery report -> different independent reviewer -> project completed',
        'Original business task: one submitted attempt; no execution Session or redispatch',
        'Retained native attempts: 3; independent review Sessions: 3; independent acceptances: 3',
        'Project overview: 1 completed business task; no attention task identities', ''].join('\n')
      if (mode === 'changed-input') {
        check(adapter.changedInputRead, 'changed project context was not verified by the real reviewer tools')
        const summary = ['Fixed-model shipped Web changed-input review (keyless)',
          'Business attempt pins its original project scope and submits one concrete candidate',
          'Project progress changes after submission and before explicit independent review admission',
          'Review prompt retains the selected fixed inputs instead of following the working head',
          'Explicit and default reviewer reads return the same admitted project revision through actual tools',
          'Original execution evidence remains immutable; actual decision tool commits approved',
          'Automatic verification-only project run accepts its milestone and final delivery independently',
          'Three retained attempts and three independent acceptances; no business redispatch', ''].join('\n')
        process.stdout.write(`NATIVE_LIFECYCLE_RESULT ${JSON.stringify(summary)}\n`); return
      }
      if (mode === 'malformed-review' || mode === 'no-decision-review') {
        const recovered = reviews.find(review => review.taskId === adapter.analysisId)
        check(recovered !== undefined && recovered.continuationCount === 1 && recovered.phase === 'approved',
          'review recovery did not retain a single bounded continuation before its real decision')
        check(recovered.reviewerSessionId !== null, 'the recovered review lost its retained Session')
        const events = await retainedEvents(ctx, recovered.reviewerSessionId)
        check(events.filter(event => event.type === 'turn/end').length === 2, 'review recovery opened an unbounded or replacement turn sequence')
        const decisions = events.filter(event => event.type === 'tool/call' && event.data.name === 'canti_review_decide')
        check(decisions.length === 1, 'failed reviewer output was interpreted as a decision or duplicated the real decision')
        if (mode === 'malformed-review') check(events.some(event => event.type === 'assistant/attempt'), 'malformed reviewer output was not retained')
        const recoverySummary = ['Fixed-model shipped Web bounded review recovery (keyless)',
          `Initial reviewer outcome: ${mode === 'malformed-review' ? 'MALFORMED_RESPONSE; no tool execution' : 'completed prose; no durable decision'}`,
          'Original review receipt and reviewer Session retained; exactly one logged continuation',
          'Reviewer reads the current task revision and calls the real decision tool once',
          'Three independent review receipts remain; no replacement reviewer or extra business attempt',
          'All three candidates accepted; milestone and final project delivery retained', ''].join('\n')
        process.stdout.write(`NATIVE_LIFECYCLE_RESULT ${JSON.stringify(recoverySummary)}\n`); return
      }
      process.stdout.write(`NATIVE_LIFECYCLE_RESULT ${JSON.stringify(summary)}\n`)
      return
    }
    if (mode === 'fresh-start') {
      check(run.taskAttemptBaselines !== undefined && run.taskAttemptBaselines[adapter.analysisId] === 3, 'fresh authorization did not retain the three historical attempts as its baseline')
      check(analysisRuns.length === 5 && analysisRuns.slice(0, 3).every(item => item.phase === 'cancelled'),
        'fresh project authorization erased history or restarted a cancelled attempt')
      check(analysisRuns[3]?.endedAt != null && analysisRuns[4]?.endedAt != null, 'adopted candidate and bounded rework did not settle')
      check(ctx.nativeReviews.list(adapter.analysisId).some(review => review.phase === 'changes_requested')
        && ctx.nativeReviews.list(adapter.analysisId).some(review => review.phase === 'approved'), 'fresh authorization skipped genuine independent rework')
      check(state.acceptances.length === 4 && registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances.length === 1
        && run.phase === 'completed', 'fresh authorization did not establish independent milestone and final acceptance')
      const beforeRestart = state.runs.map(item => item.id)
      const accepted = registry.deliveryBaselineState(project.projectId, 'owner').accepted
      check(accepted !== null && accepted.deliveryTaskId === run.deliveryTaskId, 'the completed delivery lacks its independent acceptance')
      await api.controlNativeProject({ projectId: project.projectId, action: 'start', reviewerAgentId: adapter.reviewerId,
        deliveryAgentId: adapter.deliveryId, requestId: 'fresh-after-completed-verification' })
      const restarted = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
      check(restarted !== undefined && restarted.id !== run.id
        && JSON.stringify([...restarted.taskIds].sort()) === JSON.stringify([adapter.analysisId, adapter.dependentId].sort()),
      'the new project authorization admitted historical generated verification tasks as business work')
      await completion(ctx, adapter, project.projectId)
      await Promise.all(ctx.agents.list().map(agent => agent.whenIdle()))
      const final = ctx.nativeProjectRuns.get(restarted.id), afterRestart = registry.snapshot(space.id)
      const retained = registry.deliveryBaselineState(project.projectId, 'owner').accepted
      check(final.phase === 'completed' && final.deliveryTaskId === accepted.deliveryTaskId
        && retained?.baselineId === accepted.baselineId && retained.deliveryDecisionId === accepted.deliveryDecisionId
        && retained.deliveryRunId === accepted.deliveryRunId, 'the unchanged delivery lost its exact independently accepted baseline')
      check(afterRestart.runs.length === beforeRestart.length && afterRestart.runs.every(item => beforeRestart.includes(item.id))
        && afterRestart.acceptances.length === state.acceptances.length,
      'project restart changed accepted work or admitted another verification attempt for the same delivery')
      const summary = ['Fixed-model shipped Web fresh authorization (keyless)',
        'Three cancelled historical business attempts remain retained',
        'Existing submitted fourth attempt is adopted as attempt one of a fresh two-attempt project budget',
        'Independent review requests concrete changes; one new business attempt repairs the candidate',
        'Second attempt in this authorization receives an independent durable approval',
        'Dependent synthesis, mapped milestone, and final delivery are independently accepted',
        'Original history remains intact; project completes without reviving cancelled work',
        'A later explicit authorization excludes historical generated tasks and retains the independently accepted delivery baseline without another attempt', ''].join('\n')
      process.stdout.write(`NATIVE_LIFECYCLE_RESULT ${JSON.stringify(summary)}\n`); return
    }
    check(analysisRuns.length === 2 && analysisRuns[0]?.id !== analysisRuns[1]?.id, 'the fixed defect did not produce a new real attempt')
    check(ctx.nativeReviews.list(adapter.analysisId).some(review => review.phase === 'changes_requested'
      && review.findings.some(finding => finding.code === 'missing-units')), 'the actual independent review findings were not retained')
    check(run.deliveryTaskId !== null && state.acceptances.length === 4, 'project closure lacks four independent acceptances')
    check(registry.structuredPlan(project.projectId, 'owner').milestoneAcceptances.length === 1, 'project completion lacks milestone evidence')
    for (const native of state.runs) {
      check(native.sessionId !== null, 'completed native work lacks a retained Session')
      const retained = await ctx.sessionPersistence.stat(SessionId(native.sessionId))
      const cwd = retained?.header.cwd
      check(cwd !== undefined && await realpath(cwd) === await realpath(workspace),
        'native worker lost the initiating chat directory')
    }
    const stageIds = Object.values(run.milestoneTasks)
    check(stageIds.length === 1, 'the linked milestone did not create a separate verification task')
    const reviews = [adapter.analysisId, adapter.dependentId, ...stageIds, run.deliveryTaskId].flatMap(id => ctx.nativeReviews.list(id))
    check(reviews.length === 5 && reviews.every(review => review.reviewerAgentId === adapter.reviewerId), 'review identity or attempt count differs')
    const coordinator = ctx.agents.list().find(agent => String(agent.id) === parent.sessionId)
    check(coordinator !== undefined, 'the initiating coordinator disappeared')
    const notices = coordinator.session.snapshotEvents().filter(event => event.type === 'user/message'
      && event.data.source.kind === 'native-context'
      && event.data.source.sections.some(section => section.name === 'cantilune:project-execution'))
    check(notices.length === 1, `terminal project notification count ${notices.length}: ${JSON.stringify(notices.map(event =>
      event.type === 'user/message' ? event.data.content : null))}`)
    const scope = ctx.get('sessionProjections')?.stateOf(coordinator.session, 'nativeConversationAuthorization')
    check(scope?.localOwner && scope.continuationAllowed && scope.projectId === project.projectId,
      'terminal native context reset the ordinary coordinator authorization or project selection')
    check(adapter.overviewSummary !== null, 'coordinator did not read the actual terminal project overview')
    check(adapter.observedWorkers.size === state.runs.length, 'not every native worker observed its associated execution')
    if (mode === 'producer-max-tokens') {
      const interrupted = adapter.truncatedProducer
      check(interrupted !== null && adapter.producerContinuationSeen, 'the verification producer never consumed its bounded continuation')
      const original = state.runs.find(item => item.id === interrupted.runId)
      check(original !== undefined && original.sessionId === interrupted.sessionId
        && original.taskPageId === interrupted.taskId && original.attempt === 1 && original.artifacts.length > 0
        && original.endedAt !== null && stageIds.includes(interrupted.taskId)
        && state.runs.filter(item => item.taskPageId === interrupted.taskId).length === 1,
      'truncated verification did not retain one exact accepted producer Session and attempt')
      const events = await retainedEvents(ctx, interrupted.sessionId), marker = `cantilune:producer-continuation:${original.id}:1`
      const endings = events.filter(event => event.type === 'turn/end')
      const continuations = events.filter(event => event.type === 'user/message' && event.data.source.kind === 'native-context'
        && event.data.source.sections.some(section => section.name === marker))
      check(endings.length === 2 && endings[0]?.data.reason.kind === 'max-tokens' && endings[1]?.data.reason.kind === 'completed'
        && continuations.length === 1, 'producer continuation was absent, duplicated, or left the worker truncated')
      const home = process.env['DSH_HOME']
      check(home !== undefined, 'producer continuation fixture has no isolated durable home')
      const durable = object(JSON.parse(await readFile(join(home, 'storages', 'native_producer_continuations.json'), 'utf8')))
      const receipts = object(object(durable['tables'])['attempts']), receipt = object(receipts[original.id])
      check(Object.keys(receipts).length === 1 && receipt['runId'] === original.id && receipt['sessionId'] === interrupted.sessionId
        && receipt['projectRunId'] === run.id && receipt['count'] === 1 && receipt['limit'] === 1
        && receipt['phase'] === 'stopped' && receipt['pending'] === null && receipt['error'] === null,
      'producer continuation allowance or delivery reservation was not retained durably for the original attempt')
      const cohort = [...run.taskIds, ...stageIds, run.deliveryTaskId]
      check(cohort.length === 4 && cohort.every((taskId) => {
        const accepted = state.taskMeta.find(item => item.pageId === taskId)?.acceptedRunId
        const source = state.runs.find(item => item.id === accepted)
        return source !== undefined && state.acceptances.some(item => item.runId === source.id)
          && ctx.nativeReviews.list(taskId).some(review => review.sourceRunId === source.id && review.phase === 'approved'
            && review.reviewerAgentId !== source.ownerPrincipalId && review.reviewerSessionId !== source.sessionId)
      }), 'producer continuation bypassed an independent business, milestone, or final delivery acceptance')
      const summary = ['Fixed-model shipped Web producer continuation (keyless)',
        'Two business outputs receive independent acceptance before the milestone producer starts',
        'Milestone producer first response ends at max-tokens with no native candidate or submission',
        'One durable continuation reservation; same worker Session, same attempt, one logged input marker',
        'Original producer resumes, registers its real candidate, and submits for independent review',
        'Durable count remains 1 of 1; reservation cleared after the continued turn completes',
        'Two business tasks, one milestone verification and final delivery retain four independent acceptances',
        'Project completed; no replacement stage attempt and no self-acceptance', ''].join('\n')
      process.stdout.write(`NATIVE_LIFECYCLE_RESULT ${JSON.stringify(summary)}\n`); return
    }
    const summary = ['Fixed-model shipped Web lifecycle (keyless; no real-model behavior claim)',
      'Actual coordinator Session: native project start, then return control', 'Analysis: candidate 1 -> independent changes_requested (missing-units)',
      'Analysis: candidate 2 -> independent approved', 'Dependent synthesis: starts after accepted analysis -> independent approved',
      'Milestone: separate verification task -> independent approved before final delivery',
      'Delivery: separate task and member -> independent approved', `Retained native attempts: ${state.runs.length}`,
      `Independent review Sessions: ${reviews.length}`, `Independent acceptances: ${state.acceptances.length}`,
      'Project phase: completed; milestone acceptance retained', 'Terminal project notice wakes coordinator for authoritative readback', adapter.overviewSummary,
      'All workers read five associated project lifecycle fields without project page grants',
      'All execution Sessions inherit chat cwd; Host cwd differs', ''].join('\n')
    process.stdout.write(`NATIVE_LIFECYCLE_RESULT ${JSON.stringify(summary)}\n`)
  } catch (error) {
    process.stdout.write(`NATIVE_LIFECYCLE_FAILURE ${JSON.stringify({ message: error instanceof Error ? error.message : String(error),
      spaces: ctx.spaceRegistry.listSpaces().map((space) => {
        const snapshot = ctx.spaceRegistry.snapshot(space.id)
        return { projects: snapshot.pages.filter(page => page.project !== null)
          .flatMap(page => ctx.nativeProjectRuns.list(page.id, 'owner'))
          .map(run => ({ id: run.id, phase: run.phase, reason: run.reason, pending: run.pending, taskIds: run.taskIds })),
        runs: snapshot.runs.map(run => ({ id: run.id, taskId: run.taskPageId, phase: run.phase,
          sessionId: run.sessionId, attempt: run.attempt })),
        reviews: snapshot.runs.flatMap(run => ctx.nativeReviews.list(run.taskPageId))
          .map(review => ({ id: review.id, taskId: review.taskId, phase: review.phase, error: review.error,
            sessionId: review.reviewerSessionId })) }
      }),
      sessions: ctx.agents.list().map(agent => ({ sessionId: agent.id, status: agent.status,
        errors: agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' && event.data.message.isError
          ? [{ seq: event.seq, content: event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []) }] : []) })) })}\n`)
    throw error
  }
}
