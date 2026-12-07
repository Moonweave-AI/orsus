/** Final natural-language acceptance assertions shared by live execution and retained-record replay. */
import { createHash } from 'node:crypto'
import type { SessionEvent } from '@moonweaveai/cantilune-session'
import type { SpaceSnapshot } from '@moonweaveai/cantilune-space/types'
import type { ProjectRunRecord } from '@moonweaveai/cantilune-cantilune-tools'
import type { NativeReviewRecord } from '../../src/native-review.ts'

/** Actual logged Session inputs and outputs; no reconstructed acceptance decisions. */
export interface NativeLanguageSession {
  readonly id: string
  readonly cwd: string | undefined
  readonly events: readonly SessionEvent[]
}
/** Complete retained facts required by every final acceptance assertion. */
export interface NativeLanguageCompletion {
  readonly state: Pick<SpaceSnapshot, 'projects' | 'pages' | 'revisions' | 'taskMeta' | 'runs' | 'acceptances' | 'references' | 'structuredPlans'>
  readonly projectExecutions: readonly ProjectRunRecord[]
  readonly reviews: readonly NativeReviewRecord[]
  readonly sessions: readonly NativeLanguageSession[]
  readonly people: readonly { readonly id: string }[]
  readonly agentCount: number
  readonly projectTitle: string
  readonly sourcePageId: string
  readonly sourceRevisionId: string
  readonly parentId: string
  readonly workspace: string
  readonly createFrom: number
}
function check(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message) }
function calls(agent: NativeLanguageSession, from = 0): string[] {
  return agent.events.flatMap(event => event.seq >= from && event.type === 'tool/call' ? [event.data.name] : [])
}
/**
 * Match a successful native or legacy content read to exact source bytes and revision identity.
 * @param events - Actual Session events.
 * @param pageId - Required source page.
 * @param revisionId - Required source revision.
 * @returns Whether a matched successful call/result returned that exact source content.
 */
export function readEvidence(events: readonly SessionEvent[], pageId: string, revisionId: string): boolean {
  return events.some((event) => {
    if (event.type !== 'tool/call' || !['canti_content_read', 'space_read'].includes(event.data.name)) return false
    const result = events.find(item => item.type === 'tool/result' && item.data.message.toolCallId === event.data.callId)
    if (result?.type !== 'tool/result' || result.data.message.isError) return false
    const args: unknown = JSON.parse(event.data.arguments)
    const value: unknown = JSON.parse(result.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'))
    if (event.data.name === 'space_read') {
      return args !== null && typeof args === 'object' && 'page_id' in args && args.page_id === pageId
        && value !== null && typeof value === 'object' && 'pageId' in value && value.pageId === pageId
        && 'revisionId' in value && value.revisionId === revisionId && 'body' in value
        && value.body !== null && typeof value.body === 'object' && 'kind' in value.body && value.body.kind === 'text'
        && 'text' in value.body && typeof value.body.text === 'string' && value.body.text.length > 0
    }
    if (args === null || typeof args !== 'object' || !('view' in args) || args.view !== 'content'
      || !('refs' in args) || !Array.isArray(args.refs)) return false
    const refs: unknown[] = args.refs
    if (!refs.some(ref => ref !== null && typeof ref === 'object' && 'nodeId' in ref && ref.nodeId === pageId)) return false
    if (value === null || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)) return false
    const items: unknown[] = value.items
    return items.some(item => item !== null && typeof item === 'object' && 'nodeId' in item && item.nodeId === pageId
      && 'revisionId' in item && item.revisionId === revisionId && 'blocks' in item && Array.isArray(item.blocks) && item.blocks.length > 0)
  })
}
/**
 * Match a successful native or legacy page write to its exact logged target and returned revision.
 * @param events - Actual producer Session events.
 * @param pageId - Declared output page.
 * @param revisionId - Accepted candidate revision.
 * @returns Whether that Session produced the exact page revision through a successful matched call/result.
 */
