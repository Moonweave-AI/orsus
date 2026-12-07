/** Background independent review admission from retained task execution authority. */
import type { Context } from '@moonweaveai/cordis'
import type { KvTable } from '@moonweaveai/cantilune-storage-domain'
import { TOOL_OUTCOME_UNKNOWN } from '@moonweaveai/cantilune-session'
import { currentRunArtifacts, SpaceStateError } from '@moonweaveai/cantilune-space'
import type { AgentRecord, RunRecord } from '@moonweaveai/cantilune-space/types'
import type { NativeReviewController } from './native-review.ts'
import type {} from './project-run.ts'

import type { NativeAutoReviewState } from './automatic-state.ts'
export { automaticReviewRecord, type NativeAutoReviewState } from './automatic-state.ts'

/** Service-owned admission queue; the review controller drains it before closing its durable domain. */
export class AutomaticNativeReviews {
  private readonly pending = new Map<string, Promise<void>>()
  private readonly dirty = new Set<string>()
  private closing = false

  /**
   * @param ctx - Current native services.
   * @param table - Review-owned durable progress.
   * @param reviews - Independent admission owner.
   * @param maxParallel - Maximum active review count permitting another automatic admission.
   */
  constructor(private readonly ctx: Context, private readonly table: KvTable<string, NativeAutoReviewState>,
    private readonly reviews: NativeReviewController, private readonly maxParallel: number) {
    ctx.on('space/changed', ({ spaceId, reason }) => {
      if (reason === 'independent-review') this.scan()
      else if (reason !== 'automatic-review-state') this.enqueue(spaceId)
    })
    ctx.on('internal/service', (name) => {
      if (name === 'nativeProjectRuns') this.scan()
    })
  }

  /** Queue persisted submissions without requiring a page read or GUI action. */
  scan(): void {
    if (this.closing) return
    for (const space of this.ctx.spaceRegistry.listSpaces()) this.enqueue(space.id)
  }

  /** Stop new admission and await all started review requests before domain closure. */
  async close(): Promise<void> {
    this.closing = true
    await Promise.allSettled(this.pending.values())
  }

  private enqueue(spaceId: string): void {
    if (this.closing) return
    this.dirty.add(spaceId)
    if (this.pending.size > 0) return
    const operation = Promise.resolve().then(async () => {
      while (this.dirty.size > 0 && this.accepting()) {
        const nextSpace = this.dirty.values().next().value
        if (nextSpace === undefined) break
        this.dirty.delete(nextSpace)
        for (const [, state] of this.table.entries()) {
          if (state.spaceId !== nextSpace || state.reviewId === null) continue
          const review = this.reviews.get(state.reviewId)
          if (review !== undefined && (review.phase === 'approved' || review.phase === 'changes_requested')) {
            await this.save({ ...state, phase: 'settled', reason: review.error, updatedAt: new Date().toISOString() })
          }
        }
        const snapshot = this.ctx.spaceRegistry.snapshot(nextSpace)
        for (const run of snapshot.runs) {
          if (this.closing) break
          if (run.phase === 'submitted' && run.endedAt === null) await this.admit(run)
        }
      }
    }).catch((error: unknown) => {
      this.ctx.logger.error('Automatic independent review stopped for this change; inspect retained admission progress.', error)
    }).finally(() => {
      this.pending.delete(spaceId)
      const nextSpace = this.dirty.values().next().value
      if (nextSpace !== undefined && !this.closing) this.enqueue(nextSpace)
    })
    this.pending.set(spaceId, operation)
  }

  private accepting(): boolean { return !this.closing }

  private async save(state: NativeAutoReviewState): Promise<void> {
    const previous = this.table.get(state.sourceRunId)
    if (previous !== undefined && JSON.stringify({ ...previous, updatedAt: '' }) === JSON.stringify({ ...state, updatedAt: '' })) return
    await this.table.put(state.sourceRunId, state)
    this.ctx.emit('space/changed', { spaceId: state.spaceId, reason: 'automatic-review-state' })
  }

