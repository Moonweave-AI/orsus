/** Native attempt dispatch, observation, control, and candidate artifacts. @module dsh-cantilune-tools/agency */

import SpaceRegistry, { SpaceStateError, pageMutationRevision, type TaskEvidenceInputBinding, type VerificationAttemptId } from '@moonweaveai/cantilune-space'
import type { AgentRecord, PageRecord, RunRecord, WorkSetRecord, RunExecutionResource,
  RunWritePreconditions, StructuredProseBlock } from '@moonweaveai/cantilune-space/types'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/cantilune-util-values'
import type { DataReference } from '@moonweaveai/cantilune-data-tree'
import type { CantiluneArguments, CantiluneExecution } from './types.ts'
import { nativeTaskRevision } from './work.ts'

type Run = RunRecord & { id: string }
type Started = { run: Run; workSet: WorkSetRecord & { id: string } }
type InputPin = RunRecord['inputPins'][number]

/** Host launch values selected from the current task agreement and authorized member profile. */
export interface NativeAgencyExecution {
  readonly mode: 'spawn' | 'fork'
  readonly agentId: string
  readonly taskPageId: string
  readonly instruction: string
  readonly modelId: string
  readonly toolPreset: string
  readonly workspaceId: string | null
  readonly maxTokens: number | null
}

/** Trusted execution capabilities for one authenticated conversation and current work set. */
export interface NativeAgencyContext {
  readonly registry: SpaceRegistry
  readonly spaceId: string
  readonly actorId: string
  readonly workSetId: string
  readonly executingAgentId: string | null
  /** Project orchestration's contextual page, separate from model-selected source inputs. */
  readonly projectContextPageId?: string
  /** Trusted declared-prerequisite artifact selections; other input revisions remain fixed evidence. */
  readonly inputBindings?: readonly TaskEvidenceInputBinding[]
  /** Controller-owned bounded verification admission; never supplied by model arguments. */
  readonly verificationAttemptId?: VerificationAttemptId
  readonly assertRead: (pageId: string, revisionId?: string) => void
  readonly assertWrite: (pageId: string) => void
  /** Composed Hosts recheck exact task evidence through the unified resolver; omission retains page-ledger-only embeddings. */
  readonly verifyDataEvidence?: (reference: DataReference) => Promise<void>
  /** Attach a real Session and activate the held run before resolving. */
  readonly dispatch: (started: Started, execution: NativeAgencyExecution, existingSessionId: string | null) => Promise<void>
  readonly message: (sessionId: string, text: string) => Promise<void>
  readonly cancel: (sessionId: string) => Promise<void>
  readonly resume?: (sessionId: string, preconditions: RunWritePreconditions) => Promise<void>
  /** Read bounded bytes from this attempt's own Session directory under its current filesystem permissions. */
  readonly readArtifactFile?: (run: Run, path: string, signal: AbortSignal) => Promise<{
    readonly fileName: string
    readonly mediaType: string
    readonly bytes: Uint8Array
    readonly byteLimit: number
  }>
  readonly runtimeEvents?: (run: Run, page: { readonly offset: number; readonly limit: number; readonly signal: AbortSignal }) =>
  Promise<{ readonly items: readonly JsonValue[]; readonly total: number }>
}

/** An unavailable runtime operation or unsupported execution limit. */
export class NativeAgencyError extends Error {
  /** @param code - stable machine-readable failure. @param message - actionable explanation. */
  constructor(readonly code: 'agency/unsupported' | 'agency/runtime-unavailable', message: string) {
    super(message)
    this.name = 'NativeAgencyError'
  }
}