export function wroteCandidate(events: readonly SessionEvent[], pageId: string, revisionId: string): boolean {
  return events.some((event) => {
    if (event.type !== 'tool/call' || !['canti_content_edit', 'space_write'].includes(event.data.name)) return false
    const result = events.find(item => item.type === 'tool/result' && item.data.message.toolCallId === event.data.callId)
    if (result?.type !== 'tool/result' || result.data.message.isError) return false
    const args: unknown = JSON.parse(event.data.arguments)
    if (args === null || typeof args !== 'object') return false
    const target = event.data.name === 'canti_content_edit' ? 'nodeId' : 'page_id'
    if (!(target in args) || Reflect.get(args, target) !== pageId) return false
    const value: unknown = JSON.parse(result.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'))
    return value !== null && typeof value === 'object' && 'revisionId' in value && value.revisionId === revisionId
      && (event.data.name === 'space_write' || 'nodeId' in value && value.nodeId === pageId)
  })
}
/**
 * Validate the complete final lifecycle evidence without invoking models or mutating records.
 * @param input - Actual snapshots and Session events retained by the live fixture or its replay.
 * @returns The same completion receipt required by the actual-model e2e test.
 */
export function verifyNativeLanguageCompletion(input: NativeLanguageCompletion) {
  const { state, projectExecutions, reviews, sessions, people, agentCount, workspace, createFrom } = input
  const PROJECT = input.projectTitle
  const source = { page: { id: input.sourcePageId }, revision: { id: input.sourceRevisionId } }
  const parent = sessions.find(item => item.id === input.parentId)
  check(parent !== undefined, 'retained completion lacks its actual coordinating Session')
  const project = state.projects.find(item => item.title === PROJECT)
  check(project !== undefined && project.description.trim() !== '', 'actual model did not persist complete project metadata')
  const projectPage = state.pages.find(item => item.id === project.projectId)
  const projectBody = state.revisions.find(item => item.id === projectPage?.headRevisionId)?.text
  check(typeof projectBody === 'string' && projectBody.trim() !== '', 'actual model did not persist the requested project explanation')
  const formal = state.structuredPlans.find(item => item.ownerPageId === project.projectId)
  const active = formal?.versions.find(version => version.version === formal.activeVersion)
  check(formal !== undefined && active !== undefined && active.plan.goal.trim() !== '' && active.plan.phases.length > 0 && active.plan.acceptanceRules.length > 0,
    'actual model did not activate a substantive formal plan with project acceptance criteria')
  const execution = projectExecutions.find(item => item.projectId === project.projectId)
  check(execution !== undefined && execution.phase === 'completed' && execution.taskIds.length === 2
    && execution.deliveryTaskId !== null, 'durable execution lacks the two business tasks or accepted final delivery')
  check(execution.planVersion === active.version, 'project execution accepted a different formal plan version')
  check(agentCount === people.length && execution.reviewerAgentId === people[2]?.id && execution.deliveryAgentId === people[3]?.id,
    'actual model duplicated personnel or selected the wrong independent reviewer or delivery member')
  const independentlyAccepted = (taskId: string, ownerId: string) => {
    const page = state.pages.find(item => item.id === taskId)
    const agreement = state.taskMeta.find(item => item.pageId === taskId)
    const run = state.runs.find(item => item.id === agreement?.acceptedRunId)
    check(page?.status === 'done' && run !== undefined && run.taskPageId === taskId
      && run.ownerPrincipalId === ownerId && run.sessionId !== null && run.endedAt !== null && run.artifacts.length > 0,
    `task ${taskId} lacks its completed accepted producer attempt`)
    const facts = state.acceptances.filter(item => item.runId === run.id)
    check(facts.length === 1, `task ${taskId} lacks one exact acceptance fact`)
    const review = reviews.filter(item => item.taskId === taskId).find(item => item.sourceRunId === run.id && item.phase === 'approved'
      && item.ruleId === facts[0]!.ruleId && item.basis === facts[0]!.basis)
    check(review !== undefined && review.reviewerAgentId === execution.reviewerAgentId
      && review.reviewerAgentId !== run.ownerPrincipalId && review.reviewerSessionId !== null
      && review.reviewerSessionId !== run.sessionId, `task ${taskId} lacks its exact independent approval receipt`)
    const reviewer = sessions.find(agent => agent.id === review.reviewerSessionId)
    check(reviewer !== undefined && calls(reviewer).includes('canti_review_decide'),
      `task ${taskId} has no actual independent reviewer decision tool call`)
    check(run.artifacts.every((artifact) => {
      const revision = state.revisions.find(item => item.pageId === artifact.pageId && item.id === artifact.revisionId)
      return revision !== undefined
        && state.pages.some(item => item.id === artifact.pageId && item.headRevisionId === artifact.revisionId)
        && state.revisions.some(item => item.id === artifact.revisionId && item.pageId === artifact.pageId)
        && review.artifacts.some(pin => pin.pageId === artifact.pageId && pin.revisionId === artifact.revisionId
          && pin.digest === createHash('sha256').update(JSON.stringify(revision)).digest('hex'))
    }),
    `task ${taskId} acceptance no longer identifies the exact current candidate evidence`)
    return run
  }
  const tasks = state.pages.filter(page => execution.taskIds.includes(page.id)), analystId = people[0]!.id
  const phaseMappings = new Map([
    ['numeric', tasks.find(item => item.assigneeAgentId === analystId)?.id],
    ['report', tasks.find(item => item.assigneeAgentId === people[1]!.id)?.id],
  ])
  check(active.plan.phases.length === 2 && active.plan.milestones.length === 2
    && active.plan.phases.every(phase => phaseMappings.has(phase.id) && phase.taskIds.length === 1
      && phase.taskIds[0] === phaseMappings.get(phase.id))
    && active.plan.phases.find(phase => phase.id === 'report')?.dependsOn.includes('numeric')
    && active.plan.milestones.every(milestone => milestone.phaseId !== null && milestone.id === `${milestone.phaseId}-accepted`
      && phaseMappings.has(milestone.phaseId) && milestone.taskIds.length === 1
      && milestone.taskIds[0] === phaseMappings.get(milestone.phaseId)),
  'actual model did not retain the requested two phases and two milestones with exact business task mappings')
  const assertOriginalSource = (run: ReturnType<typeof independentlyAccepted>) => {
    check(run.inputPins.some(pin => pin.pageId === source.page.id && pin.revisionId === source.revision.id),
      `verification task ${run.taskPageId} lacks the exact original source required by its criteria`)
    const review = reviews.filter(item => item.taskId === run.taskPageId).find(item => item.sourceRunId === run.id && item.phase === 'approved')
    check(review !== undefined && review.pins.some(pin => pin.pageId === source.page.id && pin.revisionId === source.revision.id),
      `verification reviewer ${run.taskPageId} lacks the required original source grant`)
    const producer = sessions.find(agent => agent.id === run.sessionId)
    const reviewer = sessions.find(agent => agent.id === review.reviewerSessionId)
    check(producer !== undefined && reviewer !== undefined
      && readEvidence(producer.events, source.page.id, source.revision.id)
      && readEvidence(reviewer.events, source.page.id, source.revision.id),
    `verification task ${run.taskPageId} or its reviewer did not actually read the required original source revision`)
  }
  for (const [index, person] of people.slice(0, 2).entries()) {
    const task = tasks.find(item => item.assigneeAgentId === person.id)
    check(task !== undefined && task.status === 'done', 'business task lacks its assignment or independent acceptance')
    const agreement = state.taskMeta.find(item => item.pageId === task.id)
    check(agreement !== undefined && agreement.objective.trim() !== '' && agreement.acceptanceCriteria.trim() !== ''
      && agreement.expectedOutputs.length > 0 && agreement.acceptedRunId !== null, 'task agreement or accepted attempt is missing')
    check(state.references.some(item => item.fromPageId === task.id && item.toPageId === source.page.id && item.kind === 'input')
      && state.references.some(item => item.fromPageId === task.id && item.kind === 'output'), 'native task input or output references are missing')
    const run = independentlyAccepted(task.id, person.id)
    check(run.ownerPrincipalId === person.id && run.sessionId !== null && run.sessionId !== parent.id
      && run.executionResource?.projectId === project.projectId && run.inputPins.some(pin => pin.pageId === source.page.id)
      && run.artifacts.length > 0 && state.acceptances.some(item => item.runId === run.id), 'accepted worker, source pins, or candidate evidence is missing')
    const worker = sessions.find(agent => agent.id === run.sessionId)
    check(worker !== undefined && worker.cwd === parent.cwd
      && worker.cwd === workspace, 'logical native worker did not inherit its initiating chat workspace')
    const firstAttempt = state.runs.filter(item => item.taskPageId === task.id)
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))[0]
    check(firstAttempt !== undefined, 'accepted business task has no retained execution history')
    const destinations = state.references.filter(item => item.fromPageId === task.id && item.kind === 'output'
      && item.createdAt <= firstAttempt.startedAt)
    check(destinations.length > 0 && destinations.every((destination) => {
      const candidate = run.artifacts.find(item => item.pageId === destination.toPageId)
      const previous = state.revisions.filter(item => item.pageId === destination.toPageId && item.createdAt <= firstAttempt.startedAt)
      return candidate !== undefined && previous.length > 0 && previous.every(item => item.id !== candidate.revisionId)
        && state.pages.some(page => page.id === destination.toPageId && page.createdAt <= firstAttempt.startedAt)
        && wroteCandidate(worker.events, candidate.pageId, candidate.revisionId)
    }), `accepted task ${index + 1} did not write its declared pre-existing output page and register that exact candidate`)
    if (index === 1) {
      const upstream = tasks.find(item => item.assigneeAgentId === analystId)
      const accepted = state.taskMeta.find(item => item.pageId === upstream?.id)?.acceptedRunId
      const sourceRun = state.runs.find(item => item.id === accepted)
      check(upstream !== undefined && sourceRun !== undefined
        && run.inputPins.some(pin => pin.pageId === upstream.id)
        && sourceRun.artifacts.every(artifact => run.inputPins.some(pin => pin.pageId === artifact.pageId
          && pin.revisionId === artifact.revisionId)), 'dependent worker lacks its accepted upstream task and exact candidate input pins')
    }
    const outputs = run.artifacts.map(artifact => state.revisions.find(item => item.id === artifact.revisionId)?.text)
    check(outputs.some(body => typeof body === 'string' && body.includes('12') && body.includes('ms')),
      `accepted task ${index + 1} did not retain the measured result and units`)
  }
  const milestoneTasks = Object.entries(execution.milestoneTasks)
  const cohort = [...execution.taskIds, ...milestoneTasks.map(([, taskId]) => taskId), execution.deliveryTaskId]
  check(new Set(cohort).size === 2 + milestoneTasks.length + 1,
    'business, milestone verification, and final delivery tasks must have distinct identities')
  const milestoneFacts = formal.milestoneAcceptances.filter(item => item.version === execution.planVersion)
  check(milestoneTasks.length === active.plan.milestones.length && milestoneFacts.length === milestoneTasks.length,
    'project closure omitted a declared milestone verification or its acceptance fact')
  for (const [milestoneId, taskId] of milestoneTasks) {
    check(active.plan.milestones.some(item => item.id === milestoneId), 'verification task identifies an undeclared milestone')
    assertOriginalSource(independentlyAccepted(taskId, execution.deliveryAgentId))
    const facts = milestoneFacts.filter(item => item.milestoneId === milestoneId)
    check(facts.length === 1 && facts[0]!.basis.includes(taskId) && facts[0]!.basis.includes(execution.id),
      `milestone ${milestoneId} lacks its accepted independent verification task and project execution basis`)
  }
  assertOriginalSource(independentlyAccepted(execution.deliveryTaskId, execution.deliveryAgentId))
  const expectedAcceptances = 2 + milestoneTasks.length + 1
  const acceptedRuns = cohort.map(taskId => state.taskMeta.find(item => item.pageId === taskId)?.acceptedRunId)
  check(new Set(acceptedRuns).size === expectedAcceptances && state.acceptances.length === expectedAcceptances
    && state.acceptances.every(item => acceptedRuns.includes(item.runId)),
  'project acceptance facts do not exactly cover its two business tasks, milestone verifications, and final delivery')
  check(calls(parent, createFrom).includes('canti_project_run'), 'actual model did not choose durable native project execution')
  return { readOnly: true, projectCreated: true, businessTasks: tasks.length,
    nativeAttempts: state.runs.length, stageCount: milestoneTasks.length, milestoneAcceptances: milestoneFacts.length,
    independentAcceptances: state.acceptances.length, projectCompleted: true, deliveryAccepted: true }
}
