/** Native task and independent-review callbacks over the authorized Space ledger. @module dsh-cantilune-tools/work */

import { createHash } from 'node:crypto'
import type { Branded } from '@moonweaveai/cantilune-brand'
import SpaceRegistry, { pageMutationRevision, SpaceStateError, transitionTask, taskProgress } from '@moonweaveai/cantilune-space'
import type { TaskEvidenceReadRecord } from '@moonweaveai/cantilune-space'
import type { PageRecord, TaskMetaRecord, TaskStatus, SpaceSnapshot, RunWritePreconditions, ProseBlock } from '@moonweaveai/cantilune-space/types'
import { assertNever, snapshotJsonValue, type JsonValue } from '@moonweaveai/cantilune-util-values'
import { structuredPlan } from '@moonweaveai/cantilune-space/types'
import type { DataReference } from '@moonweaveai/cantilune-data-tree'
import type { CantiluneArguments, CantiluneExecution } from './types.ts'

/** Actual successful reviewer read metadata; these observations never modify a producer candidate. */
export type NativeReviewObservedRead = Omit<TaskEvidenceReadRecord, 'runId'> & {
  readonly id: Branded<'NativeReviewReadId'>
  readonly reviewId: Branded<'NativeReviewId'>
}

/** Current independent decision receipt; a submitted attempt is not a review identity. */
export interface NativeReviewObservation {
  readonly reviewId: Branded<'NativeReviewId'>
  readonly sourceRunId: string
  readonly candidateId: Branded<'TaskEvidenceCandidateId'> | null
  readonly decisionProtocolVersion: 1 | 2
  readonly criterionRequirementCount: number
  readonly criterionRequirements: readonly { readonly id: string; readonly source: string; readonly text: string }[]
  readonly observedReadCount: number
  readonly observedReads: readonly NativeReviewObservedRead[]
  readonly criterionResultCount: number
  readonly criterionResults: readonly {
    readonly criterionId: string
    readonly status: 'passed' | 'failed' | 'undetermined'
    readonly comment: string
    readonly evidenceCount: number
    readonly evidenceTruncated: boolean
    readonly evidence: readonly { readonly pageId: string; readonly revisionId: string }[]
  }[]
  readonly phase: 'starting' | 'reviewing' | 'deciding' | 'approved' | 'changes_requested' | 'failed' | 'cancelled'
  readonly reviewerAgentId: string
  readonly reviewerSessionId: string | null
  readonly basis: string | null
  readonly findings: readonly { readonly code: string; readonly message: string }[]
  readonly error: string | null
  readonly failureCode: string | null
  readonly failureDetail: { readonly code: string; readonly message: string } | null
  readonly continuationCount: number
  readonly recoveryPending: boolean
  readonly updatedAt: string
}

/** Trusted work capabilities captured from one authenticated Agent execution. */
export interface NativeWorkContext {
  readonly registry: SpaceRegistry
  readonly spaceId: string
  readonly actorId: string
  readonly workSetId: string
  readonly executingAgentId: string | null
  /** Validate shared read authority within one synchronous task projection, never across an awaited operation. */
  readonly withReadObservation?: <T>(read: () => T) => T
  /** Composed Hosts verify fixed evidence through Data Tree; omission retains page-ledger-only embeddings. */
  readonly verifyDataEvidence?: (reference: DataReference) => Promise<void>
  readonly reviewAuthority: 'none' | 'human' | 'authorized-agent'
  /** Recheck the current tool preset and delegated write permission after queue waits. */
  readonly assertWrite?: (pageId: string) => void
  /** Submit only this Agent's current attempt and disarm runtime completion handling after durable submission. */
  readonly submitCurrentAttempt?: (runId: string, note: string, preconditions: RunWritePreconditions) => Promise<void>
  /** Exact-Session independent review provider; ordinary workers never receive this capability. */
  readonly reviewDecision?: (args: CantiluneArguments<'reviewDecide'>, signal: AbortSignal) => Promise<JsonValue>
  /** Read the current attempt's independent receipt after task authorization; absent providers expose no native receipt status. */
  readonly reviewStatus?: (taskId: string, sourceRunId: string | null) => NativeReviewObservation | null
  /** Current creation permission; a root destination requires explicit delegated space write access. */
  readonly assertDestination: (spaceId: string, parentId: string | null) => void
}

type WorkExecution = Pick<CantiluneExecution, 'taskQuery' | 'taskApply' | 'taskPlan' | 'taskTransition' | 'reviewDecide'>
type Page = PageRecord & { id: string }
type Reference = NonNullable<CantiluneArguments<'taskApply'>['relations']>['inputRefs']

function json(value: unknown): JsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new Error('native work result is not lossless JSON')
  return result as JsonValue
}

function status(value: TaskStatus): string {
  switch (value) {
    case 'draft': return 'draft'
    case 'queued': case 'rework': return 'ready'
    case 'running': return 'running'
    case 'waiting': case 'failed': return 'blocked'
    case 'paused': return 'paused'
    case 'review': return 'awaiting_review'
    case 'done': return 'completed'
    case 'cancelled': return 'canceled'
    default: return assertNever(value)
  }
}

/**
 * Compare durable task agreements, relations, plans, references and run facts.
 * Read-only applicability and working-copy projections do not change the revision.
 * @param page - Current task page.
 * @param state - Authorized current ledger snapshot.
 * @returns Opaque native task revision used by tool mutation preconditions.
 */