type AgencyExecution = Pick<CantiluneExecution, 'agentDispatch' | 'agentObserve' | 'agentControl' | 'artifactSubmit'>
function json(value: unknown): JsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new Error('native agency result is not lossless JSON')
  return result as JsonValue
}
function findBlock(blocks: readonly StructuredProseBlock[], blockId: string): StructuredProseBlock | undefined {
  for (const block of blocks) {
    if (block.id === blockId) return block
    if ((block.type === 'callout' || block.type === 'toggle') && block.children !== undefined) {
      const nested = findBlock(block.children, blockId)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/**
 * Construct native agency operations with fixed authorizer, executing member, and live work-set authority.
 * Runtime acknowledgments never imply task acceptance; uncertain side effects retain unresolved durable receipts.
 * @param context - trusted ledger access and actual host runtime operations.
 * @returns four callbacks accepted by the semantic tool installer.
 */
export function createNativeAgencyExecution(context: NativeAgencyContext): AgencyExecution {
  const { registry, spaceId, actorId, workSetId } = context
  const assertDispatchAllowed = (): void => {
    if (context.executingAgentId !== null && registry.getSpace(spaceId)?.settings.agentMayStartRuns !== true) {
      throw new SpaceStateError('page/forbidden', 'this space does not allow Agent-started execution attempts')
    }
  }
  const task = (taskId: string, write: boolean): PageRecord & { id: string } => {
    if (write) context.assertWrite(taskId)
    else context.assertRead(taskId)
    registry.assertPageAction(taskId, actorId, write ? 'write' : 'read')
    registry.assertWorkSetPage(workSetId, taskId, write ? 'write' : 'read')
    const page = registry.getPage(taskId)
    if (page?.spaceId !== spaceId || page.kind !== 'task' || page.lifecycle !== 'active') {
      throw new SpaceStateError('page/forbidden', 'the active task is unavailable in this execution scope')
    }
    return page
  }
  const member = (agentId: string): AgentRecord & { id: string } => {
    const agent = registry.getAgent(agentId)
    if (agent?.spaceId !== spaceId || agent.status !== 'active' || !agent.mayOwnTasks) {
      throw new SpaceStateError('page/forbidden', 'select an active task-owning Agent in this space')
    }
    registry.assertPageAction(agent.pageId, actorId, 'read')
    if (context.executingAgentId !== agentId) {
      context.assertRead(agent.pageId)
      registry.assertWorkSetPage(workSetId, agent.pageId, 'read')
    }
    if (context.executingAgentId !== null && context.executingAgentId !== agentId) {
      registry.assertCollaborator(context.executingAgentId, agentId, actorId)
    }
    return agent
  }
  const attempt = (attemptId: string, write: boolean): Run => {
    const run = registry.getRun(attemptId)
    if (run.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'the attempt belongs to another space')
    task(run.taskPageId, write)
    if (write) {
      if (registry.getRunWorkSet(run.id).authorizedBy !== actorId) {
        throw new SpaceStateError('page/forbidden', 'only this attempt authorizer may control its private runtime')
      }
      member(run.ownerPrincipalId)
    }
    return run
  }
  const readable = (pageId: string, revisionId?: string): boolean => {
    try { context.assertRead(pageId, revisionId); registry.assertWorkSetPage(workSetId, pageId, 'read'); return true } catch (error) {
      if (error instanceof SpaceStateError && (error.code === 'page/forbidden' || error.code === 'page/not-found')) return false
      throw error
    }
  }
  const summary = (run: Run) => {
    const state = registry.snapshot(spaceId, actorId)
    const meta = state.taskMeta.find(item => item.pageId === run.taskPageId)
    const acceptance = registry.getAcceptanceDecision(run.id)
    return { attemptId: run.id, taskId: run.taskPageId, attempt: run.attempt, revision: run.revision,
      phase: run.phase, sessionId: registry.getRunWorkSet(run.id).authorizedBy === actorId ? run.sessionId : null,
      agentId: run.ownerPrincipalId, startedAt: run.startedAt, endedAt: run.endedAt, stageLabel: run.stageLabel,
      failure: run.failure, executionResource: run.executionResource !== null && readable(run.executionResource.projectId)
        && (run.executionResource.resourceRef?.type !== 'page' || readable(run.executionResource.resourceRef.objectId))
        ? run.executionResource : null,
      inputPins: run.inputPins.filter(pin => readable(pin.pageId, pin.revisionId)).slice(0, 100), inputCount: run.inputPins.length,
      artifacts: run.artifacts.filter(item => readable(item.pageId, item.revisionId)).slice(0, 100), artifactCount: run.artifacts.length,
      outputRevisionIds: run.outputRevisionIds.filter((revisionId) => {
        const revision = state.revisions.find(item => item.id === revisionId)
        return revision !== undefined && readable(revision.pageId, revisionId)
      }).slice(0, 100), outputCount: run.outputRevisionIds.length, submissionNote: run.submissionNote,
      taskAcceptance: { selectedRunId: meta?.acceptedRunId ?? null, selectedCandidateId: meta?.candidateId ?? null,
        workingCopy: meta?.workingCopy ?? null, historical: meta?.historicalAcceptance ?? null,
        current: meta?.currentAcceptance ?? null },
      acceptance: acceptance === undefined ? null : { ...acceptance,
        ...(acceptance.artifacts === undefined ? {} : {
          artifacts: acceptance.artifacts.filter(item => readable(item.pageId, item.revisionId)).slice(0, 100),
          artifactCount: acceptance.artifacts.length }),
        ...(acceptance.reviewedInputs === undefined ? {} : {
          reviewedInputs: acceptance.reviewedInputs.filter(item => readable(item.pageId, item.revisionId)).slice(0, 100),
          inputCount: acceptance.reviewedInputs.length }) } }
  }
  const command = (operation: string, args: { requestId: string }, authorize: () => void,
    execute: () => Promise<JsonValue>, precondition?: () => void | Promise<void>): Promise<JsonValue> => registry.runNativeCommand({
    spaceId, actorId, operation, requestId: args.requestId, input: json(args),
  }, (cached) => {
    authorize()
    if (cached !== null && typeof cached === 'object' && !Array.isArray(cached) && typeof cached['attemptId'] === 'string') {
      attempt(cached['attemptId'], false)
      const selections = [cached['inputPins'], cached['artifacts']]
      const acceptance = cached['acceptance']
      if (acceptance !== null && typeof acceptance === 'object' && !Array.isArray(acceptance)) {
        selections.push(acceptance['artifacts'], acceptance['reviewedInputs'])
      }
      for (const values of selections) {
        if (!Array.isArray(values)) continue
        for (const item of values) {
          if (item !== null && typeof item === 'object' && !Array.isArray(item) && typeof item['pageId'] === 'string'
            && typeof item['revisionId'] === 'string') context.assertRead(item['pageId'], item['revisionId'])
        }
      }
      const resource = cached['executionResource']
      if (resource !== null && typeof resource === 'object' && !Array.isArray(resource) && typeof resource['projectId'] === 'string') {
        context.assertRead(resource['projectId'])
        const ref = resource['resourceRef']
        if (ref !== null && typeof ref === 'object' && !Array.isArray(ref) && ref['type'] === 'page' && typeof ref['objectId'] === 'string') {
          context.assertRead(ref['objectId'])
        }
      }
    }
  }, execute, precondition)
  const binding = (taskId: string, bindingId: string): RunExecutionResource => {
    const matches: RunExecutionResource[] = []
    for (const projectId of registry.taskRelations(taskId, actorId).projectIds) {
      if (!readable(projectId)) continue
      const project = registry.projectOverview(projectId, actorId)
      if (project.status !== 'active') continue
      if (bindingId === projectId) return { bindingId, projectId, mountId: null, workspaceId: null, resourceRef: null }
      const resource = project.resourceRefs.find(item => item.id === bindingId)
      if (resource === undefined) continue
      const resourceRef = { type: resource.type, objectId: resource.objectId, version: resource.version }
      if (resource.type === 'mount') {
        const mount = registry.authorizeProject(spaceId, resource.objectId, actorId)
        matches.push({ bindingId, projectId, mountId: mount.id, workspaceId: mount.directoryWorkspaceId, resourceRef })
      } else {
        if (resource.type === 'page') context.assertRead(resource.objectId)
        matches.push({ bindingId, projectId, mountId: null, workspaceId: null, resourceRef })
      }
    }
    if (matches.length !== 1) throw new SpaceStateError('page/forbidden', 'select one unambiguous authorized binding on an associated project')
    const selected = matches[0]
    if (selected === undefined) throw new SpaceStateError('page/forbidden', 'the execution binding is unavailable')
    return selected
  }
  const inputs = (refs: CantiluneArguments<'agentDispatch'>['inputRefs']) => {
    const selected = new Map<string, InputPin>()
    for (const ref of refs) {
      if (ref.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'execution inputs must belong to this space')
      registry.assertWorkSetPage(workSetId, ref.nodeId, 'read')
      const delegated = registry.resolveWorkSetRevision(workSetId, ref.nodeId)
      const revisionId = ref.revision ?? delegated?.id
      if (revisionId === undefined) throw new SpaceStateError('page/forbidden', 'the selected execution input is unavailable')
      context.assertRead(ref.nodeId, revisionId)
      const revision = registry.resolveWorkSetRevision(workSetId, ref.nodeId, revisionId)
      if (revision === undefined) throw new SpaceStateError('page/forbidden', 'the exact input revision is unavailable')
      const block = ref.blockId === undefined ? undefined : findBlock(revision.blocks, ref.blockId)
      if (ref.blockId !== undefined && block === undefined) {
        throw new SpaceStateError('page/not-found', 'the selected input block is absent from that revision')
      }
      const anchor = block === undefined ? null : { start: 0, end: 'text' in block ? block.text.length : 0,
        unit: 'block', blockId: block.id }
      const key = `${ref.nodeId}\0${revisionId}`
      const previous = selected.get(key)
      if (previous !== undefined && JSON.stringify(previous.anchor) !== JSON.stringify(anchor)) {
        throw new SpaceStateError('page/revision-conflict', 'one input revision cannot select different blocks')
      }
      selected.set(key, { pageId: ref.nodeId, revisionId, anchor })
    }
    return [...selected.values()]
  }
  const verifyPins = async (pins: readonly InputPin[]): Promise<void> => {
    const verify = context.verifyDataEvidence
    if (verify === undefined) return
    for (const pin of pins) await verify({ target: { sourceKind: 'space', scopeId: spaceId, objectId: pin.pageId },
      selection: { mode: 'pinned', versionId: pin.revisionId },
      ...(pin.anchor?.blockId === undefined ? {} : { anchor: { kind: 'block', value: pin.anchor.blockId } }) })
  }
  const agreement = (taskId: string) => {
    const meta = registry.snapshot(spaceId, actorId).taskMeta.find(item => item.pageId === taskId)
    if (meta === undefined || meta.objective.trim() === '') throw new SpaceStateError('forbidden', 'dispatch requires a task objective')
    return meta
  }
  const retainPins = async (taskId: string, runId: string, pins: readonly InputPin[], kind: 'input' | 'output', authorize: () => void): Promise<void> => {
    if (pins.length === 0) return
    const check = (): void => {
      authorize()
      task(taskId, true)
      for (const pin of pins) {
        context.assertRead(pin.pageId, pin.revisionId)
        if (registry.resolveWorkSetRevision(workSetId, pin.pageId, pin.revisionId) === undefined) {
          throw new SpaceStateError('page/forbidden', 'the referenced revision is outside the current execution scope')
        }
      }
    }
    check()
    await registry.writeReferences({ fromPageId: taskId, fromSpaceId: spaceId, kind, actorId, mode: 'retain',
      owner: { kind: 'run', runId, taskId, role: kind === 'input' ? 'input' : 'artifact' },
      references: pins.map(pin => ({ toPageId: pin.pageId, toSpaceId: spaceId, pin: pin.revisionId,
        anchor: pin.anchor?.blockId ?? null, anchorKind: pin.anchor?.blockId === undefined ? null : 'block' as const })) },
    { expectedStateRevision: pageMutationRevision(task(taskId, true)), authorize: check })
  }
  const launch = async (taskId: string, agentId: string, resource: RunExecutionResource,
    pins: readonly InputPin[], maxTokens: number | null, authorize: () => void,
    existingSessionId: string | null = null,
    inputBindings: readonly TaskEvidenceInputBinding[] | undefined = context.inputBindings, mode: 'spawn' | 'fork' = 'spawn'): Promise<JsonValue> => {
    authorize()
    const page = task(taskId, true)
    const agent = member(agentId)
    const meta = agreement(taskId)
    const outputPageIds = registry.taskOutputPageIds(taskId, actorId)
    const taskPlan = registry.structuredPlan(taskId, actorId)
    context.assertRead(resource.projectId)
    const plan = taskPlan.activeVersion === null ? registry.structuredPlan(resource.projectId, actorId) : taskPlan
    const activePlan = plan.versions.find(item => item.version === plan.activeVersion)
    const currentAuthority = (): void => {
      authorize()
      assertDispatchAllowed()
      const currentPage = task(taskId, true)
      const currentMember = member(agentId)
      const currentMeta = agreement(taskId)
      if (currentPage.assigneeAgentId !== agentId || (currentMeta.ownerPrincipalId !== null && currentMeta.ownerPrincipalId !== agentId)) {
        throw new SpaceStateError('page/forbidden', 'assign the selected Agent to this task before dispatch')
      }
      if (currentMeta.revision !== meta.revision || registry.structuredPlan(taskId, actorId).revision !== taskPlan.revision
        || registry.structuredPlan(plan.ownerPageId, actorId).revision !== plan.revision
        || currentMember.instructionsRevision !== agent.instructionsRevision || currentMember.modelId !== agent.modelId
        || currentMember.toolPreset !== agent.toolPreset) {
        throw new SpaceStateError('page/revision-conflict', 'the task agreement, plan, or Agent configuration changed before launch')
      }
      const currentOutputs = registry.taskOutputPageIds(taskId, actorId)
      if (JSON.stringify(currentOutputs.toSorted()) !== JSON.stringify(outputPageIds.toSorted())) {
        throw new SpaceStateError('page/revision-conflict', 'the declared output destinations changed before launch')
      }
      for (const pageId of currentOutputs) {
        context.assertWrite(pageId)
        registry.assertWorkSetPage(workSetId, pageId, 'write')
      }
      const currentBinding = binding(taskId, resource.bindingId)
      if (JSON.stringify(currentBinding) !== JSON.stringify(resource)) {
        throw new SpaceStateError('page/revision-conflict', 'the selected execution binding changed before launch')
      }
      for (const pin of pins) context.assertRead(pin.pageId, pin.revisionId)
      if (existingSessionId !== null) registry.assertTaskSession(existingSessionId, agentId, actorId)
    }
    currentAuthority()
    if (page.assigneeAgentId !== agentId || (meta.ownerPrincipalId !== null && meta.ownerPrincipalId !== agentId)) {
      throw new SpaceStateError('page/forbidden', 'assign the selected Agent to this task before dispatch')
    }
    const instruction = JSON.stringify({ spaceId, projectId: resource.projectId, taskPageId: taskId,
      ...(meta.verificationCaseId == null ? {} : { verificationCaseId: meta.verificationCaseId }),
      executionResource: resource, inputPins: pins, outputPageId: meta.outputPageId, outputPageIds,
      ...(inputBindings === undefined ? {} : { inputBindings, evidenceVersionPolicy:
        'Input pins retain exact source revisions. Task-output bindings identify the selected accepted upstream versions; older producer inputs remain historical comparison evidence. Writable output pages have separate current working versions. Read explicit revision IDs when comparing original inputs, selected upstream evidence, and working output; never assume a pinned revision is the working head.' }),
      objective: meta.objective, reopenReason: meta.reopenReason,
      acceptanceCriteria: meta.acceptanceCriteria, expectedOutputs: meta.expectedOutputs, failedChecks: meta.failedChecks,
      formalPlanSource: activePlan === undefined ? null : { ownerPageId: plan.ownerPageId, level: plan.level, revision: plan.revision },
      formalPlanVersion: plan.activeVersion, formalPlan: activePlan?.plan ?? null })
    const started = await registry.startRun({ taskPageId: taskId, ownerPrincipalId: agentId, actorId,
      readablePageIds: [...new Set([taskId, ...pins.map(pin => pin.pageId)])], inputRevisionIds: pins,
      ...(inputBindings === undefined ? {} : { inputBindings }),
      ...(context.projectContextPageId === undefined ? {} : { projectContextPageId: context.projectContextPageId }),
      ...(context.verificationAttemptId === undefined ? {} : { verificationAttemptId: context.verificationAttemptId }),
      pinRanges: pins.flatMap(pin => pin.anchor === null ? [] : [{ pageId: pin.pageId, start: pin.anchor.start,
        end: pin.anchor.end, unit: pin.anchor.unit, expectedRevisionId: pin.revisionId,
        ...(pin.anchor.blockId === undefined ? {} : { blockId: pin.anchor.blockId }) }]),
      writablePageIds: [taskId, ...outputPageIds], spaceReadable: false, spaceWritable: false, toolPreset: agent.toolPreset,
      instruction, maxTokens, executionResource: resource, sessionId: existingSessionId, hold: true }, currentAuthority)
    await retainPins(taskId, started.run.id, pins, 'input', authorize)
    await context.dispatch(started, { agentId, taskPageId: taskId, instruction, modelId: agent.modelId,
      toolPreset: agent.toolPreset, workspaceId: resource.workspaceId, maxTokens, mode }, existingSessionId)
    const actual = attempt(started.run.id, false)
    if (actual.sessionId === null || actual.phase === 'starting') {
      throw new NativeAgencyError('agency/runtime-unavailable', 'the host did not attach and activate an actual execution Session')
    }
    return json(summary(actual))
  }
  const checkRevision = (run: Run, expected: number): void => {
    if (run.revision !== expected) throw new SpaceStateError('page/revision-conflict', `run revision changed; current revision is ${run.revision}`)
  }
  const window = (cursor: string | undefined, limit: number | undefined) => {
    const offset = cursor === undefined ? 0 : Number(cursor)
    if (!Number.isSafeInteger(offset) || offset < 0) throw new SpaceStateError('forbidden', 'cursor must be a nonnegative item offset')
    return { offset, limit: limit ?? 50 }
  }
  return {
    async agentDispatch(args, signal) {
      const pins = inputs(args.inputRefs)
      const authorize = (): void => {
        signal.throwIfAborted(); assertDispatchAllowed(); task(args.taskId, true); member(args.agentProfile)
      }
      return command('agency.dispatch', args, authorize, () => launch(args.taskId, args.agentProfile,
        binding(args.taskId, args.projectBindingId), pins, args.limits?.maxTokens ?? null,
        authorize, args.sessionId ?? null, context.inputBindings, args.mode ?? 'spawn'), async () => {
        if (args.mode !== undefined && args.sessionId !== undefined) throw new SpaceStateError('forbidden', 'Choose a delegation mode or an existing Session, not both.')
        if (args.limits !== undefined && ('maxTurns' in args.limits || 'timeoutMs' in args.limits)) {
          throw new NativeAgencyError('agency/unsupported', 'this host supports maxTokens; maxTurns and timeoutMs are unavailable')
        }
        const page = task(args.taskId, true)
        if (page.status !== 'queued') throw new SpaceStateError('illegal-transition', 'dispatch requires a ready task')
        if (page.assigneeAgentId !== args.agentProfile) throw new SpaceStateError('page/forbidden', 'assign the selected Agent before dispatch')
        const meta = agreement(args.taskId)
        if (meta.ownerPrincipalId !== null && meta.ownerPrincipalId !== args.agentProfile) {
          throw new SpaceStateError('page/forbidden', 'the selected Agent must own the current task agreement')
        }
        for (const pageId of registry.taskOutputPageIds(args.taskId, actorId)) {
          context.assertWrite(pageId)
          registry.assertWorkSetPage(workSetId, pageId, 'write')
        }
        binding(args.taskId, args.projectBindingId); inputs(args.inputRefs)
        if (args.sessionId !== undefined) registry.assertTaskSession(args.sessionId, args.agentProfile, actorId)
        await verifyPins(pins)
        authorize()
        for (const pin of pins) context.assertRead(pin.pageId, pin.revisionId)
      })
    },
    async agentObserve(args, signal) {
      signal.throwIfAborted()
      if (args.taskId !== undefined) task(args.taskId, false)
      const runs = args.attemptId === undefined
        ? registry.snapshot(spaceId, actorId).runs.filter(run => run.taskPageId === task(args.taskId ?? '', false).id)
        : [attempt(args.attemptId, false)]
      if (args.taskId !== undefined && runs.some(run => run.taskPageId !== args.taskId)) {
        throw new SpaceStateError('page/forbidden', 'the attempt does not belong to the selected task')
      }
      const { offset, limit } = window(args.cursor, args.limit)
      if (args.view === 'timeline' || args.view === 'logs') {
        const authorizeEvents = (run: Run): void => {
          attempt(run.id, false)
          if (registry.getRunWorkSet(run.id).authorizedBy !== actorId) {
            throw new SpaceStateError('page/forbidden', 'private Session events require the attempt authorizer')
          }
          for (const pin of run.inputPins) context.assertRead(pin.pageId, pin.revisionId)
        }
        for (const run of runs) authorizeEvents(run)
        if (context.runtimeEvents === undefined) return json({ availability: 'unavailable', reason: 'runtime events are unavailable from this host',
          attempts: runs.slice(offset, offset + limit).map(summary), items: [],
          nextCursor: offset + limit < runs.length ? String(offset + limit) : null })
        const events: JsonValue[] = []
        let total = 0
        let remainingOffset = offset
        for (const run of runs) {
          signal.throwIfAborted()
          const page = await context.runtimeEvents(run, { offset: remainingOffset, limit: Math.max(1, limit - events.length), signal })
          authorizeEvents(run)
          total += page.total
          if (events.length < limit) events.push(...page.items.slice(0, limit - events.length))
          remainingOffset = Math.max(0, remainingOffset - page.total)
        }
        return json({ availability: 'available', items: events,
          nextCursor: offset + events.length < total ? String(offset + events.length) : null })
      }
      const projected = runs.map(summary)
      return json({ items: projected.slice(offset, offset + limit),
        nextCursor: offset + limit < projected.length ? String(offset + limit) : null })
    },
    async agentControl(args, signal) {
      const authorize = (): void => { signal.throwIfAborted(); attempt(args.attemptId, true) }
      return command('agency.control', args, authorize, async () => {
        const reserved = await registry.reserveRunControl(args.attemptId, { expectedRevision: args.expectedRevision, authorize })
        if (args.action === 'retry') {
          assertDispatchAllowed()
          const resource = reserved.executionResource
          if (resource === null) throw new NativeAgencyError('agency/unsupported', 'this attempt has no retained execution binding; dispatch explicitly')
          const current = task(reserved.taskPageId, true)
          if (current.status === 'done' || current.status === 'cancelled') {
            await registry.reopenTask(current.id, args.payload?.reason ?? 'A new execution attempt was requested', actorId, authorize)
          }
          else if (current.status === 'failed' || current.status === 'review') await registry.reworkTask(current.id, actorId, authorize)
          const reworked = registry.getPage(current.id)
          if (reworked?.status === 'rework') await registry.transitionTask(current.id, 'queued', actorId,
            { expectedStateRevision: pageMutationRevision(reworked), authorize })
          return launch(current.id, reserved.ownerPrincipalId, resource, reserved.inputPins,
            registry.getRunWorkSet(reserved.id).maxTokens, authorize, null, reserved.inputBindings)
        }
        const sessionId = reserved.sessionId
        if (sessionId === null) throw new NativeAgencyError('agency/runtime-unavailable', 'the attempt has no actual runtime Session')
        if (args.action === 'message') await context.message(sessionId, args.payload?.message ?? '')
        else if (args.action === 'cancel') {
          await context.cancel(sessionId)
          const current = attempt(reserved.id, true)
          if (current.phase !== 'cancelled' && current.endedAt === null) await registry.setRunPhase(current.id, 'cancelled',
            args.payload?.reason ?? 'Canceled by the attempt authorizer', null, { expectedRevision: current.revision, authorize })
        } else {
          if (context.resume === undefined) throw new NativeAgencyError('agency/unsupported', 'this host cannot resume an existing native Session')
          await context.resume(sessionId, { expectedRevision: reserved.revision, authorize })
          const current = attempt(reserved.id, true)
          if (current.phase !== 'running' && current.endedAt === null) {
            throw new NativeAgencyError('agency/runtime-unavailable', 'the host did not persist an actual resumed execution')
          }
        }
        return json(summary(attempt(reserved.id, false)))
      }, () => {
        const run = attempt(args.attemptId, true)
        checkRevision(run, args.expectedRevision)
        if (args.action === 'retry') {
          assertDispatchAllowed()
          if (run.endedAt === null && run.phase !== 'submitted') throw new SpaceStateError('task/active-run', 'cancel or finish the current attempt before retrying')
          if (run.executionResource === null) throw new NativeAgencyError('agency/unsupported', 'this attempt has no retained execution binding; dispatch explicitly')
          const currentBinding = binding(run.taskPageId, run.executionResource.bindingId)
          if (JSON.stringify(currentBinding) !== JSON.stringify(run.executionResource)) {
            throw new SpaceStateError('page/revision-conflict', 'the execution binding changed; dispatch explicitly with the current binding')
          }
          member(run.ownerPrincipalId); agreement(run.taskPageId)
          for (const pin of run.inputPins) context.assertRead(pin.pageId, pin.revisionId)
          return
        }
        if (run.endedAt !== null || run.phase === 'submitted') throw new SpaceStateError('illegal-transition', 'the attempt no longer has an active runtime')
        if (run.sessionId === null) throw new NativeAgencyError('agency/runtime-unavailable', 'the attempt has no actual runtime Session')
        if (args.action === 'message' && (args.payload?.message?.trim() ?? '') === '') throw new SpaceStateError('forbidden', 'a runtime message must not be empty')
        if (args.action === 'resume_if_supported') {
          if (context.resume === undefined) throw new NativeAgencyError('agency/unsupported', 'this host cannot resume an existing native Session')
          if (run.phase !== 'paused' && run.phase !== 'waiting') throw new SpaceStateError('illegal-transition', 'only a paused or waiting attempt can resume')
        }
      })
    },
    async artifactSubmit(args, signal) {
      const authorize = (): void => {
        signal.throwIfAborted()
        const run = attempt(args.attemptId, true)
        if (run.taskPageId !== args.taskId) throw new SpaceStateError('page/forbidden', 'candidate artifacts must belong to this task attempt')
        for (const item of args.items) {
          if (item.sourceRef.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'artifact references must belong to this space')
          context.assertRead(item.sourceRef.nodeId, item.sourceRef.revision)
        }
        if ((args.files?.length ?? 0) > 0) context.assertWrite(args.taskId)
      }
      const retainedItems = () => args.items.map((item) => {
        const source = inputs([item.sourceRef])[0]
        if (source === undefined) throw new SpaceStateError('page/forbidden', 'the artifact source is unavailable')
        return { kind: item.kind, pageId: source.pageId, revisionId: source.revisionId, version: item.revision,
          evidence: item.evidence ?? null, sourceRef: item.sourceRef.source ?? null }
      })
      authorize()
      const files: { fileName: string; mediaType: string; bytes: Uint8Array; path: string; evidence: string | null }[] = []
      let fileBytes = 0
      return command('agency.artifacts', args, authorize, async () => {
        let run = attempt(args.attemptId, true)
        const items = retainedItems()
        for (const file of files) {
          authorize()
          const saved = await registry.uploadWorkSetFile(workSetId, args.taskId, { fileName: file.fileName,
            mediaType: file.mediaType, data: Buffer.from(file.bytes).toString('base64') })
          run = await registry.appendOutput(run.id, saved.revision.id)
          items.push({ kind: 'file', pageId: saved.page.id, revisionId: saved.revision.id, version: saved.revision.id,
            evidence: file.evidence, sourceRef: { provider: 'filesystem', locator: file.path } })
        }
        const updated = await registry.registerRunArtifacts(run.id, actorId, items, { expectedRevision: run.revision, authorize })
        const pins = items.map(item => ({ pageId: item.pageId, revisionId: item.revisionId, anchor: null }))
        await retainPins(args.taskId, updated.id, pins, 'output', authorize)
        return json({ ...summary(updated), attemptRevision: updated.revision,
          taskRevision: nativeTaskRevision(task(args.taskId, false), registry.snapshot(spaceId, actorId)) })
      }, async () => {
        await verifyPins(inputs(args.items.map(item => item.sourceRef)))
        authorize()
        for (const file of args.files ?? []) {
          const read = context.readArtifactFile
          if (read === undefined) throw new NativeAgencyError('agency/unsupported', 'retaining Session files is unavailable in this runtime')
          const selected = await read(attempt(args.attemptId, true), file.path, signal)
          if (fileBytes + selected.bytes.byteLength > selected.byteLimit) {
            throw new SpaceStateError('page/forbidden', 'the selected artifact files exceed the configured byte limit')
          }
          fileBytes += selected.bytes.byteLength
          files.push({ ...selected, path: file.path, evidence: file.evidence ?? null })
        }
        authorize()
        const run = attempt(args.attemptId, true)
        if (args.items.length === 0 && files.length === 0) throw new SpaceStateError('page/forbidden', 'submit a retained source or a Session file')
        registry.validateRunArtifacts(run.id, actorId, retainedItems())
      })
    },
  }
}