  private scope(runId: string) {
    if (this.closing) throw new SpaceStateError('page/forbidden', 'Automatic independent review is closing.')
    const registry = this.ctx.spaceRegistry, run = registry.getRun(runId), work = registry.getRunWorkSet(runId)
    if (run.phase !== 'submitted' || run.endedAt !== null || work.runId !== run.id || work.authorizedBy === null
      || work.revision !== run.workSetRevision || work.spaceId !== run.spaceId) {
      throw new SpaceStateError('page/forbidden', 'The submission has no current retained execution authorization.')
    }
    const actor = work.authorizedBy, task = registry.getPage(run.taskPageId), space = registry.getSpace(run.spaceId)
    if (task?.lifecycle !== 'active' || task.status !== 'review' || space?.archived !== false || space.settings.confirm.edit === 'confirm'
      || this.ctx.permissionPresets.resolve(work.toolPreset).sandbox === 'read-only') {
      throw new SpaceStateError('page/forbidden',
        'Current task, workspace, or permission policy does not authorize automatic review.')
    }
    registry.assertPageAction(task.id, actor, 'write')
    const relations = registry.taskRelations(task.id, actor), projectId = relations.primaryProjectId
    if (projectId === null) throw new SpaceStateError('page/not-found', 'Associate the submitted task with a project before independent review.')
    registry.assertPageAction(projectId, actor, 'read')
    const project = registry.getPage(projectId)
    if (project?.lifecycle !== 'active' || project.project?.status !== 'active') {
      throw new SpaceStateError('page/forbidden', 'The associated project is unavailable or archived.')
    }
    const projects = this.ctx.get('nativeProjectRuns')
    if (projects === undefined) throw new SpaceStateError('page/forbidden', 'Project scheduling must finish starting before automatic review admission.')
    const owned = relations.projectIds.some(id => projects.list(id, actor).some(record =>
      record.phase !== 'completed' && (record.phase !== 'cancelled' || run.startedAt <= record.updatedAt)
      && [...(record.verificationOnly === true ? [] : record.taskIds), ...Object.values(record.milestoneTasks),
        ...(record.deliveryTaskId === null ? [] : [record.deliveryTaskId])].includes(task.id)))
    const snapshot = registry.snapshot(run.spaceId, actor), agreement = snapshot.taskMeta.find(item => item.pageId === task.id)
    const artifacts = currentRunArtifacts(run.artifacts)
    if (artifacts.length === 0 || artifacts.some(item => item.evidence === null || item.evidence.trim() === '')
      || agreement?.objective.trim() === '' || agreement?.acceptanceCriteria.trim() === '' || !agreement?.expectedOutputs.length) {
      throw new SpaceStateError('forbidden',
        'Retain candidate evidence, an objective, acceptance criteria, and expected outputs before independent review.')
    }
    for (const pin of [...run.inputPins, ...artifacts]) registry.assertPageAction(pin.pageId, actor, 'read', pin.revisionId)
    if (artifacts.some(item => registry.getPage(item.pageId)?.headRevisionId !== item.revisionId)) {
      throw new SpaceStateError('page/revision-conflict', 'Retain the current candidate revisions before independent review.')
    }
    return { run, work, actor, task, project, snapshot, owned }
  }

  private candidates(scope: ReturnType<AutomaticNativeReviews['scope']>): (AgentRecord & { id: string })[] {
    const { run, task, project, snapshot, actor } = scope, registry = this.ctx.spaceRegistry
    const producers = new Set([run.ownerPrincipalId, task.assigneeAgentId])
    for (const artifact of currentRunArtifacts(run.artifacts)) {
      const author = registry.resolveReadableRevision(artifact.pageId, actor, artifact.revisionId)?.authorPrincipalId
      if (author != null) producers.add(author)
    }
    const bindings = project.project?.agentBindings ?? []
    const explicit = new Set(bindings.filter(item => ['review', 'reviewer', 'independent review', 'independent reviewer',
      '审核', '审查', '验收', '独立审核', '独立审查'].includes(item.role.trim().toLowerCase())).map(item => item.agentId))
    const collaborators = new Set(registry.getAgent(run.ownerPrincipalId)?.collaboratorIds ?? [])
    const bound = new Set(bindings.map(item => item.agentId))
    const rank = (id: string) => explicit.has(id) ? 0 : collaborators.has(id) ? 1 : bound.has(id) ? 2 : 3
    return snapshot.agents.filter(member => member.status === 'active' && !producers.has(member.id)
      && snapshot.commentablePageIds.includes(member.pageId))
      .sort((left, right) => rank(left.id) - rank(right.id) || left.id.localeCompare(right.id))
  }