export function nativeTaskRevision(page: PageRecord & { id: string }, state: SpaceSnapshot): number {
  const agreement = state.taskMeta.find(item => item.pageId === page.id)
  const { currentAcceptance: _current, historicalAcceptance: _historical, workingCopy: _working, ...stored } = agreement ?? {}
  const content = { page: pageMutationRevision(page), agreement: agreement === undefined ? null : stored,
    relations: state.taskRelations.find(item => item.taskPageId === page.id) ?? null,
    planRevision: state.structuredPlans.find(item => item.ownerPageId === page.id)?.revision ?? 0,
    references: state.references.filter(item => item.fromPageId === page.id).sort((a, b) => a.id.localeCompare(b.id)),
    runs: state.runs.filter(item => item.taskPageId === page.id).sort((a, b) => a.id.localeCompare(b.id)) }
  const serialized = JSON.stringify(content, (_key, value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)
  return Number.parseInt(createHash('sha256').update(serialized).digest('hex').slice(0, 13), 16)
}

/**
 * Construct task tools with fixed authority; model arguments cannot select another principal or review capability.
 * Task revision tokens cover page metadata, agreements, relations, formal plans, references, and native run facts.
 * @param context - current work set, authenticated authorizer, executing Agent, and explicit review capability.
 * @returns five callbacks accepted by the semantic tool installer.
 */
export function createNativeWorkExecution(context: NativeWorkContext): WorkExecution {
  const { registry, spaceId, actorId, workSetId } = context
  const snapshot = (): SpaceSnapshot => registry.snapshot(spaceId, actorId)
  const canRead = (id: string): boolean => registry.resolveWorkSetRevision(workSetId, id) !== undefined
  const authorize = (id: string, action: 'read' | 'write'): Page => {
    if (action === 'write') context.assertWrite?.(id)
    registry.assertPageAction(id, actorId, action)
    registry.assertWorkSetPage(workSetId, id, action)
    const page = registry.getPage(id)
    if (page === undefined || page.spaceId !== spaceId || page.kind !== 'task' || page.lifecycle !== 'active') {
      throw new SpaceStateError('page/not-found', 'the active task is unavailable in this space')
    }
    return page
  }
  const revision = (page: Page, state = snapshot()): number => nativeTaskRevision(page, state)
  const checkRevision = (pageId: string, expected: number | undefined, action: 'read' | 'write' = 'write'): void => {
    const current = revision(authorize(pageId, action))
    if (current !== expected) throw new SpaceStateError('page/revision-conflict', `task revision changed; current revision is ${current}`)
  }
  const ownAttempt = (taskId: string) => {
    const run = snapshot().runs.find(item => item.taskPageId === taskId && item.endedAt === null)
    if (run === undefined || context.submitCurrentAttempt === undefined || context.executingAgentId !== run.ownerPrincipalId
      || registry.getRunWorkSet(run.id).id !== workSetId || registry.getRunWorkSet(run.id).authorizedBy !== actorId) {
      throw new SpaceStateError('page/forbidden', 'only the current authorized native attempt can submit its task for review')
    }
    context.assertWrite?.(taskId)
    return run
  }
  const meta = (taskId: string): TaskMetaRecord | undefined => snapshot().taskMeta.find(item => item.pageId === taskId)
  const taskView = (page: Page, state = snapshot()) => {
    const agreement = state.taskMeta.find(item => item.pageId === page.id)
    const relations = registry.taskRelations(page.id, actorId)
    const runs = state.runs.filter(item => item.taskPageId === page.id)
    const review = runs.find(item => item.phase === 'submitted' && item.endedAt === null)
    const latest = runs.reduce<(typeof runs)[number] | undefined>((previous, run) =>
      previous === undefined || run.attempt > previous.attempt ? run : previous, undefined)
    const independentReview = context.reviewStatus?.(page.id, latest?.id ?? null) ?? null
    const formal = registry.structuredPlan(page.id, actorId)
    const drift = agreement?.workingCopy
    const outputs = drift?.outputPageIds.filter(canRead) ?? [], inputs = drift?.inputPageIds.filter(canRead) ?? []
    const workingCopy = drift == null ? null : { candidateId: drift.candidateId,
      changed: outputs.length > 0 || inputs.length > 0, outputPageIds: outputs.slice(0, 100), inputPageIds: inputs.slice(0, 100),
      complete: outputs.length === drift.outputPageIds.length && inputs.length === drift.inputPageIds.length
        && outputs.length <= 100 && inputs.length <= 100 }
    return { taskId: page.id, nodeId: page.id, title: page.title, status: status(page.status ?? 'draft'),
      revision: revision(page, state), agreementRevision: agreement?.revision ?? 1, relationsRevision: relations.revision,
      parentTaskId: page.parentId !== null && canRead(page.parentId) && registry.getPage(page.parentId)?.kind === 'task' ? page.parentId : null,
      objective: agreement?.objective ?? '', acceptanceCriteria: agreement?.acceptanceCriteria ?? '', expectedOutputs: agreement?.expectedOutputs ?? [],
      assigneeId: page.assigneeAgentId ?? agreement?.ownerPrincipalId ?? null, dueAt: page.dueAt, weight: page.weight,
      collaboratorIds: agreement?.collaboratorIds ?? [], priority: agreement?.priority ?? null, budget: agreement?.budget ?? null,
      outputPageId: agreement?.outputPageId != null && canRead(agreement.outputPageId) ? agreement.outputPageId : null,
      blockedReason: agreement?.blockedReason ?? null, failedChecks: agreement?.failedChecks ?? [],
      recheckRequired: agreement?.candidateId != null ? agreement.historicalAcceptance?.accepted === true
        && agreement.currentAcceptance?.current !== true : agreement?.recheckRequired ?? false,
      acceptedRunId: agreement?.acceptedRunId ?? null,
      selectedOutputs: state.taskOutputs?.filter(output => output.taskId === page.id
        && registry.resolveWorkSetRevision(workSetId, output.pageId, output.revisionId) !== undefined) ?? [],
      selectedCandidateId: agreement?.candidateId ?? null, currentAcceptance: agreement?.currentAcceptance ?? null, workingCopy,
      acceptedAt: agreement?.acceptedAt ?? null, acceptedBy: agreement?.acceptedBy ?? null,
      humanTask: agreement?.humanTask ?? null, humanTaskActions: registry.humanTaskActions(page.id, actorId),
      cancelReason: agreement?.cancelReason ?? null, reopenReason: agreement?.reopenReason ?? null,
      projectIds: relations.projectIds.filter(canRead),
      primaryProjectId: relations.primaryProjectId !== null && canRead(relations.primaryProjectId)
        ? relations.primaryProjectId : null, dependencyTaskIds: relations.dependencyTaskIds.filter(canRead),
      dependencies: relations.dependencies.filter(item => canRead(item.taskId)),
      dependencyStates: relations.dependencies.filter(item => canRead(item.taskId)).slice(0, 100).map((item) => {
        const dependency = registry.getPage(item.taskId)
        return { ...item, status: dependency?.status == null ? null : status(dependency.status),
          satisfied: registry.isTaskDependencySatisfied(item, actorId) }
      }), dependencyStatesTruncated: relations.dependencyTaskIds.filter(canRead).length > 100,
      formalPlan: { ownerPageId: page.id, revision: formal.revision, activeVersion: formal.activeVersion, draftVersion: formal.draftVersion,
        versions: formal.versions.filter(item => item.version === formal.activeVersion || item.version === formal.draftVersion),
        versionCount: formal.versions.length,
        milestoneAcceptances: formal.milestoneAcceptances.filter(item => item.version === formal.activeVersion) },
      reviewId: context.reviewStatus === undefined ? review?.id ?? (agreement?.humanTask?.submission != null
        && page.status === 'review' ? `human:${page.id}` : null) : independentReview?.reviewId ?? null,
      submittedAttemptId: review?.id ?? null, independentReview, runIds: runs.map(run => run.id),
      references: state.references.filter(item => item.fromPageId === page.id && canRead(item.toPageId)) }
  }
  const taskSummary = (page: Page, state: SpaceSnapshot) => {
    const view = taskView(page, state), review = view.independentReview
    const verificationKind = state.taskMeta.find(meta => meta.pageId === page.id)?.verificationFor?.kind ?? null
    const independentReview = review === null ? null : { reviewId: review.reviewId, sourceRunId: review.sourceRunId,
      candidateId: review.candidateId, phase: review.phase, decisionProtocolVersion: review.decisionProtocolVersion,
      failureCode: review.failureCode, recoveryPending: review.recoveryPending,
      criteria: { total: review.criterionRequirementCount,
        passed: review.criterionResults.filter(result => result.status === 'passed').length,
        failed: review.criterionResults.filter(result => result.status === 'failed').length,
        undetermined: review.criterionResults.filter(result => result.status === 'undetermined').length,
        complete: review.criterionResultCount === review.criterionRequirementCount
          && review.criterionResultCount === review.criterionResults.length }, observedReadCount: review.observedReadCount }
    return { taskId: view.taskId, nodeId: view.nodeId, title: view.title, status: view.status, revision: view.revision,
      assigneeId: view.assigneeId, dueAt: view.dueAt, projectIds: view.projectIds, primaryProjectId: view.primaryProjectId,
      verificationKind, selectedCandidateId: view.selectedCandidateId, currentAcceptance: view.currentAcceptance,
      reviewId: view.reviewId, submittedAttemptId: view.submittedAttemptId, independentReview,
      activePlanVersion: view.formalPlan.activeVersion, runCount: view.runIds.length,
      detail: { tool: 'canti_task_query', arguments: { view: 'get', spaceId, taskId: page.id } } }
  }
  const command = (operation: string, args: { requestId: string }, authorizeCurrent: () => void,
    execute: () => Promise<JsonValue>, precondition?: () => void | Promise<void>): Promise<JsonValue> => registry.runNativeCommand({
    spaceId, actorId, operation, requestId: args.requestId, input: json(args),
  }, (cachedResult) => {
    authorizeCurrent()
    if (cachedResult !== null && typeof cachedResult === 'object' && !Array.isArray(cachedResult)
      && typeof cachedResult['taskId'] === 'string') authorize(cachedResult['taskId'], 'read')
  }, execute, precondition)
  const hasBlock = (blocks: readonly ProseBlock[], blockId: string): boolean => blocks.some(block => block.id === blockId
    || ((block.type === 'callout' || block.type === 'toggle') && hasBlock(block.children ?? [], blockId)))
  const refs = (values: Reference, output = false): {
    nodeId: string
    revisionId: string
    anchor: string | null
    destination: boolean
  }[] => (values ?? []).map((ref) => {
    if (ref.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'task references must belong to the current space')
    if (ref.source !== undefined) throw new SpaceStateError('forbidden', 'task references use Cantilune page identities; source descriptors are unsupported')
    registry.assertWorkSetPage(workSetId, ref.nodeId, 'read')
    const content = registry.resolveWorkSetRevision(workSetId, ref.nodeId, ref.revision)
    if (content === undefined) throw new SpaceStateError('page/forbidden', 'the referenced revision is unavailable')
    if (ref.blockId !== undefined && !hasBlock(content.blocks, ref.blockId)) {
      throw new SpaceStateError('page/not-found', 'the referenced block is unavailable in the selected revision')
    }
    const destination = output && ref.revision === undefined && ref.blockId === undefined
    if (destination) {
      context.assertWrite?.(ref.nodeId)
      registry.assertPageAction(ref.nodeId, actorId, 'write')
      registry.assertWorkSetPage(workSetId, ref.nodeId, 'write')
    }
    return { nodeId: ref.nodeId, revisionId: content.id, anchor: ref.blockId ?? null, destination }
  })
  const saveRefs = async (taskId: string, values: ReturnType<typeof refs>, kind: 'input' | 'output'): Promise<void> => {
    const check = (): void => {
      authorize(taskId, 'write')
      for (const value of values) {
        if (registry.resolveWorkSetRevision(workSetId, value.nodeId, value.revisionId) === undefined) {
          throw new SpaceStateError('page/forbidden', 'the referenced revision is outside the current execution scope')
        }
        if (value.destination) {
          context.assertWrite?.(value.nodeId)
          registry.assertPageAction(value.nodeId, actorId, 'write')
          registry.assertWorkSetPage(workSetId, value.nodeId, 'write')
        }
      }
    }
    check()
    await registry.writeReferences({ fromPageId: taskId, fromSpaceId: spaceId, kind, actorId, mode: 'replace',
      owner: { kind: 'declaration', group: kind === 'input' ? 'task-input' : 'task-output', scopeId: workSetId, principalId: actorId },
      references: values.map(value => ({ toPageId: value.nodeId, toSpaceId: spaceId,
        pin: value.destination ? 'head' : value.revisionId, anchor: value.anchor,
        anchorKind: value.anchor === null ? null : 'block' as const })) },
    { expectedStateRevision: pageMutationRevision(authorize(taskId, 'write')), authorize: check })
  }
  return {
    taskQuery(args, signal) {
      const result = (): JsonValue => {
        signal.throwIfAborted()
        if (args.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'the tool belongs to another space')
        const state = snapshot()
        if (args.view === 'get') {
          if (args.taskId === undefined) throw new SpaceStateError('page/not-found', 'get requires a task id')
          return json(taskView(authorize(args.taskId, 'read'), state))
        }
        let pages = state.pages.filter(page => page.kind === 'task' && page.lifecycle === 'active' && canRead(page.id))
        if (args.taskId === undefined) {
          const ordinary = new Set(registry.ordinaryNavigationPageIds(spaceId, actorId))
          pages = pages.filter(page => ordinary.has(page.id))
        }
        if (args.taskId !== undefined) {
          authorize(args.taskId, 'read')
          const selectedIds = new Set([args.taskId])
          let grew = true
          while (grew) {
            grew = false
            for (const page of pages) if (page.parentId !== null && selectedIds.has(page.parentId) && !selectedIds.has(page.id)) {
              selectedIds.add(page.id)
              grew = true
            }
            if (args.view === 'graph') for (const edge of state.dependencies) {
              if (selectedIds.has(edge.fromTaskPageId) && !selectedIds.has(edge.toTaskPageId)) {
                selectedIds.add(edge.toTaskPageId)
                grew = true
              }
            }
          }
          pages = pages.filter(page => selectedIds.has(page.id))
        }
        if (args.projectId !== undefined) {
          registry.assertWorkSetPage(workSetId, args.projectId, 'read')
          const project = registry.projectOverview(args.projectId, actorId, canRead)
          const business = new Set(project.taskIds)
          pages = pages.filter(page => business.has(page.id))
        }
        if (args.filters?.status !== undefined) pages = pages.filter(page => status(page.status ?? 'draft') === args.filters?.status)
        if (args.filters?.assigneeId !== undefined) pages = pages.filter(page => page.assigneeAgentId === args.filters?.assigneeId
          || state.taskMeta.find(item => item.pageId === page.id)?.ownerPrincipalId === args.filters?.assigneeId)
        if (args.view === 'inbox') pages = pages.filter(page => page.status === 'review' || page.status === 'waiting' || page.status === 'failed')
        pages.sort((left, right) => left.id.localeCompare(right.id))
        const start = args.cursor === undefined ? 0 : Math.max(0, pages.findIndex(page => page.id === args.cursor) + 1)
        const selected = pages.slice(start, start + (args.limit ?? 100))
        const ids = new Set(selected.map(page => page.id))
        if (args.view === 'graph') return json({ items: selected.map(page => taskSummary(page, state)),
          edges: state.dependencies.filter(edge => ids.has(edge.fromTaskPageId) && ids.has(edge.toTaskPageId)),
          nextCursor: start + selected.length < pages.length ? selected.at(-1)?.id ?? null : null })
        if (args.view === 'progress') return json({ items: selected.map(page => taskSummary(page, state)), ...taskProgress(pages),
          nextCursor: start + selected.length < pages.length ? selected.at(-1)?.id ?? null : null })
        return json({ items: selected.map(page => taskSummary(page, state)), total: pages.length,
          nextCursor: start + selected.length < pages.length ? selected.at(-1)?.id ?? null : null })
      }
      return Promise.resolve(context.withReadObservation === undefined ? result() : context.withReadObservation(result))
    },
    async taskApply(args, signal) {
      signal.throwIfAborted()
      if (args.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'the tool belongs to another space')
      const inputReferences = refs(args.relations?.inputRefs)
      const outputReferences = refs(args.relations?.outputRefs, true)
      const parentId = args.parentTaskId ?? args.primaryProjectId ?? args.projectIds?.[0] ?? null
      const outputDestination = (): string | null | undefined => {
        const targets = [...new Set(refs(args.relations?.outputRefs, true).filter(ref => ref.destination).map(ref => ref.nodeId))]
        if (targets.length === 0) return args.task?.outputPageId
        const current = args.taskId === undefined ? undefined : meta(args.taskId)?.outputPageId
        const primary = args.task?.outputPageId ?? current ?? (targets.length === 1 ? targets[0] : undefined)
        if (args.task?.outputPageId === null || primary === undefined || !targets.includes(primary)) {
          throw new SpaceStateError('page/forbidden', 'output destinations require one explicit matching primary outputPageId; existing destinations cannot be silently replaced')
        }
        if (current != null && current !== primary) {
          throw new SpaceStateError('page/forbidden', 'the declared output destinations conflict with the existing primary outputPageId')
        }
        return primary
      }
      const validate = (): void => {
        signal.throwIfAborted()
        if (args.action === 'create') context.assertDestination(spaceId, parentId)
        if (args.parentTaskId !== undefined) {
          authorize(args.parentTaskId, 'write')
          context.assertDestination(spaceId, args.parentTaskId)
        }
        if (args.action !== 'create' && args.taskId === undefined) throw new SpaceStateError('page/not-found', 'a task id is required')
        if (args.action !== 'create' && args.taskId !== undefined) authorize(args.taskId, 'write')
        const state = snapshot()
        for (const principalId of args.task?.collaboratorIds ?? []) {
          if (!state.members.some(item => item.principalId === principalId && item.status === 'active')) {
            throw new SpaceStateError('page/forbidden', 'task collaborators must be active members of this space')
          }
          const agent = state.agents.find(item => item.id === principalId)
          if (agent !== undefined && !canRead(agent.pageId)) throw new SpaceStateError('page/forbidden', 'the task collaborator is outside the current scope')
        }
        if (args.task?.outputPageId != null) {
          context.assertWrite?.(args.task.outputPageId)
          registry.assertWorkSetPage(workSetId, args.task.outputPageId, 'write')
        }
        for (const projectId of args.projectIds ?? []) registry.assertWorkSetPage(workSetId, projectId, 'read')
        if (args.relations?.dependencies !== undefined && args.relations.dependencyTaskIds !== undefined) {
          throw new SpaceStateError('page/forbidden', 'use dependencies or legacy dependencyTaskIds, not both')
        }
        const dependencies = args.relations?.dependencies
        if (dependencies !== undefined && new Set(dependencies.map(item => item.taskId)).size !== dependencies.length) {
          throw new SpaceStateError('page/forbidden', 'each prerequisite task must occur once')
        }
        for (const id of [...(args.relations?.dependencyTaskIds ?? []), ...(args.relations?.dependencies ?? []).map(item => item.taskId)]) authorize(id, 'read')
        refs(args.relations?.inputRefs)
        outputDestination()
      }
      return command('task.apply', args, validate, async () => {
        if (args.action !== 'create' && args.taskId !== undefined) checkRevision(args.taskId, args.expectedRevision)
        let taskId = args.taskId
        if (args.action === 'create') {
          if (args.task?.title === undefined || args.task.title.trim() === '') throw new SpaceStateError('forbidden', 'task creation requires a title')
          taskId = (await registry.createPage({ spaceId, actorId, requestId: `native-task:${args.requestId}`, title: args.task.title,
            kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '', parentId }, () => { context.assertDestination(spaceId, parentId) })).page.id
        }
        if (taskId === undefined) throw new SpaceStateError('page/not-found', 'a task id is required')
        const page = registry.getPage(taskId)
        if (page === undefined) throw new SpaceStateError('page/not-found', 'the task is unavailable')
        if (args.action === 'update' || args.action === 'create') {
          const task = args.task
          if (task !== undefined || args.parentTaskId !== undefined) {
            const outputPageId = outputDestination()
            const changes = { ...(task?.title === undefined ? {} : { title: task.title }),
              ...(task?.dueAt === undefined ? {} : { dueAt: task.dueAt }), ...(task?.weight === undefined ? {} : { weight: task.weight }),
              ...(args.parentTaskId === undefined ? {} : { parentId: args.parentTaskId }) }
            if (Object.keys(changes).length > 0) await registry.updatePage(taskId, changes, undefined, undefined,
              { expectedStateRevision: pageMutationRevision(page), authorize: () => {
                authorize(taskId, 'write')
                if (args.parentTaskId !== undefined) context.assertDestination(spaceId, args.parentTaskId)
              } })
            await registry.saveTask(taskId, meta(taskId)?.revision ?? 1, {
              ...(task?.objective === undefined ? {} : { objective: task.objective }),
              ...(task?.acceptanceCriteria === undefined ? {} : { acceptanceCriteria: task.acceptanceCriteria.join('\n') }),
              ...(task?.expectedOutputs === undefined ? {} : { expectedOutputs: task.expectedOutputs }),
              ...(task?.collaboratorIds === undefined ? {} : { collaboratorIds: task.collaboratorIds }),
              ...(task?.priority === undefined ? {} : { priority: task.priority }),
              ...(task?.budget === undefined ? {} : { budget: task.budget }),
              ...(outputPageId === undefined ? {} : { outputPageId }),
            }, () => { validate(); authorize(taskId, 'write') })
          }
        }
        if (args.action === 'assign' || args.assignee !== undefined) {
          const principalId = args.assignee?.principalId ?? null
          const state = snapshot()
          const agent = principalId === null ? undefined : state.agents.find(item => item.id === principalId)
          if (principalId !== null && !state.members.some(item => item.principalId === principalId && item.status === 'active')) {
            throw new SpaceStateError('page/forbidden', 'the assignee must be an active member of this space')
          }
          if (agent !== undefined && (!agent.mayOwnTasks || agent.status !== 'active' || !canRead(agent.pageId))) {
            throw new SpaceStateError('page/forbidden', 'the selected agent cannot own this task')
          }
          const current = registry.getPage(taskId)
          if (current === undefined) throw new SpaceStateError('page/not-found', 'the task is unavailable')
          await registry.updatePage(taskId, { assigneeAgentId: agent?.id ?? null }, undefined, undefined,
            { expectedStateRevision: pageMutationRevision(current), authorize: () => { authorize(taskId, 'write') } })
          await registry.saveTask(taskId, meta(taskId)?.revision ?? 1, { ownerPrincipalId: principalId },
            () => { authorize(taskId, 'write') })
        }
        if (args.projectIds !== undefined || args.primaryProjectId !== undefined
          || args.relations?.dependencyTaskIds !== undefined || args.relations?.dependencies !== undefined) {
          await registry.relateTask({ taskPageId: taskId, actorId, requestId: `native-relations:${args.requestId}`,
            expectedRevision: registry.taskRelations(taskId, actorId).revision,
            ...(args.projectIds === undefined ? {} : { projectIds: args.projectIds }),
            ...(args.primaryProjectId === undefined ? {} : { primaryProjectId: args.primaryProjectId }),
            ...(args.relations?.dependencyTaskIds === undefined ? {} : { dependencyTaskIds: args.relations.dependencyTaskIds }),
            ...(args.relations?.dependencies === undefined ? {} : { dependencies: args.relations.dependencies }) },
          () => { authorize(taskId, 'write') })
        }
        if (args.relations?.inputRefs !== undefined) await saveRefs(taskId, inputReferences, 'input')
        if (args.relations?.outputRefs !== undefined) {
          const outputPageId = outputDestination()
          if (outputPageId !== undefined && (args.action === 'relate' || args.action === 'assign' || args.task === undefined)) {
            await registry.saveTask(taskId, meta(taskId)?.revision ?? 1, { outputPageId }, () => { validate(); authorize(taskId, 'write') })
          }
          await saveRefs(taskId, outputReferences, 'output')
        }
        const updated = registry.getPage(taskId)
        if (updated === undefined) throw new SpaceStateError('page/not-found', 'the task is unavailable')
        return json(taskView(updated))
      }, async () => {
        if (args.task?.title !== undefined && (args.task.title.trim() === '' || args.task.title.length > 300)) {
          throw new SpaceStateError('forbidden', 'a task title must contain 1 to 300 characters')
        }
        if (args.task?.budget != null && (args.task.budget.currency.trim() === ''
          || !Number.isFinite(args.task.budget.amount) || args.task.budget.amount < 0)) {
          throw new SpaceStateError('forbidden', 'task budget requires a currency and a finite nonnegative amount')
        }
        if (args.task?.priority != null && !Number.isSafeInteger(args.task.priority)) {
          throw new SpaceStateError('forbidden', 'task priority must be a safe integer or null')
        }
        if (args.action === 'assign' && args.assignee === undefined) throw new SpaceStateError('forbidden', 'assign requires an assignee or null')
        if (args.assignee != null) {
          const state = snapshot()
          const principalId = args.assignee.principalId
          if (!state.members.some(item => item.principalId === principalId && item.status === 'active')) {
            throw new SpaceStateError('page/forbidden', 'the assignee must be an active member of this space')
          }
          const agent = state.agents.find(item => item.id === principalId)
          if (agent !== undefined && (!agent.mayOwnTasks || agent.status !== 'active' || !canRead(agent.pageId))) {
            throw new SpaceStateError('page/forbidden', 'the selected agent cannot own this task')
          }
        }
        if (args.parentTaskId !== undefined && args.taskId !== undefined) {
          let cursor: string | null = args.parentTaskId
          const seen = new Set<string>()
          while (cursor !== null && !seen.has(cursor)) {
            if (cursor === args.taskId) throw new SpaceStateError('page/cycle', 'task parenting must form an acyclic tree')
            seen.add(cursor)
            cursor = registry.getPage(cursor)?.parentId ?? null
          }
        }
        if (args.action === 'create' && (args.task?.title?.trim() ?? '') === '') {
          throw new SpaceStateError('forbidden', 'task creation requires a title')
        }
        if (args.action !== 'create' && args.taskId !== undefined) {
          checkRevision(args.taskId, args.expectedRevision)
          if (args.projectIds !== undefined || args.primaryProjectId !== undefined
          || args.relations?.dependencyTaskIds !== undefined || args.relations?.dependencies !== undefined) {
            registry.validateTaskRelations({ taskPageId: args.taskId, actorId, requestId: `native-relations:${args.requestId}`,
              expectedRevision: registry.taskRelations(args.taskId, actorId).revision,
              ...(args.projectIds === undefined ? {} : { projectIds: args.projectIds }),
              ...(args.primaryProjectId === undefined ? {} : { primaryProjectId: args.primaryProjectId }),
              ...(args.relations?.dependencyTaskIds === undefined ? {} : { dependencyTaskIds: args.relations.dependencyTaskIds }),
              ...(args.relations?.dependencies === undefined ? {} : { dependencies: args.relations.dependencies }) })
          }
        }
        const verify = context.verifyDataEvidence
        if (verify !== undefined) {
          for (const reference of [...inputReferences, ...outputReferences.filter(reference => !reference.destination)]) {
            await verify({ target: { sourceKind: 'space', scopeId: spaceId, objectId: reference.nodeId },
              selection: { mode: 'pinned', versionId: reference.revisionId },
              ...(reference.anchor === null ? {} : { anchor: { kind: 'block', value: reference.anchor } }) })
          }
          validate()
        }
      })
    },
    async taskPlan(args, signal) {
      signal.throwIfAborted()
      authorize(args.taskId, 'write')
      return json(await registry.applyPlan({ ownerPageId: args.taskId, actorId, requestId: args.requestId,
        expectedRevision: args.expectedRevision, action: args.action,
        ...(args.plan === undefined ? {} : { plan: structuredPlan.parse(args.plan) }) }, () => { authorize(args.taskId, 'write') }))
    },
    async taskTransition(args, signal) {
      const access = args.transition === 'start' || args.transition === 'request_review' ? 'read' : 'write'
      const validate = (): void => { signal.throwIfAborted(); authorize(args.taskId, access) }
      return command('task.transition', args, validate, async () => {
        checkRevision(args.taskId, args.expectedRevision, access)
        const page = authorize(args.taskId, access)
        const runs = snapshot().runs.filter(item => item.taskPageId === page.id && item.endedAt === null)
        switch (args.transition) {
          case 'cancel':
            if (runs.length > 0) throw new SpaceStateError('task/active-run', 'cancel the native attempt before canceling its task')
            await registry.cancelTask(page.id, args.reason ?? 'Canceled by the task authorizer', actorId, validate)
            break
          case 'reopen': await registry.reopenTask(page.id, args.reason ?? 'Reopened by the task authorizer', actorId, validate); break
          case 'start':
            if (page.assigneeAgentId !== null) throw new SpaceStateError('forbidden', 'start an AI task through explicit agent dispatch')
            await registry.advanceHumanTask({ pageId: page.id, actorId, action: 'start' }, validate)
            break
          case 'request_review':
            if (page.assigneeAgentId !== null || runs.length > 0) {
              const run = ownAttempt(page.id)
              await context.submitCurrentAttempt?.(run.id, args.reason ?? '', { expectedRevision: run.revision,
                authorize: () => { authorize(page.id, 'read'); ownAttempt(page.id) } })
              const submitted = registry.getRun(run.id)
              const submittedPage = registry.getPage(page.id)
              registry.assertPageAction(page.id, actorId, 'read')
              if (submitted.phase !== 'submitted' || submittedPage?.status !== 'review') {
                throw new SpaceStateError('illegal-transition', 'the runtime did not persist the attempt submission')
              }
              return json({ taskId: page.id, status: 'awaiting_review', reviewId: run.id, revision: revision(submittedPage) })
            } else await registry.advanceHumanTask({ pageId: page.id, actorId, action: 'submit', note: args.reason ?? '' }, validate)
            break
          case 'ready': case 'block': case 'pause': case 'resume': {
            const target = args.transition === 'ready' ? 'queued' : args.transition === 'block' ? 'waiting'
              : args.transition === 'pause' ? 'paused' : 'running'
            if (runs.length > 0) throw new SpaceStateError('task/active-run', 'control the native attempt before changing its task state')
            if (transitionTask(page.status ?? 'draft', target, false) !== 'ok') throw new SpaceStateError('illegal-transition', 'this task transition is unavailable')
            await registry.transitionTask(page.id, target, actorId, { expectedStateRevision: pageMutationRevision(page),
              authorize: () => { checkRevision(args.taskId, args.expectedRevision) } })
            break
          }
          default: return assertNever(args.transition)
        }
        return json(taskView(authorize(page.id, 'read')))
      }, () => {
        checkRevision(args.taskId, args.expectedRevision, access)
        const page = authorize(args.taskId, access)
        const runs = snapshot().runs.filter(item => item.taskPageId === page.id && item.endedAt === null)
        if (runs.length > 0 && args.transition !== 'request_review') {
          throw new SpaceStateError('task/active-run', 'control the native attempt before changing its task state')
        }
        switch (args.transition) {
          case 'start':
          case 'request_review': {
            const action = args.transition === 'start' ? 'start' : 'submit'
            if (action === 'submit' && runs.length > 0) {
              const run = ownAttempt(page.id)
              if (run.phase === 'starting' || transitionTask(page.status ?? 'draft', 'review', false) !== 'ok') {
                throw new SpaceStateError('illegal-transition', 'resume the current attempt before requesting review')
              }
              if ((args.reason?.trim() ?? '') === '') throw new SpaceStateError('forbidden', 'review submission requires an evidence note')
              break
            }
            if (!registry.humanTaskActions(page.id, actorId).includes(action)) {
              throw new SpaceStateError('page/forbidden', 'the assigned person cannot perform that manual task action')
            }
            if (action === 'submit' && (args.reason?.trim() ?? '') === '') throw new SpaceStateError('forbidden', 'review submission requires an evidence note')
            break
          }
          case 'reopen':
            if (page.status !== 'done' && page.status !== 'cancelled') {
              throw new SpaceStateError('illegal-transition', 'only a completed or canceled task can reopen')
            }
            break
          case 'cancel':
            if (transitionTask(page.status ?? 'draft', 'cancelled', false) !== 'ok') throw new SpaceStateError('illegal-transition', 'this task cannot be canceled')
            break
          case 'ready': case 'block': case 'pause': case 'resume': {
            const target = args.transition === 'ready' ? 'queued' : args.transition === 'block' ? 'waiting'
              : args.transition === 'pause' ? 'paused' : 'running'
            if (transitionTask(page.status ?? 'draft', target, false) !== 'ok') throw new SpaceStateError('illegal-transition', 'this task transition is unavailable')
            break
          }
          default: return assertNever(args.transition)
        }
      })
    },
    async reviewDecide(args, signal) {
      if (context.reviewDecision !== undefined) return context.reviewDecision(args, signal)
      const state = snapshot()
      const run = state.runs.find(item => item.id === args.reviewId)
      const taskId = run?.taskPageId ?? (args.reviewId.startsWith('human:') ? args.reviewId.slice(6) : args.reviewId)
      const candidate = run === undefined ? undefined : registry.getTaskEvidenceCandidate(taskId, actorId)
      const validate = (): void => {
        signal.throwIfAborted()
        authorize(taskId, 'write')
        if (context.reviewAuthority === 'none') throw new SpaceStateError('page/forbidden', 'this execution has no independent review authority')
        const agreement = meta(taskId)
        if (context.executingAgentId !== null && (run?.ownerPrincipalId === context.executingAgentId
          || registry.getPage(taskId)?.assigneeAgentId === context.executingAgentId)) throw new SpaceStateError('self-accept', 'an executing agent cannot review its own task')
        if (agreement?.ownerPrincipalId === actorId) throw new SpaceStateError('self-accept', 'the task owner cannot independently review their own work')
        if (context.reviewAuthority === 'authorized-agent' && agreement?.acceptanceRuleId == null) {
          throw new SpaceStateError('page/forbidden', 'an agent reviewer requires a task-authorized acceptance rule')
        }
        if (context.reviewAuthority === 'human' && actorId !== 'owner') {
          const principal = registry.getPrincipal(actorId)
          if (principal?.kind !== 'account' && principal?.kind !== 'local-user') throw new SpaceStateError('page/forbidden', 'human review requires a human principal')
        }
      }
      return command('review.decide', args, validate, async () => {
        checkRevision(taskId, args.expectedRevision)
        const page = authorize(taskId, 'write')
        if (page.status !== 'review') throw new SpaceStateError('illegal-transition', 'the task is not awaiting review')
        if ((args.comment?.trim() ?? '') === '') throw new SpaceStateError('forbidden', 'a review decision requires an evidence-based comment')
        if (args.decision === 'approve') {
          if (run !== undefined) await registry.acceptRun(run.id, actorId, args.comment ?? '',
            context.reviewAuthority === 'authorized-agent' ? meta(taskId)?.acceptanceRuleId ?? null : null,
            { expectedRevision: run.revision,
              ...(candidate === undefined ? {} : { candidateId: candidate.id, reviewInputPins: candidate.inputPins.map(pin =>
                ({ pageId: pin.pageId, revisionId: pin.revisionId })) }), authorize: validate })
          else await registry.advanceHumanTask({ pageId: taskId, actorId, action: 'accept', note: args.comment ?? '' }, validate)
        } else await registry.reworkTask(taskId, actorId, validate)
        return json({ decision: args.decision, task: taskView(authorize(taskId, 'read')) })
      }, () => {
        checkRevision(taskId, args.expectedRevision)
        if (authorize(taskId, 'write').status !== 'review') throw new SpaceStateError('illegal-transition', 'the task is not awaiting review')
        if ((args.comment?.trim() ?? '') === '') throw new SpaceStateError('forbidden', 'a review decision requires an evidence-based comment')
      })
    },
  }
}