  private async admit(source: RunRecord & { id: string }): Promise<void> {
    let state = this.table.get(source.id) ?? { spaceId: source.spaceId, taskId: source.taskPageId, sourceRunId: source.id,
      phase: 'pending' as const, reason: null, reviewerAgentId: null, reviewId: null, attemptedReviewerIds: [], updatedAt: new Date().toISOString() }
    try {
      const scope = this.scope(source.id)
      if (scope.owned) {
        await this.save({ ...state, phase: 'project_owned',
          reason: 'The persisted project execution owns independent review scheduling.', updatedAt: new Date().toISOString() })
        return
      }
      const history = this.reviews.list(source.taskPageId).filter(record => record.sourceRunId === source.id)
      const unknown = history.find(record => record.pendingDecision !== null || record.failureDetail?.code === TOOL_OUTCOME_UNKNOWN)
      if (unknown !== undefined) {
        await this.save({ ...state, phase: 'pending', reviewId: unknown.id, reviewerAgentId: unknown.reviewerAgentId,
          reason: 'A prior independent decision has an unknown outcome; reconcile its retained receipt before another review.',
          updatedAt: new Date().toISOString() })
        return
      }
      const retained = history.find(record => record.phase === 'starting' || record.phase === 'reviewing' || record.phase === 'deciding'
        || record.phase === 'approved' || record.phase === 'changes_requested')
      if (retained !== undefined) {
        await this.save({ ...state, phase: retained.phase === 'approved' || retained.phase === 'changes_requested' ? 'settled' : 'reviewing',
          reviewId: retained.id, reviewerAgentId: retained.reviewerAgentId, reason: retained.error, updatedAt: new Date().toISOString() })
        return
      }
      if (this.reviews.activeCount() >= this.maxParallel) {
        await this.save({ ...state, phase: 'pending',
          reason: 'Independent review capacity is occupied; automatic admission waits for an active review to finish.',
          updatedAt: new Date().toISOString() })
        return
      }
      const attempted = [...new Set([...state.attemptedReviewerIds, ...history.map(record => record.reviewerAgentId)])]
      const reviewer = this.candidates(scope).find(member => !attempted.includes(member.id))
      if (reviewer === undefined) {
        await this.save({ ...state, phase: 'pending', attemptedReviewerIds: attempted,
          reason: 'No untried independent active AI reviewer is currently readable. Add or authorize another reviewer.', updatedAt: new Date().toISOString() })
        return
      }
      state = { ...state, phase: 'admitting', reason: null, reviewerAgentId: reviewer.id,
        attemptedReviewerIds: [...attempted, reviewer.id], updatedAt: new Date().toISOString() }
      await this.save(state)
      const review = await this.reviews.request({ taskId: source.taskPageId, reviewerAgentId: reviewer.id,
        requestId: `automatic-review:${source.id}:${reviewer.id}`, authorizer: scope.actor, initiatorSessionId: null,
        projectId: scope.project.id, toolPreset: scope.work.toolPreset }, () => {
        const current = this.scope(source.id)
        if (current.owned || current.work.id !== scope.work.id || current.actor !== scope.actor
          || current.work.toolPreset !== scope.work.toolPreset
          || !this.candidates(current).some(member => member.id === reviewer.id)) {
          throw new SpaceStateError('page/forbidden', 'Current execution authority or independent reviewer eligibility changed before admission.')
        }
      })
      await this.save({ ...state, phase: review.phase === 'reviewing' || review.phase === 'starting' ? 'reviewing' : 'settled',
        reviewId: review.id, reason: review.error, updatedAt: new Date().toISOString() })
    } catch (error) {
      await this.save({ ...state, phase: 'pending', reason: error instanceof Error ? error.message : 'Automatic review admission failed; inspect retained review state.',
        updatedAt: new Date().toISOString() })
    }
  }
}
